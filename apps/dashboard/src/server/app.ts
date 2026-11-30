/**
 * `server/app.ts` — servicios del dashboard local: singleton de clips,
 * token CSRF, orquestación de publicación creator (prepare/confirm/status)
 * con serialización por clip y redacción de errores.
 *
 * Reglas: el proveedor (Zernio) se toca SOLO por publishCreator/statusCreator
 * de `@videomaker/cli`; `pending` nunca es `published`; `uncertain` nunca se
 * reintenta. El browser jamás envía estado de proveedor: solo copy/targets.
 */
import { randomBytes } from 'node:crypto';
import { copyFile, mkdir, open, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  defaultCreatorDeps, initProject, loadProject, localPath, planPublication,
  publishCreator, runCreatorQa, statusCreator, writeJson,
  type TargetResult,
} from '@videomaker/cli';
import {
  ClipReviewSchema, ConfirmPublicationInputSchema, PreparePublicationInputSchema,
  StatusInputSchema, type ClipReview, type ConfirmPublicationInput,
  type PreparePublicationInput, type ProjectReviews, type PublishState,
  type StatusInput, type TargetSelection,
} from '@videomaker/schemas';
import { createClipsService, type ClipsService } from '@videomaker/dashboard';

export const repoRoot = path.resolve(fileURLToPath(new URL('../../../..', import.meta.url)));

export const clipsService: ClipsService = createClipsService({ repoRoot });

/** Token anti-CSRF del proceso: embebido en la página y exigido a mutaciones. */
export const csrfToken = randomBytes(24).toString('hex');
export const dashboardCsrfToken = csrfToken;

export function assertCsrf(request: Request): void {
  if (request.headers.get('x-dashboard-csrf') !== csrfToken) {
    throw Object.assign(new Error('missing or invalid CSRF token'), { statusCode: 403 });
  }
  const origin = request.headers.get('origin');
  if (origin !== null && new URL(origin).host !== request.headers.get('host')) {
    throw Object.assign(new Error('untrusted origin'), { statusCode: 403 });
  }
}

/** Traduce bloqueadores técnicos a causa + acción en español. */
function translateBlockers(blockers: string[]): string[] {
  const rules: Array<[RegExp, string]> = [
    [/Missing\/invalid QA/i, 'Falta QA válida: pulsa “Preparar” de nuevo.'],
    [/approval\.digest|set approval/i, 'Aprueba el digest: pulsa “Publicar ahora” tras revisar.'],
    [/exceeds/i, 'El texto excede el límite de la red: acorta el caption.'],
    [/duration/i, 'La duración excede el límite de la red seleccionada.'],
    [/cover/i, 'Falta la portada PNG del clip.'],
  ];
  return blockers.map((blocker) => {
    const rule = rules.find(([pattern]) => pattern.test(blocker));
    return rule === undefined ? blocker : rule[1]!;
  });
}

function httpError(statusCode: number, message: string): Error {
  return Object.assign(new Error(message), { statusCode });
}

// ---------------------------------------------------------------------------
// Serialización por <projectId>/<clipId>: un click repetido comparte la
// operación en vuelo; confirmar dos veces no emite un segundo POST al proveedor.
// ---------------------------------------------------------------------------

const inFlight = new Map<string, Promise<unknown>>();

function serialized<T>(key: string, operation: () => Promise<T>): Promise<T> {
  const running = inFlight.get(key);
  if (running !== undefined) return running as Promise<T>;
  const promise = operation().finally(() => inFlight.delete(key));
  inFlight.set(key, promise);
  return promise;
}

function projectDir(projectId: string, clipId: string): string {
  return path.resolve(repoRoot, 'projects', projectId, 'creator', clipId);
}

