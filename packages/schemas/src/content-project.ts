import { z } from "zod";
import { StudioIdSchema } from "./studio";
import { CreatorPlatformSchema, CreatorTargetResultSchema } from "./creator";
import { IsoTimestampSchema, Sha256Schema, HttpUrlSchema } from "./primitives";

const text = (max: number) => z.string().trim().max(max);
const nonempty = (max: number) => text(max).min(1);
const ids = z
  .array(StudioIdSchema)
  .refine(
    (values) => new Set(values).size === values.length,
    "IDs must be unique.",
  );
export const ContentBriefSchema = z
  .object({
    summary: text(6000).default(""),
    thesis: text(2000).default(""),
    audience: text(1000).default(""),
    tone: text(1000).default(""),
    language: nonempty(30).default("en"),
    goals: z.array(nonempty(1000)).default([]),
    keyPoints: z.array(nonempty(2000)).default([]),
    constraints: z.array(nonempty(2000)).default([]),
    terminology: z
      .array(
        z.object({ term: nonempty(100), meaning: nonempty(1000) }).strict(),
      )
      .default([]),
  })
  .strict();
export type ContentBrief = z.infer<typeof ContentBriefSchema>;
export const ContentDecisionSchema = z
  .object({
    id: z.string().min(1),
    at: IsoTimestampSchema,
    text: nonempty(3000),
  })
  .strict();
export const ContentReferenceSchema = z
  .object({
    id: StudioIdSchema,
    label: nonempty(300),
    url: HttpUrlSchema,
    note: text(2000).optional(),
  })
  .strict();
export const TranscriptCorrectionSchema = z
  .object({
    id: StudioIdSchema,
    videoProjectId: StudioIdSchema,
    kind: z.enum(["original", "edition", "clip"]),
    artifactId: StudioIdSchema.optional(),
    startSec: z.number().finite().nonnegative(),
    endSec: z.number().finite().positive(),
    originalText: nonempty(3000),
    replacement: nonempty(3000),
    reason: nonempty(1000),
    approved: z.boolean(),
  })
  .strict()
  .refine(
    (value) => value.endSec > value.startSec,
    "Correction range must have positive length.",
  )
  .refine(
    (value) =>
      value.kind === "original" ? !value.artifactId : !!value.artifactId,
    "Corrections must use the exact artifact for their clock; the original has no artifact ID.",
  );
export const ContentContextRevisionSchema = z
  .object({
    schemaVersion: z.literal(1),
    projectId: StudioIdSchema,
    revisionId: StudioIdSchema,
    createdAt: IsoTimestampSchema,
    brief: ContentBriefSchema,
    videoProjectIds: ids,
    decisions: z.array(ContentDecisionSchema),
    references: z.array(ContentReferenceSchema),
    corrections: z.array(TranscriptCorrectionSchema),
    sourceIdentities: z
      .array(
        z
          .object({
            videoProjectId: StudioIdSchema,
            sourceSha256: Sha256Schema,
            transcriptSha256: Sha256Schema.optional(),
          })
          .strict(),
      )
      .default([]),
  })
  .strict();
export type ContentContextRevision = z.infer<
  typeof ContentContextRevisionSchema
>;
export const ContentProjectStateSchema = z
  .object({
    schemaVersion: z.literal(1),
    projectId: StudioIdSchema,
    currentContextRevisionId: StudioIdSchema,
    createdAt: IsoTimestampSchema,
    updatedAt: IsoTimestampSchema,
  })
  .strict();
export type ContentProjectState = z.infer<typeof ContentProjectStateSchema>;
export const ContentCitationSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("video"),
      videoProjectId: StudioIdSchema,
      clock: z.enum(["original", "edition", "clip"]),
      artifactId: StudioIdSchema.optional(),
      startSec: z.number().finite().nonnegative().optional(),
      endSec: z.number().finite().positive().optional(),
      note: text(2000).optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("reference"),
      referenceId: StudioIdSchema,
      note: text(2000).optional(),
    })
    .strict(),
  z.object({ kind: z.literal("idea"), note: nonempty(2000) }).strict(),
]);
export type ContentCitation = z.infer<typeof ContentCitationSchema>;
export const ContentVideoRefSchema = z
  .object({
    videoProjectId: StudioIdSchema,
    kind: z.enum(["edition", "clip"]),
    artifactId: StudioIdSchema,
  })
  .strict();
