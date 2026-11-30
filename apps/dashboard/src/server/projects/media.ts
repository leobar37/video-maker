import { randomUUID, createHash } from "node:crypto";
import {
  mkdir,
  readFile,
  writeFile,
  rename,
  rm,
  stat,
  copyFile,
} from "node:fs/promises";
import { constants } from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { z } from "zod";
import { sha256File, sha256Json } from "@videomaker/core";
import { bunProcessRunner } from "@videomaker/providers";
import { probeOriginal } from "@videomaker/cli/editing";
import {
  ContentCommandSchemas,
  ContentImageRecipeSchema,
  ContentMediaAssetSchema,
} from "@videomaker/schemas";
import type {
  ContentMediaAsset,
  ContentFile,
  CreatorPlatform,
} from "@videomaker/schemas";
import { assertVideoId } from "../../../../../packages/dashboard/src/video-workflow";
import {
  buildCutFilter,
  buildAssSubtitles,
} from "../../../../../packages/cli/src/pipeline/clip-cut";
import type { ProjectContextService } from "./context";
export interface ProjectMediaService {
  addImage(
    input: z.input<typeof ContentCommandSchemas.image>,
  ): Promise<ContentMediaAsset>;
  renderEditedClip(
    input: z.input<typeof ContentCommandSchemas.render>,
  ): Promise<ContentMediaAsset>;
  getImageFile(
    projectId: string,
    assetId: string,
    platform: CreatorPlatform,
  ): Promise<ContentFile>;
  getVideoFile(projectId: string, assetId: string): Promise<ContentFile>;
  verifyAsset(
    projectId: string,
    assetId: string,
    platform?: CreatorPlatform,
  ): Promise<void>;
  resolveMedia(
    parts: string[],
  ): Promise<{ absolutePath: string; mediaType: string } | null>;
}

const sizes: Record<CreatorPlatform, [number, number]> = {
  twitter: [1200, 675],
  linkedin: [1200, 627],
  facebook: [1200, 630],
  instagram: [1080, 1350],
  tiktok: [1080, 1920],
  youtube: [1280, 720],
};
const maxPixels = 40_000_000,
  maxVariantBytes = 5 * 1024 * 1024,
  maxSourceBytes = 50 * 1024 * 1024;
const xml = (text: string) =>
  text.replace(
    /[&<>"']/g,
    (c) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&apos;",
      })[c]!,
  );
const extension = (type: ContentFile["mediaType"]) =>
  ({
    "image/png": "png",
    "image/jpeg": "jpg",
    "image/webp": "webp",
    "video/mp4": "mp4",
  })[type];
