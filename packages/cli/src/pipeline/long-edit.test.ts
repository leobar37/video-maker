import { describe, expect, test } from "bun:test";
import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { SourceProbeSchema, VideoWorkflowSchema } from "@videomaker/schemas";
import {
  buildKeepTimeline,
  probeOriginal,
  remapTranscriptWords,
  renderCleanEdition,
  suggestPauseCuts,
  type ProcessRunner,
  type RemovalRange,
  type SourceProbe,
} from "./long-edit";

const probe: SourceProbe = {
  width: 320,
  height: 180,
  fps: 30,
  rationalFps: "30/1",
  durationSec: 10,
  durationFrames: 300,
  audioStreams: 1,
  sampleRate: 48000,
  channels: 1,
};
const cut = (
  startFrame: number,
  endFrame: number,
  extra: Partial<RemovalRange> = {},
): RemovalRange => ({
  id: "cut",
  startFrame,
  endFrame,
  reason: "pause",
  approved: true,
  ...extra,
});

describe("reviewed frame timeline", () => {
  test("10s minus [2,4) is 240 frames and remaps [6,6.5) to [4,4.5)", () => {
    const timeline = buildKeepTimeline(300, [cut(60, 120)]);
    expect(timeline).toEqual([
      {
        sourceStartFrame: 0,
        sourceEndFrameExclusive: 60,
        editStartFrame: 0,
        editEndFrameExclusive: 60,
      },
      {
        sourceStartFrame: 120,
        sourceEndFrameExclusive: 300,
        editStartFrame: 60,
        editEndFrameExclusive: 240,
      },
    ]);
    expect(
      remapTranscriptWords(
        [{ word: "hello", start: 6, end: 6.5 }],
        timeline,
        30,
      ),
    ).toEqual({
      words: [{ word: "hello", start: 4, end: 4.5 }],
      conflicts: [],
    });
  });
  test("overlaps and adjacent removals merge, one-frame keeps survive", () => {
    expect(
      buildKeepTimeline(300, [
        cut(30, 90),
        cut(60, 120),
        cut(120, 150),
        cut(151, 299),
      ]),
    ).toEqual([
      {
        sourceStartFrame: 0,
        sourceEndFrameExclusive: 30,
        editStartFrame: 0,
        editEndFrameExclusive: 30,
      },
      {
        sourceStartFrame: 150,
        sourceEndFrameExclusive: 151,
        editStartFrame: 30,
        editEndFrameExclusive: 31,
      },
      {
        sourceStartFrame: 299,
        sourceEndFrameExclusive: 300,
        editStartFrame: 31,
        editEndFrameExclusive: 32,
      },
    ]);
  });
  test("unapproved cuts and undo retain all frames", () => {
    expect(buildKeepTimeline(300, [])).toEqual(
      buildKeepTimeline(300, [cut(60, 120, { approved: false })]),
    );
    expect(buildKeepTimeline(300, [cut(0, 30), cut(270, 300)])).toEqual([
      {
        sourceStartFrame: 30,
        sourceEndFrameExclusive: 270,
        editStartFrame: 0,
        editEndFrameExclusive: 240,
      },
    ]);
  });
  test("rejects out of bounds, reversed, fractional, empty and all removed", () => {
    for (const range of [
      cut(-1, 2),
      cut(20, 301),
      cut(20, 20),
      cut(30, 20),
      cut(1.5, 3),
    ])
      expect(() => buildKeepTimeline(300, [range])).toThrow();
    expect(() => buildKeepTimeline(0, [])).toThrow();
    expect(() => buildKeepTimeline(300, [cut(0, 300)])).toThrow(
      "All source frames removed",
    );
  });
  test("approved manual speech removals require explicit confirmation", () => {
    expect(() =>
      buildKeepTimeline(300, [cut(60, 120, { reason: "manual" })]),
    ).toThrow("confirmation");
    expect(
      buildKeepTimeline(300, [
        cut(60, 120, { reason: "manual", confirmedSpeech: true }),
      ]).at(-1)?.editEndFrameExclusive,
    ).toBe(240);
  });
  test("fully removed words disappear; partial words are conflicts, not intact words", () => {
    const words = [
      { word: "gone", start: 2.5, end: 3 },
      { word: "partial", start: 1.9, end: 2.1 },
      { word: "after", start: 4, end: 4.5 },
    ];
    const result = remapTranscriptWords(
      words,
      buildKeepTimeline(300, [cut(60, 120)]),
      30,
    );
    expect(result.words).toEqual([{ word: "after", start: 2, end: 2.5 }]);
    expect(result.conflicts).toEqual([
      { wordIndex: 1, word: words[1], reason: "partially-removed" },
    ]);
  });
  test("persisted workflow schema has strict versioned boundaries", () => {
    expect(SourceProbeSchema.parse(probe)).toEqual(probe);
    expect(VideoWorkflowSchema.safeParse({ schemaVersion: 2 }).success).toBe(
      false,
    );
  });
});

