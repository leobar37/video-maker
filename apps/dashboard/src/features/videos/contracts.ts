import type {
  CleanEdition,
  CutRevision,
  DerivedClip,
  RenderJob,
  VideoWorkflow,
} from "@videomaker/schemas";
import type {
  PublishingProfile,
  SocialDraft,
  ReviewFeedback,
} from "@videomaker/schemas";
import type { CreatorTargetResult } from "@videomaker/schemas";

export interface VideoLibraryItem {
  sourceKey: string;
  projectId: string | null;
  title: string;
  originalDurationSec: number;
  thumbnailUrl: string | null;
  editState: "original" | "draft" | "rendering" | "ready" | "approved";
  clipCount: number;
  publishedCount: number;
}
export interface HistoryEntry {
  projectId: string;
  artifactId: string;
  title: string;
  platform: string;
  accountId: string;
  state: string;
  submittedAt: string | null;
  url?: string;
  remoteId?: string;
}
export interface VideoPublication {
  publicationId: string;
  kind: "edition" | "clip";
  artifactId: string;
  creatorProjectPath: string;
  digest: string | null;
  title: string;
  description: string;
  accountIds: string[];
  state:
    | "not-published"
    | "prepared"
    | "published"
    | "pending"
    | "uncertain"
    | "failed";
  results: CreatorTargetResult[];
  reviewReady?: boolean;
}
export interface WorkspaceClip extends DerivedClip {
  mediaUrl: string;
  coverUrl: string;
  publication: VideoPublication | null;
}
export interface VideoWorkspaceData {
  workflow: VideoWorkflow;
  originalUrl: string;
  originalThumbnailUrl: string | null;
  revision: CutRevision | null;
  edition: CleanEdition | null;
  editionUrl: string | null;
  clips: WorkspaceClip[];
  jobs: RenderJob[];
  history: HistoryEntry[];
  publications: VideoPublication[];
  legacyClips: Array<{ clipId: string; title: string; mediaUrl: string }>;
  destinations: Array<{
    platform: string;
    accountId: string;
    username: string;
  }>;
  publishingProfile?: PublishingProfile | null;
  socialDrafts?: SocialDraft[];
  feedback?: ReviewFeedback[];
}
export type UiResult<T> = { ok: true; data: T } | { ok: false; error: string };
