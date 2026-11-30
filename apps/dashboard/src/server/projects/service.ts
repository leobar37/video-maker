import { readFile, stat } from "node:fs/promises";
import { z } from "zod";
import { sha256File, sha256Json } from "@videomaker/core";
import {
  CreativeProjectSchema,
  CreatorIntentSchema,
  ContentCommandSchemas,
  ContentAssetLinksSchema,
  contentVariantText,
  type CreatorPlatform,
  type ContentFile,
  type ContentMediaAsset,
  type ContentPieceRevision,
  type ContentPublication,
} from "@videomaker/schemas";
import type { CreatorDeps } from "@videomaker/cli/creator";
import type {
  ContentProjectLibrary,
  ContentProjectWorkspace,
  ContentHistoryEntry,
  ContentProjectSummary,
  WorkspaceContentPiece,
} from "../../features/projects/contracts";
import type {
  VideoLibraryItem,
  HistoryEntry,
} from "../../features/videos/contracts";
import { createProjectContextService, TranscriptDocument } from "./context";
import { createProjectMediaService } from "./media";
import { createProjectPublishingService } from "./publishing";
import {
  readPublishingProfile,
  selectPublishingProfile,
  resolveReviewOrigin,
} from "../agent-review";

const ext = (type: ContentFile["mediaType"]) =>
  type === "image/jpeg" ? "jpg" : type.split("/")[1]!;
