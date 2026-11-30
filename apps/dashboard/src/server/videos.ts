import { randomUUID } from "node:crypto";
import {
  copyFile,
  mkdir,
  readFile,
  readdir,
  stat,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { sha256File, sha256Json } from "@videomaker/core";
import { bunProcessRunner } from "@videomaker/providers";
import {
  ImportsManifestSchema,
  VideoWorkflowSchema,
  CutRevisionSchema,
  CleanEditionSchema,
  DerivedClipSchema,
  RenderJobSchema,
  CreatorPresetSchema,
  CreatorDraftSchema,
  CreatorIntentSchema,
  CreatorTargetResultSchema,
  type VideoWorkflow,
  type RemovalRange,
  type CutRevision,
  type CleanEdition,
  type DerivedClip,
  type RenderJob,
  type CreatorTargetResult,
} from "@videomaker/schemas";
import {
  probeOriginal,
  suggestPauseCuts,
  buildKeepTimeline,
  remapTranscriptWords,
  renderCleanEdition,
} from "@videomaker/cli/editing";
import { initProject, loadProject, writeJson } from "@videomaker/cli/creator";
import { runCreatorQa, planPublication } from "@videomaker/cli/creator";
import {
  defaultCreatorDeps,
  publishCreator,
  statusCreator,
} from "@videomaker/cli/creator";
import type { CreatorDeps } from "@videomaker/cli/creator";
import {
  createVideoRepository,
  workflowPath,
  assertVideoId,
} from "../../../../packages/dashboard/src/video-workflow";
import type {
  VideoLibraryItem,
  VideoWorkspaceData,
  VideoPublication,
  HistoryEntry,
} from "../features/videos/contracts";
import {
  readPublishingProfile,
  readSelectedPreset,
  listSocialDrafts,
  saveSocialDraft,
  socialDraftDigest,
  appendFeedback,
  readFeedback,
  selectPublishingProfile,
  resolveReviewOrigin,
  makeArtifactLinks,
} from "./agent-review";
import type {
  SocialCopy,
  CreatorPlatform,
  ReviewFeedback,
} from "@videomaker/schemas";

const ROOT =
  process.env.VM_REPO_ROOT ??
  fileURLToPath(new URL("../../../../", import.meta.url));
const repository = createVideoRepository(ROOT);
const feedbackOperations = new Map<string, Promise<unknown>>();
const processRunner = bunProcessRunner;
const operations = new Map<string, Promise<unknown>>();
const registration = new Map<string, Promise<string>>();
const Transcript = z.object({
  schemaVersion: z.literal(1),
  language: z.string().nullable().optional(),
  words: z.array(
    z.object({
      word: z.string(),
      start: z.number().finite(),
      end: z.number().finite(),
    }),
  ),
});
const Publication = z.object({
  publicationId: z.string(),
  kind: z.enum(["edition", "clip"]),
  artifactId: z.string(),
  creatorProjectPath: z.string(),
  digest: z.string().nullable(),
  title: z.string(),
  description: z.string(),
  accountIds: z.array(z.string()),
  state: z.enum([
    "not-published",
    "prepared",
    "published",
    "pending",
    "uncertain",
    "failed",
  ]),
  results: z.array(CreatorTargetResultSchema),
  reviewReady: z.boolean().optional(),
});
const Binding = z.object({
  sourceSha256: z.string(),
  editionId: z.string(),
  editionSha256: z.string(),
  outputSha256: z.string(),
  presetSha256: z.string().optional(),
  profileId: z.string().optional(),
  socialDraftSha256: z.string().optional(),
});
const now = () => new Date().toISOString();
const base = (id: string) => `projects/${assertVideoId(id)}/editing`;
const absolute = (relative: string) => workflowPath(ROOT, relative);
async function serial<T>(key: string, operation: () => Promise<T>): Promise<T> {
  const previous = operations.get(key) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(operation);
  operations.set(key, next);
  try {
    return await next;
  } finally {
    if (operations.get(key) === next) operations.delete(key);
  }
}
async function workflow(id: string): Promise<VideoWorkflow> {
  const value = await repository.readWorkflow(id);
  if (value === null)
    throw new Error("Video not found. Open it from My videos.");
  return value;
}
async function imports() {
  return ImportsManifestSchema.parse(
    JSON.parse(await readFile(await absolute("imports/manifest.json"), "utf8")),
  ).files;
}
function sourceKey(row: { target: string; root: string; relPath: string }) {
  return `${row.target}/${row.root}/${row.relPath}`;
}
async function verifySource(value: VideoWorkflow) {
  const file = await absolute(value.source.localPath);
  if ((await sha256File(file)) !== value.source.sha256)
    throw new Error(
      "The original changed. Editing is blocked until the source identity is reviewed.",
    );
  return file;
}
async function createThumbnail(file: string, out: string) {
  await mkdir(path.dirname(out), { recursive: true });
  const result = await processRunner.run("ffmpeg", [
    "-nostdin",
    "-hide_banner",
    "-loglevel",
    "error",
    "-ss",
    "1",
    "-i",
    file,
    "-frames:v",
    "1",
    "-vf",
    "scale=640:-2",
    "-y",
    out,
  ]);
  if (result.code !== 0)
    throw new Error(
      "Could not generate a source thumbnail. The original was preserved.",
    );
}
async function hasFile(relative: string) {
  try {
    return (await stat(await absolute(relative))).isFile();
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT")
      return false;
    throw error;
  }
}

export async function listVideos(): Promise<VideoLibraryItem[]> {
  const rows = await imports();
  const workflows = await repository.listWorkflows();
  const history = await listHistory();
  const result: VideoLibraryItem[] = [];
  for (const row of rows) {
    const found = workflows.find((w) => sourceKey(w.source) === sourceKey(row));
    const jobs = found ? await repository.listJobs(found.projectId) : [];
    const edition = found?.currentRevisionId
      ? await repository.readEdition(found.projectId, found.currentRevisionId)
      : null;
    const allClips = found ? await repository.listClips(found.projectId) : [];
    result.push({
      sourceKey: sourceKey(row),
      projectId: found?.projectId ?? null,
      title: found?.title ?? path.basename(row.relPath, ".mp4"),
      originalDurationSec: row.durationSec ?? 0,
      thumbnailUrl:
        found && (await hasFile(`${base(found.projectId)}/thumbnail.png`))
          ? `/media/workflow/${found.projectId}/thumbnail`
          : null,
      editState: jobs.some((j) => j.state === "running" || j.state === "queued")
        ? "rendering"
        : found?.approvedEditionId &&
            found.approvedEditionId === found.currentRevisionId
          ? "approved"
          : edition
            ? "ready"
            : found?.currentRevisionId
              ? "draft"
              : "original",
      clipCount: allClips.filter(
        (c) => c.editionId === found?.approvedEditionId,
      ).length,
      publishedCount: history.filter(
        (h) =>
          h.state === "published" &&
          (h.projectId === found?.projectId ||
            found?.publicationProjectPaths.some((p) =>
              p.endsWith(`/${h.projectId}`),
            )),
      ).length,
    });
  }
  return result;
}
export async function openVideo(key: string): Promise<string> {
  const active = registration.get(key);
  if (active) return active;
  const promise = (async () => {
    const row = (await imports()).find((e) => sourceKey(e) === key);
    if (!row) throw new Error("Imported video not found.");
    const existing = (await repository.listWorkflows()).find(
      (w) => sourceKey(w.source) === key,
    );
    if (existing) return existing.projectId;
    const file = await absolute(row.localPath);
    const sha256 = await sha256File(file);
    const probe = await probeOriginal(file, processRunner);
    const titleBase = path.basename(row.relPath, path.extname(row.relPath));
    let id =
      titleBase
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "") || `video-${sha256.slice(0, 12)}`;
    if (await repository.readWorkflow(id)) id = `${id}-${sha256.slice(0, 8)}`;
    let legacyClipProjectId: string | undefined;
    const publicationProjectPaths: string[] = [];
    // Existing artifacts are attached only after exact hash identity, never by file size alone.
    if (
      titleBase === "vide-vlog-1" &&
      (await hasFile("projects/vlog-clips-tt/clips/source.mp4")) &&
      (await sha256File(
        await absolute("projects/vlog-clips-tt/clips/source.mp4"),
      )) === sha256
    ) {
      legacyClipProjectId = "vlog-clips-tt";
      if (
        (await hasFile("projects/vlog-agentes/originals/vide-vlog-1.mp4")) &&
        (await sha256File(
          await absolute("projects/vlog-agentes/originals/vide-vlog-1.mp4"),
        )) === sha256
      )
        publicationProjectPaths.push("projects/vlog-agentes");
    }
    const data = VideoWorkflowSchema.parse({
      schemaVersion: 1,
      projectId: id,
      title:
        titleBase === "vide-vlog-1"
          ? "Code agents — full video"
          : titleBase === "demo-climer"
            ? "Climier demo"
            : titleBase,
      source: {
        importId: sha256Json({
          target: row.target,
          root: row.root,
          relPath: row.relPath,
          sha256,
        }),
        target: row.target,
        root: row.root,
        relPath: row.relPath,
        localPath: row.localPath,
        sha256,
        probe,
        ...(row.transcript ? { transcriptPath: row.transcript.jsonPath } : {}),
      },
      currentRevisionId: null,
      approvedEditionId: null,
      ...(legacyClipProjectId ? { legacyClipProjectId } : {}),
      publicationProjectPaths,
    });
    await repository.saveWorkflow(data);
    await createThumbnail(file, await absolute(`${base(id)}/thumbnail.png`));
    return id;
  })();
  registration.set(key, promise);
  try {
    return await promise;
  } finally {
    registration.delete(key);
  }
}

