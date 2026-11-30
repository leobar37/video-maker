/**
 * Dashboard contracts (`@videomaker/schemas`): validated shapes for the local
 * project dashboard — imported videos, clip-cut manifests, human feedback,
 * dashboard DTOs and publication mutations. File producers (`targets-pull`,
 * `targets-transcribe`, `clip-cut`) and the dashboard consumer share these so
 * no unchecked `JSON.parse(...) as X` survives at a boundary.
 *
 * Publication truth is NOT here: provider state lives in canonical creator
 * projects (`publication/draft.json`, `publication/intents/*`, receipts).
 * `PublishDocSchema` exists only to migrate human-authored copy out of the
 * legacy `clips/publish.json` projection.
 */
import { z } from 'zod';
import { IsoTimestampSchema, SLUG_PATTERN, Sha256Schema } from './primitives';

const slugId = z.string().regex(SLUG_PATTERN, 'ID de proyecto/clip: minúsculas, dígitos y guiones.');
const relPath = z.string().min(1).refine((value) => !value.includes('..') && !value.startsWith('/'), 'Ruta relativa obligatoria (sin .. ni raíz).');

// ---------------------------------------------------------------------------
// imports/manifest.json — escrito por `targets-pull`
// ---------------------------------------------------------------------------

export const ImportTranscriptRefSchema = z.object({
  jsonPath: z.string().min(1),
  mdPath: z.string().min(1),
  language: z.string().nullable(),
  words: z.number().int().nonnegative(),
});
export type ImportTranscriptRef = z.infer<typeof ImportTranscriptRefSchema>;

export const ImportEntrySchema = z.object({
  target: z.string().min(1),
  root: z.string().min(1),
  relPath: z.string().min(1),
  localPath: z.string().min(1),
  bytes: z.number().int().nonnegative(),
  mtimeMs: z.number().nonnegative(),
  importedAt: IsoTimestampSchema,
  durationSec: z.number().nonnegative().optional(),
  width: z.number().int().positive().optional(),
  height: z.number().int().positive().optional(),
  videoCodec: z.string().optional(),
  hasAudio: z.boolean().optional(),
  noAudio: z.boolean().optional(),
  deletedRemoteAt: IsoTimestampSchema.optional(),
  transcript: ImportTranscriptRefSchema.optional(),
});
export type ImportEntry = z.infer<typeof ImportEntrySchema>;

export const ImportsManifestSchema = z.object({
  schemaVersion: z.literal(1),
  updatedAt: IsoTimestampSchema,
  files: z.array(ImportEntrySchema),
});
export type ImportsManifest = z.infer<typeof ImportsManifestSchema>;

// ---------------------------------------------------------------------------
// projects/<id>/renders/clips/manifest.json — escrito por `clip-cut`
// ---------------------------------------------------------------------------

export const ClipManifestEntrySchema = z.object({
  id: slugId,
  file: z.string().min(1),
  cover: z.string().min(1),
  startSec: z.number().nonnegative(),
  endSec: z.number().positive(),
  sourceStartSec: z.number().nonnegative(),
  sourceEndSec: z.number().positive(),
});
export type ClipManifestEntry = z.infer<typeof ClipManifestEntrySchema>;

export const ClipManifestSchema = z.object({
  schemaVersion: z.literal(1),
  source: z.string().min(1).optional(),
  layout: z.string().min(1).optional(),
  clips: z.array(ClipManifestEntrySchema),
});
export type ClipManifest = z.infer<typeof ClipManifestSchema>;

/** `clips/words.json`: envuelto en `{words:[...]}` (prep) o array plano. */
export const SourceWordsSchema = z.union([
  z.object({ words: z.array(z.object({ t: z.number(), end: z.number(), text: z.string() })) }),
  z.array(z.object({ t: z.number(), end: z.number(), text: z.string() })),
]).transform((value) => (Array.isArray(value) ? value : value.words));
export type SourceWords = z.infer<typeof SourceWordsSchema>;

