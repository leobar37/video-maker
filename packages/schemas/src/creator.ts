import { z } from 'zod';

const hash = z.string().regex(/^[a-f0-9]{64}$/);
const slug = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
/** Video destinations supported by this workflow's Zernio adapter. */
export const CreatorPlatformSchema = z.enum(['tiktok', 'youtube', 'linkedin', 'twitter', 'facebook', 'instagram']);
export type CreatorPlatform = z.infer<typeof CreatorPlatformSchema>;
const target = {
  accountId: z.string().min(1), username: z.string().min(1),
  constraints: z.object({ maxDurationSeconds: z.number().positive().optional(), maxTextCharacters: z.number().int().positive().optional(), maxTitleCharacters: z.number().int().positive().optional() }).strict().optional(),
};
const TargetSchema = z.discriminatedUnion('platform', [
  z.object({ ...target, platform: z.literal('tiktok'), options: z.object({ privacyLevel: z.enum(['PUBLIC_TO_EVERYONE', 'MUTUAL_FOLLOW_FRIENDS', 'SELF_ONLY']), allowComment: z.boolean(), allowDuet: z.boolean(), allowStitch: z.boolean() }).strict() }).strict(),
  z.object({ ...target, platform: z.literal('youtube'), options: z.object({ visibility: z.enum(['public', 'private', 'unlisted']), madeForKids: z.boolean(), categoryId: z.string().regex(/^\d+$/).optional() }).strict() }).strict(),
  z.object({ ...target, platform: z.enum(['linkedin', 'twitter', 'facebook', 'instagram']), options: z.object({}).strict().optional() }).strict(),
]);
export const CreatorPresetSchema = z.object({
  schemaVersion: z.literal(1), id: slug, version: z.number().int().positive(), name: z.string().min(1),
  identity: z.object({ palette: z.array(z.string()), fonts: z.array(z.string()), tone: z.string(), rules: z.array(z.string()) }),
  editing: z.object({
    width: z.number().int().positive(), height: z.number().int().positive(), fps: z.number().positive(),
    audio: z.object({ tracks: z.number().int().positive(), targetLufs: z.number(), maxTruePeakDbtp: z.number(), lufsTolerance: z.number().nonnegative().optional() }).passthrough(),
    render: z.object({ videoCodec: z.string().min(1), audioCodec: z.string().min(1), pixelFormat: z.string().optional(), sampleRate: z.number().int().positive().optional() }).passthrough(),
  }).passthrough(),
  publishing: z.object({
    provider: z.literal('zernio'), profile: z.object({ name: z.string().min(1), id: z.string().min(1) }).strict(),
    targets: z.array(TargetSchema).min(1).refine((targets) => new Set(targets.map((t) => t.accountId)).size === targets.length, 'unique target accounts required'),
    maxHashtags: z.number().int().nonnegative(), discloseSyntheticMediaWhenPresent: z.literal(true),
  }).strict(),
  safety: z.object({ publishRequiresExplicitApproval: z.literal(true), paidGenerationRequiresNewBudgetApproval: z.literal(true), neverRetryUncertainPublication: z.literal(true), uploadOnlyFinalAndCover: z.literal(true), preserveOriginals: z.literal(true) }),
});
export type CreatorPreset = z.infer<typeof CreatorPresetSchema>;
export const CreatorDraftSchema = z.object({
  schemaVersion: z.literal(1), video: z.string(), cover: z.string(), title: z.string(), content: z.string(),
  platformContent: z.partialRecord(CreatorPlatformSchema, z.string()), tags: z.array(z.string().min(1)), syntheticMedia: z.boolean().nullable(),
  platformTitles: z.partialRecord(CreatorPlatformSchema, z.string().trim().min(1)).optional(),
  /** Omitted means the original video workflow; never default this field. */
  mediaKind: z.enum(['text', 'images', 'thread']).optional(),
  images: z.array(z.string().min(1)).optional(),
  platformImages: z.partialRecord(CreatorPlatformSchema, z.array(z.string().min(1))).optional(),
  platformThreads: z.object({ twitter: z.array(z.object({
    content: z.string(), images: z.array(z.string().min(1)).optional(),
  }).strict()).min(2).max(25).optional() }).strict().optional(),
  /**
   * Attribution line for third-party material ("Créditos: …"). Part of the
   * approval digest: changing it invalidates the approval, exactly like copy.
   */
  sourceAttribution: z.string().trim().max(500).optional(),
  approval: z.object({ approved: z.boolean(), digest: hash.nullable() }).strict(),
}).strict();
export type CreatorDraft = z.infer<typeof CreatorDraftSchema>;
export const CreatorProjectSchema = z.object({
  schemaVersion: z.literal(1), id: slug, title: z.string().min(1),
  preset: z.object({ id: slug, version: z.number().int().positive(), sha256: hash }).strict(),
}).strict();
export type CreatorProject = z.infer<typeof CreatorProjectSchema>;
export const CreatorQaSchema = z.object({
  schemaVersion: z.literal(1), videoSha256: hash, coverSha256: hash,
  width: z.number().int().positive(), height: z.number().int().positive(), fps: z.number().positive(), videoCodec: z.string(), audioCodec: z.string(), audioTracks: z.number().int().positive(),
  pixelFormat: z.string().optional(), sampleRate: z.number().int().positive().optional(),
  duration: z.number().positive(), integratedLufs: z.number(), truePeakDbtp: z.number(),
  decoded: z.literal(true), coverDecoded: z.literal(true), coverWidth: z.number().int().positive(), coverHeight: z.number().int().positive(), coverCodec: z.literal('png'),
}).strict();
export type CreatorMediaQa = z.infer<typeof CreatorQaSchema>;
export const CreatorImageQaSchema = z.object({
  path: z.string().min(1), sha256: hash, bytes: z.number().int().positive(),
  format: z.enum(['png', 'jpeg', 'webp']), width: z.number().int().positive(),
  height: z.number().int().positive(), decoded: z.literal(true),
}).strict();
export const CreatorContentQaSchema = z.object({
  schemaVersion: z.literal(1), mediaKind: z.enum(['text', 'images', 'thread']),
  payloadSha256: hash, images: z.array(CreatorImageQaSchema),
}).strict();
export type CreatorImageQa = z.infer<typeof CreatorImageQaSchema>;
export type CreatorContentQa = z.infer<typeof CreatorContentQaSchema>;
export const CreatorProbeSchema = z.object({
  streams: z.array(z.object({ codec_type: z.string(), codec_name: z.string(), width: z.number().optional(), height: z.number().optional(), avg_frame_rate: z.string().optional(), duration: z.string().optional(), pix_fmt: z.string().optional(), sample_rate: z.string().optional() })),
  format: z.object({ duration: z.string().optional() }),
});
const TikTokInteractionSchema = z.object({
  enabled: z.boolean(), required: z.boolean(), default: z.boolean(), label: z.string(),
});
export const CreatorTikTokInfoSchema = z.object({
  nickname: z.string(), avatarUrl: z.string(), isVerified: z.boolean(), canPostMore: z.boolean(),
});
/** Zernio `GET /accounts/{id}/tiktok/creator-info?mediaType=video` (documented camelCase). */
export const CreatorTikTokEnvelopeSchema = z.object({
  creator: CreatorTikTokInfoSchema,
  privacyLevels: z.array(z.object({ value: z.string(), label: z.string() })),
  postingLimits: z.object({
    maxVideoDurationSec: z.number().int().positive(),
    interactionSettings: z.object({
      allow_comment: TikTokInteractionSchema,
      allow_duet: TikTokInteractionSchema.nullable(),
      allow_stitch: TikTokInteractionSchema.nullable(),
    }),
  }),
});
export type CreatorTikTokCapability = z.infer<typeof CreatorTikTokEnvelopeSchema>;
/** Durable payload proof contains no credentials, headers or provider response. */
export const CreatorIntentEvidenceSchema = z.object({
  profileId: z.string().min(1),
  content: z.string(),
  videoUrl: z.string().url().refine(isHttpsPublicUrl, 'HTTPS public media URL required').optional(),
  coverUrl: z.string().url().refine(isHttpsPublicUrl, 'HTTPS public media URL required').optional(),
  mediaKind: z.enum(['text', 'images', 'thread']).optional(),
  title: z.string().optional(),
  mediaItems: z.array(z.object({
    url: z.string().url().refine(isHttpsPublicUrl, 'HTTPS public media URL required'),
    type: z.literal('image'),
  }).strict()).optional(),
  threadItems: z.array(z.object({
    content: z.string(), mediaItems: z.array(z.object({
      url: z.string().url().refine(isHttpsPublicUrl, 'HTTPS public media URL required'), type: z.literal('image'),
    }).strict()),
  }).strict()).optional(),
  submittedAt: z.string().datetime(),
}).strict().superRefine((value, ctx) => {
  if (!value.mediaKind && (!value.videoUrl || !value.coverUrl)) ctx.addIssue({ code: 'custom', message: 'Legacy evidence requires video and cover URLs' });
  if (value.mediaKind && (!value.mediaItems || value.videoUrl || value.coverUrl)) ctx.addIssue({ code: 'custom', message: 'Content evidence requires explicit ordered media without video/cover URLs' });
  if (value.mediaKind === 'text' && value.mediaItems?.length) ctx.addIssue({ code: 'custom', message: 'Text evidence must have no media' });
  if (value.mediaKind === 'thread' && (!value.threadItems || value.threadItems.length < 2)) ctx.addIssue({ code: 'custom', message: 'Thread evidence requires full ordered items' });
  if (value.mediaKind === 'images' && !value.mediaItems?.length) ctx.addIssue({ code: 'custom', message: 'Image evidence requires ordered images' });
  if (value.mediaKind && value.title === undefined) ctx.addIssue({ code: 'custom', message: 'Content evidence requires exact title' });
  if (value.mediaKind === 'thread' && value.mediaItems?.length) ctx.addIssue({ code: 'custom', message: 'Thread evidence uses only per-item attachments' });
  if (value.mediaKind !== 'thread' && value.threadItems !== undefined) ctx.addIssue({ code: 'custom', message: 'Only native thread evidence may contain thread items' });
});
export type CreatorIntentEvidence = z.infer<typeof CreatorIntentEvidenceSchema>;