export async function getVideo(id: string): Promise<VideoWorkspaceData> {
  const value = await workflow(id);
  const publishingProfile = await readPublishingProfile(id);
  const socialDrafts = await listSocialDrafts(id);
  const revision = value.currentRevisionId
    ? await repository.readRevision(id, value.currentRevisionId)
    : null;
  const edition = value.currentRevisionId
    ? await repository.readEdition(id, value.currentRevisionId)
    : null;
  const publications = await repository.documents(
    `${base(id)}/publications`,
    Publication,
  );
  const jobs = await repository.listJobs(id);
  for (const job of jobs.filter(
    (j) => j.state === "running" || j.state === "queued",
  )) {
    if (job.ownerPid) {
      try {
        process.kill(job.ownerPid, 0);
      } catch {
        job.state = "interrupted";
        job.error =
          "The render process stopped. The previous approved video is intact.";
        job.updatedAt = now();
        await repository.saveJob(job);
      }
    }
  }
  const allClips = await repository.listClips(id);
  for (const publication of publications) {
    publication.reviewReady = false;
    if (
      publication.state !== "prepared" ||
      !publication.digest ||
      !edition ||
      value.approvedEditionId !== edition.editionId
    )
      continue;
    const binding = await repository.read(
      `${publication.creatorProjectPath}/publication/lineage.json`,
      Binding,
    );
    const copy = socialDrafts.find(
      (d) =>
        d.kind === publication.kind && d.artifactId === publication.artifactId,
    );
    const outputHash =
      publication.kind === "edition" &&
      publication.artifactId === edition.editionId
        ? edition.sha256
        : allClips.find(
            (c) =>
              c.clipId === publication.artifactId &&
              c.editionId === edition.editionId,
          )?.sha256;
    publication.reviewReady =
      !!binding &&
      binding.presetSha256 === publishingProfile?.presetSha256 &&
      binding.profileId === publishingProfile?.profile.id &&
      binding.editionSha256 === edition.sha256 &&
      binding.outputSha256 === outputHash &&
      binding.socialDraftSha256 ===
        (copy ? socialDraftDigest(copy) : undefined);
  }
  const clips = allClips
    .filter((c) => c.editionId === value.approvedEditionId)
    .map((c) => ({
      ...c,
      mediaUrl: `/media/workflow/${id}/clip/${c.clipId}`,
      coverUrl: `/media/workflow/${id}/cover/${c.clipId}`,
      publication:
        publications.find(
          (p) => p.kind === "clip" && p.artifactId === c.clipId,
        ) ?? null,
    }));
  const legacyClips: VideoWorkspaceData["legacyClips"] = [];
  if (value.legacyClipProjectId) {
    const legacySchema = z.object({
      clips: z.array(z.object({ id: z.string(), file: z.string() })),
    });
    const raw = await repository.read(
      `projects/${value.legacyClipProjectId}/renders/clips/manifest.json`,
      legacySchema,
    );
    for (const clip of raw?.clips ?? [])
      legacyClips.push({
        clipId: clip.id,
        title: clip.id,
        mediaUrl: `/media/clips/${value.legacyClipProjectId}/${clip.id}.mp4`,
      });
  }
  return {
    workflow: value,
    originalUrl: `/media/workflow/${id}/original`,
    originalThumbnailUrl: (await hasFile(`${base(id)}/thumbnail.png`))
      ? `/media/workflow/${id}/thumbnail`
      : null,
    revision,
    edition,
    editionUrl: edition
      ? `/media/workflow/${id}/edition/${edition.editionId}`
      : null,
    clips,
    jobs,
    publications,
    legacyClips,
    history: (await listHistory()).filter(
      (h) =>
        h.projectId === id ||
        value.publicationProjectPaths.some((p) =>
          p.endsWith(`/${h.projectId}`),
        ),
    ),
    destinations: publishingProfile?.targets ?? [],
    publishingProfile,
    socialDrafts,
    feedback: await readFeedback(id),
  };
}
async function writeRevision(
  value: VideoWorkflow,
  ranges: RemovalRange[],
): Promise<CutRevision> {
  const timeline = buildKeepTimeline(value.source.probe.durationFrames, ranges);
  const digest = sha256Json({
    source: value.source.sha256,
    fps: value.source.probe.rationalFps,
    ranges,
    timeline,
  });
  const revisionId = `edit-${digest.slice(0, 16)}`;
  const revision = CutRevisionSchema.parse({
    schemaVersion: 1,
    revisionId,
    sourceSha256: value.source.sha256,
    ranges,
    timeline,
    digest,
    createdAt: now(),
  });
  await repository.saveRevision(value.projectId, revision);
  await repository.saveWorkflow({
    ...value,
    currentRevisionId: revisionId,
    approvedEditionId:
      value.approvedEditionId === revisionId ? revisionId : null,
  });
  return revision;
}
export async function findPauses(id: string) {
  return serial(id, async () => {
    const value = await workflow(id);
    const source = await verifySource(value);
    const prior = value.currentRevisionId
      ? await repository.readRevision(id, value.currentRevisionId)
      : null;
    const suggestions = await suggestPauseCuts(
      source,
      value.source.probe,
      processRunner,
    );
    const ranges = new Map(
      (prior?.ranges ?? []).map((range) => [range.id, range]),
    );
    for (const suggestion of suggestions)
      if (!ranges.has(suggestion.id)) ranges.set(suggestion.id, suggestion);
    return writeRevision(value, [...ranges.values()]);
  });
}
export async function saveCuts(id: string, ranges: RemovalRange[]) {
  return serial(id, async () => {
    const value = await workflow(id);
    return writeRevision(value, ranges);
  });
}

