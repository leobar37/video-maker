import { describe, expect, test } from "bun:test";
import {
  mkdtemp,
  mkdir,
  writeFile,
  readFile,
  rm,
  symlink,
  copyFile,
  readdir,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { sha256File } from "@videomaker/core";
import { bunProcessRunner } from "@videomaker/providers";
import { probeOriginal } from "@videomaker/cli/editing";
import type { CreatorPlatform } from "@videomaker/schemas";
import { createProjectContextService } from "../src/server/projects/context";
import { createProjectMediaService } from "../src/server/projects/media";
import type { ProjectContextService } from "../src/server/projects/context";
import type { ProjectMediaService } from "../src/server/projects/media";

async function isolated<T>(
  run: (fixture: {
    root: string;
    context: ProjectContextService;
    media: ProjectMediaService;
  }) => Promise<T>,
) {
  const root = await mkdtemp(path.join(tmpdir(), "content-media-"));
  try {
    const context = createProjectContextService(root);
    await context.createProject({ id: "post", name: "Editorial post" });
    await mkdir(path.join(root, "imports"), { recursive: true });
    return await run({
      root,
      context,
      media: createProjectMediaService(context),
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
const image = {
  projectId: "post",
  altText: "A locally designed editorial graphic, not a photo.",
  headline: "Useful ideas",
  support: "Clear evidence. Human review.",
  attribution: "Editorial desk",
  platforms: [
    "twitter",
    "linkedin",
    "facebook",
    "instagram",
    "tiktok",
    "youtube",
  ] as CreatorPlatform[],
};

describe("immutable safe content images", () => {
  test(
    "graphic variants have exact dimensions, editable escaped sources and deterministic reuse",
    () =>
      isolated(async ({ root, media }) => {
        const asset = await media.addImage(image);
        expect(asset.origin).toBe("graphic");
        const dimensions: Record<CreatorPlatform, [number, number]> = {
          twitter: [1200, 675],
          linkedin: [1200, 627],
          facebook: [1200, 630],
          instagram: [1080, 1350],
          tiktok: [1080, 1920],
          youtube: [1280, 720],
        };
        for (const platform of image.platforms) {
          const file = await media.getImageFile(
            "post",
            asset.assetId,
            platform,
          );
          expect([file.width, file.height]).toEqual(dimensions[platform]);
          expect(file.bytes).toBeLessThan(5 * 1024 * 1024);
          const svg = await readFile(
            path.join(root, path.dirname(file.file), `${platform}.svg`),
            "utf8",
          );
          expect(svg).toContain('font-weight="700"');
          expect(svg).toContain("Useful");
          expect(svg).toContain('font-family="DejaVu Sans"');
          expect(svg).not.toContain("<image");
          const decoded = await sharp(path.join(root, file.file))
            .raw()
            .toBuffer({ resolveWithObject: true });
          expect(decoded.info.width).toBe(file.width);
          expect(decoded.info.height).toBe(file.height);
          // Non-background pixels in the main content region prove actual glyph rendering.
          const region = await sharp(path.join(root, file.file))
            .extract({
              left: 80,
              top: Math.round(file.height * 0.25),
              width: file.width - 160,
              height: Math.round(file.height * 0.5),
            })
            .stats();
          expect(region.channels[0]!.stdev).toBeGreaterThan(10);
          expect(
            await media.resolveMedia([
              "post",
              asset.assetId,
              `${platform}.png`,
            ]),
          ).toEqual({
            absolutePath: path.join(root, file.file),
            mediaType: "image/png",
          });
        }
        const reused = await media.addImage(image);
        expect(reused).toEqual(asset);
        const escaped = await media.addImage({
          ...image,
          headline: "<Safe & true>",
          support: '"No logo"',
          platforms: ["twitter"],
        });
        const svg = await readFile(
          path.join(root, path.dirname(escaped.original.file), "twitter.svg"),
          "utf8",
        );
        expect(svg).toContain("&lt;Safe");
        expect(svg).toContain("&amp;");
        expect(svg).not.toContain("<Safe");
        expect(
          await media.resolveMedia(["post", asset.assetId, "twitter.svg"]),
        ).toBeNull();
        expect(
          await media.resolveMedia(["post", asset.assetId, "recipe.json"]),
        ).toBeNull();
        expect(
          await media.resolveMedia(["post", asset.assetId, "../original.png"]),
        ).toBeNull();
      }),
    120_000,
  );
  test("text that cannot fit fails without promoted assets", () =>
    isolated(async ({ root, media }) => {
      await expect(
        media.addImage({
          ...image,
          headline: "W".repeat(180),
          platforms: ["twitter"],
        }),
      ).rejects.toThrow("does not fit");
      const directory = path.join(root, "projects/post/editorial/media");
      expect(
        (await readdir(directory)).filter((name) => name.startsWith("asset-")),
      ).toEqual([]);
    }));
  test(
    "JPEG and WebP originals remain byte-exact and known output extensions resolve",
    () =>
      isolated(async ({ root, media }) => {
        for (const format of ["jpeg", "webp"] as const) {
          const bytes = await sharp({
              create: {
                width: 80,
                height: 60,
                channels: 3,
                background: "#abc123",
              },
            })
              .toFormat(format)
              .toBuffer(),
            name = `source.${format === "jpeg" ? "jpg" : "webp"}`;
          await writeFile(path.join(root, "imports", name), bytes);
          const asset = await media.addImage({
            projectId: "post",
            file: `imports/${name}`,
            altText: "Existing bitmap",
            platforms: ["twitter"],
          });
          expect(asset.original.mediaType).toBe(`image/${format}`);
          expect(await readFile(path.join(root, asset.original.file))).toEqual(
            bytes,
          );
          expect(
            await media.resolveMedia([
              "post",
              asset.assetId,
              `original.${format === "jpeg" ? "jpg" : "webp"}`,
            ]),
          ).not.toBeNull();
          expect(
            await media.resolveMedia(["post", asset.assetId, "original.png"]),
          ).toBeNull();
        }
      }),
    120_000,
  );
  test(
    "contain preserves complete bitmap and explicit cover respects focus",
    () =>
      isolated(async ({ root, media }) => {
        const red = await sharp({
            create: {
              width: 100,
              height: 100,
              channels: 3,
              background: "#ff0000",
            },
          })
            .png()
            .toBuffer(),
          blue = await sharp({
            create: {
              width: 100,
              height: 100,
              channels: 3,
              background: "#0000ff",
            },
          })
            .png()
            .toBuffer();
        const bytes = await sharp({
          create: {
            width: 200,
            height: 100,
            channels: 3,
            background: "#000000",
          },
        })
          .composite([
            { input: red, left: 0, top: 0 },
            { input: blue, left: 100, top: 0 },
          ])
          .png()
          .toBuffer();
        await writeFile(path.join(root, "imports/source.png"), bytes);
        const base = {
          projectId: "post",
          file: "imports/source.png",
          altText: "Red left, blue right",
          platforms: ["instagram"] as CreatorPlatform[],
          background: "#00ff00",
        };
        const contained = await media.addImage(base);
        expect(
          await readFile(path.join(root, contained.original.file)),
        ).toEqual(bytes);
        expect(contained.sourceSha256).toBe(
          await sha256File(path.join(root, "imports/source.png")),
        );
        const sample = async (file: string, left: number, top: number) => {
          const data = await sharp(path.join(root, file))
            .extract({ left, top, width: 1, height: 1 })
            .removeAlpha()
            .raw()
            .toBuffer();
          return [...data];
        };
        expect(
          await sample(contained.variants.instagram!.file, 500, 20),
        ).toEqual([0, 255, 0]);
        expect(
          await sample(contained.variants.instagram!.file, 100, 675),
        ).toEqual([255, 0, 0]);
        expect(
          await sample(contained.variants.instagram!.file, 980, 675),
        ).toEqual([0, 0, 255]);
        const left = await media.addImage({ ...base, fit: "cover", focusX: 0 });
        const right = await media.addImage({
          ...base,
          fit: "cover",
          focusX: 100,
        });
        expect(await sample(left.variants.instagram!.file, 540, 675)).toEqual([
          255, 0, 0,
        ]);
        expect(await sample(right.variants.instagram!.file, 540, 675)).toEqual([
          0, 0, 255,
        ]);
      }),
    120_000,
  );
  test("rejects unsafe paths, fake bitmap/SVG, symlinks, animation and truncation", () =>
    isolated(async ({ root, media }) => {
      const bytes = await sharp({
        create: { width: 64, height: 64, channels: 3, background: "#123456" },
      })
        .png()
        .toBuffer();
      await writeFile(path.join(root, "imports/good.png"), bytes);
      await writeFile(
        path.join(root, "imports/fake.png"),
        '<svg xmlns="http://www.w3.org/2000/svg"><image href="https://example.com/x"/></svg>',
      );
      await symlink(
        path.join(root, "imports/good.png"),
        path.join(root, "imports/link.png"),
      );
      for (const file of [
        "/etc/passwd",
        "imports/../imports/good.png",
        "imports/.env.png",
        "imports/.ssh/id.png",
        "imports/secrets.png",
        "projects/other/sources/a.png",
        "https://example.com/a.png",
        "imports/fake.png",
        "imports/link.png",
        "imports/good.svg",
      ])
        await expect(
          media.addImage({
            projectId: "post",
            file,
            altText: "Image",
            platforms: ["twitter"],
          }),
        ).rejects.toThrow();
      await writeFile(
        path.join(root, "imports/truncated.png"),
        bytes.subarray(0, 40),
      );
      await expect(
        media.addImage({
          projectId: "post",
          file: "imports/truncated.png",
          altText: "Image",
          platforms: ["twitter"],
        }),
      ).rejects.toThrow();
      const apngChunk = Buffer.alloc(20);
      apngChunk.writeUInt32BE(8, 0);
      apngChunk.write("acTL", 4);
      await writeFile(
        path.join(root, "imports/animated.png"),
        Buffer.concat([bytes.subarray(0, 33), apngChunk, bytes.subarray(33)]),
      );
      await expect(
        media.addImage({
          projectId: "post",
          file: "imports/animated.png",
          altText: "Image",
          platforms: ["twitter"],
        }),
      ).rejects.toThrow("Animated");
    }));
  test(
    "concurrent reuse is immutable; changed sources get new identities; changed outputs are never overwritten",
    () =>
      isolated(async ({ root, media, context }) => {
        const filename = path.join(root, "imports/source.png");
        await sharp({
          create: { width: 32, height: 32, channels: 3, background: "#ff0000" },
        })
          .png()
          .toFile(filename);
        const input = {
          projectId: "post",
          file: "imports/source.png",
          altText: "Original bitmap",
          platforms: ["twitter"] as CreatorPlatform[],
        };
        const [a, b] = await Promise.all([
          media.addImage(input),
          createProjectMediaService(context).addImage(input),
        ]);
        expect(a).toEqual(b);
        await writeFile(path.join(root, a.variants.twitter!.file), "tampered");
        await expect(media.addImage(input)).rejects.toThrow("changed");
        expect(
          await readFile(path.join(root, a.variants.twitter!.file), "utf8"),
        ).toBe("tampered");
        await sharp({
          create: { width: 32, height: 32, channels: 3, background: "#0000ff" },
        })
          .png()
          .toFile(filename);
        const next = await media.addImage(input);
        expect(next.assetId).not.toBe(a.assetId);
        expect(
          await readFile(path.join(root, a.variants.twitter!.file), "utf8"),
        ).toBe("tampered");
      }),
    120_000,
  );
});

async function videoFixture(
  root: string,
  context: ProjectContextService,
  captions = true,
) {
  const original = "imports/master.mp4",
    editionFile = "projects/video/editing/editions/clean/master.mp4",
    clipFile = "projects/video/editing/clips/excerpt.mp4";
  await mkdir(path.dirname(path.join(root, editionFile)), { recursive: true });
  await mkdir(path.dirname(path.join(root, clipFile)), { recursive: true });
  const generated = await bunProcessRunner.run("ffmpeg", [
    "-nostdin",
    "-v",
    "error",
    "-n",
    "-f",
    "lavfi",
    "-i",
    "testsrc2=size=320x180:rate=30:duration=2",
    "-f",
    "lavfi",
    "-i",
    "sine=frequency=440:sample_rate=48000:duration=2",
    "-c:v",
    "libx264",
    "-pix_fmt",
    "yuv420p",
    "-c:a",
    "aac",
    "-ac",
    "2",
    path.join(root, original),
  ]);
  expect(generated.code, generated.stderr).toBe(0);
  await copyFile(path.join(root, original), path.join(root, editionFile));
  const cut = await bunProcessRunner.run("ffmpeg", [
    "-nostdin",
    "-v",
    "error",
    "-n",
    "-ss",
    "1",
    "-i",
    path.join(root, editionFile),
    "-t",
    "1",
    "-c:v",
    "libx264",
    "-pix_fmt",
    "yuv420p",
    "-c:a",
    "aac",
    "-ac",
    "2",
    path.join(root, clipFile),
  ]);
  expect(cut.code, cut.stderr).toBe(0);
  const hash = await sha256File(path.join(root, original)),
    clipHash = await sha256File(path.join(root, clipFile)),
    probe = await probeOriginal(path.join(root, original), bunProcessRunner),
    now = new Date().toISOString();
  const transcriptPath =
    "projects/video/editing/editions/clean/transcript.json";
  if (captions)
    await writeFile(
      path.join(root, transcriptPath),
      JSON.stringify({
        schemaVersion: 1,
        words: [
          { word: "Excluded", start: 0.1, end: 0.4 },
          { word: "Exact", start: 1.1, end: 1.4 },
          { word: "clock", start: 1.5, end: 1.8 },
        ],
      }),
    );
  await context.videos.saveWorkflow({
    schemaVersion: 1,
    projectId: "video",
    title: "Video",
    source: {
      importId: "fixture",
      target: "local",
      root: "imports",
      relPath: "master.mp4",
      localPath: original,
      sha256: hash,
      probe,
    },
    currentRevisionId: "approved",
    approvedEditionId: "clean",
    publicationProjectPaths: [],
  });
  await context.videos.saveEdition("video", {
    schemaVersion: 1,
    editionId: "clean",
    revisionId: "approved",
    parentSourceSha256: hash,
    edlDigest: "a".repeat(64),
    file: editionFile,
    sha256: hash,
    probe,
    approvedAt: now,
    ...(captions ? { transcriptPath } : {}),
  });
  await context.videos.saveClip("video", {
    schemaVersion: 1,
    clipId: "excerpt",
    editionId: "clean",
    parentEditionSha256: hash,
    title: "Excerpt",
    startFrame: 30,
    endFrame: 60,
    file: clipFile,
    cover: "unused.jpg",
    sha256: clipHash,
    createdAt: now,
    framing: "original",
    subtitles: false,
  });
  await context.attachSource({ projectId: "post", videoProjectId: "video" });
  return { hash, clipHash, original, editionFile, clipFile };
}
const render = {
  projectId: "post",
  altText: "Finished clean-derived vertical clip",
  recipe: {
    kind: "edited-clip" as const,
    source: {
      videoProjectId: "video",
      kind: "clip" as const,
      artifactId: "excerpt",
    },
    layout: "blur" as const,
    captions: false,
    normalizeAudio: false,
    width: 180,
    height: 320,
  },
};
describe("finished clean-derived clip media", () => {
  test(
    "actual render preserves exact frame clock, original audio, lineage and masters; history remains reviewable but stale publication fails",
    () =>
      isolated(async ({ root, context, media }) => {
        const source = await videoFixture(root, context);
        const asset = await media.renderEditedClip(render);
        expect(asset.origin).toBe("edited-clip");
        expect(asset.original.file).not.toBe(source.clipFile);
        expect(asset.parentEditionSha256).toBe(source.hash);
        expect(asset.parentClipSha256).toBe(source.clipHash);
        const output = await probeOriginal(
          path.join(root, asset.original.file),
          bunProcessRunner,
        );
        expect([output.width, output.height, output.durationFrames]).toEqual([
          180, 320, 30,
        ]);
        expect(output.durationSec).toBeCloseTo(1, 2);
        expect(output.audioStreams).toBe(1);
        const audioHash = async (file: string) => {
          const result = await bunProcessRunner.run("ffmpeg", [
            "-nostdin",
            "-v",
            "error",
            "-i",
            path.join(root, file),
            "-map",
            "0:a:0",
            "-c:a",
            "copy",
            "-f",
            "hash",
            "-hash",
            "sha256",
            "-",
          ]);
          expect(result.code, result.stderr).toBe(0);
          return result.stdout;
        };
        expect(await audioHash(asset.original.file)).toBe(
          await audioHash(source.clipFile),
        );
        for (const file of [source.original, source.editionFile])
          expect(await sha256File(path.join(root, file))).toBe(source.hash);
        expect(await sha256File(path.join(root, source.clipFile))).toBe(
          source.clipHash,
        );
        const captioned = await media.renderEditedClip({
          ...render,
          recipe: {
            ...render.recipe,
            layout: "crop",
            captions: true,
            normalizeAudio: true,
          },
        });
        expect(captioned.assetId).not.toBe(asset.assetId);
        expect(
          captioned.recipe.kind === "edited-clip" && captioned.recipe.captions,
        ).toBe(true);
        const ass = await readFile(
          path.join(
            root,
            path.dirname(captioned.original.file),
            "captions.ass",
          ),
          "utf8",
        );
        expect(ass).toContain("Exact");
        expect(ass).not.toContain("Excluded");
        expect(ass).toContain("0:00:00.10");
        expect(await media.renderEditedClip(render)).toEqual(asset);
        expect(await media.getVideoFile("post", asset.assetId)).toEqual(
          asset.original,
        );
        expect(captioned.captionTranscriptSha256).toMatch(/^[a-f0-9]{64}$/);
        await writeFile(
          path.join(
            root,
            "projects/video/editing/editions/clean/transcript.json",
          ),
          JSON.stringify({
            schemaVersion: 1,
            words: [
              { word: "Updated", start: 1.1, end: 1.4 },
              { word: "clock", start: 1.5, end: 1.8 },
            ],
          }),
        );
        await expect(
          media.verifyAsset("post", captioned.assetId),
        ).rejects.toThrow("caption transcript changed");
        expect(
          await media.resolveMedia(["post", captioned.assetId, "original.mp4"]),
        ).not.toBeNull();
        const updated = await media.renderEditedClip({
          ...render,
          recipe: {
            ...render.recipe,
            layout: "crop",
            captions: true,
            normalizeAudio: true,
          },
        });
        expect(updated.assetId).not.toBe(captioned.assetId);
        const workflow = (await context.videos.readWorkflow("video"))!;
        await context.videos.saveWorkflow({
          ...workflow,
          approvedEditionId: null,
        });
        await expect(media.verifyAsset("post", asset.assetId)).rejects.toThrow(
          "approved",
        );
        expect(
          await media.resolveMedia(["post", asset.assetId, "original.mp4"]),
        ).toEqual({
          absolutePath: path.join(root, asset.original.file),
          mediaType: "video/mp4",
        });
      }),
    120_000,
  );
  test(
    "missing clip-clock captions, non-clip fallback, odd dimensions and absent approval fail closed",
    () =>
      isolated(async ({ root, context, media }) => {
        await videoFixture(root, context, false);
        await expect(
          media.renderEditedClip({
            ...render,
            recipe: { ...render.recipe, captions: true },
          }),
        ).rejects.toThrow("exact clip-clock");
        await expect(
          media.renderEditedClip({
            ...render,
            recipe: {
              ...render.recipe,
              source: {
                ...render.recipe.source,
                kind: "edition",
                artifactId: "clean",
              },
            },
          }),
        ).rejects.toThrow("raw/master fallback");
        await expect(
          media.renderEditedClip({
            ...render,
            recipe: { ...render.recipe, width: 181 },
          }),
        ).rejects.toThrow("even");
        await context.createProject({
          id: "unassociated",
          name: "No associated video",
        });
        await expect(
          media.renderEditedClip({ ...render, projectId: "unassociated" }),
        ).rejects.toThrow("associated");
        await expect(
          media.renderEditedClip({
            ...render,
            recipe: {
              ...render.recipe,
              source: { ...render.recipe.source, artifactId: "missing" },
            },
          }),
        ).rejects.toThrow("approved");
        const workflow = (await context.videos.readWorkflow("video"))!;
        await context.videos.saveWorkflow({
          ...workflow,
          approvedEditionId: null,
        });
        await expect(media.renderEditedClip(render)).rejects.toThrow(
          "approved",
        );
      }),
    120_000,
  );
  test(
    "publication verifies approved parent bytes independently of historical output",
    () =>
      isolated(async ({ root, context, media }) => {
        const source = await videoFixture(root, context);
        const asset = await media.renderEditedClip(render);
        await writeFile(
          path.join(root, source.editionFile),
          "changed parent master",
        );
        await expect(media.verifyAsset("post", asset.assetId)).rejects.toThrow(
          "hash mismatch",
        );
        await expect(media.renderEditedClip(render)).rejects.toThrow(
          "hash mismatch",
        );
        expect(
          await media.resolveMedia(["post", asset.assetId, "original.mp4"]),
        ).not.toBeNull();
        expect(await sha256File(path.join(root, source.original))).toBe(
          source.hash,
        );
        expect(await sha256File(path.join(root, source.clipFile))).toBe(
          source.clipHash,
        );
      }),
    120_000,
  );
  test(
    "approved contextual corrections feed captions without rewriting transcript or master",
    () =>
      isolated(async ({ root, context, media }) => {
        const source = await videoFixture(root, context),
          transcriptFile = path.join(
            root,
            "projects/video/editing/editions/clean/transcript.json",
          ),
          transcriptHash = await sha256File(transcriptFile);
        const correction = {
          id: "fix-word",
          videoProjectId: "video",
          kind: "clip" as const,
          artifactId: "excerpt",
          startSec: 0.1,
          endSec: 0.4,
          originalText: "Exact",
          replacement: "Reviewed",
          reason: "Human reviewed spelling",
          approved: true,
        };
        await context.updateContext({
          projectId: "post",
          corrections: [correction],
        });
        const asset = await media.renderEditedClip({
          ...render,
          recipe: { ...render.recipe, captions: true },
        });
        const ass = await readFile(
          path.join(root, path.dirname(asset.original.file), "captions.ass"),
          "utf8",
        );
        expect(ass).toContain("Reviewed");
        expect(ass).not.toContain("Exact");
        expect(await sha256File(transcriptFile)).toBe(transcriptHash);
        expect(await sha256File(path.join(root, source.editionFile))).toBe(
          source.hash,
        );
        await media.verifyAsset("post", asset.assetId);
        await context.updateContext({
          projectId: "post",
          corrections: [{ ...correction, approved: false }],
        });
        await expect(media.verifyAsset("post", asset.assetId)).rejects.toThrow(
          "caption transcript changed",
        );
      }),
    120_000,
  );
});
