import {
  copyFile,
  mkdir,
  readFile,
  readdir,
  stat,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { sha256File, sha256Json } from "@videomaker/core";
import { bunProcessRunner } from "@videomaker/providers";
import {
  CreatorPresetSchema,
  CreatorDraftSchema,
  ContentCommandSchemas,
  ContentPublicationSchema,
  contentVariantText,
  type CreatorPlatform,
  type ContentFile,
  type ContentPublication,
  type ContentNetworkVariant,
} from "@videomaker/schemas";
import {
  initProject,
  loadProject,
  writeJson,
  runCreatorQa,
  planPublication,
  publishCreator,
  statusCreator,
  defaultCreatorDeps,
  type CreatorDeps,
} from "@videomaker/cli/creator";
import { readSelectedPreset } from "../agent-review";
import type { ProjectContextService } from "./context";
import type { createProjectMediaService } from "./media";

type MediaService = ReturnType<typeof createProjectMediaService>;
const now = () => new Date().toISOString();
const mediaExtension = (type: ContentFile["mediaType"]) =>
  type === "image/jpeg" ? "jpg" : type.split("/")[1]!;
export function publicationDigest(
  record: Pick<
    ContentPublication,
    | "projectId"
    | "pieceId"
    | "revisionId"
    | "contextRevisionId"
    | "profileSha256"
    | "targets"
  >,
) {
  return sha256Json({
    projectId: record.projectId,
    pieceId: record.pieceId,
    revisionId: record.revisionId,
    contextRevisionId: record.contextRevisionId,
    profileSha256: record.profileSha256,
    targets: (record.targets ?? []).map((t) => ({
      accountId: t.accountId,
      platform: t.platform,
      digest: t.digest,
      variant: t.variant,
      media: t.media,
    })),
  });
}
function targetIdentity(
  record: Pick<
    ContentPublication,
    | "projectId"
    | "pieceId"
    | "revisionId"
    | "contextRevisionId"
    | "profileSha256"
  >,
  platform: CreatorPlatform,
  accountId: string,
) {
  const id = `target-${sha256Json({ ...record, platform, accountId }).slice(0, 32)}`;
  return {
    id,
    path: `projects/${record.projectId}/editorial/publication-targets/${id}`,
  };
}
export function createProjectPublishingService(
  context: ProjectContextService,
  media: MediaService,
  defaultDeps?: CreatorDeps,
) {
  const repository = context.repository;
  const deps = () => defaultDeps ?? defaultCreatorDeps();
  async function videoFile(
    projectId: string,
    variant: ContentNetworkVariant,
  ): Promise<ContentFile> {
    if (variant.videoAssetId)
      return media.getVideoFile(projectId, variant.videoAssetId);
    const ref = variant.video;
    if (!ref) throw new Error("Select an actual exported video.");
    const current = await context.currentContext(projectId);
    if (!current.videoProjectIds.includes(ref.videoProjectId))
      throw new Error("Video is not associated with this project.");
    const workflow = await context.videos.readWorkflow(ref.videoProjectId);
    if (!workflow?.approvedEditionId)
      throw new Error(
        "Approve the clean full-length edit before preparing video publication.",
      );
    const edition = await context.videos.readEdition(
      ref.videoProjectId,
      workflow.approvedEditionId,
    );
    if (
      !edition ||
      !edition.approvedAt ||
      workflow.currentRevisionId !== edition.editionId
    )
      throw new Error("The approved full-length edit changed.");
    const clip =
      ref.kind === "clip"
        ? (await context.videos.listClips(ref.videoProjectId)).find(
            (c) => c.clipId === ref.artifactId,
          )
        : undefined;
    if (
      ref.kind === "clip" &&
      (!clip ||
        clip.editionId !== edition.editionId ||
        clip.parentEditionSha256 !== edition.sha256)
    )
      throw new Error(
        "Clip is not derived from the current approved clean edit.",
      );
    if (ref.kind === "edition" && ref.artifactId !== edition.editionId)
      throw new Error("Select the current approved clean edition.");
    const file = clip?.file ?? edition.file;
    const expected = clip?.sha256 ?? edition.sha256;
    if (
      (await sha256File(await repository.absolute(edition.file))) !==
        edition.sha256 ||
      (await sha256File(await repository.absolute(file))) !== expected
    )
      throw new Error("Video bytes changed. Publication blocked.");
    return {
      file,
      sha256: expected,
      mediaType: "video/mp4",
      width: edition.probe.width,
      height: edition.probe.height,
      bytes: (await stat(await repository.absolute(file))).size,
      durationSec: clip
        ? (clip.endFrame - clip.startFrame) / edition.probe.fps
        : edition.probe.durationSec,
    };
  }
  async function openNotes(projectId: string, pieceId: string) {
    return ((await repository.readFeedback(projectId))?.items ?? []).filter(
      (note) =>
        note.state === "open" && (!note.pieceId || note.pieceId === pieceId),
    );
  }
  async function currentPins(record: ContentPublication) {
    const current = await context.currentContext(record.projectId);
    const piece = await repository.readPiece(record.projectId, record.pieceId);
    const { profile } = await readSelectedPreset(
      record.projectId,
      context.root,
    );
    if (
      current.revisionId !== record.contextRevisionId ||
      piece?.currentRevisionId !== record.revisionId
    )
      throw new Error(
        "Project context or content changed. Prepare and review the new revision.",
      );
    if (profile.presetSha256 !== record.profileSha256)
      throw new Error(
        "Publishing profile changed. Review exact accounts again.",
      );
    if ((await openNotes(record.projectId, record.pieceId)).length)
      throw new Error("Resolve open review feedback before publishing.");
    if (publicationDigest(record) !== record.digest)
      throw new Error("Prepared payload snapshot changed.");
    return current;
  }
  async function bindings(record: ContentPublication) {
    const current = await currentPins(record);
    const revision = await context.requireRevision(
      record.projectId,
      record.pieceId,
      record.revisionId,
    );
    if (
      !record.targets?.length ||
      new Set(record.targets.map((t) => t.accountId)).size !==
        record.accountIds.length ||
      record.targets.some((t) => !record.accountIds.includes(t.accountId))
    )
      throw new Error("Exact prepared target snapshots are missing.");
    await context.verifyContextSources(current);
    for (const target of record.targets) {
      const variant = revision.variants[target.platform];
      if (!variant || sha256Json(variant) !== sha256Json(target.variant))
        throw new Error("Network copy changed after preparation.");
      if (variant.format === "video")
        await videoFile(record.projectId, variant);
      for (const id of [
        ...variant.imageAssetIds,
        ...(variant.thread ?? []).flatMap((entry) => entry.imageAssetIds),
      ])
        await media.verifyAsset(record.projectId, id, target.platform);
      const expectedPrefix = `projects/${record.projectId}/editorial/publication-workspaces/${record.publicationId}/`;
      const stable = targetIdentity(
        {
          projectId: record.projectId,
          pieceId: record.pieceId,
          revisionId: record.revisionId,
          contextRevisionId: record.contextRevisionId,
          profileSha256: record.profileSha256,
        },
        target.platform,
        target.accountId,
      );
      if (
        target.creatorProjectPath !== stable.path &&
        !target.creatorProjectPath.startsWith(expectedPrefix)
      )
        throw new Error("Unsafe publication workspace.");
      for (const file of target.media) {
        if (
          !file.file.startsWith(`${target.creatorProjectPath}/`) ||
          (await sha256File(await repository.absolute(file.file))) !==
            file.sha256
        )
          throw new Error("Prepared media bytes changed.");
      }
      const plan = await planPublication(
        await repository.absolute(target.creatorProjectPath),
        0,
      );
      if (plan.digest !== target.digest)
        throw new Error("Canonical target payload changed after review.");
    }
    await currentPins(record); // Recheck lightweight domain pins after asynchronous file/QA work.
  }
  async function hasIntents(
    target: NonNullable<ContentPublication["targets"]>[number],
  ) {
    try {
      return (
        await readdir(
          await repository.absolute(
            `${target.creatorProjectPath}/publication/intents`,
          ),
        )
      ).some((name) => /^[a-f0-9]{64}\.json$/.test(name));
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT")
        return false;
      throw error;
    }
  }
  async function prepare(
    raw: z.input<typeof ContentCommandSchemas.prepare>,
    injected: CreatorDeps = deps(),
  ): Promise<ContentPublication> {
    const input = ContentCommandSchemas.prepare.parse(raw);
    return context.lock(input.projectId, async () => {
      const project = await context.requireProject(input.projectId);
      const revision = await context.requireRevision(
        input.projectId,
        input.pieceId,
        input.revisionId,
      );
      const piece = await repository.readPiece(input.projectId, input.pieceId);
      const current = await context.currentContext(input.projectId);
      if (
        piece?.currentRevisionId !== revision.revisionId ||
        revision.contextRevisionId !== current.revisionId
      )
        throw new Error(
          "This draft is based on an older project context or content revision. Ask the agent to update it.",
        );
      if ((await openNotes(input.projectId, input.pieceId)).length)
        throw new Error("Resolve open feedback before preparing publication.");
      const { profile, preset } = await readSelectedPreset(
        input.projectId,
        context.root,
      );
      const accounts = new Set(input.accountIds);
      const targets = preset.publishing.targets.filter((t) =>
        accounts.has(t.accountId),
      );
      if (
        accounts.size !== input.accountIds.length ||
        targets.length !== accounts.size
      )
        throw new Error(
          "Choose unique exact accounts in the selected profile.",
        );
      for (const target of targets)
        if (!revision.variants[target.platform])
          throw new Error(
            `Prepare an actual ${target.platform} adaptation before selecting its account.`,
          );
      await context.verifyContextSources(current);
      const pubId = `pub-${input.pieceId}-${sha256Json({ revision: revision.revisionId, context: current.revisionId, profile: profile.presetSha256, accounts: [...accounts].sort() }).slice(0, 24)}`;
      const existing = await repository.readPublication(input.projectId, pubId);
      if (existing) {
        await bindings(existing);
        return existing;
      }
      // Account-set changes must never create a fresh attempt for an already submitted destination.
      for (const prior of await repository.listPublications(input.projectId)) {
        if (
          prior.pieceId !== input.pieceId ||
          prior.revisionId !== revision.revisionId ||
          prior.contextRevisionId !== current.revisionId
        )
          continue;
        for (const target of prior.targets ?? []) {
          if (!accounts.has(target.accountId) || !(await hasIntents(target)))
            continue;
          const identity = await loadProject(
            await repository.absolute(target.creatorProjectPath),
          );
          if (identity.preset.publishing.profile.id === profile.profile.id)
            throw new Error(
              "A selected destination already has an attempt for this revision. Check its status or prepare only the remaining accounts; it will not be resubmitted.",
            );
        }
      }
      const relative = `projects/${input.projectId}/editorial/publication-workspaces/${pubId}`;
      const targetSnapshots: NonNullable<ContentPublication["targets"]> = [];
      for (const target of targets) {
        const variant = revision.variants[target.platform]!;
        const stable = targetIdentity(
          {
            projectId: input.projectId,
            pieceId: input.pieceId,
            revisionId: revision.revisionId,
            contextRevisionId: current.revisionId,
            profileSha256: profile.presetSha256,
          },
          target.platform,
          target.accountId,
        );
        const childId = stable.id;
        const child = stable.path;
        const dir = await repository.absolute(child);
        const video =
          variant.format === "video"
            ? await videoFile(input.projectId, variant)
            : undefined;
        const selectedPreset = CreatorPresetSchema.parse({
          ...preset,
          publishing: { ...preset.publishing, targets: [target] },
          ...(video
            ? {
                editing: {
                  ...preset.editing,
                  width: video.width,
                  height: video.height,
                },
              }
            : {}),
        });
        const presetFile = `${relative}/preset-${target.platform}-${sha256Json(target.accountId).slice(0, 8)}.json`;
        await repository.files.save(
          presetFile,
          selectedPreset,
          CreatorPresetSchema,
        );
        const manifest = await repository.files.read(
          `${child}/creator-project.json`,
          z.object({ id: z.string() }),
        );
        if (!manifest)
          await initProject(
            dir,
            childId,
            revision.title,
            false,
            await repository.absolute(presetFile),
          );
        else if (manifest.id !== childId)
          throw new Error("Canonical publication identity mismatch.");
        const copied: ContentFile[] = [];
        let copyIndex = 0;
        async function copyMedia(file: ContentFile) {
          const local = `inputs/media-${copyIndex++}-${file.sha256.slice(0, 8)}.${mediaExtension(file.mediaType)}`;
          const to = `${child}/${local}`;
          await mkdir(path.dirname(await repository.absolute(to)), {
            recursive: true,
          });
          try {
            await copyFile(
              await repository.absolute(file.file),
              await repository.absolute(to),
              1,
            );
          } catch (error) {
            if (
              !(
                error instanceof Error &&
                "code" in error &&
                error.code === "EEXIST"
              )
            )
              throw error;
          }
          if ((await sha256File(await repository.absolute(to))) !== file.sha256)
            throw new Error(
              "Prepared media differs from the reviewed output. It was not overwritten.",
            );
          copied.push({ ...file, file: to });
          return local;
        }
        const imagePaths: string[] = [];
        for (const id of variant.imageAssetIds)
          imagePaths.push(
            await copyMedia(
              await media.getImageFile(input.projectId, id, target.platform),
            ),
          );
        const threadEntries: Array<{ content: string; images: string[] }> = [];
        for (const entry of variant.thread ?? []) {
          const images: string[] = [];
          for (const id of entry.imageAssetIds)
            images.push(
              await copyMedia(
                await media.getImageFile(input.projectId, id, target.platform),
              ),
            );
          threadEntries.push({ content: entry.text, images });
        }
        let videoPath = "";
        let coverPath = "";
        if (video) {
          videoPath = await copyMedia(video);
          coverPath = "qa/cover.png";
          const cover = await bunProcessRunner.run("ffmpeg", [
            "-nostdin",
            "-v",
            "error",
            "-ss",
            "0",
            "-i",
            await repository.absolute(video.file),
            "-frames:v",
            "1",
            "-y",
            path.join(dir, coverPath),
          ]);
          if (cover.code !== 0)
            throw new Error(
              "Could not prepare the video cover. The source is unchanged.",
            );
        }
        const { draft } = await loadProject(dir);
        const publicationDraft = CreatorDraftSchema.parse({
          ...draft,
          video: videoPath,
          cover: coverPath,
          title: variant.title || revision.title,
          content: contentVariantText(variant),
          platformContent: { [target.platform]: contentVariantText(variant) },
          platformTitles: {
            [target.platform]: variant.title || revision.title,
          },
          tags: variant.hashtags.map((tag) => tag.replace(/^#/, "")),
          syntheticMedia: false,
          approval: { approved: false, digest: null },
          ...(!video
            ? variant.format === "thread"
              ? {
                  mediaKind: "thread",
                  platformThreads: { twitter: threadEntries },
                }
              : {
                  mediaKind: imagePaths.length ? "images" : "text",
                  images: imagePaths,
                  platformImages: { [target.platform]: imagePaths },
                }
            : {}),
        });
        await writeJson(dir, "publication/draft.json", publicationDraft);
        await runCreatorQa(dir, injected.media);
        const plan = await planPublication(dir, 0);
        const blockers = plan.blockers.filter(
          (b) => !b.includes("approval.approved=true"),
        );
        if (!plan.digest || blockers.length)
          throw new Error(
            `Publication preparation blocked: ${blockers.join("; ")}`,
          );
        targetSnapshots.push({
          platform: target.platform,
          accountId: target.accountId,
          creatorProjectPath: child,
          digest: plan.digest,
          variant,
          media: copied,
        });
      }
      const identity = {
        projectId: input.projectId,
        pieceId: input.pieceId,
        revisionId: revision.revisionId,
        contextRevisionId: current.revisionId,
        profileSha256: profile.presetSha256,
        targets: targetSnapshots,
      };
      const record = ContentPublicationSchema.parse({
        schemaVersion: 1,
        publicationId: pubId,
        ...identity,
        creatorProjectPath: relative,
        digest: publicationDigest(identity),
        accountIds: targets.map((t) => t.accountId),
        createdAt: now(),
        state: "prepared",
        results: [],
      });
      await bindings(record);
      return repository.savePublication(record);
    });
  }
  function stateOf(
    results: ContentPublication["results"],
  ): ContentPublication["state"] {
    if (results.length && results.every((r) => r.state === "published"))
      return "published";
    if (results.some((r) => r.state === "uncertain")) return "uncertain";
    if (results.some((r) => r.state === "pending" || r.state === "not-started"))
      return "pending";
    if (results.some((r) => r.state === "failed")) return "failed";
    return "prepared";
  }
  async function checkRecord(
    record: ContentPublication,
    injected: CreatorDeps,
  ) {
    const results: ContentPublication["results"] = [];
    let attempted = false;
    for (const target of record.targets ?? []) {
      if (await hasIntents(target)) attempted = true;
      results.push(
        ...(await statusCreator(
          await repository.absolute(target.creatorProjectPath),
          injected,
        )),
      );
    }
    if (!attempted) return record;
    return repository.savePublication({
      ...record,
      state: stateOf(results),
      results,
    });
  }
  async function publish(
    raw: z.input<typeof ContentCommandSchemas.publish>,
    injected: CreatorDeps = deps(),
  ): Promise<ContentPublication> {
    const input = ContentCommandSchemas.publish.parse(raw);
    return context.lock(input.projectId, async () => {
      const record = await repository.readPublication(
        input.projectId,
        input.publicationId,
      );
      if (!record) throw new Error("Prepared publication not found.");
      if (record.digest !== input.digest)
        throw new Error("Approve the exact current publication digest.");
      const targets = record.targets ?? [];
      if (!targets.length)
        throw new Error("Prepared exact target snapshots are missing.");
      if ((await Promise.all(targets.map(hasIntents))).every(Boolean))
        return checkRecord(record, injected);
      await bindings(record);
      const results: ContentPublication["results"] = [];
      for (const target of targets) {
        const dir = await repository.absolute(target.creatorProjectPath);
        const { draft } = await loadProject(dir);
        if (!(await hasIntents(target)))
          await writeJson(dir, "publication/draft.json", {
            ...draft,
            approval: { approved: true, digest: target.digest },
          });
        results.push(
          ...(await publishCreator(dir, injected, {
            confirm: true,
            spendCap: 0,
            beforeSubmit: () => bindings(record),
          })),
        );
      }
      return repository.savePublication({
        ...record,
        state: stateOf(results),
        results,
      });
    });
  }
  async function check(
    raw: z.input<typeof ContentCommandSchemas.check>,
    injected: CreatorDeps = deps(),
  ) {
    const input = ContentCommandSchemas.check.parse(raw);
    return context.lock(input.projectId, async () => {
      const record = await repository.readPublication(
        input.projectId,
        input.publicationId,
      );
      if (!record) throw new Error("Publication not found.");
      return checkRecord(record, injected);
    });
  }
  async function reviewReady(record: ContentPublication) {
    if (record.state !== "prepared") return false;
    try {
      await bindings(record);
      return true;
    } catch {
      return false;
    }
  }
  return { prepare, publish, check, reviewReady, bindings, videoFile };
}