async function beginJob(
  id: string,
  revisionId: string,
  kind: RenderJob["kind"],
  run: (job: RenderJob) => Promise<void>,
  artifactId?: string,
): Promise<RenderJob> {
  const queued = RenderJobSchema.parse({
    schemaVersion: 1,
    jobId: `job-${randomUUID()}`,
    kind,
    state: "queued",
    projectId: id,
    revisionId,
    ...(artifactId ? { artifactId } : {}),
    createdAt: now(),
    updatedAt: now(),
    progress: 0,
    ownerPid: process.pid,
  });
  await repository.saveJob(queued);
  void serial(id, async () => {
    const job = {
      ...queued,
      state: "running" as const,
      progress: 0,
      updatedAt: now(),
    };
    await repository.saveJob(job);
    try {
      await run(job);
      await repository.saveJob({
        ...job,
        state: "succeeded",
        progress: 1,
        updatedAt: now(),
      });
    } catch (error) {
      await repository.saveJob({
        ...job,
        state: "failed",
        progress: 0,
        updatedAt: now(),
        error:
          error instanceof Error
            ? error.message
            : "Render failed. The source is intact.",
      });
    }
  });
  return queued;
}
/** Completion barrier for local render orchestration and integration tests. */
export async function waitForVideoJobs(projectId: string): Promise<void> {
  await operations.get(projectId);
}
export async function exportClean(
  id: string,
  revisionId: string,
): Promise<RenderJob> {
  const value = await workflow(id);
  assertVideoId(revisionId);
  const revision = await repository.readRevision(id, revisionId);
  if (!revision || value.currentRevisionId !== revisionId)
    throw new Error(
      "The cuts changed. Save and review the current cuts before exporting.",
    );
  const existingJob = (await repository.listJobs(id)).find(
    (j) =>
      j.revisionId === revisionId &&
      j.kind === "long-edit" &&
      (j.state === "queued" || j.state === "running"),
  );
  if (existingJob) return existingJob;
  return beginJob(
    id,
    revisionId,
    "long-edit",
    async () => {
      if ((await workflow(id)).currentRevisionId !== revisionId)
        throw new Error("The reviewed cuts changed before export started.");
      const source = await verifySource(value);
      const existing = await repository.readEdition(id, revisionId);
      if (existing) {
        if (
          (await sha256File(await absolute(existing.file))) !== existing.sha256
        )
          throw new Error(
            "The saved clean file changed. It was not overwritten.",
          );
        return;
      }
      const file = `${base(id)}/editions/${revisionId}/clean.mp4`;
      const output = await absolute(file);
      const transcriptPath = `${base(id)}/editions/${revisionId}/transcript.json`;
      const originalTranscript = value.source.transcriptPath
        ? Transcript.parse(
            JSON.parse(
              await readFile(
                await absolute(value.source.transcriptPath),
                "utf8",
              ),
            ),
          )
        : null;
      // Zero-duration ASR tokens are not invented as spoken content. Preserve the original document.
      const remapped = originalTranscript
        ? remapTranscriptWords(
            originalTranscript.words.filter(
              (w) => w.start >= 0 && w.end > w.start,
            ),
            revision.timeline,
            value.source.probe.fps,
          )
        : null;
      const result = await renderCleanEdition(
        {
          sourcePath: source,
          outputPath: output,
          probe: value.source.probe,
          timeline: revision.timeline,
        },
        processRunner,
      );
      if (remapped)
        await writeFile(
          await absolute(transcriptPath),
          JSON.stringify(
            {
              schemaVersion: 1,
              language: originalTranscript?.language ?? null,
              ...remapped,
            },
            null,
            2,
          ),
        );
      await writeFile(
        await absolute(`${base(id)}/editions/${revisionId}/qa.json`),
        JSON.stringify(result.qa, null, 2),
      );
      await repository.saveEdition(
        id,
        CleanEditionSchema.parse({
          schemaVersion: 1,
          editionId: revisionId,
          revisionId,
          parentSourceSha256: value.source.sha256,
          edlDigest: revision.digest,
          file,
          sha256: result.sha256,
          probe: result.probe,
          ...(remapped ? { transcriptPath } : {}),
        }),
      );
    },
    revisionId,
  );
}
export async function approveEdit(
  id: string,
  editionId: string,
): Promise<CleanEdition> {
  return serial(id, async () => {
    const value = await workflow(id);
    const edition = await repository.readEdition(id, assertVideoId(editionId));
    if (!edition || value.currentRevisionId !== editionId)
      throw new Error("Export and review the current full-length edit first.");
    if ((await sha256File(await absolute(edition.file))) !== edition.sha256)
      throw new Error("The exported edit changed. Approval was refused.");
    const approved = { ...edition, approvedAt: now() };
    await repository.saveEdition(id, approved);
    await repository.saveWorkflow({ ...value, approvedEditionId: editionId });
    return approved;
  });
}
export async function createClip(input: {
  projectId: string;
  editionId: string;
  title: string;
  startSec: number;
  endSec: number;
}): Promise<RenderJob> {
  const value = await workflow(input.projectId);
  const edition = await repository.readEdition(
    input.projectId,
    assertVideoId(input.editionId),
  );
  if (
    !edition?.approvedAt ||
    value.approvedEditionId !== edition.editionId ||
    value.currentRevisionId !== edition.editionId
  )
    throw new Error(
      "Approve the clean full-length edit before creating clips. No raw-source fallback is allowed.",
    );
  const fps = edition.probe.fps;
  const startFrame = Math.ceil(input.startSec * fps);
  const endFrame = Math.floor(input.endSec * fps);
  if (
    startFrame < 0 ||
    endFrame <= startFrame ||
    endFrame > edition.probe.durationFrames
  )
    throw new Error("Choose a valid range within the approved edited video.");
  const clipId = `clip-${sha256Json({ edition: edition.sha256, startFrame, endFrame, title: input.title }).slice(0, 16)}`;
  return beginJob(
    input.projectId,
    edition.editionId,
    "clip",
    async () => {
      const current = await workflow(input.projectId);
      if (
        current.approvedEditionId !== edition.editionId ||
        current.currentRevisionId !== edition.editionId
      )
        throw new Error(
          "The approved edition changed while this clip waited to render.",
        );
      const source = await absolute(edition.file);
      if ((await sha256File(source)) !== edition.sha256)
        throw new Error("Approved edit bytes changed. Clip creation blocked.");
      const existing = (await repository.listClips(input.projectId)).find(
        (c) => c.clipId === clipId,
      );
      if (existing) return;
      const file = `${base(input.projectId)}/editions/${edition.editionId}/renders/clips/${clipId}/clip.mp4`;
      const cover = `${base(input.projectId)}/editions/${edition.editionId}/renders/clips/${clipId}/cover.png`;
      const timeline = [
        {
          sourceStartFrame: startFrame,
          sourceEndFrameExclusive: endFrame,
          editStartFrame: 0,
          editEndFrameExclusive: endFrame - startFrame,
        },
      ];
      const result = await renderCleanEdition(
        {
          sourcePath: source,
          outputPath: await absolute(file),
          probe: edition.probe,
          timeline,
        },
        processRunner,
      );
      await createThumbnail(await absolute(file), await absolute(cover));
      await repository.saveClip(
        input.projectId,
        DerivedClipSchema.parse({
          schemaVersion: 1,
          clipId,
          editionId: edition.editionId,
          parentEditionSha256: edition.sha256,
          title: input.title,
          startFrame,
          endFrame,
          file,
          cover,
          sha256: result.sha256,
          createdAt: now(),
          framing: "original",
          subtitles: false,
        }),
      );
    },
    clipId,
  );
}

