import { randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { sha256Hex, sha256Json } from "@videomaker/core";
import { bunProcessRunner } from "@videomaker/providers";
import type { ProcessRunner } from "@videomaker/providers";
import { isTailscaleIpv4 } from "@videomaker/dashboard";
import {
  createVideoRepository,
  workflowPath,
  assertVideoId,
} from "../../../../packages/dashboard/src/video-workflow";
import {
  CreatorPresetSchema,
  CreativeProjectSchema,
  PublishingProfileSchema,
  SocialDraftSchema,
  FeedbackLogSchema,
  ReviewFeedbackSchema,
  ArtifactLinksSchema,
  type PublishingProfile,
  type SocialDraft,
  type ReviewFeedback,
  type ArtifactLinks,
} from "@videomaker/schemas";

const ROOT =
  process.env.VM_REPO_ROOT ??
  fileURLToPath(new URL("../../../../", import.meta.url));
const repository = createVideoRepository(ROOT);
const base = (id: string) => `projects/${assertVideoId(id)}/editing/review`;
const profileBase = (id: string) => `projects/${assertVideoId(id)}/review`;
const absolute = (relative: string) => workflowPath(ROOT, relative);
async function ensureProject(id: string, root = ROOT) {
  const files = createVideoRepository(root);
  if (
    !(await files.readWorkflow(id)) &&
    !(await files.read(
      `projects/${assertVideoId(id)}/project.json`,
      CreativeProjectSchema,
    ))
  )
    throw new Error("Project not found.");
}

export async function listPublishingPresets() {
  const result: Array<{
    presetPath: string;
    presetId: string;
    profile: { name: string; id: string };
    platforms: string[];
  }> = [];
  for (const file of (await readdir(path.join(ROOT, "presets"))).filter(
    (name) => name.endsWith(".json") && !name.includes("example"),
  )) {
    const parsed = CreatorPresetSchema.safeParse(
      JSON.parse(await readFile(await absolute(`presets/${file}`), "utf8")),
    );
    if (parsed.success)
      result.push({
        presetPath: `presets/${file}`,
        presetId: parsed.data.id,
        profile: parsed.data.publishing.profile,
        platforms: parsed.data.publishing.targets.map((t) => t.platform),
      });
  }
  return result;
}
export async function selectPublishingProfile(
  projectId: string,
  presetPath: string,
  root = ROOT,
): Promise<PublishingProfile> {
  await ensureProject(projectId, root);
  if (
    !/^presets\/[a-z0-9][a-z0-9-]*\.json$/.test(presetPath) ||
    presetPath.includes("example")
  )
    throw new Error(
      "Select an explicit configured client preset under presets/.",
    );
  const bytes = await readFile(await workflowPath(root, presetPath), "utf8");
  const preset = CreatorPresetSchema.parse(JSON.parse(bytes));
  const snapshotPath = `${profileBase(projectId)}/profile-${sha256Hex(bytes)}.json`;
  await mkdir(path.dirname(await workflowPath(root, snapshotPath)), {
    recursive: true,
  });
  await writeFile(await workflowPath(root, snapshotPath), bytes, {
    flag: "wx",
  }).catch((error) => {
    if (!(error instanceof Error && "code" in error && error.code === "EEXIST"))
      throw error;
  });
  const profile = PublishingProfileSchema.parse({
    schemaVersion: 1,
    presetPath,
    snapshotPath,
    presetSha256: sha256Hex(bytes),
    presetId: preset.id,
    profile: preset.publishing.profile,
    targets: preset.publishing.targets.map((t) => ({
      platform: t.platform,
      accountId: t.accountId,
      username: t.username,
    })),
    updatedAt: new Date().toISOString(),
  });
  return createVideoRepository(root).save(
    `${profileBase(projectId)}/profile.json`,
    profile,
    PublishingProfileSchema,
  );
}
export async function readPublishingProfile(
  id: string,
  root = ROOT,
): Promise<PublishingProfile | null> {
  const files = createVideoRepository(root);
  return (
    (await files.read(
      `${profileBase(id)}/profile.json`,
      PublishingProfileSchema,
    )) ??
    (await files.read(`${base(id)}/profile.json`, PublishingProfileSchema))
  );
}
export async function readSelectedPreset(id: string, root = ROOT) {
  const profile = await readPublishingProfile(id, root);
  if (!profile)
    throw new Error(
      "Ask the agent to select a publishing profile before preparing an upload.",
    );
  const bytes = await readFile(
    await workflowPath(root, profile.snapshotPath),
    "utf8",
  );
  if (sha256Hex(bytes) !== profile.presetSha256)
    throw new Error(
      "Publishing profile snapshot changed. Select and review the profile again.",
    );
  const preset = CreatorPresetSchema.parse(JSON.parse(bytes));
  if (
    preset.publishing.profile.id !== profile.profile.id ||
    preset.publishing.profile.name !== profile.profile.name
  )
    throw new Error("Publishing profile identity mismatch.");
  return { profile, preset };
}
export async function listSocialDrafts(id: string) {
  return repository.documents(`${base(id)}/copy`, SocialDraftSchema);
}
export function socialDraftDigest(draft: SocialDraft) {
  const { updatedAt, accountIds, ...content } = draft;
  return sha256Json({ ...content, accountIds: [...accountIds].sort() });
}
export async function saveSocialDraft(
  id: string,
  input: Omit<SocialDraft, "schemaVersion" | "presetSha256" | "updatedAt">,
): Promise<SocialDraft> {
  await ensureProject(id);
  assertVideoId(input.artifactId);
  const { profile, preset } = await readSelectedPreset(id);
  const draft = SocialDraftSchema.parse({
    ...input,
    schemaVersion: 1,
    presetSha256: profile.presetSha256,
    updatedAt: new Date().toISOString(),
  });
  for (const [platform, copy] of Object.entries(draft.platformContent)) {
    const accounts = preset.publishing.targets.filter(
      (t) => t.platform === platform,
    );
    if (!accounts.length)
      throw new Error(
        `${platform} is not a destination in the selected profile.`,
      );
    for (const account of accounts) {
      if (
        account.constraints?.maxTextCharacters &&
        Array.from(copy.description).length >
          account.constraints.maxTextCharacters
      )
        throw new Error(
          `${platform} description exceeds its configured limit.`,
        );
      if (
        account.constraints?.maxTitleCharacters &&
        Array.from(copy.title).length > account.constraints.maxTitleCharacters
      )
        throw new Error(`${platform} title exceeds its configured limit.`);
    }
  }
  if (
    draft.accountIds.some(
      (id) => !profile.targets.some((t) => t.accountId === id),
    )
  )
    throw new Error("Copy references an account outside the selected profile.");
  const existing = (await listSocialDrafts(id)).find(
    (d) => d.kind === draft.kind && d.artifactId === draft.artifactId,
  );
  if (existing && socialDraftDigest(existing) === socialDraftDigest(draft))
    return existing;
  return repository.save(
    `${base(id)}/copy/${draft.kind}-${draft.artifactId}.json`,
    draft,
    SocialDraftSchema,
  );
}
export async function appendFeedback(
  id: string,
  input: Omit<ReviewFeedback, "id" | "at">,
): Promise<ReviewFeedback> {
  await ensureProject(id);
  const value = ReviewFeedbackSchema.parse({
    ...input,
    id: randomUUID(),
    at: new Date().toISOString(),
  });
  const doc = (await repository.read(
    `${base(id)}/feedback.json`,
    FeedbackLogSchema,
  )) ?? { schemaVersion: 1 as const, items: [] };
  doc.items.push(value);
  await repository.save(`${base(id)}/feedback.json`, doc, FeedbackLogSchema);
  return value;
}
export async function readFeedback(id: string) {
  return (
    (await repository.read(`${base(id)}/feedback.json`, FeedbackLogSchema))
      ?.items ?? []
  );
}

/** Fails closed: no localhost fallback and no links to a loopback-only listener. */
export async function resolveReviewOrigin(
  port: number,
  runner: ProcessRunner = bunProcessRunner,
): Promise<string> {
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error("Invalid review port.");
  const listening = await runner.run("ss", ["-tlnp"]);
  if (
    listening.code !== 0 ||
    !listening.stdout.split("\n").some(
      (line) =>
        line.trim().startsWith("LISTEN") &&
        line
          .trim()
          .split(/\s+/)
          .some(
            (column) =>
              column === `0.0.0.0:${port}` ||
              column === `[::]:${port}` ||
              column === `*:${port}`,
          ),
    )
  )
    throw new Error(
      `The review service must listen on all interfaces on port ${port}.`,
    );
  const result = await runner.run("tailscale", ["ip", "-4"]);
  const ip = result.stdout.trim().split(/\s+/)[0] ?? "";
  if (result.code !== 0 || !isTailscaleIpv4(ip))
    throw new Error(
      "Tailscale is not running or has no valid IPv4 address. No export link was fabricated.",
    );
  return `http://${ip}:${port}`;
}
export function makeArtifactLinks(
  origin: string,
  input: {
    projectId: string;
    kind: "original" | "edition" | "clip";
    artifactId?: string;
    sha256: string;
    hasTranscript: boolean;
  },
): ArtifactLinks {
  const kindPath =
    input.kind === "original"
      ? "original.mp4"
      : `${input.kind}/${assertVideoId(input.artifactId ?? "")}.mp4`;
  const mp4Url = `${origin}/media/workflow/${assertVideoId(input.projectId)}/${kindPath}`;
  const query = new URLSearchParams({
    projectId: input.projectId,
    kind: input.kind,
    ...(input.artifactId ? { artifactId: input.artifactId } : {}),
    format: "txt",
  });
  const reviewUrl = `${origin}/projects/${input.projectId}?step=${input.kind === "original" ? "original" : input.kind === "edition" ? "edit" : "clips"}${input.kind === "clip" ? `&clip=${input.artifactId}` : ""}`;
  return ArtifactLinksSchema.parse({
    mp4Url,
    downloadUrl: `${mp4Url}?download=1`,
    reviewUrl,
    sha256: input.sha256,
    ...(input.hasTranscript
      ? { transcriptUrl: `${origin}/api/agent/transcript?${query}` }
      : {}),
  });
}

export { formatTranscriptText } from "./transcript-format";