export function contentMediaUrl(
  projectId: string,
  asset: ContentMediaAsset,
  platform?: CreatorPlatform,
) {
  const file = platform
    ? (asset.variants[platform] ?? asset.original)
    : asset.original;
  const selector = platform && asset.variants[platform] ? platform : "original";
  return `/media/content/${projectId}/${asset.assetId}/${selector}.${ext(file.mediaType)}`;
}
export interface ContentServiceOptions {
  openVideo?: (key: string) => Promise<string>;
  videoLibrary?: () => Promise<VideoLibraryItem[]>;
  videoHistory?: () => Promise<HistoryEntry[]>;
  creatorDeps?: CreatorDeps;
  origin?: (port: number) => Promise<string>;
}
export function createContentServices(
  root: string,
  options: ContentServiceOptions = {},
) {
  const context = createProjectContextService(root, options.openVideo);
  const media = createProjectMediaService(context);
  const publishing = createProjectPublishingService(
    context,
    media,
    options.creatorDeps,
  );
  const repository = context.repository;
  async function ensureOpen(id: string) {
    if (
      !(await repository.readProject(id)) ||
      !(await repository.readState(id))
    )
      await context.openProject(id);
  }
  async function sourceDetails(
    id: string,
  ): Promise<ContentProjectWorkspace["videos"][number]> {
    const workflow = await context.videos.readWorkflow(id);
    if (!workflow) throw new Error("Associated recording is missing.");
    const jobs = await context.videos.listJobs(id);
    const edition = workflow.currentRevisionId
      ? await context.videos.readEdition(id, workflow.currentRevisionId)
      : null;
    const editState: VideoLibraryItem["editState"] = jobs.some(
      (j) => j.kind === "long-edit" && ["queued", "running"].includes(j.state),
    )
      ? "rendering"
      : edition
        ? workflow.approvedEditionId === edition.editionId
          ? "approved"
          : "ready"
        : workflow.currentRevisionId
          ? "draft"
          : "original";
    let thumbnailUrl: string | null = null;
    try {
      await stat(
        await repository.absolute(`projects/${id}/editing/thumbnail.png`),
      );
      thumbnailUrl = `/media/workflow/${id}/thumbnail`;
    } catch (error) {
      if (
        !(error instanceof Error && "code" in error && error.code === "ENOENT")
      )
        throw error;
    }
    return {
      projectId: id,
      title: workflow.title,
      durationSec: workflow.source.probe.durationSec,
      thumbnailUrl,
      sourceSha256: workflow.source.sha256,
      editState,
    };
  }
  async function pieceWarnings(
    projectId: string,
    revision: ContentPieceRevision,
  ) {
    const current = await context.currentContext(projectId);
    const profile = await readPublishingProfile(projectId, root);
    const feedback = (await repository.readFeedback(projectId))?.items ?? [];
    const warnings: string[] = [];
    if (revision.contextRevisionId !== current.revisionId)
      warnings.push(
        "Based on an earlier project brief. Ask the agent to review this adaptation.",
      );
    if (
      feedback.some(
        (note) =>
          note.state === "open" &&
          (!note.pieceId || note.pieceId === revision.pieceId),
      )
    )
      warnings.push("Open review feedback needs an agent response.");
    if (!profile)
      warnings.push(
        "Publishing profile has not been selected. Drafting is still available.",
      );
    for (const [platform, variant] of Object.entries(revision.variants)) {
      if (!variant) continue;
      if (profile && !profile.targets.some((t) => t.platform === platform))
        warnings.push(
          `${platform}: no account configured in the selected profile; draft only.`,
        );
      for (const id of [
        ...variant.imageAssetIds,
        ...(variant.thread ?? []).flatMap((entry) => entry.imageAssetIds),
      ])
        if (!(await repository.readAsset(projectId, id)))
          warnings.push(`${platform}: image output is missing.`);
      if (
        variant.videoAssetId &&
        !(await repository.readAsset(projectId, variant.videoAssetId))
      )
        warnings.push(`${platform}: finished clip output is missing.`);
    }
    return warnings;
  }
  async function projectHistory(id: string): Promise<ContentHistoryEntry[]> {
    const entries: ContentHistoryEntry[] = [];
    const assets = await repository.listAssets(id);
    for (const publication of await repository.listPublications(id)) {
      const revision = await repository.readRevision(
        id,
        publication.pieceId,
        publication.revisionId,
      );
      if (!revision) continue;
      for (const result of publication.results) {
        const target = publication.targets?.find(
          (t) =>
            t.accountId === result.accountId && t.platform === result.platform,
        );
        const variant = target?.variant ?? revision.variants[result.platform];
        if (!variant) continue;
        let submittedAt: string | null = null;
        if (!result.accountId) continue;
        if (target && result.state !== "not-started") {
          try {
            const key = result.idempotencyKey.replace(/^creator:/, "");
            if (!/^[a-f0-9]{64}$/.test(key))
              throw new Error("Invalid publication receipt key.");
            const intent = CreatorIntentSchema.parse(
              JSON.parse(
                await readFile(
                  await repository.absolute(
                    `${target.creatorProjectPath}/publication/intents/${key}.json`,
                  ),
                  "utf8",
                ),
              ),
            );
            if (
              intent.accountId === result.accountId &&
              intent.platform === result.platform
            )
              submittedAt = intent.evidence?.submittedAt ?? null;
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
        }
        const mediaUrls: Array<{
          url: string;
          mediaType: string;
          altText?: string;
        }> = [];
        for (const assetId of [
          ...variant.imageAssetIds,
          ...(variant.thread ?? []).flatMap((entry) => entry.imageAssetIds),
        ]) {
          const asset = assets.find((a) => a.assetId === assetId);
          if (asset) {
            const file = asset.variants[result.platform] ?? asset.original;
            mediaUrls.push({
              url: contentMediaUrl(id, asset, result.platform),
              mediaType: file.mediaType,
              altText: asset.altText,
            });
          }
        }
        if (variant.videoAssetId) {
          const asset = assets.find((a) => a.assetId === variant.videoAssetId);
          if (asset)
            mediaUrls.push({
              url: contentMediaUrl(id, asset),
              mediaType: asset.original.mediaType,
              altText: asset.altText,
            });
        } else if (variant.video)
          mediaUrls.push({
            url: `/media/workflow/${variant.video.videoProjectId}/${variant.video.kind}/${variant.video.artifactId}.mp4`,
            mediaType: "video/mp4",
          });
        entries.push({
          projectId: id,
          artifactId: publication.publicationId,
          pieceId: publication.pieceId,
          revisionId: publication.revisionId,
          title: variant.title || revision.title,
          platform: result.platform,
          accountId: result.accountId,
          state: result.state,
          submittedAt,
          ...(result.url ? { url: result.url } : {}),
          ...(result.remoteId ? { remoteId: result.remoteId } : {}),
          text:
            variant.format === "thread"
              ? (variant.thread ?? [])
                  .map((entry, index) => `${index + 1}. ${entry.text}`)
                  .join("\n\n")
              : contentVariantText(variant),
          ...(mediaUrls[0]
            ? { mediaUrl: mediaUrls[0].url, mediaType: mediaUrls[0].mediaType }
            : {}),
          mediaUrls,
          detail: result.detail,
        });
      }
    }
    return entries.sort((a, b) =>
      (b.submittedAt ?? "").localeCompare(a.submittedAt ?? ""),
    );
  }
  async function workspace(id: string): Promise<ContentProjectWorkspace> {
    await ensureOpen(id);
    const project = await context.requireProject(id);
    const state = await repository.readState(id);
    if (!state) throw new Error("Project state is missing.");
    const current = await context.currentContext(id);
    const publications = await repository.listPublications(id);
    const pieces: WorkspaceContentPiece[] = [];
    for (const piece of await repository.listPieces(id)) {
      const revision = await context.requireRevision(id, piece.pieceId);
      pieces.push({
        piece,
        revision,
        revisions: await repository.listRevisions(id, piece.pieceId),
        publications: await Promise.all(
          publications
            .filter((p) => p.pieceId === piece.pieceId)
            .map(async (publication) => ({
              ...publication,
              reviewReady: await publishing.reviewReady(publication),
            })),
        ),
        warnings: await pieceWarnings(id, revision),
      });
    }
    const assets = (await repository.listAssets(id)).map((asset) => ({
      asset,
      originalUrl: contentMediaUrl(id, asset),
      variantUrls: Object.fromEntries(
        Object.keys(asset.variants).map((platform) => [
          platform,
          contentMediaUrl(id, asset, platform as CreatorPlatform),
        ]),
      ),
    }));
    const legacy = options.videoHistory ? await options.videoHistory() : [];
    const related = new Set(current.videoProjectIds);
    for (const videoId of current.videoProjectIds) {
      const workflow = await context.videos.readWorkflow(videoId);
      for (const relative of workflow?.publicationProjectPaths ?? [])
        related.add(relative.split("/").at(-1)!);
    }
    return {
      project,
      state,
      context: current,
      contextHistory: await repository.listContexts(id),
      videos: await Promise.all(current.videoProjectIds.map(sourceDetails)),
      pieces,
      assets,
      profile: await readPublishingProfile(id, root),
      feedback: (await repository.readFeedback(id))?.items ?? [],
      history: [
        ...(await projectHistory(id)),
        ...legacy.filter((entry) => related.has(entry.projectId)),
      ],
    };
  }
  async function list(): Promise<ContentProjectLibrary> {
    const projects: ContentProjectSummary[] = [];
    const workflows = await context.videos.listWorkflows();
    const existing = new Set<string>();
    for (const id of await repository.projectIds()) {
      const project = await repository.readProject(id);
      if (!project) continue;
      existing.add(id);
      const state = await repository.readState(id);
      const current = state
        ? await repository.readContext(id, state.currentContextRevisionId)
        : null;
      const pieces = await repository.listPieces(id);
      const publications = await repository.listPublications(id);
      const feedback = (await repository.readFeedback(id))?.items ?? [];
      const assets = await repository.listAssets(id);
      const videoIds =
        current?.videoProjectIds ??
        (workflows.some((w) => w.projectId === id) ? [id] : []);
      const source = videoIds[0] ? await sourceDetails(videoIds[0]) : undefined;
      const publishedCount = publications
        .flatMap((p) => p.results)
        .filter((r) => r.state === "published" && r.url).length;
      const legacy = options.videoHistory ? await options.videoHistory() : [];
      const related = new Set(videoIds);
      for (const videoId of videoIds) {
        const video = workflows.find((w) => w.projectId === videoId);
        for (const rel of video?.publicationProjectPaths ?? [])
          related.add(rel.split("/").at(-1)!);
      }
      projects.push({
        project,
        summary: current?.brief.summary ?? "",
        videoCount: videoIds.length,
        contentCount: pieces.length,
        publishedCount:
          publishedCount +
          legacy.filter(
            (h) => related.has(h.projectId) && h.state === "published" && h.url,
          ).length,
        openFeedbackCount: feedback.filter((f) => f.state === "open").length,
        coverUrl:
          source?.thumbnailUrl ??
          (assets[0] ? contentMediaUrl(id, assets[0]) : null),
        registered: !!state,
        needsAttention:
          !current?.brief.summary.trim() ||
          feedback.some((f) => f.state === "open") ||
          publications.some((p) =>
            ["pending", "uncertain", "failed"].includes(p.state),
          ) ||
          pieces.some(
            (p) =>
              !publications.some(
                (pub) =>
                  pub.revisionId === p.currentRevisionId &&
                  pub.state === "published",
              ),
          ),
      });
    }
    for (const workflow of workflows.filter(
      (w) => !existing.has(w.projectId),
    )) {
      const source = await sourceDetails(workflow.projectId);
      projects.push({
        project: CreativeProjectSchema.parse({
          schemaVersion: 1,
          id: workflow.projectId,
          name: workflow.title,
          clientIds: [],
        }),
        summary: "",
        videoCount: 1,
        contentCount: 0,
        publishedCount: 0,
        openFeedbackCount: 0,
        coverUrl: source.thumbnailUrl,
        registered: false,
        needsAttention: true,
      });
    }
    const library = options.videoLibrary ? await options.videoLibrary() : [];
    return {
      projects: projects.sort((a, b) =>
        a.project.name.localeCompare(b.project.name),
      ),
      unassignedVideos: library.filter((item) => !item.projectId),
    };
  }
  async function assetLinks(
    input: { projectId: string; assetId: string; platform?: CreatorPlatform },
    port: number,
  ) {
    await context.requireProject(input.projectId);
    const asset = await repository.readAsset(input.projectId, input.assetId);
    if (!asset || asset.projectId !== input.projectId)
      throw new Error("Content media asset not found.");
    const file = input.platform
      ? (asset.variants[input.platform] ?? asset.original)
      : asset.original;
    if (
      (await sha256File(await repository.absolute(file.file))) !== file.sha256
    )
      throw new Error(
        "Media bytes changed. No verified result link was returned.",
      );
    const origin = await (options.origin ?? resolveReviewOrigin)(port);
    const url = `${origin}${contentMediaUrl(input.projectId, asset, input.platform)}`;
    let transcriptUrl: string | undefined;
    if (asset.recipe.kind === "edited-clip") {
      const query = new URLSearchParams({
        projectId: input.projectId,
        assetId: input.assetId,
        format: "txt",
      });
      transcriptUrl = `${origin}/api/agent/content-transcript?${query}`;
    }
    return ContentAssetLinksSchema.parse({
      url,
      downloadUrl: `${url}?download=1`,
      reviewUrl: `${origin}/projects/${input.projectId}?tab=content`,
      sha256: file.sha256,
      mediaType: file.mediaType,
      ...(transcriptUrl ? { transcriptUrl } : {}),
    });
  }
  async function assetTranscript(input: {
    projectId: string;
    assetId: string;
  }) {
    await context.requireProject(input.projectId);
    const asset = await repository.readAsset(input.projectId, input.assetId);
    if (
      !asset ||
      asset.projectId !== input.projectId ||
      asset.recipe.kind !== "edited-clip"
    )
      throw new Error("Select an actual finished clip asset.");
    if (asset.captionTranscriptSha256) {
      const file = asset.original.file.replace(
        /[^/]+$/,
        "caption-transcript.json",
      );
      const snapshot = TranscriptDocument.omit({ schemaVersion: true }).parse(
        JSON.parse(await readFile(await repository.absolute(file), "utf8")),
      );
      if (sha256Json(snapshot.words) !== asset.captionTranscriptSha256)
        throw new Error("Frozen caption transcript changed.");
      return {
        language: snapshot.language ?? null,
        words: snapshot.words,
        clock: "clip" as const,
      };
    }
    return {
      ...(await context.artifactTranscript(asset.recipe.source)),
      clock: "clip" as const,
    };
  }
  return {
    root,
    repository,
    contextService: context,
    mediaService: media,
    publishingService: publishing,
    list,
    workspace,
    open: async (id: string) => {
      await context.openProject(id);
      return workspace(id);
    },
    create: async (input: z.input<typeof ContentCommandSchemas.create>) => {
      const project = await context.createProject(input);
      return workspace(project.id);
    },
    context: context.contextBundle,
    updateContext: context.updateContext,
    attachSource: context.attachSource,
    setProfile: (projectId: string, presetPath: string) =>
      context.lock(projectId, async () => {
        await context.requireProject(projectId);
        return selectPublishingProfile(projectId, presetPath, root);
      }),
    saveDraft: context.saveDraft,
    addImage: media.addImage,
    renderClip: media.renderEditedClip,
    addFeedback: context.addFeedback,
    resolveFeedback: context.resolveFeedback,
    prepare: publishing.prepare,
    publish: publishing.publish,
    check: publishing.check,
    history: async () => {
      const records: ContentHistoryEntry[] = [];
      for (const id of await repository.projectIds())
        if (await repository.readProject(id))
          records.push(...(await projectHistory(id)));
      return records.sort((a, b) =>
        (b.submittedAt ?? "").localeCompare(a.submittedAt ?? ""),
      );
    },
    assetLinks,
    assetTranscript,
    resolveMedia: media.resolveMedia,
  };
}
export type ContentService = ReturnType<typeof createContentServices>;