export async function resolveWorkflowMedia(
  parts: string[],
): Promise<{ absolutePath: string; mediaType: string } | null> {
  if (parts.length < 2) return null;
  const [id, rawKind, rawArtifact] = parts;
  const kind = rawKind === "original.mp4" ? "original" : rawKind;
  const artifact = rawArtifact?.replace(/\.mp4$/, "");
  const value = await workflow(assertVideoId(id!));
  let relative: string | undefined;
  if (kind === "original" && parts.length === 2)
    relative = value.source.localPath;
  if (kind === "thumbnail" && parts.length === 2)
    relative = `${base(id!)}/thumbnail.png`;
  if (kind === "edition" && artifact && parts.length === 3)
    relative = (await repository.readEdition(id!, assertVideoId(artifact)))
      ?.file;
  if ((kind === "clip" || kind === "cover") && artifact && parts.length === 3) {
    const clip = (await repository.listClips(id!)).find(
      (c) => c.clipId === artifact,
    );
    relative = kind === "clip" ? clip?.file : clip?.cover;
  }
  if (!relative || !(await hasFile(relative))) return null;
  return {
    absolutePath: await absolute(relative),
    mediaType: relative.endsWith(".png") ? "image/png" : "video/mp4",
  };
}

export async function listHistory(): Promise<HistoryEntry[]> {
  const creators: Array<{
    relative: string;
    parentId: string;
    artifactId: string;
  }> = [];
  let dirs: string[] = [];
  try {
    dirs = (await readdir(path.join(ROOT, "projects"), { withFileTypes: true }))
      .filter((d) => d.isDirectory())
      .map((d) => d.name);
  } catch {
    return [];
  }
  for (const id of dirs) {
    if (await hasFile(`projects/${id}/creator-project.json`))
      creators.push({
        relative: `projects/${id}`,
        parentId: id,
        artifactId: id,
      });
    let nested: string[] = [];
    try {
      nested = (
        await readdir(path.join(ROOT, "projects", id, "creator"), {
          withFileTypes: true,
        })
      )
        .filter((d) => d.isDirectory())
        .map((d) => d.name);
    } catch {
      continue;
    }
    for (const child of nested)
      if (await hasFile(`projects/${id}/creator/${child}/creator-project.json`))
        creators.push({
          relative: `projects/${id}/creator/${child}`,
          parentId: id,
          artifactId: child,
        });
  }
  const entries: HistoryEntry[] = [];
  for (const item of creators) {
    const dir = await absolute(item.relative);
    let files: string[] = [];
    try {
      files = await readdir(path.join(dir, "publication", "intents"));
    } catch {
      continue;
    }
    const identity = await loadProject(dir);
    for (const file of files.filter((f) => /^[a-f0-9]{64}\.json$/.test(f))) {
      const intent = CreatorIntentSchema.parse(
        JSON.parse(
          await readFile(
            path.join(dir, "publication", "intents", file),
            "utf8",
          ),
        ),
      );
      if (
        intent.projectId !== identity.manifest.id ||
        !identity.preset.publishing.targets.some(
          (t) =>
            t.accountId === intent.accountId && t.platform === intent.platform,
        )
      )
        throw new Error(
          "Publication identity mismatch; status must be reviewed.",
        );
      let result: CreatorTargetResult | null = null;
      try {
        result = CreatorTargetResultSchema.parse(
          JSON.parse(
            await readFile(
              path.join(
                dir,
                "publication",
                "intents",
                file.replace(".json", ".result.json"),
              ),
              "utf8",
            ),
          ),
        );
      } catch {
        /* A missing receipt is uncertainty, never a reason to resubmit. */
      }
      // A manual GET status check is projected locally without changing the immutable submit receipt.
      // Only an exact creator path + approval digest + target/key match may update the displayed evidence.
      const projection = await repository.read(
        `${base(item.parentId)}/publications/${item.artifactId}.json`,
        Publication,
      );
      const checked =
        projection?.creatorProjectPath === item.relative &&
        projection.digest === intent.digest
          ? projection.results.find(
              (r) =>
                r.idempotencyKey === intent.idempotencyKey &&
                r.accountId === intent.accountId &&
                r.platform === intent.platform,
            )
          : undefined;
      if (checked) result = checked;
      const valid =
        result?.idempotencyKey === intent.idempotencyKey &&
        result.accountId === intent.accountId &&
        result.platform === intent.platform;
      entries.push({
        projectId: item.parentId,
        artifactId: item.artifactId,
        title: identity.draft.title || identity.manifest.title,
        platform: intent.platform,
        accountId: intent.accountId,
        state: valid ? result!.state : "uncertain",
        submittedAt: intent.evidence?.submittedAt ?? null,
        ...(valid && result!.state === "published" && result!.url
          ? { url: result!.url }
          : {}),
        ...(valid && result!.remoteId ? { remoteId: result!.remoteId } : {}),
      });
    }
  }
  return entries.sort((a, b) =>
    (b.submittedAt ?? "").localeCompare(a.submittedAt ?? ""),
  );
}

