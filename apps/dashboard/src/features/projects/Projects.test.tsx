import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import {
  ContentContextRevisionSchema,
  ContentMediaAssetSchema,
  ContentPieceRevisionSchema,
  PublishingProfileSchema,
  type ContentAssetLinks,
  type ContentFeedback,
  type ContentPublication,
} from "@videomaker/schemas";
import type {
  ContentHistoryEntry,
  ContentProjectLibrary,
  ContentProjectWorkspace,
  UiResult,
} from "./contracts";

type ProjectInput = { data: { projectId: string } };
const api = vi.hoisted(() => ({
  getProjects: vi.fn<() => Promise<UiResult<ContentProjectLibrary>>>(),
  getProject:
    vi.fn<
      (input: ProjectInput) => Promise<UiResult<ContentProjectWorkspace>>
    >(),
  openProject:
    vi.fn<
      (input: {
        data: { projectId: string; csrf: string };
      }) => Promise<UiResult<ContentProjectWorkspace>>
    >(),
  createIdea:
    vi.fn<
      (input: {
        data: { id: string; name: string; idea?: string; csrf: string };
      }) => Promise<UiResult<ContentProjectWorkspace>>
    >(),
  getContentAssetLinks:
    vi.fn<
      (input: {
        data: { projectId: string; assetId: string; platform?: string };
      }) => Promise<UiResult<ContentAssetLinks>>
    >(),
  addContentFeedback:
    vi.fn<
      (input: {
        data: {
          projectId: string;
          pieceId?: string;
          revisionId?: string;
          text: string;
          timeSec?: number;
          actor: "user";
          csrf: string;
        };
      }) => Promise<UiResult<ContentFeedback>>
    >(),
  prepareContent:
    vi.fn<
      (input: {
        data: {
          projectId: string;
          pieceId: string;
          revisionId: string;
          accountIds: string[];
          csrf: string;
        };
      }) => Promise<UiResult<ContentPublication>>
    >(),
  publishContent:
    vi.fn<
      (input: {
        data: {
          projectId: string;
          publicationId: string;
          digest: string;
          confirm: true;
          csrf: string;
        };
      }) => Promise<UiResult<ContentPublication>>
    >(),
  checkContent:
    vi.fn<
      (input: {
        data: { projectId: string; publicationId: string; csrf: string };
      }) => Promise<UiResult<ContentPublication>>
    >(),
  getContentHistory: vi.fn<() => Promise<UiResult<ContentHistoryEntry[]>>>(),
  getHistory: vi.fn<() => Promise<UiResult<ContentHistoryEntry[]>>>(),
  getToken: vi.fn<() => Promise<string>>(),
  openSource: vi.fn(),
  navigate: vi.fn(),
  video: vi.fn(),
}));
vi.mock("./server", () => api);
vi.mock("../videos/server", () => ({
  getToken: api.getToken,
  openSource: api.openSource,
  getArtifactLinks: vi.fn(),
  getLibrary: vi.fn(),
  getHistory: api.getHistory,
}));
vi.mock("../videos/VideoWorkspace", () => ({
  VideoWorkspace: (props: {
    projectId: string;
    embedded?: boolean;
    step: string;
    clip?: string;
  }) => {
    api.video(props);
    return (
      <div data-testid="embedded-video">
        {props.projectId} · {props.step} · {props.clip}
      </div>
    );
  },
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
  useNavigate: () => api.navigate,
  createFileRoute: () => (options: unknown) => options,
}));

import { ProjectLibrary } from "./ProjectLibrary";
import { ProjectWorkspace } from "./ProjectWorkspace";
import { ProjectContent } from "./ProjectContent";
import { projectSearchSchema } from "./search";
import { PublishedHistory } from "../../routes/publications";