function deriveTags(description: string): string[] {
  const hashtags = [...description.matchAll(/#([\p{L}0-9_]+)/gu)].map((match) => match[1]!);
  return [...new Set(hashtags)].slice(0, 5);
}

function overallState(results: TargetResult[]): PublishState {
  const states = results.map((result) => result.state);
  if (states.length === 0) return 'prepared';
  if (states.includes('uncertain')) return 'uncertain';
  if (states.includes('failed')) return 'failed';
  if (states.every((state) => state === 'published')) return 'published';
  if (states.includes('pending')) return 'pending';
  return 'publishing';
}

function reviewResults(results: TargetResult[]): ClipReview['results'] {
  return results.flatMap((result) => (
    result.accountId === undefined ? [] : [{
      platform: result.platform,
      accountId: result.accountId,
      state: result.state,
      ...(result.remoteId !== undefined ? { remoteId: result.remoteId } : {}),
      ...(result.url !== undefined ? { url: result.url } : {}),
      ...(result.detail !== undefined ? { detail: result.detail } : {}),
    }]
  ));
}

function rejectEarlierRawUpload(): void {
  throw httpError(409, 'Earlier clips were cut from the original recording. Review a clean full-length edit and create new clips before preparing an upload.');
}
export async function preparePublication(input: PreparePublicationInput): Promise<PrepareResult> {
  rejectEarlierRawUpload();
  const lookup = await clipsService.getClip(input.projectId, input.clipId);
  if (lookup === null) throw httpError(404, `unknown clip: ${input.projectId}/${input.clipId}`);
  const creatorDir = projectDir(input.projectId, input.clipId);
  const presetPath = path.resolve(repoRoot, 'presets', 'leobar.json');

  let identity: Awaited<ReturnType<typeof loadProject>>;
  try {
    identity = await loadProject(creatorDir);
  } catch {
    identity = null as never;
  }
  if (identity === null) {
    // Proyecto creator nuevo: initProject exige directorio inexistente.
    await initProject(creatorDir, input.clipId, input.title, false, presetPath);
  } else if (identity.preset.id !== 'leobar') {
    throw httpError(409, 'Creator project exists with a different preset; refusing to rebuild.');
  }

  // Media: clip → final, cover → qa, original preservado en originals/.
  const sourceClip = path.resolve(repoRoot, await resolveClipFile(input.projectId, input.clipId));
  await mkdir(path.join(creatorDir, 'renders'), { recursive: true });
  await mkdir(path.join(creatorDir, 'qa'), { recursive: true });
  await mkdir(path.join(creatorDir, 'originals'), { recursive: true });
  await copyFile(sourceClip, path.join(creatorDir, 'renders', 'final.mp4'));
  const coverSource = path.resolve(repoRoot, await resolveCoverFile(input.projectId, input.clipId));
  await copyFile(coverSource, path.join(creatorDir, 'qa', 'cover.png'));
  await copyFile(sourceClip, path.join(creatorDir, 'originals', `${input.clipId}.mp4`));

  // Draft: copy exacto del dashboard; approval se escribe SOLO en confirm.
  const { draft } = await loadProject(creatorDir);
  await writeJson(creatorDir, 'publication/draft.json', {
    ...draft,
    video: 'renders/final.mp4',
    cover: 'qa/cover.png',
    title: input.title,
    content: input.description,
    platformContent: {},
    tags: deriveTags(input.description),
    syntheticMedia: false,
    approval: { approved: false, digest: null },
  });

  await runCreatorQa(creatorDir, defaultCreatorDeps().media);
  const plan = await planPublication(creatorDir, 0);
  const approvalBlockers = translateBlockers(plan.blockers.filter((blocker) => !/approval/i.test(blocker)));
  if (approvalBlockers.length > 0 || plan.digest === undefined) {
    throw httpError(409, `Prepare blocked:\n${(approvalBlockers.length > 0 ? approvalBlockers : plan.blockers).join('\n')}`);
  }

  const { preset } = await loadProject(creatorDir);
  const selected = preset.publishing.targets.filter((target) => input.targets.some((choice) => choice.platform === target.platform));
  if (selected.length !== input.targets.length) {
    throw httpError(400, 'Selected platform does not exist in the verified preset snapshot.');
  }

  const now = new Date().toISOString();
  const review: ClipReview = {
    clipId: input.clipId,
    creatorProject: input.clipId,
    title: input.title,
    description: input.description,
    targets: selected.map((target) => ({ platform: target.platform, accountId: target.accountId, username: target.username })),
    state: 'prepared',
    digest: plan.digest,
    preparedAt: now,
    updatedAt: now,
    results: [],
  };
  await clipsService.saveReview(input.projectId, ClipReviewSchema.parse(review));
  return {
    state: 'prepared',
    digest: plan.digest,
    targets: selected.map((target) => ({ platform: target.platform, accountId: target.accountId, username: target.username })),
    blockers: [],
  };
}

async function resolveClipFile(projectId: string, clipId: string): Promise<string> {
  const media = await clipsService.resolveMedia(`clips/${projectId}/${clipId}.mp4`);
  if (media === null) throw httpError(404, 'clip render ausente');
  return media.absolutePath;
}

async function resolveCoverFile(projectId: string, clipId: string): Promise<string> {
  const media = await clipsService.resolveMedia(`clips/${projectId}/${clipId}.png`);
  if (media === null) throw httpError(404, 'missing clip cover');
  return media.absolutePath;
}

function creatorDirOf(projectId: string, clipId: string): string {
  return projectDir(projectId, clipId);
}

export async function confirmPublication(input: ConfirmPublicationInput): Promise<ClipReview> {
  rejectEarlierRawUpload();
  const reviewDoc = await clipsService.readReviews(input.projectId);
  const review = reviewDoc.clips[input.clipId];
  if (review === undefined) throw httpError(409, 'Sin preparación previa: ejecuta Preparar publicación.');
  if (review.state !== 'prepared' || review.digest === null) throw httpError(409, `State is not prepared: ${review.state}.`);
  if (review.digest !== input.digest) throw httpError(409, 'Digest changed (copy/media/targets): run Prepare again.');

  const creatorDir = creatorDirOf(input.projectId, input.clipId);
  const plan = await planPublication(creatorDir, 0);
  const blockers = translateBlockers(plan.blockers.filter((blocker) => !/approval/i.test(blocker)));
  if (blockers.length > 0 || plan.digest === undefined) throw httpError(409, `Blocked before publishing:\n${blockers.join('\n')}`);
  if (plan.digest !== input.digest) throw httpError(409, 'Digest desactualizado: vuelve a Preparar publicación.');

  const { draft } = await loadProject(creatorDir);
  await writeJson(creatorDir, 'publication/draft.json', {
    ...draft,
    approval: { approved: true, digest: plan.digest },
  });

  const results: TargetResult[] = await publishCreator(creatorDir, defaultCreatorDeps(), {
    confirm: true,
    spendCap: 0,
    targetAccountIds: input.targets.map((target) => target.accountId),
  });

  const updated: ClipReview = {
    ...review,
    state: overallState(results),
    confirmedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    digest: plan.digest,
    targets: review.targets,
    results: reviewResults(results),
  };
  await clipsService.saveReview(input.projectId, ClipReviewSchema.parse(updated));
  return updated;
}

export async function refreshStatus(input: StatusInput): Promise<ClipReview> {
  const review = await clipsService.readReview(input.projectId, input.clipId);
  if (review === undefined || review === null) throw httpError(409, 'Sin preparación previa.');
  const creatorDir = creatorDirOf(input.projectId, input.clipId);
  const results: TargetResult[] = await statusCreator(creatorDir, defaultCreatorDeps());
  if (results.length === 0) return review;
  const updated: ClipReview = {
    ...review,
    state: overallState(results),
    checkedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    results: reviewResults(results),
  };
  await clipsService.saveReview(input.projectId, ClipReviewSchema.parse(updated));
  return updated;
}

export interface PrepareResult {
  state: 'prepared';
  digest: string;
  blockers: string[];
  targets: Array<TargetSelection & { username: string }>;
}

export async function prepareClip(input: unknown): Promise<PrepareResult> {
  const parsed = PreparePublicationInputSchema.parse(input);
  return serialized(`prepare:${parsed.projectId}/${parsed.clipId}`, () => preparePublication(parsed));
}

export async function confirmClip(input: unknown): Promise<ClipReview> {
  const parsed = ConfirmPublicationInputSchema.parse(input);
  return serialized(`confirm:${parsed.projectId}/${parsed.clipId}`, () => confirmPublication(parsed));
}

export async function refreshClip(input: unknown): Promise<ClipReview> {
  const parsed = StatusInputSchema.parse(input);
  return serialized(`status:${parsed.projectId}/${parsed.clipId}`, () => refreshStatus(parsed));
}

export { ConfirmPublicationInputSchema, PreparePublicationInputSchema, StatusInputSchema };

export interface EditContext {
  sourceMediaPath: string;
  startSec: number;
  endSec: number;
  fps: number;
  width: number;
  height: number;
  captions: Record<string, unknown>;
  words: Array<{ t: number; end: number; text: string }>;
}

/** Contexto para previsualizar la EDICIÓN de un clip sobre el source
 * (Remotion Player cliente): rango, fps, dims y captions del preset. */
export async function editContext(input: { projectId: string; clipId: string }): Promise<EditContext> {
  const lookup = await clipsService.getClip(input.projectId, input.clipId);
  if (lookup === null) throw httpError(404, `unknown clip: ${input.projectId}/${input.clipId}`);
  const presetPath = path.resolve(repoRoot, 'presets', 'leobar.json');
  const preset = JSON.parse(await readFile(presetPath, 'utf8')) as {
    editing?: { width?: number; height?: number; fps?: number; captions?: Record<string, unknown> };
  };
  const rawWords = JSON.parse(await readFile(path.resolve(repoRoot, 'projects', input.projectId, 'clips', 'words.json'), 'utf8')) as {
    words?: Array<{ t: number; end: number; text: string }>;
  };
  const startSec = lookup.clip.sourceStartSec;
  const endSec = lookup.clip.sourceEndSec;
  const words = (rawWords.words ?? []).filter((w) => w.end > startSec && w.t < endSec);
  return {
    sourceMediaPath: `source/${input.projectId}/source.mp4`,
    startSec,
    endSec,
    fps: preset.editing?.fps ?? 30,
    width: preset.editing?.width ?? 1080,
    height: preset.editing?.height ?? 1920,
    captions: preset.editing?.captions ?? {},
    words,
  };
}

/** Utilidad menor: lee bytes de un rango acotado del archivo (media streaming). */
export async function readMediaRange(absolutePath: string, start: number, end: number): Promise<Buffer> {
  const handle = await open(absolutePath, 'r');
  try {
    const length = Math.min(end - start + 1, 8 * 1024 * 1024);
    const buffer = Buffer.alloc(length);
    const { bytesRead } = await handle.read(buffer, 0, length, start);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}