function magic(bytes: Buffer) {
  if (
    bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
  )
    return "image/png" as const;
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255)
    return "image/jpeg" as const;
  if (
    bytes.toString("ascii", 0, 4) === "RIFF" &&
    bytes.toString("ascii", 8, 12) === "WEBP"
  )
    return "image/webp" as const;
  throw new Error("Only decoded PNG, JPEG and WebP bitmaps are allowed.");
}
async function bitmap(bytes: Buffer, limit = maxSourceBytes) {
  if (bytes.length > limit || !bytes.length)
    throw new Error("Image byte limit exceeded.");
  const mediaType = magic(bytes),
    image = sharp(bytes, {
      limitInputPixels: maxPixels,
      failOn: "warning",
      animated: true,
    });
  // libvips can expose only the first APNG frame; reject animation chunks explicitly.
  if (mediaType === "image/png") {
    for (let offset = 8; offset + 12 <= bytes.length; ) {
      const length = bytes.readUInt32BE(offset),
        kind = bytes.toString("ascii", offset + 4, offset + 8);
      if (kind === "acTL")
        throw new Error("Animated PNG attachments are not allowed.");
      if (offset + length + 12 > bytes.length)
        throw new Error("Truncated PNG chunk.");
      offset += length + 12;
    }
  }
  const meta = await image.metadata();
  if (
    (meta.pages ?? 1) !== 1 ||
    !meta.width ||
    !meta.height ||
    meta.width * meta.height > maxPixels
  )
    throw new Error("Image must be a single frame within the pixel limit.");
  if (
    (
      { png: "image/png", jpeg: "image/jpeg", webp: "image/webp" } as Record<
        string,
        string
      >
    )[meta.format ?? ""] !== mediaType
  )
    throw new Error("Image signature and decoder disagree.");
  await image.raw().toBuffer();
  return { mediaType, width: meta.width, height: meta.height };
}
// Conservative character advances reserve space even for wide uppercase glyphs.
function lines(text: string, font: number, width: number) {
  const result: string[] = [];
  let line = "";
  const advance = (value: string) =>
    [...value].reduce(
      (sum, char) =>
        sum +
        (/[MWmw@%]/.test(char) ? 1.05 : char.charCodeAt(0) > 127 ? 1.2 : 0.78) *
          font,
      0,
    );
  for (const word of text.split(/\s+/).filter(Boolean)) {
    if (advance(word) > width)
      throw new Error("Graphic text does not fit; use shorter wording.");
    const next = line ? `${line} ${word}` : word;
    if (advance(next) > width) {
      result.push(line);
      line = word;
    } else line = next;
  }
  if (line) result.push(line);
  return result;
}
function graphic(
  recipe: z.infer<typeof ContentImageRecipeSchema>,
  width: number,
  height: number,
) {
  const margin = Math.round(width * 0.08),
    usable = width - 2 * margin;
  const font = Math.round(Math.min(width * 0.07, height * 0.105)),
    supportFont = Math.round(font * 0.43);
  const title = lines(recipe.headline!, font, usable),
    support = lines(recipe.support ?? "", supportFont, usable);
  const titleHeight = title.length * font * 1.2,
    supportHeight = support.length * supportFont * 1.5;
  if (titleHeight + supportHeight + font * 0.8 > height * 0.69)
    throw new Error("Graphic headline/support does not fit this aspect ratio.");
  const attribution = lines(
    recipe.attribution ?? "",
    Math.round(font * 0.3),
    usable,
  );
  if (attribution.length > 2)
    throw new Error("Graphic attribution does not fit.");
  const top = Math.round(
    (height - titleHeight - supportHeight - font * 0.8) / 2,
  );
  const text = (
    items: string[],
    size: number,
    y: number,
    color: string,
    weight: number,
    leading: number,
  ) =>
    items
      .map(
        (line, i) =>
          `<text x="${margin}" y="${Math.round(y + i * size * leading)}" font-family="DejaVu Sans" font-size="${size}" font-weight="${weight}" fill="${color}">${xml(line)}</text>`,
      )
      .join("");
  const rgb = recipe.background
    .slice(1)
    .match(/../g)!
    .map((value) => {
      const component = parseInt(value, 16) / 255;
      return component <= 0.04045
        ? component / 12.92
        : ((component + 0.055) / 1.055) ** 2.4;
    });
  const light = rgb[0]! * 0.2126 + rgb[1]! * 0.7152 + rgb[2]! * 0.0722 > 0.179;
  const foreground = light ? "#000000" : "#ffffff",
    secondary = foreground;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><rect width="${width}" height="${height}" fill="${recipe.background}"/><rect x="${margin}" y="${Math.round(height * 0.1)}" width="${Math.round(width * 0.12)}" height="8" fill="${recipe.accent ?? "#7dd3fc"}"/>${text(title, font, top + font, foreground, 700, 1.2)}${text(support, supportFont, top + titleHeight + font * 0.8, secondary, 400, 1.5)}${text(attribution, Math.round(font * 0.3), height - margin * 0.65 - attribution.length * font * 0.4, foreground, 400, 1.3)}</svg>`;
}
function assetIdentity(
  asset: Pick<
    ContentMediaAsset,
    | "sourceSha256"
    | "recipe"
    | "variants"
    | "altText"
    | "parentEditionId"
    | "parentEditionSha256"
    | "parentClipSha256"
    | "captionTranscriptSha256"
  >,
) {
  return `asset-${sha256Json({ version: 1, source: asset.sourceSha256 ?? null, recipe: asset.recipe, platforms: Object.keys(asset.variants).sort(), altText: asset.altText, parentEditionId: asset.parentEditionId ?? null, parentEditionSha256: asset.parentEditionSha256 ?? null, parentClipSha256: asset.parentClipSha256 ?? null, captionTranscriptSha256: asset.captionTranscriptSha256 ?? null }).slice(0, 32)}`;
}
export function createProjectMediaService(
  context: ProjectContextService,
): ProjectMediaService {
  const { repository, videos } = context;
  async function lineage(
    projectId: string,
    source: { videoProjectId: string; kind: string; artifactId: string },
  ) {
    if (source.kind !== "clip")
      throw new Error(
        "Finished variants require an existing clean-derived clip; raw/master fallback is forbidden.",
      );
    const current = await context.currentContext(projectId);
    if (!current.videoProjectIds.includes(source.videoProjectId))
      throw new Error("Video is not associated with this content project.");
    const workflow = await videos.readWorkflow(source.videoProjectId);
    const clip = (await videos.listClips(source.videoProjectId)).find(
      (c) => c.clipId === source.artifactId,
    );
    if (!workflow || !clip || workflow.approvedEditionId !== clip.editionId)
      throw new Error("Clip parent is not the current approved edition.");
    const edition = await videos.readEdition(
      source.videoProjectId,
      clip.editionId,
    );
    if (
      !edition?.approvedAt ||
      edition.revisionId !== workflow.currentRevisionId ||
      edition.sha256 !== clip.parentEditionSha256 ||
      edition.parentSourceSha256 !== workflow.source.sha256
    )
      throw new Error("Clip approval/source lineage is stale.");
    for (const [file, hash] of [
      [clip.file, clip.sha256],
      [edition.file, edition.sha256],
      [workflow.source.localPath, workflow.source.sha256],
    ])
      if ((await sha256File(await repository.absolute(file!))) !== hash)
        throw new Error("Clip/edition/source hash mismatch.");
    return { clip, edition };
  }
  async function checkFile(
    asset: ContentMediaAsset,
    file: ContentFile,
    slot: string,
    publication = false,
  ) {
    const expected = `${repository.base(asset.projectId)}/media/${asset.assetId}/${slot}.${extension(file.mediaType)}`;
    if (file.file !== expected)
      throw new Error("Unexpected media manifest path.");
    const absolute = await repository.absolute(file.file);
    if (
      (await sha256File(absolute)) !== file.sha256 ||
      (await stat(absolute)).size !== file.bytes
    )
      throw new Error("Media bytes changed after review.");
    if (file.mediaType === "video/mp4") {
      const probe = await probeOriginal(absolute, bunProcessRunner);
      if (
        probe.width !== file.width ||
        probe.height !== file.height ||
        Math.abs(probe.durationSec - (file.durationSec ?? 0)) > 1 / probe.fps
      )
        throw new Error("Video manifest does not match decoded output.");
      const decoded = await bunProcessRunner.run("ffmpeg", [
        "-nostdin",
        "-v",
        "error",
        "-xerror",
        "-i",
        absolute,
        "-f",
        "null",
        "-",
      ]);
      if (decoded.code !== 0)
        throw new Error("Video full-decode verification failed.");
    } else {
      const decoded = await bitmap(
        await readFile(absolute),
        publication ? maxVariantBytes : maxSourceBytes,
      );
      if (
        decoded.mediaType !== file.mediaType ||
        decoded.width !== file.width ||
        decoded.height !== file.height
      )
        throw new Error("Image manifest does not match decoded output.");
    }
  }
  async function requireAsset(projectId: string, assetId: string) {
    assertVideoId(projectId);
    assertVideoId(assetId);
    const asset = await repository.readAsset(projectId, assetId);
    if (
      !asset ||
      asset.projectId !== projectId ||
      asset.assetId !== assetId ||
      assetIdentity(asset) !== assetId
    )
      throw new Error("Media asset identity mismatch or missing asset.");
    return asset;
  }
  async function verifyAsset(
    projectId: string,
    assetId: string,
    platform?: CreatorPlatform,
  ) {
    const asset = await requireAsset(projectId, assetId);
    await checkFile(asset, asset.original, "original");
    if (
      asset.origin === "attachment" &&
      asset.original.sha256 !== asset.sourceSha256
    )
      throw new Error("Copied original source hash mismatch.");
    if (
      asset.origin === "graphic" &&
      (asset.recipe.kind !== "image" ||
        sha256Json({ graphic: asset.recipe, version: 1 }) !==
          asset.sourceSha256)
    )
      throw new Error("Graphic recipe/source identity mismatch.");
    for (const [network, file] of Object.entries(asset.variants))
      await checkFile(asset, file!, network, true);
    if (platform && !asset.variants[platform] && asset.kind === "image")
      throw new Error("No reviewed image variant for this platform.");
    if (asset.recipe.kind === "edited-clip") {
      const { clip, edition } = await lineage(projectId, asset.recipe.source);
      if (
        clip.sha256 !== asset.parentClipSha256 ||
        edition.editionId !== asset.parentEditionId ||
        edition.sha256 !== asset.parentEditionSha256
      )
        throw new Error("Finished clip lineage changed.");
      if (asset.recipe.captions) {
        const transcript = await context.correctedTranscript(
          projectId,
          asset.recipe.source,
        );
        if (
          !transcript.words.length ||
          sha256Json(transcript.words) !== asset.captionTranscriptSha256
        )
          throw new Error("Exact caption transcript changed after review.");
      }
    }
  }
  // Filesystem lock coordinates separate service instances without taking the project/context lock.
  async function produce(
    asset: ContentMediaAsset,
    render: (temporary: string, relative: string) => Promise<ContentMediaAsset>,
  ) {
    const parent = await repository.absolute(
      `${repository.base(asset.projectId)}/media`,
    );
    await mkdir(parent, { recursive: true });
    const lock = path.join(parent, `.${asset.assetId}.lock`);
    const deadline = Date.now() + 30 * 60 * 1000;
    for (;;) {
      try {
        await mkdir(lock);
        break;
      } catch (error) {
        if (
          !(
            error instanceof Error &&
            "code" in error &&
            error.code === "EEXIST"
          )
        )
          throw error;
        if (Date.now() > deadline)
          throw new Error("Media asset render lock timed out.");
        const { promise, resolve } = Promise.withResolvers<void>();
        setTimeout(resolve, 100);
        await promise;
      }
    }
    let temporary: string | undefined;
    try {
      const existing = await repository.readAsset(
        asset.projectId,
        asset.assetId,
      );
      if (existing) {
        await verifyAsset(asset.projectId, asset.assetId);
        return existing;
      }
      const relative = `${repository.base(asset.projectId)}/media/${asset.assetId}`;
      const destination = await repository.absolute(relative);
      try {
        await stat(destination);
        throw new Error(
          "Uncommitted media output exists; refusing to overwrite.",
        );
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
      temporary = await repository.absolute(
        `${repository.base(asset.projectId)}/media/.${asset.assetId}-${randomUUID()}`,
      );
      await mkdir(temporary);
      const result = ContentMediaAssetSchema.parse(
        await render(temporary, relative),
      );
      await rename(temporary, destination);
      temporary = undefined;
      return await repository.saveAsset(result);
    } finally {
      if (temporary) await rm(temporary, { recursive: true, force: true });
      await rm(lock, { recursive: true, force: true });
    }
  }
  async function addImage(
    raw: z.input<typeof ContentCommandSchemas.image>,
  ): Promise<ContentMediaAsset> {
    const input = ContentCommandSchemas.image.parse(raw);
    await context.requireProject(input.projectId);
    const platforms = [...new Set(input.platforms)].sort();
    const recipe = ContentImageRecipeSchema.parse({
      kind: "image",
      fit: input.fit,
      focusX: input.focusX,
      focusY: input.focusY,
      background: input.background,
      accent: input.accent,
      ...(input.headline !== undefined ? { headline: input.headline } : {}),
      ...(input.support !== undefined ? { support: input.support } : {}),
      ...(input.attribution !== undefined
        ? { attribution: input.attribution }
        : {}),
    });
    let bytes: Buffer | undefined,
      sourceFile: string | undefined,
      sourceSha256: string;
    if (input.file) {
      const allowed =
        input.file.startsWith("imports/") ||
        input.file.startsWith(`projects/${input.projectId}/sources/`);
      if (
        !allowed ||
        input.file
          .split("/")
          .some(
            (p) =>
              p.startsWith(".") || /^(secrets?|credentials?)(\.|$)/i.test(p),
          ) ||
        !/\.(png|jpe?g|webp)$/i.test(input.file)
      )
        throw new Error("Unsafe image attachment path.");
      sourceFile = input.file;
      const absolute = await repository.absolute(input.file);
      if (
        !(await stat(absolute)).isFile() ||
        (await stat(absolute)).size > maxSourceBytes
      )
        throw new Error("Image attachment is not a bounded regular file.");
      bytes = await readFile(absolute);
      await bitmap(bytes);
      sourceSha256 = await sha256File(absolute);
      // Hash the exact bytes read, not a racing subsequent read.
      if (createHash("sha256").update(bytes).digest("hex") !== sourceSha256)
        throw new Error("Source image changed while attaching.");
    } else sourceSha256 = sha256Json({ graphic: recipe, version: 1 });
    const stub = {
      schemaVersion: 1 as const,
      projectId: input.projectId,
      assetId: "pending",
      kind: "image" as const,
      origin: input.file ? ("attachment" as const) : ("graphic" as const),
      createdAt: new Date().toISOString(),
      altText: input.altText,
      original: {} as ContentFile,
      variants: Object.fromEntries(
        platforms.map((p) => [p, {}]),
      ) as ContentMediaAsset["variants"],
      recipe,
      sourceSha256,
      ...(sourceFile ? { sourceFile } : {}),
    };
    stub.assetId = assetIdentity(stub);
    return produce(stub, async (temporary, relative) => {
      const variants: ContentMediaAsset["variants"] = {};
      const record = async (name: string, data: Buffer) => {
        const decoded = await bitmap(
          data,
          name === "original" ? maxSourceBytes : maxVariantBytes,
        );
        const file = path.join(
          temporary,
          `${name}.${extension(decoded.mediaType)}`,
        );
        await writeFile(file, data, { flag: "wx" });
        return {
          ...decoded,
          file: `${relative}/${path.basename(file)}`,
          bytes: data.length,
          sha256: await sha256File(file),
        };
      };
      for (const platform of platforms) {
        const [width, height] = sizes[platform];
        let output: Buffer;
        if (bytes) {
          const oriented = await sharp(bytes).rotate().toBuffer();
          const meta = await sharp(oriented).metadata();
          if (recipe.fit === "cover") {
            const scale = Math.max(width / meta.width!, height / meta.height!),
              w = Math.max(width, Math.round(meta.width! * scale)),
              h = Math.max(height, Math.round(meta.height! * scale));
            output = await sharp(oriented)
              .resize(w, h)
              .extract({
                left: Math.round(((w - width) * recipe.focusX) / 100),
                top: Math.round(((h - height) * recipe.focusY) / 100),
                width,
                height,
              })
              .png()
              .toBuffer();
          } else
            output = await sharp(oriented)
              .resize(width, height, {
                fit: "contain",
                background: recipe.background,
              })
              .png()
              .toBuffer();
        } else {
          const svg = graphic(recipe, width, height);
          await writeFile(path.join(temporary, `${platform}.svg`), svg, {
            flag: "wx",
          });
          output = await sharp(Buffer.from(svg)).png().toBuffer();
        }
        variants[platform] = await record(platform, output);
      }
      const original = bytes
        ? await record("original", bytes)
        : await record(
            "original",
            await readFile(path.join(temporary, `${platforms[0]}.png`)),
          );
      await writeFile(
        path.join(temporary, "recipe.json"),
        JSON.stringify(recipe, null, 2),
        { flag: "wx" },
      );
      return { ...stub, original, variants };
    });
  }
  async function renderEditedClip(
    raw: z.input<typeof ContentCommandSchemas.render>,
  ): Promise<ContentMediaAsset> {
    const input = ContentCommandSchemas.render.parse(raw);
    await context.requireProject(input.projectId);
    const { recipe } = input;
    if (recipe.width % 2 || recipe.height % 2)
      throw new Error("Finished clip dimensions must be even.");
    const { clip, edition } = await lineage(input.projectId, recipe.source);
    const transcript = recipe.captions
      ? await context.correctedTranscript(input.projectId, recipe.source)
      : null;
    if (recipe.captions && !transcript?.words.length)
      throw new Error("Captions require the exact clip-clock transcript.");
    const stub: ContentMediaAsset = {
      schemaVersion: 1,
      projectId: input.projectId,
      assetId: "pending",
      kind: "video",
      origin: "edited-clip",
      createdAt: new Date().toISOString(),
      altText: input.altText,
      recipe,
      original: {} as ContentFile,
      variants: {},
      sourceFile: clip.file,
      sourceSha256: clip.sha256,
      parentEditionId: edition.editionId,
      parentEditionSha256: edition.sha256,
      parentClipSha256: clip.sha256,
      ...(transcript
        ? { captionTranscriptSha256: sha256Json(transcript.words) }
        : {}),
    };
    stub.assetId = assetIdentity(stub);
    return produce(stub, async (temporary, relative) => {
      const source = await repository.absolute(clip.file),
        copy = path.join(temporary, "input.mp4");
      await copyFile(source, copy, constants.COPYFILE_EXCL);
      if ((await sha256File(copy)) !== clip.sha256)
        throw new Error("Clip changed before rendering.");
      const probe = await probeOriginal(copy, bunProcessRunner);
      if (
        probe.durationFrames !== clip.endFrame - clip.startFrame ||
        Math.abs(probe.fps - edition.probe.fps) > 1e-7
      )
        throw new Error("Clip frame clock does not match approved parent.");
      let subtitlesPath: string | undefined;
      if (transcript) {
        if (
          transcript.words.some(
            (w) => w.end > probe.durationSec + 1 / probe.fps,
          )
        )
          throw new Error("Caption transcript exceeds exact clip clock.");
        if (transcript.words.some((w) => /[{}\\\u0000-\u001f]/.test(w.word)))
          throw new Error(
            "Exact caption text contains unsupported ASS control characters; refusing to alter it.",
          );
        subtitlesPath = path.join(temporary, "captions.ass");
        await writeFile(
          subtitlesPath,
          buildAssSubtitles(
            transcript.words.map((w) => ({
              t: w.start,
              end: w.end,
              text: w.word,
            })),
            {
              startSec: 0,
              endSec: probe.durationSec,
              width: recipe.width,
              height: recipe.height,
              fontSize: Math.round(recipe.width * 0.054),
              marginV: Math.round(recipe.height * 0.16),
            },
          ),
          { flag: "wx" },
        );
      }
      const filter = buildCutFilter({
        layout: recipe.layout,
        width: recipe.width,
        height: recipe.height,
        cropOffsetPercent: recipe.cropOffsetPercent,
        subtitlesPath,
        hasAudio: !!probe.audioStreams && recipe.normalizeAudio,
      });
      const output = path.join(temporary, "original.mp4");
      const args = [
        "-nostdin",
        "-hide_banner",
        "-loglevel",
        "error",
        "-i",
        copy,
        "-filter_complex_threads",
        "1",
        "-filter_complex",
        `${filter.filterComplex};[v]setsar=1[vout]`,
        ...filter.maps.map((value) => (value === "[v]" ? "[vout]" : value)),
      ];
      if (probe.audioStreams && !recipe.normalizeAudio)
        args.push("-map", "0:a:0", "-c:a", "copy");
      else if (probe.audioStreams)
        args.push(
          "-c:a",
          "aac",
          "-b:a",
          "192k",
          "-ar",
          "48000",
          "-ac",
          `${probe.channels}`,
        );
      else args.push("-an");
      args.push(
        "-c:v",
        "libx264",
        "-preset",
        "fast",
        "-crf",
        "20",
        "-pix_fmt",
        "yuv420p",
        "-fps_mode",
        "cfr",
        "-movflags",
        "+faststart",
        output,
      );
      const result = await bunProcessRunner.run("ffmpeg", args);
      if (result.code !== 0)
        throw new Error(`Finished clip render failed: ${result.stderr}`);
      const rendered = await probeOriginal(output, bunProcessRunner);
      const decode = await bunProcessRunner.run("ffmpeg", [
        "-nostdin",
        "-v",
        "error",
        "-xerror",
        "-i",
        output,
        "-f",
        "null",
        "-",
      ]);
      if (decode.code !== 0)
        throw new Error(`Finished clip decode QA failed: ${decode.stderr}`);
      if (
        rendered.width !== recipe.width ||
        rendered.height !== recipe.height ||
        rendered.durationFrames !== probe.durationFrames ||
        Math.abs(rendered.durationSec - probe.durationSec) > 1 / probe.fps ||
        rendered.audioStreams !== probe.audioStreams ||
        rendered.channels !== probe.channels ||
        (probe.audioStreams &&
          rendered.sampleRate !==
            (recipe.normalizeAudio ? 48000 : probe.sampleRate))
      )
        throw new Error("Finished clip frame/duration/audio QA failed.");
      await lineage(input.projectId, recipe.source);
      if (
        (await sha256File(source)) !== clip.sha256 ||
        (await sha256File(await repository.absolute(edition.file))) !==
          edition.sha256
      )
        throw new Error("Approved source changed during render.");
      if (transcript) {
        if (
          sha256Json(
            (await context.correctedTranscript(input.projectId, recipe.source))
              .words,
          ) !== stub.captionTranscriptSha256
        )
          throw new Error("Caption transcript changed during render.");
        await writeFile(
          path.join(temporary, "caption-transcript.json"),
          JSON.stringify(transcript, null, 2),
          { flag: "wx" },
        );
      }
      await rm(copy);
      await writeFile(
        path.join(temporary, "recipe.json"),
        JSON.stringify(recipe, null, 2),
        { flag: "wx" },
      );
      return {
        ...stub,
        original: {
          file: `${relative}/original.mp4`,
          mediaType: "video/mp4",
          sha256: await sha256File(output),
          bytes: (await stat(output)).size,
          width: rendered.width,
          height: rendered.height,
          durationSec: rendered.durationSec,
        },
      };
    });
  }
  async function getImageFile(
    projectId: string,
    assetId: string,
    platform: CreatorPlatform,
  ): Promise<ContentFile> {
    await verifyAsset(projectId, assetId, platform);
    const asset = await requireAsset(projectId, assetId);
    if (asset.kind !== "image" || !asset.variants[platform])
      throw new Error("Reviewed network image missing.");
    return asset.variants[platform]!;
  }
  async function getVideoFile(
    projectId: string,
    assetId: string,
  ): Promise<ContentFile> {
    await verifyAsset(projectId, assetId);
    const asset = await requireAsset(projectId, assetId);
    if (asset.kind !== "video")
      throw new Error("Finished video asset required.");
    return asset.original;
  }
  async function resolveMedia(
    parts: string[],
  ): Promise<{ absolutePath: string; mediaType: string } | null> {
    if (
      parts.length !== 3 ||
      !/^[a-z0-9][a-z0-9-]*$/.test(parts[0]) ||
      !/^asset-[a-f0-9]{32}$/.test(parts[1]) ||
      !/^(original|twitter|linkedin|facebook|instagram|tiktok|youtube)\.(png|jpg|webp|mp4)$/.test(
        parts[2],
      )
    )
      return null;
    const asset = await requireAsset(parts[0], parts[1]).catch(() => null);
    if (!asset) return null;
    const slot = parts[2].split(".")[0],
      file =
        slot === "original"
          ? asset.original
          : asset.variants[slot as CreatorPlatform];
    if (!file || parts[2] !== `${slot}.${extension(file.mediaType)}`)
      return null;
    // Historical review stays available after approval changes; byte integrity never relaxes.
    await checkFile(asset, file, slot);
    return {
      absolutePath: await repository.absolute(file.file),
      mediaType: file.mediaType,
    };
  }
  return {
    addImage,
    renderEditedClip,
    getImageFile,
    getVideoFile,
    verifyAsset,
    resolveMedia,
  };
}
