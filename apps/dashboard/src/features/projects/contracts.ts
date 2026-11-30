import type {
  CreativeProject,
  ContentProjectState,
  ContentContextRevision,
  ContentPiece,
  ContentPieceRevision,
  ContentMediaAsset,
  ContentPublication,
  ContentFeedback,
  PublishingProfile,
  CreatorPlatform,
} from "@videomaker/schemas";
import type { HistoryEntry, VideoLibraryItem } from "../videos/contracts";
export type ProjectTab = "overview" | "video" | "content";
export interface ContentProjectSummary {
  project: CreativeProject;
  summary: string;
  videoCount: number;
  contentCount: number;
  publishedCount: number;
  openFeedbackCount: number;
  coverUrl: string | null;
  registered: boolean;
  needsAttention?: boolean;
}
export interface ContentProjectLibrary {
  projects: ContentProjectSummary[];
  unassignedVideos: VideoLibraryItem[];
}
export interface WorkspaceContentPiece {
  piece: ContentPiece;
  revision: ContentPieceRevision;
  revisions: ContentPieceRevision[];
  publications: Array<ContentPublication & { reviewReady: boolean }>;
  warnings: string[];
}
export interface WorkspaceContentAsset {
  asset: ContentMediaAsset;
  originalUrl: string;
  variantUrls: Partial<Record<CreatorPlatform, string>>;
}
export interface ContentProjectWorkspace {
  project: CreativeProject;
  state: ContentProjectState;
  context: ContentContextRevision;
  contextHistory: ContentContextRevision[];
  videos: Array<{
    projectId: string;
    title: string;
    durationSec: number;
    thumbnailUrl: string | null;
    sourceSha256: string;
    editState: VideoLibraryItem["editState"];
  }>;
  pieces: WorkspaceContentPiece[];
  assets: WorkspaceContentAsset[];
  profile: PublishingProfile | null;
  feedback: ContentFeedback[];
  history: ContentHistoryEntry[];
}
export interface ContentHistoryEntry extends HistoryEntry {
  pieceId?: string;
  revisionId?: string;
  text?: string;
  mediaUrl?: string;
  mediaType?: string;
  detail?: string;
  mediaUrls?: Array<{ url: string; mediaType: string; altText?: string }>;
}
export type UiResult<T> = { ok: true; data: T } | { ok: false; error: string };