/** `clips/captions.json`: caption propuesto por clip (texto libre con hashtags). */
export const CaptionsFileSchema = z.record(slugId, z.string().min(1));
export type CaptionsFile = z.infer<typeof CaptionsFileSchema>;

// ---------------------------------------------------------------------------
// Feedback humano: notas/aprobación de intención; NUNCA estado de proveedor
// ---------------------------------------------------------------------------

export const FeedbackItemSchema = z.object({ at: IsoTimestampSchema, text: z.string().min(1) });
export type FeedbackItem = z.infer<typeof FeedbackItemSchema>;

export const FeedbackDocSchema = z.object({
  schemaVersion: z.literal(1),
  clips: z.record(slugId, z.object({
    approved: z.boolean().optional(),
    approvedAt: IsoTimestampSchema.optional(),
    items: z.array(FeedbackItemSchema),
  })),
});
export type FeedbackDoc = z.infer<typeof FeedbackDocSchema>;

export const FeedbackInputSchema = z.object({
  projectId: slugId,
  clipId: slugId,
  text: z.string().max(2000).default(''),
  approve: z.boolean().default(false),
}).refine((input) => input.text !== '' || input.approve, { message: 'feedback vacío' });
export type FeedbackInput = z.infer<typeof FeedbackInputSchema>;

// ---------------------------------------------------------------------------
// Legado `clips/publish.json`: SOLO migración de copy; estado real = creator
// ---------------------------------------------------------------------------

export const PublishStateSchema = z.enum(['draft', 'prepared', 'publishing', 'pending', 'published', 'failed', 'uncertain']);
export type PublishState = z.infer<typeof PublishStateSchema>;

export const LegacyPublishDocSchema = z.object({
  schemaVersion: z.literal(1),
  clips: z.record(slugId, z.object({
    state: PublishStateSchema.optional(),
    title: z.string().max(200).optional(),
    description: z.string().max(2200).optional(),
    targets: z.array(z.string()).optional(),
    updatedAt: IsoTimestampSchema.optional(),
    url: z.string().optional(),
  })),
});
export type LegacyPublishDoc = z.infer<typeof LegacyPublishDocSchema>;

// ---------------------------------------------------------------------------
// Registro de revisión por clip (proyecto creator + selección de destinos)
// ---------------------------------------------------------------------------

export const ReviewTargetSchema = z.object({
  platform: z.string().min(1),
  accountId: z.string().min(1),
  username: z.string().min(1),
});
export type ReviewTarget = z.infer<typeof ReviewTargetSchema>;

export const ReviewTargetResultSchema = z.object({
  platform: z.string().min(1),
  accountId: z.string().min(1),
  state: z.enum(['published', 'pending', 'failed', 'uncertain', 'not-started']),
  remoteId: z.string().optional(),
  url: z.string().optional(),
  detail: z.string().optional(),
});
export type ReviewTargetResult = z.infer<typeof ReviewTargetResultSchema>;

/** Proyección de dashboard: humano+creator; jamás escribe estado de proveedor a mano. */
export const ClipReviewSchema = z.object({
  clipId: slugId,
  creatorProject: slugId,
  title: z.string().min(1).max(200),
  description: z.string().max(2200),
  targets: z.array(ReviewTargetSchema).min(1),
  state: PublishStateSchema,
  digest: Sha256Schema.nullable(),
  preparedAt: IsoTimestampSchema.optional(),
  confirmedAt: IsoTimestampSchema.optional(),
  checkedAt: IsoTimestampSchema.optional(),
  updatedAt: IsoTimestampSchema,
  results: z.array(ReviewTargetResultSchema).default([]),
});
export type ClipReview = z.infer<typeof ClipReviewSchema>;

export const ProjectReviewsSchema = z.object({
  schemaVersion: z.literal(1),
  clips: z.record(slugId, ClipReviewSchema),
});
export type ProjectReviews = z.infer<typeof ProjectReviewsSchema>;

