import { randomUUID } from "node:crypto";
import { stat, readFile } from "node:fs/promises";
import { z } from "zod";
import { sha256File, sha256Json } from "@videomaker/core";
import { createCreativeProject, createStudioContext } from "@videomaker/studio";
import {
  ContentBriefSchema,
  ContentContextRevisionSchema,
  ContentPieceRevisionSchema,
  ContentFeedbackSchema,
  ContentCommandSchemas,
  type ContentContextRevision,
  type ContentPieceRevision,
  type ContentCitation,
} from "@videomaker/schemas";
import {
  createContentRepository,
  contextRevisionId,
  pieceRevisionId,
  type ContentRepository,
} from "../../../../../packages/dashboard/src/content-project";
import {
  createVideoRepository,
  assertVideoId,
} from "../../../../../packages/dashboard/src/video-workflow";

export const TranscriptDocument = z.object({
  schemaVersion: z.literal(1),
  language: z.string().nullable().optional(),
  words: z.array(
    z
      .object({
        word: z.string(),
        start: z.number().finite().nonnegative(),
        end: z.number().finite().nonnegative(),
      })
      .refine((w) => w.end >= w.start),
  ),
});
export type TranscriptWord = z.infer<
  typeof TranscriptDocument
>["words"][number];
export type VideoOpener = (key: string) => Promise<string>;
const now = () => new Date().toISOString();
const identity = (id: string) => assertVideoId(id);
export function createProjectContextService(
  root: string,
  openVideo?: VideoOpener,
) {
  const repository = createContentRepository(root);
  const videos = createVideoRepository(root);
  const studio = createStudioContext(root);
  const operations = new Map<string, Promise<unknown>>();
  const notes = new Map<string, Promise<unknown>>();
  async function lock<T>(
    id: string,
    operation: () => Promise<T>,
    queue = operations,
  ): Promise<T> {
    identity(id);
    const prior = queue.get(id) ?? Promise.resolve();
    const next = prior.catch(() => {}).then(operation);
    queue.set(id, next);
    try {
      return await next;
    } finally {
      if (queue.get(id) === next) queue.delete(id);
    }
  }
  async function requireProject(id: string) {
    const project = await repository.readProject(identity(id));
    if (!project || project.id !== id)
      throw new Error("Content project not found.");
    return project;
  }
  async function currentContext(id: string): Promise<ContentContextRevision> {
    await requireProject(id);
    const state = await repository.readState(id);
    if (!state || state.projectId !== id)
      throw new Error(
        "Project context is not initialized. Open the project first.",
      );
    const context = await repository.readContext(
      id,
      state.currentContextRevisionId,
    );
    if (!context)
      throw new Error(
        "Project context revision is missing. History was not overwritten.",
      );
    return context;
  }
  async function snapshotSources(
    ids: string[],
  ): Promise<ContentContextRevision["sourceIdentities"]> {
    const values: ContentContextRevision["sourceIdentities"] = [];
    for (const id of ids) {
      const workflow = await videos.readWorkflow(identity(id));
      if (!workflow || workflow.projectId !== id)
        throw new Error("Choose an existing exact video project.");
      let transcriptSha256: string | undefined;
      if (workflow.source.transcriptPath) {
        const file = await repository.absolute(workflow.source.transcriptPath);
        TranscriptDocument.parse(JSON.parse(await readFile(file, "utf8")));
        transcriptSha256 = await sha256File(file);
      }
      values.push({
        videoProjectId: id,
        sourceSha256: workflow.source.sha256,
        ...(transcriptSha256 ? { transcriptSha256 } : {}),
      });
    }
    return values;
  }
  async function saveContextValue(
    id: string,
    value: Omit<ContentContextRevision, "revisionId" | "createdAt">,
  ) {
    const parsed = ContentContextRevisionSchema.parse({
      ...value,
      revisionId: contextRevisionId(value),
      createdAt: now(),
    });
    const context = await repository.saveContext(parsed);
    const prior = await repository.readState(id);
    await repository.saveState({
      schemaVersion: 1,
      projectId: id,
      currentContextRevisionId: context.revisionId,
      createdAt: prior?.createdAt ?? context.createdAt,
      updatedAt: context.createdAt,
    });
    return context;
  }
  async function initialize(id: string, idea: string, videoIds: string[]) {
    const state = await repository.readState(id);
    if (state) return currentContext(id);
    return saveContextValue(id, {
      schemaVersion: 1,
      projectId: id,
      brief: ContentBriefSchema.parse({
        summary: idea,
        constraints: [
          "Do not invent claims or guarantee virality.",
          "Publishing requires review and explicit approval.",
        ],
      }),
      videoProjectIds: videoIds,
      sourceIdentities: await snapshotSources(videoIds),
      decisions: [],
      references: [],
      corrections: [],
    });
  }
  async function openProject(id: string) {
    return lock(id, async () => {
      let project = await repository.readProject(id);
      const workflow = await videos.readWorkflow(id);
      if (!project) {
        if (!workflow)
          throw new Error(
            "Project not found. Create an idea project or attach an imported recording.",
          );
        project = await createCreativeProject(studio, {
          id,
          name: workflow.title,
          clientIds: [],
        });
      }
      await initialize(id, "", workflow ? [id] : []);
      return project;
    });
  }
  async function createProject(
    raw: z.input<typeof ContentCommandSchemas.create>,
  ) {
    const input = ContentCommandSchemas.create.parse(raw);
    return lock(input.id, async () => {
      const dir = await repository.absolute(`projects/${input.id}`);
      let exists = false;
      try {
        await stat(dir);
        exists = true;
      } catch (error) {
        if (
          !(
            error instanceof Error &&
            "code" in error &&
            error.code === "ENOENT"
          )
        )
          throw error;
      }
      if (exists)
        throw new Error(
          "This project ID is already in use. Existing media and histories were preserved.",
        );
      const project = await createCreativeProject(studio, {
        id: input.id,
        name: input.name,
        clientIds: input.clientIds ?? [],
      });
      await initialize(input.id, input.idea ?? "", []);
      return project;
    });
  }
  async function updateContext(
    raw: z.input<typeof ContentCommandSchemas.context>,
  ) {
    const input = ContentCommandSchemas.context.parse(raw);
    return lock(input.projectId, async () => {
      const before = await currentContext(input.projectId);
      const { revisionId, createdAt, ...semantic } = before;
      const updated = {
        ...semantic,
        brief: ContentBriefSchema.parse({ ...before.brief, ...input.brief }),
        decisions: [
          ...before.decisions,
          ...(input.decisions ?? []).map((text) => ({
            id: randomUUID(),
            at: now(),
            text,
          })),
        ],
        references: input.references ?? before.references,
        corrections: input.corrections ?? before.corrections,
        sourceIdentities: await snapshotSources(before.videoProjectIds),
      };
      for (const correction of updated.corrections)
        if (!updated.videoProjectIds.includes(correction.videoProjectId))
          throw new Error(
            "Transcript correction references a video outside this project.",
          );
      for (const reference of updated.references) {
        const url = new URL(reference.url);
        const fragment = new URLSearchParams(url.hash.replace(/^#/, ""));
        const keys = [...url.searchParams.keys(), ...fragment.keys()];
        if (
          url.username ||
          url.password ||
          keys.some((key) =>
            /^(token|access_token|id_token|api_key|client_secret|password|signature|x-amz-signature)$/i.test(
              key,
            ),
          )
        )
          throw new Error(
            "Project references must be public URLs without credentials.",
          );
      }
      if (
        new Set(updated.references.map((r) => r.id)).size !==
          updated.references.length ||
        new Set(updated.corrections.map((c) => c.id)).size !==
          updated.corrections.length
      )
        throw new Error("Reference and correction IDs must be unique.");
      for (const correction of updated.corrections.filter((c) => c.approved)) {
        const transcript = await artifactTranscript({
          videoProjectId: correction.videoProjectId,
          kind: correction.kind,
          artifactId: correction.artifactId,
        });
        const words = transcript.words.filter(
          (w) => w.start >= correction.startSec && w.end <= correction.endSec,
        );
        if (
          words.map((w) => w.word.trim()).join(" ") !== correction.originalText
        )
          throw new Error(
            "Transcript correction does not match the exact source passage. Review its clock and boundaries.",
          );
      }
      return saveContextValue(input.projectId, updated);
    });
  }
  async function attachSource(
    raw: z.input<typeof ContentCommandSchemas.source>,
  ) {
    const input = ContentCommandSchemas.source.parse(raw);
    let videoId = input.videoProjectId;
    if (input.sourceKey) {
      if (!openVideo)
        throw new Error("Import registration is unavailable in this service.");
      videoId = await openVideo(input.sourceKey);
    }
    if (!videoId) throw new Error("Select one source.");
    const attachedId = videoId;
    return lock(input.projectId, async () => {
      const before = await currentContext(input.projectId);
      if (before.videoProjectIds.includes(attachedId)) return before;
      const { revisionId, createdAt, ...semantic } = before;
      const videoProjectIds = [...before.videoProjectIds, attachedId];
      return saveContextValue(input.projectId, {
        ...semantic,
        videoProjectIds,
        sourceIdentities: await snapshotSources(videoProjectIds),
      });
    });
  }
  async function artifactTranscript(input: {
    videoProjectId: string;
    kind: "original" | "edition" | "clip";
    artifactId?: string;
  }) {
    const workflow = await videos.readWorkflow(identity(input.videoProjectId));
    if (!workflow) throw new Error("Video source not found.");
    let file = workflow.source.transcriptPath;
    let start = 0;
    let end = Infinity;
    if (input.kind !== "original") {
      const clip =
        input.kind === "clip"
          ? (await videos.listClips(input.videoProjectId)).find(
              (c) => c.clipId === input.artifactId,
            )
          : undefined;
      if (input.kind === "clip" && !clip)
        throw new Error("Cited clip not found.");
      const edition = await videos.readEdition(
        input.videoProjectId,
        identity(clip?.editionId ?? input.artifactId ?? ""),
      );
      if (!edition) throw new Error("Cited edition not found.");
      file = edition.transcriptPath;
      if (clip) {
        start = clip.startFrame / edition.probe.fps;
        end = clip.endFrame / edition.probe.fps;
      }
    }
    if (!file) return { language: null, words: [] as TranscriptWord[] };
    const document = TranscriptDocument.parse(
      JSON.parse(await readFile(await repository.absolute(file), "utf8")),
    );
    return {
      language: document.language ?? null,
      words: document.words
        .filter((w) => w.start >= start && w.end <= end)
        .map((w) => ({ ...w, start: w.start - start, end: w.end - start })),
    };
  }
  async function correctedTranscript(
    projectId: string,
    input: Parameters<typeof artifactTranscript>[0],
  ) {
    const context = await currentContext(projectId);
    if (!context.videoProjectIds.includes(input.videoProjectId))
      throw new Error("Transcript source is outside this project.");
    const seal = context.sourceIdentities.find(
      (s) => s.videoProjectId === input.videoProjectId,
    );
    const workflow = await videos.readWorkflow(input.videoProjectId);
    const currentTranscriptHash = workflow?.source.transcriptPath
      ? await sha256File(
          await repository.absolute(workflow.source.transcriptPath),
        )
      : undefined;
    if (!seal || currentTranscriptHash !== seal.transcriptSha256)
      throw new Error(
        "Source transcript changed. Refresh the project context before using corrections or captions.",
      );
    const document = await artifactTranscript(input);
    let words = document.words;
    for (const correction of context.corrections
      .filter(
        (c) =>
          c.approved &&
          c.videoProjectId === input.videoProjectId &&
          c.kind === input.kind &&
          c.artifactId === input.artifactId,
      )
      .sort((a, b) => a.startSec - b.startSec)) {
      const inside = words.filter(
        (w) => w.start >= correction.startSec && w.end <= correction.endSec,
      );
      if (
        inside.map((w) => w.word.trim()).join(" ") !== correction.originalText
      )
        throw new Error(
          "Approved transcript correction no longer matches its source.",
        );
      const first = inside[0],
        last = inside.at(-1);
      if (!first || !last)
        throw new Error("Correction has no exact source words.");
      const firstIndex = words.indexOf(first),
        lastIndex = words.indexOf(last);
      words = [
        ...words.slice(0, firstIndex),
        { word: correction.replacement, start: first.start, end: last.end },
        ...words.slice(lastIndex + 1),
      ];
    }
    return { language: document.language, words };
  }
  async function contextBundle(id: string) {
    const project = await requireProject(id);
    const context = await currentContext(id);
    const transcripts = [];
    for (const videoId of context.videoProjectIds) {
      const document = await artifactTranscript({
        videoProjectId: videoId,
        kind: "original",
      });
      const seal = context.sourceIdentities.find(
        (s) => s.videoProjectId === videoId,
      );
      const workflow = await videos.readWorkflow(videoId);
      let stale = false;
      if (!!workflow?.source.transcriptPath !== !!seal?.transcriptSha256)
        stale = true;
      else if (workflow?.source.transcriptPath && seal?.transcriptSha256)
        stale =
          (await sha256File(
            await repository.absolute(workflow.source.transcriptPath),
          )) !== seal.transcriptSha256;
      let correctedWords = document.words;
      try {
        correctedWords = (
          await correctedTranscript(id, {
            videoProjectId: videoId,
            kind: "original",
          })
        ).words;
      } catch {
        stale = true;
      }
      transcripts.push({
        videoProjectId: videoId,
        clock: "original" as const,
        language: document.language,
        rawWords: document.words,
        correctedWords,
        stale,
        available: document.words.length > 0,
      });
    }
    return {
      project,
      context,
      transcripts,
      feedback: (await repository.readFeedback(id))?.items ?? [],
      pieces: await repository.listPieces(id),
    };
  }
  async function validateCitation(
    context: ContentContextRevision,
    citation: ContentCitation,
  ) {
    if (citation.kind === "reference") {
      if (!context.references.some((r) => r.id === citation.referenceId))
        throw new Error("Citation references an unknown project reference.");
      return;
    }
    if (citation.kind === "idea") return;
    if (!context.videoProjectIds.includes(citation.videoProjectId))
      throw new Error(
        "Citation uses a video not associated with this project.",
      );
    if (citation.clock !== "original" && !citation.artifactId)
      throw new Error("Edition/clip citations require an exact artifact ID.");
    if (citation.clock === "original" && citation.artifactId)
      throw new Error("The original clock has no edition/clip ID.");
    if (
      citation.startSec !== undefined &&
      citation.endSec !== undefined &&
      citation.endSec <= citation.startSec
    )
      throw new Error("Citation range must have positive length.");
    await artifactTranscript({
      videoProjectId: citation.videoProjectId,
      kind: citation.clock,
      artifactId: citation.artifactId,
    });
  }
  async function saveDraft(raw: z.input<typeof ContentCommandSchemas.draft>) {
    const input = ContentCommandSchemas.draft.parse(raw);
    return lock(input.projectId, async () => {
      const context = await currentContext(input.projectId);
      const prior = await repository.readPiece(input.projectId, input.pieceId);
      if (
        prior &&
        input.expectedRevisionId &&
        prior.currentRevisionId !== input.expectedRevisionId
      )
        throw new Error(
          "This piece changed. Read its current revision before editing.",
        );
      for (const citation of input.citations)
        await validateCitation(context, citation);
      const assets = await repository.listAssets(input.projectId);
      for (const [platform, variant] of Object.entries(input.variants)) {
        if (!variant) continue;
        if (variant.format === "thread" && platform !== "twitter")
          throw new Error(
            "Native thread adaptations are supported for X only.",
          );
        const imageIds = [
          ...variant.imageAssetIds,
          ...(variant.thread ?? []).flatMap((item) => item.imageAssetIds),
        ];
        for (const id of imageIds)
          if (!assets.some((a) => a.assetId === id && a.kind === "image"))
            throw new Error(
              "Select an existing image asset from this project.",
            );
        if (variant.format === "carousel" && variant.imageAssetIds.length < 2)
          throw new Error("A carousel needs at least two ordered images.");
        if (
          variant.video &&
          !context.videoProjectIds.includes(variant.video.videoProjectId)
        )
          throw new Error(
            "Video output belongs to a source outside this project.",
          );
        if (
          variant.videoAssetId &&
          !assets.some(
            (a) => a.assetId === variant.videoAssetId && a.kind === "video",
          )
        )
          throw new Error("Select an actual finished clip asset.");
      }
      const semantic = {
        schemaVersion: 1 as const,
        projectId: input.projectId,
        pieceId: input.pieceId,
        contextRevisionId: context.revisionId,
        title: input.title,
        intent: input.intent,
        citations: input.citations,
        variants: input.variants,
      };
      const revision = ContentPieceRevisionSchema.parse({
        ...semantic,
        revisionId: pieceRevisionId(semantic),
        createdAt: now(),
      });
      const saved = await repository.saveRevision(revision);
      await repository.savePiece({
        schemaVersion: 1,
        projectId: input.projectId,
        pieceId: input.pieceId,
        currentRevisionId: saved.revisionId,
        createdAt: prior?.createdAt ?? saved.createdAt,
        updatedAt: saved.createdAt,
      });
      return saved;
    });
  }
  async function addFeedback(
    raw: z.input<typeof ContentCommandSchemas.feedback>,
  ) {
    const input = ContentCommandSchemas.feedback.parse(raw);
    return lock(
      input.projectId,
      async () => {
        await requireProject(input.projectId);
        if (
          input.pieceId &&
          !(await repository.readPiece(input.projectId, input.pieceId))
        )
          throw new Error("Feedback piece not found.");
        if (
          input.revisionId &&
          (!input.pieceId ||
            !(await repository.readRevision(
              input.projectId,
              input.pieceId,
              input.revisionId,
            )))
        )
          throw new Error("Feedback revision does not belong to this piece.");
        const item = ContentFeedbackSchema.parse({
          ...input,
          id: randomUUID(),
          at: now(),
          state: "open",
        });
        const log = (await repository.readFeedback(input.projectId)) ?? {
          schemaVersion: 1 as const,
          items: [],
        };
        log.items.push(item);
        await repository.saveFeedback(input.projectId, log);
        return item;
      },
      notes,
    );
  }
  async function resolveFeedback(
    raw: z.input<typeof ContentCommandSchemas.resolve>,
  ) {
    const input = ContentCommandSchemas.resolve.parse(raw);
    return lock(
      input.projectId,
      async () => {
        await requireProject(input.projectId);
        const log = await repository.readFeedback(input.projectId);
        const item = log?.items.find((note) => note.id === input.feedbackId);
        if (!item || !log) throw new Error("Feedback not found.");
        if (item.state !== "open")
          throw new Error(
            "A resolved feedback record cannot be rewritten. Add a new note.",
          );
        if (
          input.revisionId &&
          (!item.pieceId ||
            !(await repository.readRevision(
              input.projectId,
              item.pieceId,
              input.revisionId,
            )))
        )
          throw new Error(
            "Resolution must reference a real revision of the same piece.",
          );
        item.state = input.state;
        item.resolution = {
          at: now(),
          note: input.note,
          ...(input.revisionId ? { revisionId: input.revisionId } : {}),
        };
        await repository.saveFeedback(input.projectId, log);
        return item;
      },
      notes,
    );
  }
  async function requireRevision(
    id: string,
    pieceId: string,
    revisionId?: string,
  ): Promise<ContentPieceRevision> {
    const piece = await repository.readPiece(id, pieceId);
    if (!piece || piece.projectId !== id)
      throw new Error("Content piece not found.");
    const revision = await repository.readRevision(
      id,
      pieceId,
      revisionId ?? piece.currentRevisionId,
    );
    if (!revision) throw new Error("Content revision not found.");
    return revision;
  }
  async function verifyContextSources(context: ContentContextRevision) {
    for (const seal of context.sourceIdentities) {
      const workflow = await videos.readWorkflow(seal.videoProjectId);
      if (
        !workflow ||
        workflow.source.sha256 !== seal.sourceSha256 ||
        (await sha256File(
          await repository.absolute(workflow.source.localPath),
        )) !== seal.sourceSha256
      )
        throw new Error(
          "A project source changed. Review the source identity and context again.",
        );
      if (
        !!workflow.source.transcriptPath !== !!seal.transcriptSha256 ||
        (seal.transcriptSha256 &&
          (!workflow.source.transcriptPath ||
            (await sha256File(
              await repository.absolute(workflow.source.transcriptPath),
            )) !== seal.transcriptSha256))
      )
        throw new Error(
          "A source transcript changed. Review the context/corrections again.",
        );
    }
  }
  return {
    root,
    repository,
    videos,
    lock,
    requireProject,
    currentContext,
    createProject,
    openProject,
    updateContext,
    attachSource,
    contextBundle,
    artifactTranscript,
    correctedTranscript,
    saveDraft,
    addFeedback,
    resolveFeedback,
    requireRevision,
    verifyContextSources,
  };
}
export type ProjectContextService = ReturnType<
  typeof createProjectContextService
>;
