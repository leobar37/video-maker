// @vitest-environment node
import { describe, it, expect, vi } from "vitest";
import {
  ContentAssetLinksSchema,
  ContentCommandSchemas,
  ContentContextRevisionSchema,
  ContentMediaAssetSchema,
  ContentPieceRevisionSchema,
  ContentPublicationSchema,
} from "@videomaker/schemas";

vi.mock("../app", () => ({ assertCsrf: vi.fn() }));
vi.mock("./index", () => ({ contentService: {} }));

import {
  createContentAgentHandler,
  isContentAgentCommand,
  type ContentAgentService,
} from "./agent";

const hash = "a".repeat(64);
const at = "2026-10-12T10:00:00.000Z";
function service(
  overrides: Partial<ContentAgentService> = {},
): ContentAgentService {
  const unused = async () => {
    throw new Error("Unexpected facade operation");
  };
  return {
    list: unused,
    open: unused,
    create: unused,
    workspace: unused,
    context: unused,
    updateContext: unused,
    attachSource: unused,
    setProfile: unused,
    saveDraft: unused,
    addImage: unused,
    renderClip: unused,
    addFeedback: unused,
    resolveFeedback: unused,
    prepare: unused,
    publish: unused,
    check: unused,
    history: unused,
    assetLinks: unused,
    assetTranscript: unused,
    ...overrides,
  };
}
function request(
  command: string,
  body?: unknown,
  base = "http://100.83.90.33:9000",
) {
  return new Request(
    `${base}/api/agent/${command}`,
    body === undefined
      ? undefined
      : {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-dashboard-csrf": "token",
          },
          body: JSON.stringify(body),
        },
  );
}
const contextRevision = ContentContextRevisionSchema.parse({
  schemaVersion: 1,
  projectId: "idea",
  revisionId: "context-one",
  createdAt: at,
  brief: { summary: "A full brief", thesis: "Original thesis" },
  videoProjectIds: ["video-one"],
  decisions: [{ id: "decision-one", at, text: "Use reviewed images" }],
  references: [],
  corrections: [],
  sourceIdentities: [
    { videoProjectId: "video-one", sourceSha256: hash, transcriptSha256: hash },
  ],
});
const recipe = ContentCommandSchemas.render.parse({
  projectId: "idea",
  altText: "Edited clip",
  recipe: {
    kind: "edited-clip",
    source: {
      videoProjectId: "video-one",
      kind: "edition",
      artifactId: "edit-one",
    },
    layout: "blur",
    captions: true,
    normalizeAudio: true,
  },
}).recipe;
function asset(kind: "image" | "video") {
  return ContentMediaAssetSchema.parse({
    schemaVersion: 1,
    projectId: "idea",
    assetId: kind === "video" ? "clip-one" : "image-one",
    kind,
    origin: kind === "video" ? "edited-clip" : "attachment",
    createdAt: at,
    altText: "Actual reviewed media",
    original: {
      file: kind === "video" ? "content/clip-one.mp4" : "content/image-one.png",
      sha256: hash,
      mediaType: kind === "video" ? "video/mp4" : "image/png",
      width: 1080,
      height: 1920,
      bytes: 256,
      ...(kind === "video" ? { durationSec: 12 } : {}),
    },
    variants: {},
    recipe: kind === "video" ? recipe : { kind: "image", fit: "contain" },
  });
}
function links(kind: "image" | "video") {
  const url = `http://100.83.90.33:9000/content/${kind === "video" ? "clip-one.mp4" : "image-one.png"}`;
  return ContentAssetLinksSchema.parse({
    url,
    downloadUrl: `${url}?download=1`,
    reviewUrl: "http://100.83.90.33:9000/projects/idea?tab=content",
    sha256: hash,
    mediaType: kind === "video" ? "video/mp4" : "image/png",
  });
}

function secure(incoming: Request) {
  if (incoming.headers.get("x-dashboard-csrf") !== "token")
    throw Object.assign(new Error("missing or invalid CSRF token"), {
      statusCode: 403,
    });
  const origin = incoming.headers.get("origin");
  if (origin && new URL(origin).host !== new URL(incoming.url).host)
    throw Object.assign(new Error("untrusted origin"), { statusCode: 403 });
}