export type ContentVideoRef = z.infer<typeof ContentVideoRefSchema>;
export const ContentThreadEntrySchema = z
  .object({ text: nonempty(5000), imageAssetIds: ids.default([]) })
  .strict();
export const ContentNetworkVariantSchema = z
  .object({
    format: z.enum(["post", "thread", "carousel", "video"]),
    title: text(200).default(""),
    hook: text(500).default(""),
    text: text(10000).default(""),
    callToAction: text(1000).default(""),
    hashtags: z
      .array(z.string().regex(/^#?[\p{L}\p{N}_]{1,80}$/u))
      .max(5)
      .default([]),
    imageAssetIds: ids.default([]),
    thread: z.array(ContentThreadEntrySchema).min(2).max(25).optional(),
    video: ContentVideoRefSchema.optional(),
    videoAssetId: StudioIdSchema.optional(),
    adaptationNote: text(2000).default(""),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.format === "thread" && !value.thread)
      ctx.addIssue({
        code: "custom",
        message: "A thread needs its full ordered entries.",
      });
    if (value.format !== "thread" && value.thread)
      ctx.addIssue({
        code: "custom",
        message: "Thread entries require thread format.",
      });
    if (
      value.format === "thread" &&
      (value.hook || value.callToAction || value.hashtags.length)
    )
      ctx.addIssue({
        code: "custom",
        message:
          "Put the hook, CTA and hashtags in the actual ordered thread entries.",
      });
    if (value.format === "video" && !value.video && !value.videoAssetId)
      ctx.addIssue({
        code: "custom",
        message: "Select a verified video output.",
      });
    if (value.format !== "video" && (value.video || value.videoAssetId))
      ctx.addIssue({
        code: "custom",
        message: "A video reference requires video format.",
      });
    if (value.format !== "thread" && !value.text.trim())
      ctx.addIssue({
        code: "custom",
        message: "Write the actual network copy.",
      });
  });
export type ContentNetworkVariant = z.infer<typeof ContentNetworkVariantSchema>;
export const ContentPieceRevisionSchema = z
  .object({
    schemaVersion: z.literal(1),
    projectId: StudioIdSchema,
    pieceId: StudioIdSchema,
    revisionId: StudioIdSchema,
    contextRevisionId: StudioIdSchema,
    createdAt: IsoTimestampSchema,
    title: nonempty(300),
    intent: nonempty(1000),
    citations: z.array(ContentCitationSchema),
    variants: z.partialRecord(
      CreatorPlatformSchema,
      ContentNetworkVariantSchema,
    ),
  })
  .strict()
  .refine(
    (value) => Object.keys(value.variants).length > 0,
    "At least one network adaptation is required.",
  );
export type ContentPieceRevision = z.infer<typeof ContentPieceRevisionSchema>;
export const ContentPieceSchema = z
  .object({
    schemaVersion: z.literal(1),
    projectId: StudioIdSchema,
    pieceId: StudioIdSchema,
    currentRevisionId: StudioIdSchema,
    createdAt: IsoTimestampSchema,
    updatedAt: IsoTimestampSchema,
  })
  .strict();
export type ContentPiece = z.infer<typeof ContentPieceSchema>;
export const ContentFileSchema = z
  .object({
    file: z.string().min(1),
    sha256: Sha256Schema,
    mediaType: z.enum(["image/png", "image/jpeg", "image/webp", "video/mp4"]),
    width: z.number().int().positive(),
    height: z.number().int().positive(),
    bytes: z.number().int().positive(),
    durationSec: z.number().finite().positive().optional(),
  })
  .strict();
export type ContentFile = z.infer<typeof ContentFileSchema>;
export const ContentImageRecipeSchema = z
  .object({
    kind: z.literal("image"),
    fit: z.enum(["contain", "cover"]),
    focusX: z.number().min(0).max(100).default(50),
    focusY: z.number().min(0).max(100).default(50),
    background: z
      .string()
      .regex(/^#[a-fA-F0-9]{6}$/)
      .default("#111827"),
    headline: nonempty(180).optional(),
    support: text(350).optional(),
    attribution: text(100).optional(),
    accent: z
      .string()
      .regex(/^#[a-fA-F0-9]{6}$/)
      .optional(),
  })
  .strict();
export const ContentClipRecipeSchema = z
  .object({
    kind: z.literal("edited-clip"),
    source: ContentVideoRefSchema,
    layout: z.enum(["blur", "crop"]),
    cropOffsetPercent: z.number().min(0).max(100).default(50),
    captions: z.boolean(),
    normalizeAudio: z.boolean(),
    width: z.number().int().min(180).max(2160).default(1080),
    height: z.number().int().min(180).max(3840).default(1920),
  })
  .strict();
export const ContentMediaAssetSchema = z
  .object({
    schemaVersion: z.literal(1),
    projectId: StudioIdSchema,
    assetId: StudioIdSchema,
    kind: z.enum(["image", "video"]),
    origin: z.enum(["attachment", "graphic", "edited-clip"]),
    createdAt: IsoTimestampSchema,
    altText: nonempty(2000),
    original: ContentFileSchema,
    variants: z.partialRecord(CreatorPlatformSchema, ContentFileSchema),
    recipe: z.union([ContentImageRecipeSchema, ContentClipRecipeSchema]),
    sourceFile: z.string().optional(),
    sourceSha256: Sha256Schema.optional(),
    parentEditionId: StudioIdSchema.optional(),
    parentEditionSha256: Sha256Schema.optional(),
    parentClipSha256: Sha256Schema.optional(),
    captionTranscriptSha256: Sha256Schema.optional(),
  })
  .strict();
export type ContentMediaAsset = z.infer<typeof ContentMediaAssetSchema>;
export const ContentFeedbackSchema = z
  .object({
    id: z.string().min(1),
    at: IsoTimestampSchema,
    projectId: StudioIdSchema,
    pieceId: StudioIdSchema.optional(),
    revisionId: StudioIdSchema.optional(),
    text: nonempty(3000),
    timeSec: z.number().finite().nonnegative().optional(),
    state: z.enum(["open", "resolved", "rejected"]),
    actor: z.enum(["user", "agent"]),
    resolution: z
      .object({
        at: IsoTimestampSchema,
        note: nonempty(3000),
        revisionId: StudioIdSchema.optional(),
      })
      .strict()
      .optional(),
  })
  .strict();
export type ContentFeedback = z.infer<typeof ContentFeedbackSchema>;
export const ContentFeedbackLogSchema = z
  .object({
    schemaVersion: z.literal(1),
    items: z.array(ContentFeedbackSchema),
  })
  .strict();
export const ContentPublicationTargetSchema = z
  .object({
    platform: CreatorPlatformSchema,
    accountId: z.string().min(1),
    creatorProjectPath: z.string().min(1),
    digest: Sha256Schema,
    variant: ContentNetworkVariantSchema,
    media: z.array(ContentFileSchema),
  })
  .strict();
export const ContentPublicationSchema = z
  .object({
    schemaVersion: z.literal(1),
    publicationId: StudioIdSchema,
    projectId: StudioIdSchema,
    pieceId: StudioIdSchema,
    revisionId: StudioIdSchema,
    contextRevisionId: StudioIdSchema,
    creatorProjectPath: z.string().min(1),
    digest: Sha256Schema,
    profileSha256: Sha256Schema,
    accountIds: z.array(z.string().min(1)).min(1),
    createdAt: IsoTimestampSchema,
    state: z.enum(["prepared", "published", "pending", "uncertain", "failed"]),
    results: z.array(CreatorTargetResultSchema),
    targets: z.array(ContentPublicationTargetSchema).optional(),
  })
  .strict();
export type ContentPublication = z.infer<typeof ContentPublicationSchema>;
export const ContentAssetLinksSchema = z
  .object({
    url: HttpUrlSchema,
    downloadUrl: HttpUrlSchema,
    reviewUrl: HttpUrlSchema,
    sha256: Sha256Schema,
    mediaType: z.string().min(1),
    transcriptUrl: HttpUrlSchema.optional(),
  })
  .strict();
export type ContentAssetLinks = z.infer<typeof ContentAssetLinksSchema>;

const Project = z.object({ projectId: StudioIdSchema });
export const ContentCommandSchemas = {
  create: z.object({
    id: StudioIdSchema,
    name: nonempty(300),
    idea: text(10000).optional(),
    clientIds: ids.optional(),
  }),
  context: Project.extend({
    brief: ContentBriefSchema.partial().optional(),
    decisions: z.array(nonempty(3000)).optional(),
    references: z.array(ContentReferenceSchema).optional(),
    corrections: z.array(TranscriptCorrectionSchema).optional(),
  }),
  source: Project.extend({
    videoProjectId: StudioIdSchema.optional(),
    sourceKey: z.string().min(1).optional(),
  }).refine(
    (v) => !!v.videoProjectId !== !!v.sourceKey,
    "Choose one exact video or import key.",
  ),
  profile: Project.extend({ presetPath: z.string().min(1) }),
  draft: Project.extend({
    pieceId: StudioIdSchema,
    title: nonempty(300),
    intent: nonempty(1000),
    citations: z.array(ContentCitationSchema).default([]),
    variants: z.partialRecord(
      CreatorPlatformSchema,
      ContentNetworkVariantSchema,
    ),
    expectedRevisionId: StudioIdSchema.optional(),
  }),
  image: Project.extend({
    file: z.string().optional(),
    headline: nonempty(180).optional(),
    support: text(350).optional(),
    attribution: text(100).optional(),
    altText: nonempty(2000),
    platforms: z.array(CreatorPlatformSchema).min(1),
    fit: z.enum(["contain", "cover"]).default("contain"),
    focusX: z.number().min(0).max(100).default(50),
    focusY: z.number().min(0).max(100).default(50),
    background: z
      .string()
      .regex(/^#[a-fA-F0-9]{6}$/)
      .default("#111827"),
    accent: z
      .string()
      .regex(/^#[a-fA-F0-9]{6}$/)
      .default("#7dd3fc"),
  }).refine(
    (v) => !!v.file !== !!v.headline,
    "Attach one existing bitmap or provide a graphic headline.",
  ),
  render: Project.extend({
    recipe: ContentClipRecipeSchema,
    altText: nonempty(2000),
  }),
  feedback: Project.extend({
    pieceId: StudioIdSchema.optional(),
    revisionId: StudioIdSchema.optional(),
    text: nonempty(3000),
    timeSec: z.number().finite().nonnegative().optional(),
    actor: z.enum(["user", "agent"]).default("agent"),
  }),
  resolve: Project.extend({
    feedbackId: z.string().min(1),
    state: z.enum(["resolved", "rejected"]),
    note: nonempty(3000),
    revisionId: StudioIdSchema.optional(),
  }),
  prepare: Project.extend({
    pieceId: StudioIdSchema,
    revisionId: StudioIdSchema,
    accountIds: z.array(z.string().min(1)).min(1),
  }),
  publish: Project.extend({
    publicationId: StudioIdSchema,
    digest: Sha256Schema,
    confirm: z.literal(true),
  }),
  check: Project.extend({ publicationId: StudioIdSchema }),
} as const;

/** Exactly the text reviewed and passed to the publisher; titles remain separate. */
export function contentVariantText(variant: ContentNetworkVariant): string {
  if (variant.format === "thread") return variant.thread?.[0]?.text ?? "";
  return [
    variant.hook,
    variant.text,
    variant.callToAction,
    variant.hashtags
      .map((tag) => (tag.startsWith("#") ? tag : `#${tag}`))
      .join(" "),
  ]
    .filter((part) => part.trim().length > 0)
    .join("\n\n");
}
