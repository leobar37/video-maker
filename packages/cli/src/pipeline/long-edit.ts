import { randomUUID } from "node:crypto";
import {
  lstat,
  mkdir,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { sha256File } from "@videomaker/core";
import type { ProcessRunner } from "@videomaker/providers";
import {
  KeepSpanSchema,
  RemovalRangeSchema,
  SourceProbeSchema,
  type KeepSpan,
  type RemovalRange,
  type SourceProbe,
} from "@videomaker/schemas";
import { buildSilenceArgs, parseSilenceDetect } from "./clip-cut";

export type { ProcessRunner, SourceProbe, RemovalRange, KeepSpan };
export interface TranscriptWord {
  word: string;
  start: number;
  end: number;
}
export interface TranscriptConflict {
  wordIndex: number;
  word: TranscriptWord;
  reason: "partially-removed";
}
export interface CleanRenderInput {
  sourcePath: string;
  outputPath: string;
  probe: SourceProbe;
  timeline: readonly KeepSpan[];
}
export interface CleanRenderResult {
  file: string;
  sha256: string;
  probe: SourceProbe;
  expectedFrames: number;
  expectedDurationSec: number;
  qa: {
    fullyDecoded: true;
    noSubtitles: true;
    frameCountMatched: true;
    audioDurationSec: number | null;
  };
}

async function run(process: ProcessRunner, command: string, args: string[]) {
  const result = await process.run(command, args);
  if (result.code !== 0)
    throw new Error(
      `${command} failed (${result.code}): ${result.stderr.slice(-4000)}`,
    );
  return result;
}
interface ProbeStream {
  codec_type: string;
  width?: number;
  height?: number;
  avg_frame_rate?: string;
  r_frame_rate?: string;
  duration?: string;
  nb_read_frames?: string;
  sample_rate?: string;
  channels?: number;
  channel_layout?: string;
}
async function inspect(path: string, process: ProcessRunner) {
  const result = await run(process, "ffprobe", [
    "-v",
    "error",
    "-count_frames",
    "-show_streams",
    "-show_format",
    "-of",
    "json",
    path,
  ]);
  const data = JSON.parse(result.stdout) as {
    streams: ProbeStream[];
    format: { duration?: string };
  };
  if (!Array.isArray(data.streams))
    throw new Error("Invalid ffprobe stream evidence");
  return data;
}
function rate(value: string | undefined) {
  const match = /^(\d+)\/([1-9]\d*)$/.exec(value ?? "");
  if (!match) throw new Error("Unsupported frame rate");
  const fps = Number(match[1]) / Number(match[2]);
  if (!(fps > 0 && Number.isFinite(fps)))
    throw new Error("Unsupported frame rate");
  return fps;
}
/** Full decoded frame count and vfrdet evidence, not container duration guesses. */
export async function probeOriginal(
  sourcePath: string,
  process: ProcessRunner,
): Promise<SourceProbe> {
  const data = await inspect(sourcePath, process);
  const videos = data.streams.filter((s) => s.codec_type === "video");
  const audios = data.streams.filter((s) => s.codec_type === "audio");
  if (videos.length !== 1 || audios.length > 1)
    throw new Error("Unsupported video/multiple audio layout");
  const video = videos[0]!;
  const fps = rate(video.avg_frame_rate);
  if (Math.abs(fps - rate(video.r_frame_rate)) > 1e-7)
    throw new Error("Unsupported VFR source; conform explicitly first");
  const evidence = await run(process, "ffmpeg", [
    "-nostdin",
    "-hide_banner",
    "-i",
    sourcePath,
    "-map",
    "0:v:0",
    "-an",
    "-vf",
    "vfrdet",
    "-f",
    "null",
    "-",
  ]);
  const vfr = /VFR:([0-9.]+)/.exec(evidence.stderr);
  if (!vfr || Number(vfr[1]) !== 0)
    throw new Error("Unsupported or unverified VFR source");
  const durationFrames = Number(video.nb_read_frames);
  const durationSec = Number(video.duration ?? data.format.duration);
  if (Math.abs(durationSec - durationFrames / fps) > 1 / fps + 1e-6)
    throw new Error("Frame count and video duration disagree");
  const audio = audios[0];
  if (audio && (!audio.channel_layout || ![1, 2].includes(audio.channels ?? 0)))
    throw new Error("Unsupported audio channel layout");
  return SourceProbeSchema.parse({
    width: video.width,
    height: video.height,
    fps,
    rationalFps: video.avg_frame_rate,
    durationSec,
    durationFrames,
    audioStreams: audios.length,
    sampleRate: audio ? Number(audio.sample_rate) : 0,
    channels: audio?.channels ?? 0,
  });
}

export async function suggestPauseCuts(
  sourcePath: string,
  probe: SourceProbe,
  process: ProcessRunner,
): Promise<RemovalRange[]> {
  SourceProbeSchema.parse(probe);
  if (probe.audioStreams === 0) return [];
  const args = buildSilenceArgs(sourcePath, 0, probe.durationSec, -35, 1);
  args.splice(args.indexOf("-af"), 0, "-map", "0:a:0", "-vn");
  const result = await run(process, "ffmpeg", args);
  return parseSilenceDetect(result.stderr).flatMap((silence, index) => {
    const start = Math.max(0, silence.startSec);
    const end = Math.min(probe.durationSec, silence.endSec);
    if (end - start < 1) return [];
    const startFrame = Math.ceil((start + 0.25) * probe.fps - 1e-8);
    const endFrame = Math.min(
      probe.durationFrames,
      Math.floor((end - 0.25) * probe.fps + 1e-8),
    );
    return endFrame > startFrame
      ? [
          {
            id: `pause-${index}-${startFrame}-${endFrame}`,
            startFrame,
            endFrame,
            reason: "pause" as const,
            approved: false,
          },
        ]
      : [];
  });
}

export function buildKeepTimeline(
  durationFrames: number,
  ranges: readonly RemovalRange[],
): KeepSpan[] {
  if (!Number.isSafeInteger(durationFrames) || durationFrames <= 0)
    throw new Error("Invalid source frame count");
  for (const range of ranges) {
    RemovalRangeSchema.parse(range);
    if (range.endFrame > durationFrames)
      throw new Error("Removal outside source bounds");
    if (
      range.approved &&
      range.reason === "manual" &&
      range.confirmedSpeech !== true
    )
      throw new Error("Manual cut requires explicit speech confirmation");
  }
  const cuts = ranges
    .filter((r) => r.approved)
    .map((r) => ({ start: r.startFrame, end: r.endFrame }))
    .sort((a, b) => a.start - b.start);
  const merged: typeof cuts = [];
  for (const cut of cuts) {
    const last = merged.at(-1);
    if (last && cut.start <= last.end) last.end = Math.max(last.end, cut.end);
    else merged.push({ ...cut });
  }
  const timeline: KeepSpan[] = [];
  let source = 0,
    edited = 0;
  const keep = (end: number) => {
    if (end > source) {
      timeline.push({
        sourceStartFrame: source,
        sourceEndFrameExclusive: end,
        editStartFrame: edited,
        editEndFrameExclusive: edited + end - source,
      });
      edited += end - source;
    }
  };
  for (const cut of merged) {
    keep(cut.start);
    source = cut.end;
  }
  keep(durationFrames);
  if (!timeline.length) throw new Error("All source frames removed");
  return timeline;
}

function validateTimeline(
  timeline: readonly KeepSpan[],
  durationFrames?: number,
) {
  if (!timeline.length || timeline.length > 1024)
    throw new Error("Keep timeline must contain 1–1024 spans");
  let sourceEnd = 0,
    editEnd = 0;
  for (const span of timeline) {
    KeepSpanSchema.parse(span);
    if (
      span.sourceStartFrame < sourceEnd ||
      span.editStartFrame !== editEnd ||
      (durationFrames !== undefined &&
        span.sourceEndFrameExclusive > durationFrames)
    )
      throw new Error("Invalid keep timeline order/bounds");
    sourceEnd = span.sourceEndFrameExclusive;
    editEnd = span.editEndFrameExclusive;
  }
  return editEnd;
}
export function remapTranscriptWords(
  words: TranscriptWord[],
  timeline: KeepSpan[],
  fps: number,
): { words: TranscriptWord[]; conflicts: TranscriptConflict[] } {
  validateTimeline(timeline);
  if (!(Number.isFinite(fps) && fps > 0)) throw new Error("Invalid fps");
  const mapped: TranscriptWord[] = [],
    conflicts: TranscriptConflict[] = [];
  words.forEach((word, wordIndex) => {
    if (
      !Number.isFinite(word.start) ||
      !Number.isFinite(word.end) ||
      word.start < 0 ||
      word.end <= word.start
    )
      throw new Error("Invalid word timestamps");
    const pieces = timeline.flatMap((span) => {
      const start = Math.max(word.start, span.sourceStartFrame / fps),
        end = Math.min(word.end, span.sourceEndFrameExclusive / fps);
      const shift = (span.editStartFrame - span.sourceStartFrame) / fps;
      return end > start
        ? [
            {
              word: word.word,
              start: start + shift,
              end: end + shift,
              length: end - start,
            },
          ]
        : [];
    });
    if (!pieces.length) return;
    const retained = pieces.reduce((sum, piece) => sum + piece.length, 0);
    if (Math.abs(retained - (word.end - word.start)) > 1e-7) {
      conflicts.push({
        wordIndex,
        word: { ...word },
        reason: "partially-removed",
      });
      return; // Do not misrepresent a truncated spoken word as intact.
    }
    mapped.push({
      word: word.word,
      start: pieces[0]!.start,
      end: pieces.at(-1)!.end,
    });
  });
  return { words: mapped, conflicts };
}

/** Render to an isolated sibling file; never replace an existing artifact. */
export async function renderCleanEdition(
  input: CleanRenderInput,
  process: ProcessRunner,
): Promise<CleanRenderResult> {
  const probe = SourceProbeSchema.parse(input.probe);
  const expectedFrames = validateTimeline(input.timeline, probe.durationFrames);
  const expectedDurationSec = expectedFrames / probe.fps;
  const source = await realpath(input.sourcePath);
  const output = resolve(input.outputPath);
  await mkdir(dirname(output), { recursive: true });
  const canonicalOutput = join(
    await realpath(dirname(output)),
    output.slice(dirname(output).length + 1),
  );
  if (source === canonicalOutput)
    throw new Error("Source/output path collision");
  try {
    await lstat(output);
    throw new Error("Output already exists; use a new edition path");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const token = randomUUID(),
    temp = join(dirname(output), `.clean-${token}.mp4`),
    graphFile = join(dirname(output), `.clean-${token}.filter`);
  try {
    const graph = input.timeline.flatMap((span, i) => {
      const lines = [
        `[0:v:0]trim=start_frame=${span.sourceStartFrame}:end_frame=${span.sourceEndFrameExclusive},setpts=PTS-STARTPTS[v${i}]`,
      ];
      if (probe.audioStreams)
        lines.push(
          `[0:a:0]atrim=start=${span.sourceStartFrame / probe.fps}:end=${span.sourceEndFrameExclusive / probe.fps},asetpts=PTS-STARTPTS[a${i}]`,
        );
      return lines;
    });
    graph.push(
      input.timeline
        .map((_, i) => `[v${i}]${probe.audioStreams ? `[a${i}]` : ""}`)
        .join("") +
        `concat=n=${input.timeline.length}:v=1:a=${probe.audioStreams}[v]${probe.audioStreams ? "[a]" : ""}`,
    );
    await writeFile(graphFile, graph.join(";\n"), { flag: "wx" });
    const args = [
      "-nostdin",
      "-hide_banner",
      "-n",
      "-i",
      source,
      "-filter_complex_script",
      graphFile,
      "-map",
      "[v]",
    ];
    if (probe.audioStreams)
      args.push(
        "-map",
        "[a]",
        "-c:a",
        "aac",
        "-ar",
        `${probe.sampleRate}`,
        "-ac",
        `${probe.channels}`,
      );
    args.push(
      "-map_metadata",
      "-1",
      "-map_chapters",
      "-1",
      "-sn",
      "-dn",
      "-c:v",
      "libx264",
      "-preset",
      "fast",
      "-crf",
      "18",
      "-fps_mode",
      "cfr",
      "-r",
      probe.rationalFps,
      "-movflags",
      "+faststart",
      temp,
    );
    await run(process, "ffmpeg", args);
    await run(process, "ffmpeg", [
      "-nostdin",
      "-v",
      "error",
      "-xerror",
      "-i",
      temp,
      "-map",
      "0:v:0",
      ...(probe.audioStreams ? ["-map", "0:a:0"] : []),
      "-f",
      "null",
      "-",
    ]);
    const rendered = await probeOriginal(temp, process);
    const details = await inspect(temp, process);
    const audioDurationSec = probe.audioStreams
      ? Number(details.streams.find((s) => s.codec_type === "audio")?.duration)
      : null;
    if (
      details.streams.some((s) => s.codec_type === "subtitle") ||
      rendered.durationFrames !== expectedFrames ||
      rendered.width !== probe.width ||
      rendered.height !== probe.height ||
      Math.abs(rendered.fps - probe.fps) > 1e-7 ||
      rendered.audioStreams !== probe.audioStreams ||
      rendered.sampleRate !== probe.sampleRate ||
      rendered.channels !== probe.channels ||
      Math.abs(rendered.durationSec - expectedDurationSec) >
        1 / probe.fps + 1e-6 ||
      (audioDurationSec !== null &&
        (!Number.isFinite(audioDurationSec) ||
          Math.abs(audioDurationSec - expectedDurationSec) >
            1 / probe.fps + 1e-6))
    )
      throw new Error("Clean render QA failed");
    const sha256 = await sha256File(temp);
    // A second existence check protects independently created editions during a render.
    try {
      await stat(output);
      throw new Error("Output appeared during render");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    await rename(temp, output);
    return {
      file: output,
      sha256,
      probe: rendered,
      expectedFrames,
      expectedDurationSec,
      qa: {
        fullyDecoded: true,
        noSubtitles: true,
        frameCountMatched: true,
        audioDurationSec,
      },
    };
  } finally {
    await Promise.all([
      rm(temp, { force: true }),
      rm(graphFile, { force: true }),
    ]);
  }
}
