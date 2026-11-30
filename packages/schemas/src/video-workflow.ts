import { z } from "zod";
import { IsoTimestampSchema, Sha256Schema } from "./primitives";

const frame = z.number().int().nonnegative();
const id = z.string().min(1);
export const SourceProbeSchema = z
  .object({
    width: z.number().int().positive(),
    height: z.number().int().positive(),
    fps: z.number().finite().positive(),
    rationalFps: z.string().regex(/^\d+\/[1-9]\d*$/),
    durationSec: z.number().finite().positive(),
    durationFrames: z.number().int().positive(),
    audioStreams: z.number().int().min(0).max(1),
    sampleRate: frame,
    channels: frame,
  })
  .strict();
export type SourceProbe = z.infer<typeof SourceProbeSchema>;
export const RemovalRangeSchema = z
  .object({
    id,
    startFrame: frame,
    endFrame: frame,
    reason: z.enum(["pause", "manual"]),
    approved: z.boolean(),
    confirmedSpeech: z.boolean().optional(),
  })
  .strict()
  .refine(
    (r) => r.endFrame > r.startFrame,
    "Removal must have positive length",
  );
export type RemovalRange = z.infer<typeof RemovalRangeSchema>;
export const KeepSpanSchema = z
  .object({
    sourceStartFrame: frame,
    sourceEndFrameExclusive: frame,
    editStartFrame: frame,
    editEndFrameExclusive: frame,
  })
  .strict()
  .refine(
    (s) =>
      s.sourceEndFrameExclusive > s.sourceStartFrame &&
      s.sourceEndFrameExclusive - s.sourceStartFrame ===
        s.editEndFrameExclusive - s.editStartFrame,
    "Keep span must preserve frame count",
  );
export type KeepSpan = z.infer<typeof KeepSpanSchema>;
export const VideoSourceSchema = z
  .object({
    importId: id,
    target: id,
    root: id,
    relPath: id,
    localPath: id,
    sha256: Sha256Schema,
    probe: SourceProbeSchema,
    transcriptPath: id.optional(),
  })
  .strict();
export const VideoWorkflowSchema = z
  .object({
    schemaVersion: z.literal(1),
    projectId: id,
    title: id,
    source: VideoSourceSchema,
    currentRevisionId: id.nullable(),
    approvedEditionId: id.nullable(),
    legacyClipProjectId: id.optional(),
    publicationProjectPaths: z.array(id),
  })
  .strict();
export type VideoWorkflow = z.infer<typeof VideoWorkflowSchema>;
export const CutRevisionSchema = z
  .object({
    schemaVersion: z.literal(1),
    revisionId: id,
    sourceSha256: Sha256Schema,
    ranges: z.array(RemovalRangeSchema),
    timeline: z.array(KeepSpanSchema).min(1),
    digest: Sha256Schema,
    createdAt: IsoTimestampSchema,
  })
  .strict();
export type CutRevision = z.infer<typeof CutRevisionSchema>;
export const CleanEditionSchema = z
  .object({
    schemaVersion: z.literal(1),
    editionId: id,
    revisionId: id,
    parentSourceSha256: Sha256Schema,
    edlDigest: Sha256Schema,
    file: id,
    sha256: Sha256Schema,
    probe: SourceProbeSchema,
    approvedAt: IsoTimestampSchema.optional(),
    transcriptPath: id.optional(),
  })
  .strict();
export type CleanEdition = z.infer<typeof CleanEditionSchema>;
export const DerivedClipSchema = z
  .object({
    schemaVersion: z.literal(1),
    clipId: id,
    editionId: id,
    parentEditionSha256: Sha256Schema,
    title: id,
    startFrame: frame,
    endFrame: frame,
    file: id,
    cover: id,
    sha256: Sha256Schema,
    createdAt: IsoTimestampSchema,
    framing: z.literal("original"),
    subtitles: z.literal(false),
  })
  .strict()
  .refine((r) => r.endFrame > r.startFrame, "Clip must have positive length");
export type DerivedClip = z.infer<typeof DerivedClipSchema>;
export const RenderJobSchema = z
  .object({
    schemaVersion: z.literal(1),
    jobId: id,
    kind: z.enum(["long-edit", "clip"]),
    state: z.enum(["queued", "running", "succeeded", "failed", "interrupted"]),
    projectId: id,
    revisionId: id,
    artifactId: id.optional(),
    createdAt: IsoTimestampSchema,
    updatedAt: IsoTimestampSchema,
    progress: z.number().finite().min(0).max(1),
    error: z.string().optional(),
    ownerPid: z.number().int().positive().optional(),
  })
  .strict();
export type RenderJob = z.infer<typeof RenderJobSchema>;
