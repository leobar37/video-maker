/**
 * `clips.ts` — capa de servicio del dashboard de proyectos: descubre
 * proyectos (manifest en `projects/<id>/renders/clips/`), imports
 * (`imports/manifest.json`), feedback y registro de revisión; resuelve
 * media por servicePath validado (sin rutas absolutas al browser).
 *
 * Estado de publicación REAL = proyectos creator (`creator-*`). Este módulo
 * solo lee/escribe feedback humano y la proyección de revisión por clip
 * (`clips/reviews.json`), nunca evidencia de proveedor.
 */
import { execFile } from 'node:child_process';
import { readFile, readdir as fsReaddir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

import {
  CaptionsFileSchema, ClipManifestSchema, ClipReviewSchema, DashboardImportSchema, DashboardProjectSchema,
  DashboardClipSchema,
  DashboardSourceSchema, FeedbackDocSchema, FeedbackInputSchema, ImportsManifestSchema,
  LegacyPublishDocSchema, ProjectReviewsSchema, SourceWordsSchema,
  type ClipManifest, type DashboardClip, type DashboardImport, type DashboardProject,
  type DashboardSource, type FeedbackDoc, type FeedbackInput, type ImportsManifest,
  type LegacyPublishDoc, type ProjectReviews, type ReviewTargetResult,
} from '@videomaker/schemas';

export interface PublicationEntry {
  projectId: string;
  clipId: string;
  title: string;
  platform: string;
  accountId: string;
  state: string;
  remoteId?: string;
  url?: string;
  at: string;
}

export interface ClipsServiceOptions {
  /** Raíz del repo: todos los paths resueltos deben quedar contenidos aquí. */
  repoRoot: string;
  /** Destino de imports (default `imports`, relativo a repoRoot). */
  importsDestination?: string;
}

export interface ResolvedMedia {
  readonly absolutePath: string;
  readonly mediaType: 'video/mp4' | 'image/png';
}

export interface ClipLookup {
  readonly project: DashboardProject;
  readonly clip: DashboardClip;
}



function contained(root: string, candidate: string): string | null {
  const resolved = path.resolve(root, candidate);
  const rootWithSep = path.resolve(root) + path.sep;
  if (resolved === path.resolve(root) || !resolved.startsWith(rootWithSep)) return null;
  return resolved;
}

/** Duración vía ffprobe local (runner agnóstico: Bun y Node). */
async function probeDuration(absolutePath: string): Promise<number> {
  try {
    const { stdout } = await new Promise<{ stdout: string }>((resolve, reject) => {
      execFile('ffprobe', ['-v', 'quiet', '-print_format', 'json', '-show_format', absolutePath], { maxBuffer: 4 * 1024 * 1024 }, (error, out) => {
        if (error !== null) reject(error); else resolve({ stdout: out });
      });
    });
    const duration = Number((JSON.parse(stdout) as { format?: { duration?: string } }).format?.duration ?? 0);
    return Number.isFinite(duration) ? Math.round(duration * 10) / 10 : 0;
  } catch {
    return 0;
  }
}

function mediaTypeFor(file: string): ResolvedMedia['mediaType'] | null {
  const ext = path.extname(file).toLowerCase();
  return ext === '.mp4' ? 'video/mp4' : ext === '.png' ? 'image/png' : null;
}

/** Transcript markdown canónico: `- [mm:ss] texto` por párrafo. */
export function parseTranscriptParagraphs(md: string): Array<{ t: number; text: string }> {
  return md
    .split('\n')
    .map((line) => line.match(/^- \[(\d+):(\d+)\] (.+)$/))
    .filter((match): match is RegExpMatchArray => match !== null)
    .map((match) => ({ t: Number(match[1]) * 60 + Number(match[2]), text: match[3] }));
}

/** Primera línea corta para ficha: corta en el último espacio antes del límite. */
export function truncateText(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const space = cut.lastIndexOf(' ');
  return `${cut.slice(0, space > 0 ? space : max).trimEnd()}…`;
}

interface ImportRow {
  entry: ImportsManifest['files'][number];
  mediaPath: string;
  paragraphs: Array<{ t: number; text: string }>;
  description?: string;
  noAudio?: boolean;
}

export interface ClipsService {
  readonly repoRoot: string;
  listProjects(): Promise<DashboardProject[]>;
  listImports(): Promise<DashboardImport[]>;
  getProject(projectId: string): Promise<DashboardProject | null>;
  getClip(projectId: string, clipId: string): Promise<ClipLookup | null>;
  readFeedback(projectId: string): Promise<FeedbackDoc>;
  saveFeedback(input: FeedbackInput): Promise<FeedbackDoc>;
  readReviews(projectId: string): Promise<ProjectReviews>;
  readReview(projectId: string, clipId: string): Promise<ProjectReviews['clips'][string] | null>;
  saveReview(projectId: string, review: ProjectReviews['clips'][string]): Promise<void>;
  /** Copy heredado de `clips/publish.json` (solo lectura para defaults). */
  readLegacyCopy(projectId: string, clipId: string): Promise<{ title?: string; description?: string; targets?: string[] } | null>;
  /** WebVTT desde el transcript del import asociado al source. */
  buildVttForSource(projectId: string): Promise<string | null>;
  /** WebVTT para un import (mediaPath `imports/...`). */
  buildVttForImport(importMediaPath: string): Promise<string | null>;
  /** Feed de publicaciones desde receipts canónicos (creator intents). */
  listPublications(): Promise<PublicationEntry[]>;
  resolveMedia(servicePath: string): Promise<ResolvedMedia | null>;
}

export function createClipsService(options: ClipsServiceOptions): ClipsService {
  const repoRoot = path.resolve(options.repoRoot);
  const destination = options.importsDestination ?? 'imports';

  const withinRepo = (candidate: string): string | null => {
    const resolved = contained(repoRoot, candidate);
    return resolved;
  };

  const readJson = async <T>(absolute: string): Promise<T | null> => {
    try {
      return JSON.parse(await readFile(absolute, 'utf8')) as T;
    } catch {
      return null;
    }
  };

  const importsManifest = async (): Promise<ImportsManifest | null> => {
    const raw = await readJson<unknown>(path.join(repoRoot, destination, 'manifest.json'));
    if (raw === null) return null;
    const parsed = ImportsManifestSchema.safeParse(raw);
    return parsed.success ? parsed.data : null;
  };

  const clipManifest = async (projectId: string): Promise<ClipManifest | null> => {
    const raw = await readJson<unknown>(path.join(repoRoot, 'projects', projectId, 'renders', 'clips', 'manifest.json'));
    if (raw === null) return null;
    const parsed = ClipManifestSchema.safeParse(raw);
    return parsed.success ? parsed.data : null;
  };

  const existsFile = async (absolute: string): Promise<boolean> => {
    try {
      return (await stat(absolute)).isFile();
    } catch {
      return false;
    }
  };

  const readReviewsDoc = async (projectId: string): Promise<ProjectReviews> => {
    const raw = await readJson<unknown>(path.join(repoRoot, 'projects', projectId, 'clips', 'reviews.json'));
    if (raw === null) return { schemaVersion: 1, clips: {} };
    const parsed = ProjectReviewsSchema.safeParse(raw);
    return parsed.success ? parsed.data : { schemaVersion: 1, clips: {} };
  };

  async function importRows(): Promise<ImportRow[]> {
    const manifest = await importsManifest();
    if (manifest === null) return [];
    const rows: ImportRow[] = [];
    for (const entry of manifest.files) {
      const mediaPath = `${entry.target}/${entry.root}/${entry.relPath}`;
      let paragraphs: Array<{ t: number; text: string }> = [];
      let description: string | undefined;
      if (entry.transcript !== undefined && entry.transcript.words > 0) {
        try {
          const md = await readFile(path.resolve(repoRoot, entry.transcript.mdPath), 'utf8');
          paragraphs = parseTranscriptParagraphs(md);
          if (paragraphs.length > 0) description = truncateText(paragraphs[0]!.text, 140);
        } catch {
          paragraphs = [];
        }
      }
      if (paragraphs.length === 0) continue;
      rows.push({ entry, mediaPath, paragraphs, description, noAudio: entry.noAudio });
    }
    return rows;
  }

  async function loadProject(projectId: string): Promise<DashboardProject | null> {
    if (!/^[a-z0-9][a-z0-9-]*$/.test(projectId)) return null;
    const manifest = await clipManifest(projectId);
    if (manifest === null) return null;

    let source: DashboardSource | null = null;
    if (manifest.source !== undefined) {
      const sourceAbsolute = withinRepo(manifest.source);
      if (sourceAbsolute !== null && await existsFile(sourceAbsolute)) {
        const bytes = (await stat(sourceAbsolute)).size;
        // Procedencia inferida: bytes exactos del source vs imports conocidos
        // (el source es una copia local, así que el basename no coincide);
        // fallback: basename. Se marca como inferido en la UI.
        const base = path.basename(manifest.source).toLowerCase();
        const manifestImports = await importsManifest();
        const originEntry = manifestImports?.files.find((candidate) => candidate.bytes === bytes)
          ?? manifestImports?.files.find((candidate) => candidate.relPath.toLowerCase().endsWith(base));
        const originImport = originEntry === undefined ? undefined : {
          target: originEntry.target,
          label: `${originEntry.target}/${originEntry.root}/${originEntry.relPath}`,
          mediaPath: `imports/${originEntry.target}/${originEntry.root}/${originEntry.relPath}`,
          durationSec: originEntry.durationSec,
        };
        source = DashboardSourceSchema.parse({
          projectId,
          title: 'VIDEO ORIGINAL (source)',
          mediaPath: `source/${projectId}/source.mp4`,
          durationSec: await probeDuration(sourceAbsolute),
          bytes,
          description: 'Grabación original completa: la materia prima de la que salen los clips de este proyecto',
          originImport,
        });
      }
    }

    let captions: Record<string, string> = {};
    const captionsRaw = await readJson<unknown>(path.join(repoRoot, 'projects', projectId, 'clips', 'captions.json'));
    if (captionsRaw !== null) {
      const parsed = CaptionsFileSchema.safeParse(captionsRaw);
      if (parsed.success) captions = parsed.data;
    }
    let words: Array<{ t: number; end: number; text: string }> = [];
    const wordsRaw = await readJson<unknown>(path.join(repoRoot, 'projects', projectId, 'clips', 'words.json'));
    if (wordsRaw !== null) {
      const parsed = SourceWordsSchema.safeParse(wordsRaw);
      if (parsed.success) words = parsed.data;
    }
    const excerpt = (start: number, end: number): string | undefined => {
      const text = words.filter((w) => w.end > start && w.t < end).map((w) => w.text).join('').trim();
      return text === '' ? undefined : `En este clip: ${truncateText(text, 150)}`;
    };

    const legacy = await readJson<unknown>(path.join(repoRoot, 'projects', projectId, 'clips', 'publish.json'));
    const legacyDoc = legacy === null ? null : LegacyPublishDocSchema.safeParse(legacy);

    const reviews = await readReviewsDoc(projectId);
    const feedbackDoc = await service.readFeedback(projectId).catch(() => null);
    const clips: DashboardClip[] = [];
    for (const entry of manifest.clips ?? []) {
      let bytes: number | undefined;
      const clipAbsolute = withinRepo(entry.file);
      if (clipAbsolute !== null && await existsFile(clipAbsolute)) bytes = (await stat(clipAbsolute)).size;
      else continue; // clip renderizado ausente: no se ofrece
      const legacyClip = legacyDoc?.success === true ? legacyDoc.data.clips[entry.id] : undefined;
      const review = reviews.clips[entry.id] ?? null;
      const firstLine = (captions[entry.id] ?? legacyClip?.title ?? '').split('\n')[0] ?? entry.id;
      clips.push(DashboardClipSchema.parse({
        id: `${projectId}/${entry.id}`,
        clipId: entry.id,
        projectId,
        title: review?.title ?? legacyClip?.title ?? truncateText(firstLine, 80),
        mediaPath: `clips/${projectId}/${entry.id}.mp4`,
        coverPath: `clips/${projectId}/${entry.id}.png`,
        durationSec: Math.round((entry.sourceEndSec - entry.sourceStartSec) * 10) / 10,
        bytes,
        sourceRange: `${Math.floor(entry.sourceStartSec / 60)}:${String(Math.floor(entry.sourceStartSec % 60)).padStart(2, '0')} → ${Math.floor(entry.sourceEndSec / 60)}:${String(Math.floor(entry.sourceEndSec % 60)).padStart(2, '0')} del source`,
        sourceStartSec: entry.sourceStartSec,
        sourceEndSec: entry.sourceEndSec,
        description: excerpt(entry.sourceStartSec, entry.sourceEndSec),
        caption: captions[entry.id] ?? legacyClip?.description,
        state: review?.state ?? 'draft',
        review,
        approved: feedbackDoc?.clips[entry.id]?.approved === true,
      }));
    }
    return DashboardProjectSchema.parse({ projectId, source, clips });
  }

  const service: ClipsService = {
    repoRoot,

    async listProjects(): Promise<DashboardProject[]> {
      const projectsDir = path.join(repoRoot, 'projects');
      let entries: string[] = [];
      try {
        entries = (await fsReaddir(projectsDir, { withFileTypes: true }))
          .filter((entry) => entry.isDirectory()).map((entry) => entry.name);
      } catch {
        return [];
      }
      const projects: DashboardProject[] = [];
      for (const projectId of entries) {
        const project = await loadProject(projectId);
        if (project !== null && project.clips.length > 0) projects.push(project);
      }
      return projects;
    },

    async listImports(): Promise<DashboardImport[]> {
      const rows = await importRows();
      return rows.map((row) => DashboardImportSchema.parse({
        id: `mac/${row.entry.root}/${row.entry.relPath}`,
        label: row.entry.relPath.split('/').pop() ?? row.entry.relPath,
        target: row.entry.target,
        mediaPath: `imports/${row.mediaPath}`,
        durationSec: row.entry.durationSec ?? 0,
        bytes: row.entry.bytes,
        width: row.entry.width,
        height: row.entry.height,
        language: row.entry.transcript?.language ?? null,
        paragraphs: row.paragraphs,
        description: row.description,
        noAudio: row.noAudio,
      }));
    },

    async getProject(projectId: string): Promise<DashboardProject | null> {
      return loadProject(projectId);
    },

    async getClip(projectId: string, clipId: string): Promise<ClipLookup | null> {
      const project = await loadProject(projectId);
      if (project === null) return null;
      const clip = project.clips.find((candidate) => candidate.clipId === clipId);
      if (clip === undefined) return null;
      return { project, clip };
    },

    async readFeedback(projectId: string): Promise<FeedbackDoc> {
      const raw = await readJson<unknown>(path.join(repoRoot, 'projects', projectId, 'clips', 'feedback.json'));
      if (raw === null) return { schemaVersion: 1, clips: {} };
      const parsed = FeedbackDocSchema.safeParse(raw);
      return parsed.success ? parsed.data : { schemaVersion: 1, clips: {} };
    },

    async saveFeedback(input: FeedbackInput): Promise<FeedbackDoc> {
      FeedbackInputSchema.parse(input);
      const lookup = await service.getClip(input.projectId, input.clipId);
      if (lookup === null) throw new Error(`clip desconocido: ${input.projectId}/${input.clipId}`);
      const doc = await service.readFeedback(input.projectId);
      const clip = doc.clips[input.clipId] ?? { items: [] };
      if (input.text !== '') clip.items.push({ at: new Date().toISOString(), text: input.text });
      if (input.approve && clip.approved !== true) {
        clip.approved = true;
        clip.approvedAt = new Date().toISOString();
      }
      doc.clips[input.clipId] = clip;
      const file = path.join(repoRoot, 'projects', input.projectId, 'clips', 'feedback.json');
      await writeFile(file, `${JSON.stringify(doc, null, 2)}\n`);
      return doc;
    },

    async readReviews(projectId: string): Promise<ProjectReviews> {
      return readReviewsDoc(projectId);
    },

    async readReview(projectId: string, clipId: string): Promise<ProjectReviews['clips'][string] | null> {
      const doc = await service.readReviews(projectId);
      return doc.clips[clipId] ?? null;
    },

    async saveReview(projectId: string, review: ProjectReviews['clips'][string]): Promise<void> {
      const parsed = ClipReviewSchema.parse(review);
      const doc = await readReviewsDoc(projectId);
      doc.clips[review.clipId] = parsed;
      const file = path.join(repoRoot, 'projects', projectId, 'clips', 'reviews.json');
      await writeFile(file, `${JSON.stringify(doc, null, 2)}\n`);
    },

    async readLegacyCopy(projectId: string, clipId: string): Promise<{ title?: string; description?: string; targets?: string[] } | null> {
      const raw = await readJson<unknown>(path.join(repoRoot, 'projects', projectId, 'clips', 'publish.json'));
      if (raw === null) return null;
      const parsed = LegacyPublishDocSchema.safeParse(raw);
      if (!parsed.success) return null;
      return parsed.data.clips[clipId] ?? null;
    },

    async buildVttForSource(projectId: string): Promise<string | null> {
      const project = await loadProject(projectId);
      if (project?.source?.originImport === undefined) return null;
      return service.buildVttForImport(project.source.originImport.mediaPath);
    },

    async buildVttForImport(importMediaPath: string): Promise<string | null> {
      const rows = await importRows();
      const row = rows.find((candidate) => candidate.mediaPath === importMediaPath.replace(/^imports\//, ''));
      if (row === undefined || row.paragraphs.length === 0) return null;
      const stamp = (seconds: number): string => {
        const h = Math.floor(seconds / 3600);
        const m = Math.floor((seconds % 3600) / 60);
        const sec = Math.floor(seconds % 60);
        return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}.000`;
      };
      const cues = row.paragraphs.map((paragraph, index) => {
        const next = row.paragraphs[index + 1];
        const end = next !== undefined ? Math.max(paragraph.t + 1, next.t) : paragraph.t + 4;
        return `${stamp(paragraph.t)} --> ${stamp(end)}\n${paragraph.text}`;
      });
      return `WEBVTT\n\n${cues.join('\n\n')}\n`;
    },

    async listPublications(): Promise<PublicationEntry[]> {
      const files: string[] = [];
      const projectsDir = path.join(repoRoot, 'projects');
      let projectIds: string[] = [];
      try {
        projectIds = (await fsReaddir(projectsDir, { withFileTypes: true })).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
      } catch {
        projectIds = [];
      }
      for (const projectId of projectIds) {
        const creatorDir = path.join(projectsDir, projectId, 'creator');
        let clipIds: string[] = [];
        try {
          clipIds = (await fsReaddir(creatorDir, { withFileTypes: true })).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
        } catch { continue; }
        for (const clipId of clipIds) {
          const intentsDir = path.join(creatorDir, clipId, 'publication', 'intents');
          let intentFiles: string[] = [];
          try {
            intentFiles = (await fsReaddir(intentsDir)).filter((name) => name.endsWith('.result.json'));
          } catch { continue; }
          for (const name of intentFiles) files.push(path.join(intentsDir, name));
        }
      }
      const entries: PublicationEntry[] = [];
      for (const file of files) {
        // projects/<projectId>/creator/<clipId>/publication/intents/<hash>.result.json
        const projectId = file.split('/').at(-5)!;
        const clipId = file.split('/').at(-4)!;
        try {
          const raw = JSON.parse(await readFile(file, 'utf8')) as {
            platform?: string; accountId?: string; state?: string; remoteId?: string; url?: string;
          };
          if (typeof raw.platform !== 'string' || typeof raw.state !== 'string') continue;
          const reviews = await readReviewsDoc(projectId);
          const stat0 = await stat(file);
          entries.push({
            projectId,
            clipId,
            title: reviews.clips[clipId]?.title ?? clipId,
            platform: raw.platform,
            accountId: raw.accountId ?? '',
            state: raw.state,
            ...(raw.remoteId !== undefined ? { remoteId: raw.remoteId } : {}),
            ...(raw.url !== undefined ? { url: raw.url } : {}),
            at: stat0.mtime.toISOString(),
          });
        } catch {
          continue; // receipt inválido: se omite del feed, jamás se inventa estado
        }
      }
      return entries.sort((a, b) => b.at.localeCompare(a.at));
    },

    async resolveMedia(servicePath: string): Promise<ResolvedMedia | null> {
      const segments = servicePath.split('/').filter((segment) => segment.length > 0);
      if (segments[0] === 'source' && segments.length === 3 && segments[2] === 'source.mp4') {
        const projectId = segments[1]!;
        if (!/^[a-z0-9][a-z0-9-]*$/.test(projectId)) return null;
        const absolute = withinRepo(path.join(repoRoot, 'projects', projectId, 'clips', 'source.mp4'));
        if (absolute === null || !(await existsFile(absolute))) return null;
        return { absolutePath: absolute, mediaType: 'video/mp4' };
      }
      if (segments[0] === 'clips' && segments.length === 3) {
        const projectId = segments[1]!;
        const file = segments[2]!;
        const mediaType = mediaTypeFor(file);
        if (mediaType === null) return null;
        // Allowlist estricta: solo el render y la portada declarados por clip-cut.
        const manifest = await clipManifest(projectId);
        if (manifest === null) return null;
        const expected = manifest.clips.find((entry) => `${entry.id}${path.extname(file)}` === file);
        if (expected === undefined) return null;
        const absolute = withinRepo(mediaType === 'video/mp4' ? expected.file : expected.cover);
        if (absolute === null || !(await existsFile(absolute))) return null;
        return { absolutePath: absolute, mediaType };
      }
      if (segments[0] === 'imports' && segments.length >= 3) {
        const mediaType = mediaTypeFor(servicePath);
        if (mediaType === null) return null;
        const rows = await importRows();
        const row = rows.find((candidate) => candidate.mediaPath === segments.slice(1).join('/'));
        if (row === undefined) return null;
        const absolute = withinRepo(row.entry.localPath);
        if (absolute === null || !(await existsFile(absolute))) return null;
        return { absolutePath: absolute, mediaType };
      }
      return null;
    },
  };
  return service;
}
