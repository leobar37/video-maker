import { z } from "zod";
import { CreatorPlatformSchema } from "./creator";
import { Sha256Schema, IsoTimestampSchema } from "./primitives";
import { RemovalRangeSchema } from "./video-workflow";
export const PublishingProfileSchema = z
  .object({
    schemaVersion: z.literal(1),
    presetPath: z.string().min(1),
    snapshotPath: z.string().min(1),
    presetSha256: Sha256Schema,
    presetId: z.string().min(1),
    profile: z.object({ id: z.string().min(1), name: z.string().min(1) }),
    targets: z.array(
      z.object({
        platform: CreatorPlatformSchema,
        accountId: z.string().min(1),
        username: z.string().min(1),
      }),
    ),
    updatedAt: IsoTimestampSchema,
  })
  .strict();
export type PublishingProfile = z.infer<typeof PublishingProfileSchema>;
export const SocialCopySchema = z
  .object({
    title: z.string().trim().min(1).max(200),
    description: z.string().trim().min(1).max(5000),
    tags: z.array(z.string()).default([]),
  })
  .strict();
export type SocialCopy = z.infer<typeof SocialCopySchema>;
export const SocialDraftSchema = z
  .object({
    schemaVersion: z.literal(1),
    kind: z.enum(["edition", "clip"]),
    artifactId: z.string().min(1),
    presetSha256: Sha256Schema,
    platformContent: z.partialRecord(CreatorPlatformSchema, SocialCopySchema),
    accountIds: z.array(z.string().min(1)),
    updatedAt: IsoTimestampSchema,
  })
  .strict();
export type SocialDraft = z.infer<typeof SocialDraftSchema>;
export const ReviewFeedbackSchema = z
  .object({
    id: z.string().min(1),
    at: IsoTimestampSchema,
    kind: z.enum(["original", "edition", "clip"]),
    artifactId: z.string().optional(),
    timeSec: z.number().finite().nonnegative().optional(),
    text: z.string().trim().min(1).max(2000),
  })
  .strict();
export type ReviewFeedback = z.infer<typeof ReviewFeedbackSchema>;
export const FeedbackLogSchema = z
  .object({ schemaVersion: z.literal(1), items: z.array(ReviewFeedbackSchema) })
  .strict();
export const ArtifactLinksSchema = z
  .object({
    mp4Url: z.string().url(),
    reviewUrl: z.string().url(),
    transcriptUrl: z.string().url().optional(),
    downloadUrl: z.string().url(),
    sha256: Sha256Schema,
  })
  .strict();
export type ArtifactLinks = z.infer<typeof ArtifactLinksSchema>;

export const AgentResponseSchema = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), data: z.unknown() }),
  z.object({ ok: z.literal(false), error: z.string() }),
]);
export const AgentCsrfSchema = z.object({
  ok: z.literal(true),
  token: z.string().min(1),
});
export const AgentCopyFileSchema = z.object({
  accountIds: z.array(z.string().min(1)).min(1),
  platformContent: z.partialRecord(CreatorPlatformSchema, SocialCopySchema),
});
export const AgentCutsFileSchema = z.union([
  z.array(RemovalRangeSchema),
  z.object({ ranges: z.array(RemovalRangeSchema) }),
]);