// ---------------------------------------------------------------------------
// DTOs servidos al browser (nunca rutas absolutas)
// ---------------------------------------------------------------------------

export const ClipTranscriptParagraphSchema = z.object({ t: z.number().nonnegative(), text: z.string() });
export type ClipTranscriptParagraph = z.infer<typeof ClipTranscriptParagraphSchema>;

export const DashboardClipSchema = z.object({
  id: z.string().min(3), // `<projectId>/<clipId>`
  clipId: slugId,
  projectId: slugId,
  title: z.string().min(1),
  mediaPath: relPath, // servicePath relativo: clips/<projectId>/<archivo>
  coverPath: relPath.optional(),
  durationSec: z.number().nonnegative(),
  bytes: z.number().int().nonnegative().optional(),
  sourceRange: z.string(),
  sourceStartSec: z.number().nonnegative(),
  sourceEndSec: z.number().positive(),
  description: z.string().optional(),
  caption: z.string().optional(),
  state: PublishStateSchema,
  review: ClipReviewSchema.nullable(),
  approved: z.boolean(),
});
export type DashboardClip = z.infer<typeof DashboardClipSchema>;

export const DashboardSourceSchema = z.object({
  projectId: slugId,
  title: z.string().min(1),
  mediaPath: relPath,
  durationSec: z.number().nonnegative(),
  bytes: z.number().int().nonnegative(),
  description: z.string(),
  /** Procedencia inferida: import de origen (target + ruta mostrable). */
  originImport: z.object({
    target: z.string().min(1),
    label: z.string().min(1),
    mediaPath: relPath,
    durationSec: z.number().nonnegative().optional(),
  }).optional(),
});
export type DashboardSource = z.infer<typeof DashboardSourceSchema>;

export const DashboardImportSchema = z.object({
  id: z.string().min(3),
  label: z.string().min(1),
  target: z.string().min(1),
  mediaPath: relPath,
  durationSec: z.number().nonnegative(),
  bytes: z.number().int().nonnegative().optional(),
  width: z.number().int().positive().optional(),
  height: z.number().int().positive().optional(),
  language: z.string().nullable(),
  paragraphs: z.array(ClipTranscriptParagraphSchema),
  description: z.string().optional(),
  noAudio: z.boolean().optional(),
});
export type DashboardImport = z.infer<typeof DashboardImportSchema>;

export const DashboardProjectSchema = z.object({
  projectId: slugId,
  source: DashboardSourceSchema.nullable(),
  clips: z.array(DashboardClipSchema),
});
export type DashboardProject = z.infer<typeof DashboardProjectSchema>;

export const DashboardStateSchema = z.object({
  schemaVersion: z.literal(1),
  projects: z.array(DashboardProjectSchema),
  imports: z.array(DashboardImportSchema),
});
export type DashboardState = z.infer<typeof DashboardStateSchema>;

// ---------------------------------------------------------------------------
// Mutaciones de publicación (server functions; digest/proveedor NUNCA entran)
// ---------------------------------------------------------------------------

export const TargetSelectionSchema = z.object({
  platform: z.string().min(1),
  accountId: z.string().min(1),
});
export type TargetSelection = z.infer<typeof TargetSelectionSchema>;

export const PreparePublicationInputSchema = z.object({
  projectId: slugId,
  clipId: slugId,
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().min(1).max(2200),
  targets: z.array(TargetSelectionSchema).min(1),
});
export type PreparePublicationInput = z.infer<typeof PreparePublicationInputSchema>;

export const ConfirmPublicationInputSchema = z.object({
  projectId: slugId,
  clipId: slugId,
  digest: Sha256Schema,
  targets: z.array(TargetSelectionSchema).min(1),
});
export type ConfirmPublicationInput = z.infer<typeof ConfirmPublicationInputSchema>;

export const StatusInputSchema = z.object({ projectId: slugId, clipId: slugId });
export type StatusInput = z.infer<typeof StatusInputSchema>;