const at = "2026-10-12T10:00:00.000Z";
const hash = "a".repeat(64);
function fixture(): ContentProjectWorkspace {
  const context = ContentContextRevisionSchema.parse({
    schemaVersion: 1,
    projectId: "idea-one",
    revisionId: "context-one",
    createdAt: at,
    brief: {
      summary: "A useful idea without any video",
      thesis: "Share practical advice",
      audience: "Creators",
    },
    videoProjectIds: [],
    decisions: [],
    references: [],
    corrections: [],
  });
  const revision = ContentPieceRevisionSchema.parse({
    schemaVersion: 1,
    projectId: "idea-one",
    pieceId: "post-one",
    revisionId: "draft-one",
    contextRevisionId: "context-one",
    createdAt: at,
    title: "Practical advice",
    intent: "Help creators",
    citations: [{ kind: "idea", note: "Original conversation" }],
    variants: {
      linkedin: {
        format: "post",
        hook: "The real hook",
        text: "Exact LinkedIn body",
        callToAction: "Tell me your experience",
        hashtags: ["#Creators"],
        imageAssetIds: ["image-one"],
      },
      twitter: {
        format: "thread",
        thread: [
          { text: "First exact entry", imageAssetIds: [] },
          { text: "Second exact entry", imageAssetIds: ["image-one"] },
        ],
      },
    },
  });
  const asset = ContentMediaAssetSchema.parse({
    schemaVersion: 1,
    projectId: "idea-one",
    assetId: "image-one",
    kind: "image",
    origin: "graphic",
    createdAt: at,
    altText: "Helpful diagram for creators",
    original: {
      file: "original.png",
      sha256: hash,
      mediaType: "image/png",
      width: 1000,
      height: 1000,
      bytes: 20,
    },
    variants: {},
    recipe: { kind: "image", fit: "contain", headline: "Practical advice" },
  });
  const profile = PublishingProfileSchema.parse({
    schemaVersion: 1,
    presetPath: "/exact/preset.json",
    snapshotPath: "/saved/profile.json",
    presetSha256: hash,
    presetId: "leo",
    profile: { id: "leo", name: "Leo personal" },
    targets: [
      {
        platform: "linkedin",
        accountId: "exact-linkedin",
        username: "leo-name",
      },
      { platform: "twitter", accountId: "exact-x", username: "leo-x" },
    ],
    updatedAt: at,
  });
  return {
    project: {
      schemaVersion: 1,
      id: "idea-one",
      name: "Text idea",
      clientIds: [],
    },
    state: {
      schemaVersion: 1,
      projectId: "idea-one",
      currentContextRevisionId: "context-one",
      createdAt: at,
      updatedAt: at,
    },
    context,
    contextHistory: [context],
    videos: [],
    pieces: [
      {
        piece: {
          schemaVersion: 1,
          projectId: "idea-one",
          pieceId: "post-one",
          currentRevisionId: "draft-one",
          createdAt: at,
          updatedAt: at,
        },
        revision,
        revisions: [revision],
        publications: [],
        warnings: [],
      },
    ],
    assets: [
      {
        asset,
        originalUrl: "http://100.64.0.2:9000/original.png",
        variantUrls: {
          linkedin: "http://100.64.0.2:9000/linkedin.png",
          twitter: "http://100.64.0.2:9000/x.png",
        },
      },
    ],
    profile,
    feedback: [],
    history: [],
  };
}
function publication(): ContentPublication & { reviewReady: boolean } {
  return {
    schemaVersion: 1,
    publicationId: "publication-one",
    projectId: "idea-one",
    pieceId: "post-one",
    revisionId: "draft-one",
    contextRevisionId: "context-one",
    creatorProjectPath: "/saved/creator",
    digest: hash,
    profileSha256: hash,
    accountIds: ["exact-linkedin"],
    createdAt: at,
    state: "prepared",
    results: [],
    reviewReady: true,
  };
}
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
beforeEach(() => {
  vi.clearAllMocks();
  api.getToken.mockResolvedValue("csrf-token");
  api.getProject.mockResolvedValue({ ok: true, data: fixture() });
  api.getContentAssetLinks.mockResolvedValue({
    ok: true,
    data: {
      url: "http://100.64.0.2:9000/image.png",
      downloadUrl: "http://100.64.0.2:9000/download",
      reviewUrl: "http://100.64.0.2:9000/review",
      sha256: hash,
      mediaType: "image/png",
    },
  });
  api.createIdea.mockResolvedValue({ ok: true, data: fixture() });
  api.publishContent.mockResolvedValue({
    ok: true,
    data: { ...publication(), state: "pending" },
  });
  api.checkContent.mockResolvedValue({
    ok: true,
    data: { ...publication(), state: "pending" },
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("project-first content studio", () => {
  it("shows real text-only projects and captures an idea with one field", async () => {
    vi.stubGlobal("crypto", {
      getRandomValues: crypto.getRandomValues.bind(crypto),
    });
    const workspace = fixture();
    api.getProjects.mockResolvedValue({
      ok: true,
      data: {
        projects: [
          {
            project: workspace.project,
            summary: workspace.context.brief.summary,
            videoCount: 0,
            contentCount: 1,
            publishedCount: 0,
            openFeedbackCount: 1,
            coverUrl: null,
            registered: true,
          },
        ],
        unassignedVideos: [],
      },
    });
    mount(<ProjectLibrary />);
    expect(
      await screen.findByRole("button", { name: /Text idea/ }),
    ).toBeTruthy();
    expect(screen.getByText("0 recordings")).toBeTruthy();
    expect(screen.getByText(/Needs attention/)).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Imports" })).toBeNull();
    fireEvent.click(screen.getByText("Capture a new idea"));
    fireEvent.change(screen.getByLabelText("Your idea"), {
      target: { value: "One simple thought" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save idea" }));
    await waitFor(() =>
      expect(api.createIdea).toHaveBeenCalledWith({
        data: {
          id: expect.stringMatching(/^idea-[a-f0-9-]+$/),
          name: "One simple thought",
          idea: "One simple thought",
          csrf: "csrf-token",
        },
      }),
    );
    expect(api.publishContent).not.toHaveBeenCalled();
  });
  it("has no required Video tab for a text project and shows the exact chosen identity", async () => {
    mount(
      <ProjectWorkspace
        projectId="idea-one"
        search={projectSearchSchema.parse({})}
        navigate={vi.fn()}
      />,
    );
    expect(
      await screen.findByRole("heading", { name: "Text idea" }),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Video" })).toBeNull();
    expect(screen.getByText(/Text-first project/)).toBeTruthy();
    expect(screen.getByText("Leo personal")).toBeTruthy();
    expect(screen.getByText("exact-linkedin")).toBeTruthy();
    expect(
      screen.getByText("Not remotely checked until publishing."),
    ).toBeTruthy();
    expect(api.prepareContent).not.toHaveBeenCalled();
    expect(api.publishContent).not.toHaveBeenCalled();
  });
  it("previews exact composed copy, network image, provenance and ordered thread entries", async () => {
    mount(
      <ProjectContent
        workspace={fixture()}
        selectPiece={vi.fn()}
        refresh={vi.fn().mockResolvedValue(undefined)}
      />,
    );
    const linkedin = screen.getByRole("region", {
      name: "LinkedIn publication preview",
    });
    expect(
      within(linkedin).getByText(
        "The real hook\n\nExact LinkedIn body\n\nTell me your experience\n\n#Creators",
        { exact: true, normalizer: (value) => value },
      ),
    ).toBeTruthy();
    expect(
      within(linkedin)
        .getByAltText("Helpful diagram for creators")
        .getAttribute("src"),
    ).toContain("linkedin.png");
    expect(screen.getByText("Generated graphic")).toBeTruthy();
    expect(await screen.findByText("Download file")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "X" }));
    const entries = within(
      screen.getByRole("region", { name: "X publication preview" }),
    ).getAllByRole("listitem");
    expect(entries[0].textContent).toContain("First exact entry");
    expect(entries[1].textContent).toContain("Second exact entry");
    expect(
      screen.getByAltText("Helpful diagram for creators").getAttribute("src"),
    ).toContain("x.png");
  });
  it("uses stored readiness after reload but requires explicit final approval and never auto-prepares", async () => {
    const workspace = fixture();
    workspace.pieces[0].publications = [publication()];
    const refresh = vi.fn().mockResolvedValue(undefined);
    const first = mount(
      <ProjectContent
        workspace={workspace}
        selectPiece={vi.fn()}
        refresh={refresh}
      />,
    );
    expect(api.publishContent).not.toHaveBeenCalled();
    expect(api.prepareContent).not.toHaveBeenCalled();
    first.unmount();
    mount(
      <ProjectContent
        workspace={workspace}
        selectPiece={vi.fn()}
        refresh={refresh}
      />,
    );
    expect(screen.getByText("Ready for final approval")).toBeTruthy();
    const button = screen.getByRole("button", {
      name: "Publish approved content",
    }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    const sidebar = screen.getByRole("complementary", {
      name: "Publishing and feedback",
    });
    expect(sidebar.contains(button)).toBe(true);
    expect(
      within(sidebar).getByRole("region", { name: "Piece feedback" }),
    ).toBeTruthy();
    const destinations = screen
      .getByText("Review all selected destinations")
      .closest("details");
    expect(destinations?.hasAttribute("open")).toBe(false);
    const primary = document.querySelector(".content-review-primary");
    expect(primary?.querySelector(".network-preview")).toBeTruthy();
    fireEvent.click(screen.getByText("Review all selected destinations"));
    const finalPayload = screen.getByLabelText("Final publication payload");
    expect(within(finalPayload).getByText(/Exact LinkedIn body/)).toBeTruthy();
    fireEvent.click(
      screen.getByLabelText(
        "I approve this exact copy, media and selected accounts",
      ),
    );
    fireEvent.click(button);
    await waitFor(() =>
      expect(api.publishContent).toHaveBeenCalledWith({
        data: {
          projectId: "idea-one",
          publicationId: "publication-one",
          digest: hash,
          confirm: true,
          csrf: "csrf-token",
        },
      }),
    );
    expect(api.prepareContent).not.toHaveBeenCalled();
  });
  it("invalidates final approval for stale context, shows feedback states and leaves preparation under Advanced", () => {
    const workspace = fixture();
    workspace.context.revisionId = "context-two";
    workspace.pieces[0].warnings = ["Draft needs review"];
    workspace.pieces[0].publications = [publication()];
    workspace.feedback = [
      {
        id: "note-one",
        projectId: "idea-one",
        pieceId: "post-one",
        revisionId: "draft-one",
        at,
        text: "Fix terminology",
        actor: "user",
        state: "open",
      },
      {
        id: "note-two",
        projectId: "idea-one",
        pieceId: "post-one",
        at,
        text: "Earlier feedback",
        actor: "agent",
        state: "resolved",
        resolution: { at, note: "Addressed in conversation" },
      },
    ];
    mount(
      <ProjectContent
        workspace={workspace}
        selectPiece={vi.fn()}
        refresh={vi.fn().mockResolvedValue(undefined)}
      />,
    );
    expect(screen.getByText(/Stale context:/)).toBeTruthy();
    expect(screen.getByText("Draft needs review")).toBeTruthy();
    expect(screen.getByText("Fix terminology")).toBeTruthy();
    expect(screen.getByText("Resolved (1)")).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Publish approved content" }),
    ).toBeNull();
    const advanced = screen
      .getByText("Advanced: prepare an exact account subset")
      .closest("details");
    expect(advanced?.hasAttribute("open")).toBe(false);
    expect(api.prepareContent).not.toHaveBeenCalled();
  });
  it("saves scoped feedback with optional seconds and reconciles pending without retry", async () => {
    const workspace = fixture();
    workspace.pieces[0].publications = [{ ...publication(), state: "pending" }];
    api.addContentFeedback.mockResolvedValue({
      ok: true,
      data: {
        id: "feedback-one",
        projectId: "idea-one",
        pieceId: "post-one",
        revisionId: "draft-one",
        text: "Make it clearer",
        timeSec: 12,
        at,
        state: "open",
        actor: "user",
      },
    });
    mount(
      <ProjectContent
        workspace={workspace}
        selectPiece={vi.fn()}
        refresh={vi.fn().mockResolvedValue(undefined)}
      />,
    );
    fireEvent.change(screen.getByLabelText("Feedback"), {
      target: { value: "Make it clearer" },
    });
    fireEvent.click(screen.getByText("Optional timestamp"));
    fireEvent.change(screen.getByLabelText("Timestamp (seconds)"), {
      target: { value: "12" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send feedback" }));
    await waitFor(() =>
      expect(api.addContentFeedback).toHaveBeenCalledWith({
        data: {
          projectId: "idea-one",
          pieceId: "post-one",
          revisionId: "draft-one",
          text: "Make it clearer",
          timeSec: 12,
          actor: "user",
          csrf: "csrf-token",
        },
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Check status" }));
    await waitFor(() => expect(api.checkContent).toHaveBeenCalled());
    expect(api.publishContent).not.toHaveBeenCalled();
  });
  it("preserves legacy source-first clip links and embeds the selected recording without another shell", async () => {
    const workspace = fixture();
    workspace.videos = [
      {
        projectId: "video-one",
        title: "First recording",
        durationSec: 20,
        thumbnailUrl: null,
        sourceSha256: hash,
        editState: "approved",
      },
      {
        projectId: "video-two",
        title: "Second recording",
        durationSec: 30,
        thumbnailUrl: null,
        sourceSha256: hash,
        editState: "ready",
      },
    ];
    api.getProject.mockResolvedValue({ ok: true, data: workspace });
    expect(projectSearchSchema.parse({ clip: "clip-one" })).toMatchObject({
      tab: "video",
      step: "clips",
      clip: "clip-one",
    });
    const navigate = vi.fn();
    mount(
      <ProjectWorkspace
        projectId="idea-one"
        search={projectSearchSchema.parse({
          step: "publish",
          clip: "clip-one",
          video: "video-two",
        })}
        navigate={navigate}
      />,
    );
    await screen.findByTestId("embedded-video");
    expect(api.video).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: "video-two",
        embedded: true,
        step: "publish",
        clip: "clip-one",
      }),
    );
    expect(screen.getAllByRole("banner")).toHaveLength(1);
    fireEvent.change(screen.getByLabelText("Recording source"), {
      target: { value: "video-one" },
    });
    expect(navigate).toHaveBeenCalledWith({
      video: "video-one",
      step: "original",
      clip: undefined,
    });
  });
  it("opens an unassigned recording through the old source registration before opening its project", async () => {
    api.getProjects.mockResolvedValue({
      ok: true,
      data: {
        projects: [],
        unassignedVideos: [
          {
            sourceKey: "import-one",
            projectId: null,
            title: "Imported recording",
            originalDurationSec: 20,
            thumbnailUrl: null,
            editState: "original",
            clipCount: 0,
            publishedCount: 0,
          },
        ],
      },
    });
    api.openSource.mockResolvedValue({
      ok: true,
      data: { projectId: "video-one" },
    });
    api.openProject.mockResolvedValue({
      ok: true,
      data: {
        ...fixture(),
        project: {
          schemaVersion: 1,
          id: "video-one",
          name: "Imported recording",
          clientIds: [],
        },
      },
    });
    mount(<ProjectLibrary />);
    fireEvent.click(await screen.findByText("Unassigned recordings (1)"));
    fireEvent.click(screen.getByRole("button", { name: /Imported recording/ }));
    await waitFor(() =>
      expect(api.navigate).toHaveBeenCalledWith({
        to: "/projects/$projectId",
        params: { projectId: "video-one" },
        search: { tab: "video", video: "video-one", step: "original" },
      }),
    );
    expect(api.openSource).toHaveBeenCalledWith({
      data: { sourceKey: "import-one", csrf: "csrf-token" },
    });
    expect(api.openProject).toHaveBeenCalledWith({
      data: { projectId: "video-one", csrf: "csrf-token" },
    });
  });
  it("plays the finished captioned/reframed MP4 and provides verified MP4 and transcript links", async () => {
    const workspace = fixture();
    api.getContentAssetLinks.mockResolvedValue({
      ok: true,
      data: {
        url: "http://100.64.0.2:9000/finished-captioned.mp4",
        downloadUrl: "http://100.64.0.2:9000/download",
        reviewUrl: "http://100.64.0.2:9000/review",
        sha256: hash,
        mediaType: "video/mp4",
        transcriptUrl: "http://100.64.0.2:9000/transcript.json",
      },
    });
    const asset = ContentMediaAssetSchema.parse({
      schemaVersion: 1,
      projectId: "idea-one",
      assetId: "finished-clip",
      kind: "video",
      origin: "edited-clip",
      createdAt: at,
      altText: "Captioned vertical clip",
      original: {
        file: "captioned.mp4",
        sha256: hash,
        mediaType: "video/mp4",
        width: 1080,
        height: 1920,
        bytes: 40,
        durationSec: 12,
      },
      variants: {},
      recipe: {
        kind: "edited-clip",
        source: {
          videoProjectId: "video-one",
          kind: "clip",
          artifactId: "clip-one",
        },
        layout: "crop",
        captions: true,
        normalizeAudio: true,
      },
    });
    workspace.assets.push({
      asset,
      originalUrl: "http://100.64.0.2:9000/finished-captioned.mp4",
      variantUrls: {},
    });
    workspace.pieces[0].revision.variants.linkedin = {
      ...workspace.pieces[0].revision.variants.linkedin!,
      format: "video",
      imageAssetIds: [],
      videoAssetId: "finished-clip",
    };
    mount(
      <ProjectContent
        workspace={workspace}
        selectPiece={vi.fn()}
        refresh={vi.fn().mockResolvedValue(undefined)}
      />,
    );
    expect(
      screen.getByLabelText("Captioned vertical clip").getAttribute("src"),
    ).toBe("http://100.64.0.2:9000/finished-captioned.mp4");
    expect(screen.getByText("Rendered edited clip")).toBeTruthy();
    expect(
      screen.getByText(/Burned-in captions.*Reframed crop.*Normalized audio/),
    ).toBeTruthy();
    expect(
      (await screen.findByRole("link", { name: "Open MP4" })).getAttribute(
        "href",
      ),
    ).toBe("http://100.64.0.2:9000/finished-captioned.mp4");
    expect(
      screen.getByRole("link", { name: "Transcript" }).getAttribute("href"),
    ).toBe("http://100.64.0.2:9000/transcript.json");
  });
  it("reads saved revision history without editing published records", () => {
    const workspace = fixture();
    const previous = {
      ...workspace.pieces[0].revision,
      revisionId: "draft-zero",
      variants: {
        linkedin: {
          ...workspace.pieces[0].revision.variants.linkedin!,
          hook: "",
          text: "Exact historical copy",
          callToAction: "",
          hashtags: [],
          imageAssetIds: [],
        },
      },
    };
    workspace.pieces[0].revisions.push(previous);
    workspace.pieces[0].publications.push({
      ...publication(),
      revisionId: "draft-zero",
      state: "published",
      results: [
        {
          platform: "linkedin",
          accountId: "exact-linkedin",
          idempotencyKey: "operation-one",
          state: "published",
          url: "https://www.linkedin.com/posts/saved",
        },
      ],
    });
    mount(
      <ProjectContent
        workspace={workspace}
        selectPiece={vi.fn()}
        refresh={vi.fn().mockResolvedValue(undefined)}
      />,
    );
    fireEvent.change(screen.getByLabelText("Saved revision"), {
      target: { value: "draft-zero" },
    });
    expect(screen.getByText("Exact historical copy")).toBeTruthy();
    expect(screen.getByText(/Saved historical revision/)).toBeTruthy();
    expect(
      screen
        .getByRole("link", { name: "View saved provider URL" })
        .getAttribute("href"),
    ).toBe("https://www.linkedin.com/posts/saved");
    expect(
      screen.queryByRole("button", { name: "Publish approved content" }),
    ).toBeNull();
    expect(api.publishContent).not.toHaveBeenCalled();
  });
  it("combines real saved content and historical video receipts while separating pending and missing URLs", async () => {
    api.getContentHistory.mockResolvedValue({
      ok: true,
      data: [
        {
          projectId: "idea-one",
          artifactId: "draft-one",
          pieceId: "post-one",
          revisionId: "draft-one",
          title: "Saved content",
          platform: "linkedin",
          accountId: "exact-linkedin",
          state: "published",
          submittedAt: at,
          url: "https://www.linkedin.com/posts/real",
          text: "Saved published network copy",
          mediaUrl: "http://100.64.0.2:9000/linkedin.png",
          mediaType: "image/png",
        },
        {
          projectId: "idea-one",
          artifactId: "draft-two",
          pieceId: "post-two",
          title: "Pending thread",
          platform: "twitter",
          accountId: "exact-x",
          state: "pending",
          submittedAt: at,
          text: "1. Exact first entry\n\n2. Exact second entry",
          detail: "Native thread operation is processing",
        },
        {
          projectId: "idea-one",
          artifactId: "draft-three",
          title: "Missing URL",
          platform: "linkedin",
          accountId: "exact-linkedin",
          state: "published",
          submittedAt: at,
        },
      ],
    });
    api.getHistory.mockResolvedValue({
      ok: true,
      data: [
        {
          projectId: "video-one",
          artifactId: "clip-one",
          title: "Historical video",
          platform: "youtube",
          accountId: "exact-youtube",
          state: "published",
          submittedAt: at,
          url: "https://www.youtube.com/watch?v=real",
        },
      ],
    });
    mount(<PublishedHistory />);
    const published = await screen.findByRole("region", { name: "Published" });
    expect(within(published).getByText("Saved content")).toBeTruthy();
    expect(
      within(published).getByText("Saved published network copy"),
    ).toBeTruthy();
    expect(within(published).getByText("Historical video")).toBeTruthy();
    expect(within(published).queryByText("Pending thread")).toBeNull();
    const activity = screen.getByRole("region", {
      name: "Activity — pending, uncertain & other receipts",
    });
    expect(within(activity).getByText("Pending thread")).toBeTruthy();
    expect(within(activity).getByText("Missing URL")).toBeTruthy();
    expect(
      within(activity).getByText("Publication evidence incomplete"),
    ).toBeTruthy();
  });
  it("keeps image preview URLs relative while opening the verified remote file", async () => {
    const workspace = fixture();
    workspace.assets[0].variantUrls.linkedin =
      "/api/content/idea-one/image-one/linkedin";
    mount(
      <ProjectContent
        workspace={workspace}
        selectPiece={vi.fn()}
        refresh={vi.fn().mockResolvedValue(undefined)}
      />,
    );
    expect(
      screen.getByAltText("Helpful diagram for creators").getAttribute("src"),
    ).toBe("/api/content/idea-one/image-one/linkedin");
    expect(
      (await screen.findByRole("link", { name: "Open file" })).getAttribute(
        "href",
      ),
    ).toBe("http://100.64.0.2:9000/image.png");
  });
  it("uses the frozen per-account variant and copied media facts for final publication review", () => {
    const workspace = fixture();
    const frozenVariant = {
      ...workspace.pieces[0].revision.variants.linkedin!,
      hook: "",
      text: "Exact frozen prepared copy",
      callToAction: "",
      hashtags: [],
    };
    workspace.pieces[0].publications = [
      {
        ...publication(),
        targets: [
          {
            platform: "linkedin",
            accountId: "exact-linkedin",
            creatorProjectPath: "/saved/target",
            digest: hash,
            variant: frozenVariant,
            media: [
              {
                ...workspace.assets[0].asset.original,
                file: "prepared/copied-image.png",
              },
            ],
          },
        ],
      },
    ];
    mount(
      <ProjectContent
        workspace={workspace}
        selectPiece={vi.fn()}
        refresh={vi.fn().mockResolvedValue(undefined)}
      />,
    );
    expect(
      screen
        .getByText("Review all selected destinations")
        .closest("details")
        ?.hasAttribute("open"),
    ).toBe(false);
    fireEvent.click(screen.getByText("Review all selected destinations"));
    const finalPayload = screen.getByLabelText("Final publication payload");
    expect(
      within(finalPayload).getByText("Exact frozen prepared copy"),
    ).toBeTruthy();
    expect(within(finalPayload).queryByText(/Exact LinkedIn body/)).toBeNull();
    expect(
      within(finalPayload).getByText("prepared/copied-image.png"),
    ).toBeTruthy();
    expect(api.publishContent).not.toHaveBeenCalled();
  });
});