function isHttpsPublicUrl(value: string): boolean {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password) return false;
    const hostname = url.hostname.toLowerCase().replace(/\.$/, '');
    if (!hostname.includes('.') && !hostname.startsWith('[')) return false;
    if (hostname === 'localhost' || /\.(?:localhost|local|internal)$/.test(hostname)) return false;
    if (hostname.startsWith('[')) {
      // Only global-unicast IPv6 literals; exclude documentation addresses.
      return /^\[[23][a-f0-9]{0,3}:/.test(hostname) && !hostname.startsWith('[2001:db8:');
    }
    if (/^\d+\.\d+\.\d+\.\d+$/.test(hostname)) {
      const [a = 0, b = 0] = hostname.split('.').map(Number);
      return a !== 0 && a !== 10 && a !== 127 && a < 224 &&
        !(a === 100 && b >= 64 && b <= 127) && !(a === 169 && b === 254) &&
        !(a === 172 && b >= 16 && b <= 31) && !(a === 192 && (b === 168 || b === 0)) &&
        !(a === 198 && (b === 18 || b === 19));
    }
    return true;
  } catch { return false; }
}

export const CreatorIntentSchema = z.object({
  schemaVersion: z.literal(1), idempotencyKey: z.string().regex(/^creator:[a-f0-9]{64}$/),
  platform: CreatorPlatformSchema, accountId: z.string().min(1), projectId: z.string(), videoSha256: hash.optional(), digest: hash,
  evidence: CreatorIntentEvidenceSchema.optional(),
  /** Nonvideo keys bind the complete reviewed payload, not a pretend video. */
  mediaKind: z.enum(['text', 'images', 'thread']).optional(),
  payloadSha256: hash.optional(),
}).strict().superRefine((value, ctx) => {
  if (value.mediaKind ? !value.payloadSha256 || value.videoSha256 !== undefined : !value.videoSha256 || value.payloadSha256 !== undefined) ctx.addIssue({ code: 'custom', message: 'Intent requires mode-specific payload hash' });
  if (value.evidence && value.evidence.mediaKind !== value.mediaKind) ctx.addIssue({ code: 'custom', message: 'Intent/evidence mode mismatch' });
  if (value.mediaKind && !value.evidence) ctx.addIssue({ code: 'custom', message: 'Nonvideo intents require immutable full evidence' });
  if (value.mediaKind === 'thread' && value.platform !== 'twitter') ctx.addIssue({ code: 'custom', message: 'Native threads support only twitter' });
});
export type CreatorIntent = z.infer<typeof CreatorIntentSchema>;
export const CreatorTargetResultSchema = z.object({
  platform: CreatorPlatformSchema, accountId: z.string().optional(), idempotencyKey: z.string(), state: z.enum(['published', 'pending', 'failed', 'uncertain', 'not-started']),
  remoteId: z.string().optional(), url: z.string().optional(), detail: z.string().optional(),
}).strict();
export type CreatorTargetResult = z.infer<typeof CreatorTargetResultSchema>;
export const CreatorRemotePostSchema = z.object({
  _id: z.string().optional(), id: z.string().optional(), idempotencyKey: z.string().optional(),
  platforms: z.array(z.object({ platform: z.string(), status: z.string().optional(), platformPostUrl: z.string().optional(), errorMessage: z.string().optional() })).default([]),
});
export const CreatorLookupSchema = z.object({ post: CreatorRemotePostSchema.optional(), posts: z.array(CreatorRemotePostSchema).optional(), data: z.union([CreatorRemotePostSchema, z.array(CreatorRemotePostSchema)]).optional() });
