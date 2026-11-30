import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import type { VideoPublication, VideoWorkspaceData } from "./contracts";

const api = vi.hoisted(() => ({
  getToken: vi.fn(),
  prepareMedia: vi.fn(),
  publishMedia: vi.fn(),
  refreshMedia: vi.fn(),
  cutClip: vi.fn(),
  reviewTranscript: vi
    .fn()
    .mockResolvedValue({ ok: true, data: { words: [] } }),
  getArtifactLinks: vi.fn().mockResolvedValue({
    ok: true,
    data: {
      mp4Url: "http://100.64.0.2:9000/video.mp4",
      downloadUrl: "http://100.64.0.2:9000/download",
      reviewUrl: "http://100.64.0.2:9000/review",
      sha256: "b".repeat(64),
    },
  }),
  saveReviewFeedback: vi.fn(),
  approveEdition: vi.fn(),
}));
vi.mock("./server", () => ({
  ...api,
  getWorkspace: vi.fn(),
  getLibrary: vi.fn(),
  openSource: vi.fn(),
  saveCutList: vi.fn(),
  suggestCuts: vi.fn(),
  renderClean: vi.fn(),
  approveEdition: api.approveEdition,
}));
vi.mock("@tanstack/react-router", () => ({
  Link: ({
    to,
    children,
    className,
  }: {
    to: string;
    children: ReactNode;
    className?: string;
  }) => (
    <a href={to} className={className}>
      {children}
    </a>
  ),
  useNavigate: () => vi.fn(),
}));
vi.mock("@remotion/player", () => ({
  Player: () => <div data-testid="cut-preview-player" />,
}));
vi.mock("remotion", () => ({
  AbsoluteFill: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
  Sequence: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  OffthreadVideo: ({ src }: { src: string }) => <video src={src} />,
}));

import { VideoWorkspace, WorkspaceNavigation } from "./VideoWorkspace";
import { SourceCard } from "./VideoLibrary";
import { ClipStudio } from "./ClipStudio";
import { PublishStudio } from "./PublishStudio";
import { CutComposition } from "../editing/CutPreview";
import { TranscriptReview } from "./TranscriptReview";
import { FullLengthEditor } from "../editing/FullLengthEditor";
import { ResultLinks, safeResultUrl } from "./ResultLinks";
import { ReviewPane } from "./ReviewPane";
import { getWorkspace } from "./server";