async function getArtifact(
  id: string,
  kind: "edition" | "clip",
  artifactId: string,
) {
  const value = await workflow(id);
  const edition = value.approvedEditionId
    ? await repository.readEdition(id, value.approvedEditionId)
    : null;
  if (!edition?.approvedAt || edition.editionId !== value.currentRevisionId)
    throw new Error(
      "Approve the current clean full-length edit before preparing an upload.",
    );
  if (kind === "edition" && artifactId !== edition.editionId)
    throw new Error("Select the current approved full-length edition.");
  const clip =
    kind === "clip"
      ? (await repository.listClips(id)).find(
          (c) =>
            c.clipId === artifactId &&
            c.editionId === edition.editionId &&
            c.parentEditionSha256 === edition.sha256,
        )
      : null;
  if (kind === "clip" && !clip)
    throw new Error("This clip was not made from the current approved edit.");
  const file = clip?.file ?? edition.file;
  const hash = clip?.sha256 ?? edition.sha256;
  if (
    (await sha256File(await absolute(file))) !== hash ||
    (await sha256File(await absolute(edition.file))) !== edition.sha256
  )
    throw new Error("Approved media changed. Upload blocked.");
  return {
    value,
    edition,
    clip,
    file,
    hash,
    cover: clip?.cover ?? `${base(id)}/thumbnail.png`,
  };
}
export async function prepareUpload(
  input: {
    projectId: string;
    kind: "edition" | "clip";
    artifactId: string;
    title: string;
    description: string;
    accountIds: string[];
    platformContent?: Partial<Record<CreatorPlatform, SocialCopy>>;
  },
  deps: CreatorDeps = defaultCreatorDeps(),
): Promise<VideoPublication> {
  return serial(input.projectId, async () => {
    const artifact = await getArtifact(
      input.projectId,
      input.kind,
      assertVideoId(input.artifactId),
    );
    const { profile, preset: template } = await readSelectedPreset(
      input.projectId,
    );
    const savedCopy = input.platformContent
      ? await saveSocialDraft(input.projectId, {
          kind: input.kind,
          artifactId: input.artifactId,
          platformContent: input.platformContent,
          accountIds: input.accountIds,
        })
      : (await listSocialDrafts(input.projectId)).find(
          (d) => d.kind === input.kind && d.artifactId === input.artifactId,
        );
    if (savedCopy && savedCopy.presetSha256 !== profile.presetSha256)
      throw new Error(
        "The publishing profile changed. Ask the agent to review copy and destinations again.",
      );
    if (
      savedCopy &&
      input.accountIds.some((id) => !savedCopy.accountIds.includes(id))
    )
      throw new Error(
        "The requested accounts differ from the reviewed social draft.",
      );
    const platformContent = savedCopy?.platformContent;
    const targets = template.publishing.targets.filter((t) =>
      input.accountIds.includes(t.accountId),
    );
    if (!targets.length || targets.length !== new Set(input.accountIds).size)
      throw new Error("Choose exact accounts allowed by this media preset.");
    const pubId = `pub-${input.kind}-${input.artifactId}-${artifact.hash.slice(0, 8)}-${sha256Json({ accounts: input.accountIds.slice().sort(), preset: profile.presetSha256 }).slice(0, 8)}`;
    const relative = `projects/${input.projectId}/creator/${pubId}`;
    const dir = await absolute(relative);
    if (!(await hasFile(`${relative}/creator-project.json`))) {
      const preset = CreatorPresetSchema.parse({
        ...template,
        id: `${template.id}-native`,
        name: `${template.name} — original framing`,
        editing: {
          ...template.editing,
          width: artifact.edition.probe.width,
          height: artifact.edition.probe.height,
          fps: artifact.edition.probe.fps,
        },
        publishing: { ...template.publishing, targets },
      });
      const presetFile = `${base(input.projectId)}/preset-${pubId}.json`;
      await mkdir(path.dirname(await absolute(presetFile)), {
        recursive: true,
      });
      await writeFile(
        await absolute(presetFile),
        JSON.stringify(preset, null, 2),
      );
      await initProject(
        dir,
        pubId,
        input.title,
        false,
        await absolute(presetFile),
      );
    }
    let intents: string[] = [];
    try {
      intents = (
        await readdir(path.join(dir, "publication", "intents"))
      ).filter((f) => f.endsWith(".json"));
    } catch {
      /* No submission exists. */
    }
    if (intents.length)
      throw new Error(
        "A publication attempt exists for this exact media and account set. Use Check status; it will not be resubmitted.",
      );
    await copyFile(
      await absolute(artifact.file),
      path.join(dir, "renders", "final.mp4"),
    );
    // Publication cover matches the selected video; the clean master itself is never conformed silently.
    const coverResult = await processRunner.run("ffmpeg", [
      "-nostdin",
      "-hide_banner",
      "-loglevel",
      "error",
      "-ss",
      "0",
      "-i",
      await absolute(artifact.file),
      "-frames:v",
      "1",
      "-y",
      path.join(dir, "qa", "cover.png"),
    ]);
    if (coverResult.code !== 0)
      throw new Error(
        "Could not generate the publishing cover. The clean master is unchanged.",
      );
    const { draft } = await loadProject(dir);
    await writeJson(dir, "publication/draft.json", {
      ...draft,
      video: "renders/final.mp4",
      cover: "qa/cover.png",
      title: input.title,
      content: input.description,
      platformContent: Object.fromEntries(
        targets.map((t) => [
          t.platform,
          platformContent?.[t.platform]?.description ?? input.description,
        ]),
      ),
      platformTitles: Object.fromEntries(
        targets.map((t) => [
          t.platform,
          platformContent?.[t.platform]?.title ?? input.title,
        ]),
      ),
      tags: [...input.description.matchAll(/#([\p{L}0-9_]+)/gu)]
        .map((m) => m[1]!)
        .slice(0, 5),
      syntheticMedia: false,
      approval: { approved: false, digest: null },
    });
    const binding = {
      sourceSha256: artifact.value.source.sha256,
      editionId: artifact.edition.editionId,
      editionSha256: artifact.edition.sha256,
      outputSha256: artifact.hash,
      presetSha256: profile.presetSha256,
      profileId: profile.profile.id,
      socialDraftSha256: savedCopy ? socialDraftDigest(savedCopy) : undefined,
    };
    await repository.save(
      `${relative}/publication/lineage.json`,
      binding,
      Binding,
    );
    try {
      await runCreatorQa(dir, deps.media);
    } catch (error) {
      // Local QA errors describe media constraints; redact filesystem roots, never expose provider transport.
      const cause =
        error instanceof Error
          ? error.message.replaceAll(ROOT, "[workspace]")
          : "Unknown local media failure";
      throw new Error(
        `Upload QA blocked: ${cause}. The clean master is unchanged; review the upload format/audio requirements.`,
      );
    }
    const plan = await planPublication(dir, 0);
    const blockers = plan.blockers.filter(
      (b) => !b.includes("approval.approved=true"),
    );
    if (!plan.digest || blockers.length)
      throw new Error(`Upload preparation blocked: ${blockers.join("; ")}`);
    const publication = Publication.parse({
      publicationId: pubId,
      kind: input.kind,
      artifactId: input.artifactId,
      creatorProjectPath: relative,
      digest: plan.digest,
      title: input.title,
      description: input.description,
      accountIds: targets.map((t) => t.accountId),
      state: "prepared",
      results: [],
    });
    await repository.save(
      `${base(input.projectId)}/publications/${pubId}.json`,
      publication,
      Publication,
    );
    return publication;
  });
}
export async function confirmUpload(
  input: { projectId: string; publicationId: string; digest: string },
  deps: CreatorDeps = defaultCreatorDeps(),
): Promise<VideoPublication> {
  return serial(input.projectId, async () => {
    const record = await repository.read(
      `${base(input.projectId)}/publications/${assertVideoId(input.publicationId)}.json`,
      Publication,
    );
    if (!record) throw new Error("Prepare this upload before publishing.");
    const artifact = await getArtifact(
      input.projectId,
      record.kind,
      record.artifactId,
    );
    const dir = await absolute(record.creatorProjectPath);
    const binding = await repository.read(
      `${record.creatorProjectPath}/publication/lineage.json`,
      Binding,
    );
    if (
      !binding ||
      binding.outputSha256 !== artifact.hash ||
      binding.editionSha256 !== artifact.edition.sha256
    )
      throw new Error(
        "The selected edit changed. Prepare the new edit; no older media will be uploaded.",
      );
    let existing: string[] = [];
    try {
      existing = await readdir(path.join(dir, "publication", "intents"));
    } catch {}
    if (existing.some((f) => /^[a-f0-9]{64}\.json$/.test(f)))
      return refreshRecord(input.projectId, record, deps);
    const { profile } = await readSelectedPreset(input.projectId);
    if (
      binding.presetSha256 !== profile.presetSha256 ||
      binding.profileId !== profile.profile.id
    )
      throw new Error(
        "The publishing profile changed. Prepare and review exact destinations again.",
      );
    const copy = (await listSocialDrafts(input.projectId)).find(
      (d) => d.kind === record.kind && d.artifactId === record.artifactId,
    );
    if (
      binding.socialDraftSha256 !== (copy ? socialDraftDigest(copy) : undefined)
    )
      throw new Error(
        "The network descriptions changed. Prepare and review the exact copy again.",
      );
    const plan = await planPublication(dir, 0);
    if (record.digest !== input.digest || plan.digest !== input.digest)
      throw new Error(
        "The content or media changed. Prepare and review the upload again.",
      );
    const { draft } = await loadProject(dir);
    await writeJson(dir, "publication/draft.json", {
      ...draft,
      approval: { approved: true, digest: input.digest },
    });
    const results = await publishCreator(dir, deps, {
      confirm: true,
      spendCap: 0,
      targetAccountIds: record.accountIds,
    });
    const updated = Publication.parse({
      ...record,
      state: publicationState(results),
      results,
    });
    await repository.save(
      `${base(input.projectId)}/publications/${record.publicationId}.json`,
      updated,
      Publication,
    );
    return updated;
  });
}
function publicationState(
  results: CreatorTargetResult[],
): VideoPublication["state"] {
  if (results.some((r) => r.state === "uncertain")) return "uncertain";
  if (results.some((r) => r.state === "failed")) return "failed";
  if (results.length && results.every((r) => r.state === "published"))
    return "published";
  if (results.some((r) => r.state === "pending")) return "pending";
  return "not-published";
}
async function refreshRecord(
  id: string,
  record: VideoPublication,
  deps: CreatorDeps = defaultCreatorDeps(),
): Promise<VideoPublication> {
  const results = (
    await statusCreator(await absolute(record.creatorProjectPath), deps)
  ).filter((r) => record.accountIds.includes(r.accountId ?? ""));
  const value = Publication.parse({
    ...record,
    state: publicationState(results),
    results,
  });
  await repository.save(
    `${base(id)}/publications/${record.publicationId}.json`,
    value,
    Publication,
  );
  return value;
}
export async function checkUpload(
  input: { projectId: string; publicationId: string },
  deps: CreatorDeps = defaultCreatorDeps(),
) {
  return serial(input.projectId, async () => {
    const record = await repository.read(
      `${base(input.projectId)}/publications/${assertVideoId(input.publicationId)}.json`,
      Publication,
    );
    if (!record) throw new Error("No publication record exists for this item.");
    return refreshRecord(input.projectId, record, deps);
  });
}

export async function getTranscript(id: string, edited = false) {
  const value = await workflow(id);
  const edition =
    edited && value.currentRevisionId
      ? await repository.readEdition(id, value.currentRevisionId)
      : null;
  const file = edited ? edition?.transcriptPath : value.source.transcriptPath;
  if (!file) return { language: null, words: [] };
  const document = Transcript.parse(
    JSON.parse(await readFile(await absolute(file), "utf8")),
  );
  return { language: document.language ?? null, words: document.words };
}

export async function setVideoProfile(projectId: string, presetPath: string) {
  return serial(projectId, () =>
    selectPublishingProfile(projectId, presetPath),
  );
}
export async function setVideoCopy(
  projectId: string,
  input: Parameters<typeof saveSocialDraft>[1],
) {
  return serial(projectId, () => saveSocialDraft(projectId, input));
}
export async function saveVideoFeedback(
  projectId: string,
  input: Omit<ReviewFeedback, "id" | "at">,
) {
  const prior = feedbackOperations.get(projectId) ?? Promise.resolve();
  const current = prior
    .catch(() => {})
    .then(() => appendFeedback(projectId, input));
  feedbackOperations.set(projectId, current);
  try {
    return await current;
  } finally {
    if (feedbackOperations.get(projectId) === current)
      feedbackOperations.delete(projectId);
  }
}
export async function getArtifactTranscript(input: {
  projectId: string;
  kind: "original" | "edition" | "clip";
  artifactId?: string;
}) {
  const value = await workflow(input.projectId);
  if (input.kind === "original")
    return { ...(await getTranscript(input.projectId)), clock: "original" };
  const clip =
    input.kind === "clip"
      ? (await repository.listClips(input.projectId)).find(
          (c) => c.clipId === input.artifactId,
        )
      : null;
  if (input.kind === "clip" && !clip) throw new Error("Clip not found.");
  const edition = await repository.readEdition(
    input.projectId,
    assertVideoId(clip?.editionId ?? input.artifactId ?? ""),
  );
  if (!edition) throw new Error("Export not found.");
  if (!edition.transcriptPath)
    return { language: null, words: [], clock: input.kind };
  const document = Transcript.parse(
    JSON.parse(await readFile(await absolute(edition.transcriptPath), "utf8")),
  );
  const start = clip ? clip.startFrame / edition.probe.fps : 0;
  const end = clip ? clip.endFrame / edition.probe.fps : Infinity;
  return {
    language: document.language ?? null,
    clock: input.kind,
    words: document.words
      .filter((w) => w.start >= start && w.end <= end)
      .map((w) => ({ ...w, start: w.start - start, end: w.end - start })),
  };
}
export async function getVideoArtifactLinks(
  input: {
    projectId: string;
    kind: "original" | "edition" | "clip";
    artifactId?: string;
  },
  port: number,
) {
  const value = await workflow(input.projectId);
  let file = value.source.localPath;
  let hash = value.source.sha256;
  if (input.kind === "edition") {
    const edition = await repository.readEdition(
      input.projectId,
      assertVideoId(input.artifactId ?? ""),
    );
    if (!edition) throw new Error("The clean export is not ready yet.");
    file = edition.file;
    hash = edition.sha256;
  } else if (input.kind === "clip") {
    const clip = (await repository.listClips(input.projectId)).find(
      (c) => c.clipId === input.artifactId,
    );
    if (!clip) throw new Error("The clip export is not ready yet.");
    file = clip.file;
    hash = clip.sha256;
  }
  if ((await sha256File(await absolute(file))) !== hash)
    throw new Error("Export bytes changed. No verified link was returned.");
  const transcript = await getArtifactTranscript(input);
  return makeArtifactLinks(await resolveReviewOrigin(port), {
    ...input,
    sha256: hash,
    hasTranscript: transcript.words.length > 0,
  });
}