describe("content agent adapter", () => {
  it("claims only project/content prefixes, leaving every existing video endpoint alone", () => {
    expect(isContentAgentCommand("project-list")).toBe(true);
    expect(isContentAgentCommand("content-render")).toBe(true);
    for (const command of [
      "status",
      "open",
      "export",
      "prepare",
      "publish",
      "check",
      "feedback",
      "links",
      "profiles",
      "transcript",
      "job",
    ])
      expect(isContentAgentCommand(command)).toBe(false);
  });

  it("enforces CSRF/origin before parsing or touching facade mutations", async () => {
    const create = vi.fn(async () => {
      throw new Error("must not execute");
    });
    const guardCalls: Request[] = [];
    const handle = createContentAgentHandler(
      service({ create }),
      (incoming) => {
        guardCalls.push(incoming);
        secure(incoming);
      },
    );
    const invalidHeaders: HeadersInit[] = [
      { "x-dashboard-csrf": "wrong" },
      { "x-dashboard-csrf": "token", origin: "http://untrusted.example" },
    ];
    for (const headers of invalidHeaders) {
      const incoming = new Request(
        "http://100.83.90.33:9000/api/agent/project-create",
        { method: "POST", headers, body: "not JSON" },
      );
      // Server Request must preserve Origin; Happy DOM's browser Request drops it.
      expect(incoming.headers.get("origin")).toBe(
        new Headers(headers).get("origin"),
      );
      const response = await handle(incoming);
      expect(guardCalls.at(-1)).toBe(incoming);
      const receipt: unknown = await response.json();
      expect(response.status, JSON.stringify(receipt)).toBe(403);
      expect(receipt).toEqual({
        ok: false,
        error:
          new Headers(headers).get("x-dashboard-csrf") === "wrong"
            ? "missing or invalid CSRF token"
            : "untrusted origin",
      });
    }
    expect(guardCalls).toHaveLength(2);
    expect(create).not.toHaveBeenCalled();
  });

  it("rejects absent/ambiguous sources before attachSource and sends one exact selected source", async () => {
    const attachSource = vi.fn(async () => contextRevision);
    const handle = createContentAgentHandler(service({ attachSource }), secure);
    for (const body of [
      { projectId: "idea" },
      {
        projectId: "idea",
        videoProjectId: "video-one",
        sourceKey: "exact-import",
      },
    ]) {
      expect((await handle(request("project-source", body))).status).toBe(400);
    }
    expect(attachSource).not.toHaveBeenCalled();
    const response = await handle(
      request("project-source", {
        projectId: "idea",
        sourceKey: "exact-import",
      }),
    );
    expect(response.status).toBe(200);
    expect(attachSource).toHaveBeenCalledWith({
      projectId: "idea",
      sourceKey: "exact-import",
    });
    expect(await response.json()).toEqual({ ok: true, data: contextRevision });
  });

  it("returns the complete source context with raw/corrected transcripts, feedback and decisions", async () => {
    const bundle = {
      project: {
        schemaVersion: 1 as const,
        id: "idea",
        name: "Idea",
        clientIds: [],
      },
      context: contextRevision,
      transcripts: [
        {
          videoProjectId: "video-one",
          clock: "original" as const,
          language: "en",
          rawWords: [{ word: "raw", start: 0, end: 1 }],
          correctedWords: [{ word: "corrected", start: 0, end: 1 }],
          available: true,
          stale: false,
        },
      ],
      feedback: [
        {
          id: "note-one",
          projectId: "idea",
          at,
          text: "Review the source",
          actor: "user" as const,
          state: "open" as const,
        },
      ],
      pieces: [],
    };
    const readContext = vi.fn(async () => bundle);
    const handle = createContentAgentHandler(
      service({ context: readContext }),
      secure,
    );
    const response = await handle(request("project-context?projectId=idea"));
    expect(await response.json()).toEqual({ ok: true, data: bundle });
    expect(readContext).toHaveBeenCalledWith("idea");
  });

  it("validates JSON draft copy and preserves ordered X thread entries/image IDs", async () => {
    const input = ContentCommandSchemas.draft.parse({
      projectId: "idea",
      pieceId: "piece-one",
      title: "A reviewed thread",
      intent: "Explain clearly",
      variants: {
        twitter: {
          format: "thread",
          thread: [
            { text: "First", imageAssetIds: ["image-two", "image-one"] },
            { text: "Second", imageAssetIds: ["image-three"] },
          ],
        },
      },
    });
    const saved = ContentPieceRevisionSchema.parse({
      ...input,
      schemaVersion: 1,
      revisionId: "revision-one",
      contextRevisionId: "context-one",
      createdAt: at,
    });
    const saveDraft = vi.fn(async () => saved);
    const handle = createContentAgentHandler(service({ saveDraft }), secure);
    const response = await handle(request("content-draft", input));
    expect(saveDraft).toHaveBeenCalledWith(input);
    expect(await response.json()).toEqual({ ok: true, data: saved });
    const invalid = await handle(
      request("content-draft", {
        ...input,
        variants: { twitter: { format: "post", text: "" } },
      }),
    );
    expect(invalid.status).toBe(400);
    expect(saveDraft).toHaveBeenCalledTimes(1);
  });

  it("does not request links or any other side effect after render failure", async () => {
    const assetLinks = vi.fn(async () => links("video"));
    const renderClip = vi.fn(async () => {
      throw new Error("Decode failed");
    });
    const handle = createContentAgentHandler(
      service({ renderClip, assetLinks }),
      secure,
    );
    const response = await handle(
      request("content-render", {
        projectId: "idea",
        recipe,
        altText: "Edited clip",
      }),
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      ok: false,
      error: "Decode failed",
    });
    expect(renderClip).toHaveBeenCalledTimes(1);
    expect(assetLinks).not.toHaveBeenCalled();
  });

  it("returns the actual finished image/MP4 and obtains links only after success using request port", async () => {
    for (const kind of ["image", "video"] as const) {
      const order: string[] = [];
      const created = asset(kind);
      const addImage = vi.fn(async () => {
        order.push("image");
        return created;
      });
      const renderClip = vi.fn(async () => {
        order.push("render");
        return created;
      });
      const assetLinks = vi.fn(async () => {
        order.push("links");
        return links(kind);
      });
      const handle = createContentAgentHandler(
        service({ addImage, renderClip, assetLinks }),
        secure,
      );
      const response = await handle(
        request(
          kind === "video" ? "content-render" : "content-image",
          kind === "video"
            ? { projectId: "idea", recipe, altText: "Edited clip" }
            : {
                projectId: "idea",
                file: "/attachments/image.png",
                platforms: ["instagram"],
                altText: "Image",
              },
        ),
      );
      expect(await response.json()).toEqual({
        ok: true,
        data: { asset: created, links: links(kind) },
      });
      expect(order).toEqual([kind === "video" ? "render" : "image", "links"]);
      expect(assetLinks).toHaveBeenCalledWith(
        { projectId: "idea", assetId: created.assetId },
        9000,
      );
      expect(links(kind).url.endsWith(kind === "video" ? ".mp4" : ".png")).toBe(
        true,
      );
    }
  });

  it("passes optional validated platform and HTTPS port to link facade; never falls back when Tailscale fails", async () => {
    const assetLinks = vi.fn(async () => links("image"));
    const handle = createContentAgentHandler(service({ assetLinks }), secure);
    const response = await handle(
      request(
        "content-links?projectId=idea&assetId=image-one&platform=instagram",
        undefined,
        "https://100.83.90.33",
      ),
    );
    expect(response.status).toBe(200);
    expect(assetLinks).toHaveBeenCalledWith(
      { projectId: "idea", assetId: "image-one", platform: "instagram" },
      443,
    );
    expect(
      (
        await handle(
          request(
            "content-links?projectId=idea&assetId=image-one&platform=wrong",
          ),
        )
      ).status,
    ).toBe(400);
    expect(assetLinks).toHaveBeenCalledTimes(1);
    const failed = createContentAgentHandler(
      service({
        assetLinks: async () => {
          throw new Error("Tailscale is not running");
        },
      }),
      secure,
    );
    expect(
      await (
        await failed(request("content-links?projectId=idea&assetId=image-one"))
      ).json(),
    ).toEqual({ ok: false, error: "Tailscale is not running" });
  });

  it("requires literal true confirmation and valid exact digest before publishing; check reconciles once", async () => {
    const publication = ContentPublicationSchema.parse({
      schemaVersion: 1,
      publicationId: "publication-one",
      projectId: "idea",
      pieceId: "piece-one",
      revisionId: "revision-one",
      contextRevisionId: "context-one",
      creatorProjectPath: "projects/idea/content/publication-one",
      digest: hash,
      profileSha256: hash,
      accountIds: ["account-one"],
      createdAt: at,
      state: "prepared",
      results: [],
    });
    const publish = vi.fn(async () => publication),
      check = vi.fn(async () => publication);
    const handle = createContentAgentHandler(
      service({ publish, check }),
      secure,
    );
    for (const input of [
      { projectId: "idea", publicationId: "publication-one", digest: hash },
      {
        projectId: "idea",
        publicationId: "publication-one",
        digest: hash,
        confirm: false,
      },
      {
        projectId: "idea",
        publicationId: "publication-one",
        digest: "wrong",
        confirm: true,
      },
    ])
      expect((await handle(request("content-publish", input))).status).toBe(
        400,
      );
    expect(publish).not.toHaveBeenCalled();
    const input = {
      projectId: "idea",
      publicationId: "publication-one",
      digest: hash,
      confirm: true,
    };
    expect((await handle(request("content-publish", input))).status).toBe(200);
    expect(publish).toHaveBeenCalledTimes(1);
    expect(publish).toHaveBeenCalledWith(input);
    expect(
      (
        await handle(
          request("content-check", {
            projectId: "idea",
            publicationId: "publication-one",
          }),
        )
      ).status,
    ).toBe(200);
    expect(check).toHaveBeenCalledWith({
      projectId: "idea",
      publicationId: "publication-one",
    });
    expect(publish).toHaveBeenCalledTimes(1);
  });

  it("serves only the asset's frozen clip-clock transcript as JSON or formatted TXT", async () => {
    const document = {
      language: "en",
      clock: "clip" as const,
      words: [
        { word: "Frozen", start: 0, end: 0.5 },
        { word: "captions.", start: 0.5, end: 1 },
      ],
    };
    const assetTranscript = vi.fn(async () => document);
    const handle = createContentAgentHandler(
      service({ assetTranscript }),
      secure,
    );
    const jsonResponse = await handle(
      request("content-transcript?projectId=idea&assetId=clip-one&format=json"),
    );
    expect(await jsonResponse.json()).toEqual({ ok: true, data: document });
    const txtResponse = await handle(
      request("content-transcript?projectId=idea&assetId=clip-one&format=txt"),
    );
    expect(txtResponse.headers.get("content-type")).toContain("text/plain");
    expect(txtResponse.headers.get("cache-control")).toBe("no-store");
    expect(await txtResponse.text()).toBe(
      "Transcript · clip clock · en\n\n[0:00] Frozen captions.\n",
    );
    expect(assetTranscript).toHaveBeenCalledWith({
      projectId: "idea",
      assetId: "clip-one",
    });
    expect(
      (
        await handle(
          request(
            "content-transcript?projectId=idea&assetId=clip-one&format=xml",
          ),
        )
      ).status,
    ).toBe(400);
    expect(assetTranscript).toHaveBeenCalledTimes(2);
    const failed = createContentAgentHandler(
      service({
        assetTranscript: async () => {
          throw new Error("Frozen transcript SHA mismatch");
        },
      }),
      secure,
    );
    const failedResponse = await failed(
      request("content-transcript?projectId=idea&assetId=clip-one&format=txt"),
    );
    expect(await failedResponse.json()).toEqual({
      ok: false,
      error: "Frozen transcript SHA mismatch",
    });
  });

  it("lists through the shared facade, rejects wrong methods and keeps unknown commands explicit", async () => {
    const list = vi.fn(async () => ({ projects: [], unassignedVideos: [] }));
    const handle = createContentAgentHandler(service({ list }), secure);
    const response = await handle(request("project-list"));
    expect(await response.json()).toEqual({
      ok: true,
      data: { projects: [], unassignedVideos: [] },
    });
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(list).toHaveBeenCalledTimes(1);
    expect(
      (
        await handle(
          new Request("http://100.83.90.33:9000/api/agent/project-list", {
            method: "DELETE",
          }),
        )
      ).status,
    ).toBe(405);
    expect((await handle(request("content-unknown"))).status).toBe(404);
  });
});