const hash = "a".repeat(64);
const probe = {
  width: 1920,
  height: 1080,
  fps: 30,
  rationalFps: "30/1",
  durationSec: 10,
  durationFrames: 300,
  audioStreams: 1,
  sampleRate: 48000,
  channels: 2,
};
function fixture(approved = true): VideoWorkspaceData {
  return {
    workflow: {
      schemaVersion: 1,
      projectId: "test-video",
      title: "Mac recording",
      source: {
        importId: "import-1",
        target: "mac",
        root: "/video",
        relPath: "recording.mp4",
        localPath: "/video/recording.mp4",
        sha256: hash,
        probe,
      },
      currentRevisionId: "v1",
      approvedEditionId: approved ? "v1" : null,
      publicationProjectPaths: [],
    },
    originalUrl: "/original.mp4",
    originalThumbnailUrl: "/thumb.jpg",
    revision: null,
    edition: {
      schemaVersion: 1,
      editionId: "v1",
      revisionId: "v1",
      parentSourceSha256: hash,
      edlDigest: hash,
      file: "clean.mp4",
      sha256: hash,
      probe,
    },
    editionUrl: "/clean.mp4",
    clips: [],
    jobs: [],
    history: [],
    publications: [],
    legacyClips: [],
    destinations: [
      {
        platform: "youtube",
        accountId: "exact-youtube-account",
        username: "my-channel",
      },
    ],
  };
}
const publication: VideoPublication = {
  publicationId: "publication-1",
  kind: "edition",
  artifactId: "v1",
  creatorProjectPath: "creator",
  digest: hash,
  title: "My title",
  description: "My description",
  accountIds: ["exact-youtube-account"],
  state: "prepared",
  results: [],
};
function mount(node: ReactNode) {
  return render(
    <QueryClientProvider
      client={
        new QueryClient({
          defaultOptions: {
            queries: { retry: false },
            mutations: { retry: false },
          },
        })
      }
    >
      {node}
    </QueryClientProvider>,
  );
}
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});
async function prepare() {
  api.getToken.mockResolvedValue("csrf-token");
  api.prepareMedia.mockResolvedValue({ ok: true, data: publication });
  mount(
    <PublishStudio
      workspace={fixture()}
      selectClip={vi.fn()}
      refresh={async () => undefined}
    />,
  );
  fireEvent.click(screen.getByText("Advanced publishing"));
  fireEvent.change(screen.getByLabelText("Publication title"), {
    target: { value: "My title" },
  });
  fireEvent.change(screen.getByLabelText("Description"), {
    target: { value: "My description" },
  });
  fireEvent.click(screen.getByLabelText(/Account ID: exact-youtube-account/));
  fireEvent.click(screen.getByRole("button", { name: "Prepare upload" }));
  await screen.findByText("Final publication review");
}
describe("source-first workspace", () => {
  it("embeds the unchanged original without another page header or back link", async () => {
    vi.mocked(getWorkspace).mockResolvedValue({
      ok: true,
      data: fixture(false),
    });
    mount(
      <VideoWorkspace
        embedded
        projectId="test-video"
        step="original"
        navigate={vi.fn()}
      />,
    );
    await screen.findByRole("heading", { name: "Original source" });
    expect(screen.queryByRole("banner")).toBeNull();
    expect(screen.queryByRole("link", { name: /Back to/ })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Mac recording" })).toBeNull();
    expect(
      screen.getByRole("navigation", { name: "Video workflow" }),
    ).toBeTruthy();
    expect(
      (screen.getByRole("button", { name: /Clips/ }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    expect(document.querySelector("video")?.getAttribute("src")).toBe(
      "/original.mp4",
    );
  });
  it("keeps Back navigation visible and stages explicit, with Clips gated", () => {
    const onChange = vi.fn();
    mount(
      <WorkspaceNavigation
        step="original"
        approved={false}
        onChange={onChange}
      />,
    );
    expect(
      screen
        .getByRole("link", { name: /Back to Projects/ })
        .getAttribute("href"),
    ).toBe("/");
    expect(
      (screen.getByRole("button", { name: /Clips/ }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: /Full-length edit/ }));
    expect(onChange).toHaveBeenCalledWith("edit");
    expect(
      screen
        .getByRole("button", { name: /Original/ })
        .getAttribute("aria-current"),
    ).toBe("step");
  });
  it("shows a source card even when there are no clips or publications", () => {
    const onOpen = vi.fn();
    mount(
      <SourceCard
        item={{
          sourceKey: "source",
          projectId: null,
          title: "Unedited Mac video",
          originalDurationSec: 629.9,
          thumbnailUrl: "/real.jpg",
          editState: "original",
          clipCount: 0,
          publishedCount: 0,
        }}
        onOpen={onOpen}
      />,
    );
    expect(screen.getByText("0 clips · 0 publications")).toBeTruthy();
    expect(screen.getByText("Original imported")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Unedited Mac video/ }));
    expect(onOpen).toHaveBeenCalledOnce();
  });
  it("uses only source video in the cut preview, with no burn-in caption overlay", () => {
    const { container } = render(
      <CutComposition
        sourceUrl="/original.mp4"
        timeline={[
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
        ]}
      />,
    );
    expect(container.querySelectorAll("video")).toHaveLength(2);
    expect(container.textContent).toBe("");
    expect(container.querySelector("track")).toBeNull();
  });
  it("cannot create a clip before explicit full-edit approval", () => {
    mount(
      <ClipStudio
        workspace={fixture(false)}
        selectClip={vi.fn()}
        refresh={async () => undefined}
      />,
    );
    expect(screen.getByText("Clips unlock after approval")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Create clip" })).toBeNull();
    expect(api.cutClip).not.toHaveBeenCalled();
  });
  it("invalidates digest confirmation when publication copy changes", async () => {
    await prepare();
    expect(screen.getByText(hash)).toBeTruthy();
    fireEvent.click(
      screen.getByLabelText(
        "I confirm this exact media, copy and account selection",
      ),
    );
    fireEvent.change(screen.getByLabelText("Description"), {
      target: { value: "Changed copy" },
    });
    expect(screen.queryByRole("button", { name: "Publish" })).toBeNull();
    expect(api.publishMedia).not.toHaveBeenCalled();
    expect(api.prepareMedia).toHaveBeenCalledWith({
      data: expect.objectContaining({
        accountIds: ["exact-youtube-account"],
        csrf: "csrf-token",
      }),
    });
  });
  it("never displays success when publication returns ok:false", async () => {
    api.publishMedia.mockResolvedValue({
      ok: false,
      error: "Provider rejected the request",
    });
    await prepare();
    fireEvent.click(
      screen.getByLabelText(
        "I confirm this exact media, copy and account selection",
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: "Publish" }));
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toContain(
        "Provider rejected the request",
      ),
    );
    expect(screen.queryByRole("heading", { name: /^Published$/ })).toBeNull();
  });
  it("keeps pending provider state distinct from published", async () => {
    api.publishMedia.mockResolvedValue({
      ok: true,
      data: { ...publication, state: "pending" },
    });
    await prepare();
    fireEvent.click(
      screen.getByLabelText(
        "I confirm this exact media, copy and account selection",
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: "Publish" }));
    await screen.findByRole("heading", { name: "Processing" });
    expect(screen.queryByRole("heading", { name: /^Published$/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Publish$/ })).toBeNull();
  });
  it("shows timestamped transcript by default and seeks without overlays", async () => {
    api.reviewTranscript.mockResolvedValue({
      ok: true,
      data: {
        language: "en",
        words: [
          { word: "Review", start: 4, end: 4.3 },
          { word: "here.", start: 4.3, end: 5 },
        ],
      },
    });
    const seek = vi.fn();
    const { container } = mount(
      <TranscriptReview projectId="test-video" edited={false} onSeek={seek} />,
    );
    expect(container.querySelector("details")?.open).toBe(true);
    const cue = await screen.findByRole("button", { name: /Review here/ });
    fireEvent.click(cue);
    expect(seek).toHaveBeenCalledWith(4);
    expect(api.reviewTranscript).toHaveBeenCalledWith({
      data: { projectId: "test-video", edited: false },
    });
    expect(container.querySelector("track")).toBeNull();
  });
  it("keeps manual editing closed and never approves or fabricates progress", () => {
    api.reviewTranscript.mockResolvedValue({ ok: true, data: { words: [] } });
    api.getArtifactLinks.mockResolvedValue({
      ok: false,
      error: "Not available",
    });
    const { container } = mount(
      <FullLengthEditor
        workspace={fixture()}
        refresh={async () => undefined}
      />,
    );
    expect(
      container.querySelector(".advanced-editing")?.hasAttribute("open"),
    ).toBe(false);
    expect(container.querySelectorAll("video")).toHaveLength(1);
    expect(container.textContent).toContain(
      "The agent handles cuts and exports from our conversation",
    );
    expect(container.textContent).not.toContain("10%");
    expect(api.approveEdition).not.toHaveBeenCalled();
  });
  it("renders direct remote links and rejects loopback links", async () => {
    api.getArtifactLinks.mockResolvedValue({
      ok: true,
      data: {
        mp4Url: "http://100.64.0.2:9000/video.mp4",
        downloadUrl: "http://100.64.0.2:9000/download",
        transcriptUrl: "http://100.64.0.2:9000/transcript",
        reviewUrl: "http://100.64.0.2:9000/review",
        sha256: hash,
      },
    });
    mount(
      <ResultLinks projectId="test-video" kind="edition" artifactId="v1" />,
    );
    expect(
      (await screen.findByRole("link", { name: "Open MP4" })).getAttribute(
        "href",
      ),
    ).toBe("http://100.64.0.2:9000/video.mp4");
    expect(screen.getByRole("link", { name: "Download" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Transcript" })).toBeTruthy();
    expect(safeResultUrl("http://localhost:9000/video.mp4")).toBeUndefined();
    expect(safeResultUrl("http://127.0.0.1:9000/video.mp4")).toBeUndefined();
  });
  it("saves timestamped feedback without requiring commands", async () => {
    api.getToken.mockResolvedValue("csrf-token");
    api.saveReviewFeedback.mockResolvedValue({
      ok: true,
      data: {
        id: "feedback-1",
        kind: "edition",
        artifactId: "v1",
        text: "Keep this sentence",
        timeSec: 4,
        at: "2026-10-12T00:00:00Z",
      },
    });
    mount(
      <ReviewPane
        workspace={fixture()}
        kind="edition"
        artifactId="v1"
        onSeek={vi.fn()}
        refresh={async () => undefined}
      />,
    );
    fireEvent.click(screen.getByRole("tab", { name: "Feedback" }));
    fireEvent.change(screen.getByLabelText("Feedback for the agent"), {
      target: { value: "Keep this sentence" },
    });
    fireEvent.change(screen.getByLabelText("Timestamp (seconds, optional)"), {
      target: { value: "4" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send feedback" }));
    await screen.findByText("Feedback saved for the agent.");
    expect(api.saveReviewFeedback).toHaveBeenCalledWith({
      data: {
        projectId: "test-video",
        kind: "edition",
        artifactId: "v1",
        timeSec: 4,
        text: "Keep this sentence",
        csrf: "csrf-token",
      },
    });
  });
  it("keeps each network copy distinct and requires explicit final confirmation", async () => {
    const workspace = fixture();
    workspace.publishingProfile = {
      schemaVersion: 1,
      presetPath: "preset.json",
      snapshotPath: "snapshot.json",
      presetSha256: hash,
      presetId: "preset",
      profile: { id: "profile", name: "Chosen creator" },
      targets: [
        {
          platform: "youtube",
          accountId: "exact-youtube-account",
          username: "my-channel",
        },
        {
          platform: "instagram",
          accountId: "exact-instagram-account",
          username: "my-instagram",
        },
      ],
      updatedAt: "2026-10-12T00:00:00Z",
    };
    workspace.socialDrafts = [
      {
        schemaVersion: 1,
        kind: "edition",
        artifactId: "v1",
        presetSha256: hash,
        platformContent: {
          youtube: {
            title: "YouTube title",
            description: "YouTube description",
            tags: [],
          },
          instagram: {
            title: "Instagram title",
            description: "Instagram description",
            tags: [],
          },
        },
        accountIds: ["exact-youtube-account", "exact-instagram-account"],
        updatedAt: "2026-10-12T00:00:00Z",
      },
    ];
    workspace.socialDrafts[0]!.accountIds = ["exact-youtube-account"];
    api.getToken.mockResolvedValue("csrf-token");
    api.prepareMedia.mockResolvedValue({ ok: true, data: publication });
    const { container } = mount(
      <PublishStudio
        workspace={workspace}
        selectClip={vi.fn()}
        refresh={async () => undefined}
      />,
    );
    expect(
      container.querySelector(".advanced-editing")?.hasAttribute("open"),
    ).toBe(false);
    expect(screen.getByText("Chosen creator")).toBeTruthy();
    expect(screen.getByText("YouTube description")).toBeTruthy();
    expect(screen.getByText("Instagram description")).toBeTruthy();
    expect(api.publishMedia).not.toHaveBeenCalled();
    fireEvent.click(
      screen.getByRole("button", {
        name: "Prepare exact copy for final review",
      }),
    );
    await screen.findByText("Final publication review");
    expect(api.prepareMedia).toHaveBeenCalledWith({
      data: expect.objectContaining({
        platformContent: workspace.socialDrafts[0]?.platformContent,
        accountIds: ["exact-youtube-account"],
      }),
    });
    expect(
      (screen.getByRole("button", { name: "Publish" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    expect(api.publishMedia).not.toHaveBeenCalled();
  });
  it("allows persisted exact preparation review and invalidates after manual changes", async () => {
    const workspace = fixture();
    workspace.publishingProfile = {
      schemaVersion: 1,
      presetPath: "preset.json",
      snapshotPath: "snapshot.json",
      presetSha256: hash,
      presetId: "preset",
      profile: { id: "profile", name: "Chosen creator" },
      targets: [
        {
          platform: "youtube",
          accountId: "exact-youtube-account",
          username: "my-channel",
        },
      ],
      updatedAt: "2026-10-12T00:00:00Z",
    };
    workspace.socialDrafts = [
      {
        schemaVersion: 1,
        kind: "edition",
        artifactId: "v1",
        presetSha256: hash,
        platformContent: {
          youtube: {
            title: "YouTube title",
            description: "YouTube description",
            tags: [],
          },
        },
        accountIds: ["exact-youtube-account"],
        updatedAt: "2026-10-12T00:00:00Z",
      },
    ];
    workspace.publications = [{ ...publication, reviewReady: true }];
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const renderStudio = (value: VideoWorkspaceData) => (
      <QueryClientProvider client={client}>
        <PublishStudio
          workspace={value}
          selectClip={vi.fn()}
          refresh={async () => undefined}
        />
      </QueryClientProvider>
    );
    const { rerender } = render(renderStudio(workspace));
    expect(screen.getByText("Final publication review")).toBeTruthy();
    expect(api.prepareMedia).not.toHaveBeenCalled();
    fireEvent.click(
      screen.getByLabelText(
        "I confirm this exact media, copy and account selection",
      ),
    );
    const refreshed = {
      ...workspace,
      publishingProfile: {
        ...workspace.publishingProfile,
        updatedAt: "2026-10-12T00:01:00Z",
      },
      socialDrafts: workspace.socialDrafts.map((draft) => ({
        ...draft,
        updatedAt: "2026-10-12T00:01:00Z",
      })),
    };
    rerender(renderStudio(refreshed));
    expect(
      (screen.getByRole("button", { name: "Publish" }) as HTMLButtonElement)
        .disabled,
    ).toBe(false);
    fireEvent.click(screen.getByText("Advanced publishing"));
    fireEvent.change(screen.getByLabelText("Description"), {
      target: { value: "Manual override" },
    });
    expect(screen.queryByRole("button", { name: "Publish" })).toBeNull();
    fireEvent.change(screen.getByLabelText("Description"), {
      target: { value: "" },
    });
    expect(screen.queryByRole("button", { name: "Publish" })).toBeNull();
    expect(api.publishMedia).not.toHaveBeenCalled();
  });
});
