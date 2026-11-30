import { lstat, readFile } from "node:fs/promises";
import { extname } from "node:path";
import sharp from "sharp";
import {
  CreatorContentQaSchema,
  type CreatorContentQa,
  type CreatorImageQa,
  type CreatorPlatform,
} from "@videomaker/schemas";
import { localPath, sha256, type Draft, type Preset } from "./model";

/** Conservative local limits: never silently resize/reorder reviewed attachments. */
export const CONTENT_IMAGE_LIMITS = {
  bytes: 5 * 1024 * 1024,
  pixels: 40_000_000,
  dimension: 8192,
} as const;
const imageCaps: Partial<Record<CreatorPlatform, number>> = {
  twitter: 4,
  linkedin: 20,
  facebook: 10,
  instagram: 10,
};
const textCaps: Partial<Record<CreatorPlatform, number>> = {
  twitter: 280,
  linkedin: 3000,
  facebook: 63206,
  instagram: 2200,
};
export function selectedImages(
  draft: Draft,
  platform: CreatorPlatform,
): string[] {
  return draft.platformImages?.[platform] ?? draft.images ?? [];
}
export function contentPaths(draft: Draft, preset: Preset): string[] {
  return [
    ...new Set(
      preset.publishing.targets.flatMap((target) =>
        draft.mediaKind === "thread"
          ? (draft.platformThreads?.twitter ?? []).flatMap(
              (item) => item.images ?? [],
            )
          : selectedImages(draft, target.platform),
      ),
    ),
  ];
}
function validText(value: string): boolean {
  return (
    !!value.trim() &&
    !value.includes("\0") &&
    Buffer.from(value, "utf8").toString("utf8") === value
  );
}
export function contentPolicyProblems(draft: Draft, preset: Preset): string[] {
  const problems: string[] = [];
  if (!draft.mediaKind) {
    if (
      draft.images !== undefined ||
      draft.platformImages !== undefined ||
      draft.platformThreads !== undefined
    )
      problems.push("Image/thread choices require an explicit mediaKind");
    return problems;
  }
  if (draft.video || draft.cover)
    problems.push("Nonvideo drafts must leave video and cover empty");
  if (!validText(draft.title))
    problems.push("Require a nonblank valid UTF-8 title without NUL");
  if (draft.content && !validText(draft.content))
    problems.push("Require valid UTF-8 base copy without NUL");
  const platforms = preset.publishing.targets.map((target) => target.platform);
  for (const platform of Object.keys(draft.platformImages ?? {}))
    if (!platforms.includes(platform as CreatorPlatform))
      problems.push(`Remove unused platformImages.${platform}`);
  if (draft.mediaKind !== "thread" && draft.platformThreads !== undefined)
    problems.push("platformThreads requires thread mode");
  if (
    draft.mediaKind === "thread" &&
    ((draft.images?.length ?? 0) ||
      Object.keys(draft.platformImages ?? {}).length)
  )
    problems.push("Thread attachments belong only to each ordered thread item");
  if (
    draft.mediaKind === "text" &&
    ((draft.images?.length ?? 0) ||
      Object.values(draft.platformImages ?? {}).some(
        (images) => images?.length,
      ))
  )
    problems.push("Text mode requires no attachments");
  for (const target of preset.publishing.targets) {
    const platform = target.platform;
    const title = draft.platformTitles?.[platform] ?? draft.title;
    if (!validText(title))
      problems.push(`${platform}: require a valid UTF-8 title`);
    if (
      target.constraints?.maxTitleCharacters !== undefined &&
      Array.from(title).length > target.constraints.maxTitleCharacters
    )
      problems.push(
        `${platform}: title exceeds ${target.constraints.maxTitleCharacters} characters`,
      );
    if (platform === "youtube" || platform === "tiktok")
      problems.push(
        `${platform}: nonvideo publication is unsupported by this workflow`,
      );
    if (draft.mediaKind === "thread" && platform !== "twitter")
      problems.push(`${platform}: native thread mode supports only twitter`);
    if (
      draft.mediaKind === "thread" &&
      !validText(draft.platformContent[platform] ?? draft.content)
    )
      problems.push(
        `${platform}: require nonblank valid UTF-8 thread display copy`,
      );
    const entries =
      draft.mediaKind === "thread"
        ? (draft.platformThreads?.twitter ?? [])
        : [
            {
              content: draft.platformContent[platform] ?? draft.content,
              images: selectedImages(draft, platform),
            },
          ];
    if (draft.mediaKind === "thread" && entries.length < 2)
      problems.push(
        "Supply at least two ordered platformThreads.twitter items, including the root",
      );
    for (const [index, entry] of entries.entries()) {
      const label = `${platform}${draft.mediaKind === "thread" ? ` thread item ${index + 1}` : ""}`;
      if (!validText(entry.content))
        problems.push(
          `${label}: require nonblank valid UTF-8 copy without NUL`,
        );
      const cap = Math.min(
        textCaps[platform] ?? Infinity,
        target.constraints?.maxTextCharacters ?? Infinity,
      );
      if (Array.from(entry.content).length > cap)
        problems.push(`${label}: text exceeds ${cap} characters`);
      const images = entry.images ?? [];
      if (images.length > (imageCaps[platform] ?? 0))
        problems.push(
          `${label}: too many images (cap ${imageCaps[platform] ?? 0})`,
        );
      if (
        (draft.mediaKind === "images" || platform === "instagram") &&
        !images.length
      )
        problems.push(
          `${label}: require at least one image; Instagram text-only is unsupported`,
        );
      if (new Set(images).size !== images.length)
        problems.push(`${label}: duplicate image choices refused`);
      if (
        (entry.content.match(/#[\p{L}\p{N}_]+/gu) ?? []).length >
        preset.publishing.maxHashtags
      )
        problems.push(`${label}: hashtag cap exceeded`);
    }
  }
  return problems;
}
export function contentFingerprint(
  draft: Draft,
  preset: Preset,
  images: CreatorImageQa[],
): string {
  const { approval: _approval, ...content } = draft;
  return sha256(
    JSON.stringify({
      content,
      publishing: preset.publishing,
      images: images.map(({ path, sha256 }) => ({ path, sha256 })),
    }),
  );
}
export async function measureContent(
  project: string,
  draft: Draft,
  preset: Preset,
): Promise<CreatorContentQa> {
  const problems = contentPolicyProblems(draft, preset);
  if (problems.length) throw new Error(problems.join("; "));
  const images: CreatorImageQa[] = [];
  for (const relative of contentPaths(draft, preset)) {
    const path = await localPath(project, relative);
    const stat = await lstat(path);
    if (
      !stat.isFile() ||
      stat.size <= 0 ||
      stat.size > CONTENT_IMAGE_LIMITS.bytes
    )
      throw new Error(`Image size/type refused: ${relative}`);
    const extension = extname(relative).toLowerCase();
    const expectedFormat = (
      {
        ".png": "png",
        ".jpg": "jpeg",
        ".jpeg": "jpeg",
        ".webp": "webp",
      } as Record<string, string>
    )[extension];
    if (!expectedFormat)
      throw new Error(
        `Only PNG/JPEG/WebP bitmap images are supported: ${relative}`,
      );
    const bytes = await readFile(path);
    if (!bytes.length || bytes.length > CONTENT_IMAGE_LIMITS.bytes)
      throw new Error(`Image changed/oversized during QA: ${relative}`);
    const validSignature =
      expectedFormat === "png"
        ? bytes
            .subarray(0, 8)
            .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
        : expectedFormat === "jpeg"
          ? bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255
          : bytes.subarray(0, 4).toString("ascii") === "RIFF" &&
            bytes.subarray(8, 12).toString("ascii") === "WEBP";
    if (!validSignature)
      throw new Error(`Bitmap signature does not match extension: ${relative}`);
    const decoder = sharp(bytes, {
      failOn: "warning",
      limitInputPixels: CONTENT_IMAGE_LIMITS.pixels,
    });
    const metadata = await decoder.metadata();
    if (
      metadata.format !== expectedFormat ||
      !metadata.width ||
      !metadata.height ||
      metadata.width > CONTENT_IMAGE_LIMITS.dimension ||
      metadata.height > CONTENT_IMAGE_LIMITS.dimension ||
      (metadata.pages ?? 1) !== 1
    )
      throw new Error(
        `Unsupported image format/dimensions/animation: ${relative}`,
      );
    await decoder.raw().toBuffer(); // Force complete pixel decoding, not merely a header probe.
    const hash = sha256(bytes);
    if (sha256(await readFile(await localPath(project, relative))) !== hash)
      throw new Error("Image changed during QA");
    images.push({
      path: relative,
      sha256: hash,
      bytes: bytes.length,
      format: metadata.format as CreatorImageQa["format"],
      width: metadata.width,
      height: metadata.height,
      decoded: true,
    });
  }
  return CreatorContentQaSchema.parse({
    schemaVersion: 1,
    mediaKind: draft.mediaKind,
    payloadSha256: contentFingerprint(draft, preset, images),
    images,
  });
}
/** Offline re-plan: compare exact paths/order and hashes to the full-decode evidence. */
export async function checkContentQa(
  project: string,
  draft: Draft,
  preset: Preset,
  qa: CreatorContentQa,
): Promise<void> {
  if (
    qa.mediaKind !== draft.mediaKind ||
    JSON.stringify(qa.images.map((item) => item.path)) !==
      JSON.stringify(contentPaths(draft, preset))
  )
    throw new Error("QA image choices/mode changed");
  for (const image of qa.images)
    if (
      sha256(await readFile(await localPath(project, image.path))) !==
      image.sha256
    )
      throw new Error("QA image hash changed");
  if (qa.payloadSha256 !== contentFingerprint(draft, preset, qa.images))
    throw new Error("QA copy/profile/ordered media changed");
}