const exec = promisify(execFile);
const process: ProcessRunner = {
  async run(command, args) {
    try {
      const result = await exec(command, args, { maxBuffer: 16 * 1024 * 1024 });
      return { code: 0, stdout: result.stdout, stderr: result.stderr };
    } catch (error) {
      const failure = error as Error & {
        code?: number;
        stdout?: string;
        stderr?: string;
      };
      return {
        code: typeof failure.code === "number" ? failure.code : 1,
        stdout: failure.stdout ?? "",
        stderr: failure.stderr ?? failure.message,
      };
    }
  },
};

test("real FFmpeg: conservative pause suggestion, cut-only render, full decode and stream QA", async () => {
  const dir = await mkdtemp(join(tmpdir(), "long-edit-"));
  try {
    const sourcePath = join(dir, "source.mov"),
      outputPath = join(dir, "clean.mp4");
    const fixture = await process.run("ffmpeg", [
      "-nostdin",
      "-v",
      "error",
      "-n",
      "-f",
      "lavfi",
      "-i",
      "testsrc2=size=320x180:rate=30:duration=8",
      "-f",
      "lavfi",
      "-i",
      String.raw`aevalsrc=if(between(t\,2\,4)\,0\,0.5*sin(2*PI*440*t)):s=48000:d=8`,
      "-map",
      "0:v:0",
      "-map",
      "1:a:0",
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "pcm_s16le",
      sourcePath,
    ]);
    expect(fixture.code, fixture.stderr).toBe(0);
    const original = await probeOriginal(sourcePath, process);
    expect(original.durationFrames).toBe(240);
    const suggestions = await suggestPauseCuts(sourcePath, original, process);
    expect(suggestions).toHaveLength(1);
    expect(suggestions[0]).toMatchObject({
      startFrame: 68,
      endFrame: 112,
      approved: false,
      reason: "pause",
    });
    // 2.25s/3.75s are half-frame positions at 30fps. Inward rounding
    // retains >=.25s at both edges: 44 removed, not an unsafe 45.
    const timeline = buildKeepTimeline(
      original.durationFrames,
      suggestions.map((range) => ({ ...range, approved: true })),
    );
    const rendered = await renderCleanEdition(
      { sourcePath, outputPath, probe: original, timeline },
      process,
    );
    expect(rendered.expectedFrames).toBe(196);
    expect(rendered.expectedDurationSec).toBeCloseTo(196 / 30, 8);
    expect(rendered.probe).toMatchObject({
      width: 320,
      height: 180,
      durationFrames: 196,
      fps: 30,
      channels: 1,
      sampleRate: 48000,
    });
    expect(rendered.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(rendered.qa).toMatchObject({
      fullyDecoded: true,
      noSubtitles: true,
      frameCountMatched: true,
    });
    const streams = await process.run("ffprobe", [
      "-v",
      "error",
      "-show_streams",
      "-of",
      "json",
      outputPath,
    ]);
    expect(
      JSON.parse(streams.stdout).streams.map(
        (stream: { codec_type: string }) => stream.codec_type,
      ),
    ).toEqual(["video", "audio"]);
    await expect(
      renderCleanEdition(
        { sourcePath, outputPath, probe: original, timeline },
        process,
      ),
    ).rejects.toThrow("already exists");
    await expect(
      renderCleanEdition(
        { sourcePath, outputPath: sourcePath, probe: original, timeline },
        process,
      ),
    ).rejects.toThrow("collision");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 120_000);
