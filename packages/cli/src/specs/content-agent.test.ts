import { test, expect } from "bun:test";
import {
  ContentAssetLinksSchema,
  ContentCommandSchemas,
  ContentContextRevisionSchema,
  ContentMediaAssetSchema,
  ContentPieceRevisionSchema,
} from "@videomaker/schemas";
import { allSpecs } from "../all-specs";
import { buildContentAgentSpecs } from "./content-agent";
import type { CommandRunContext, CommandSpec } from "../spec-types";

const hash = "a".repeat(64);
const at = "2026-10-12T10:00:00.000Z";
function context(
  args: CommandRunContext["args"],
  mode: CommandRunContext["mode"] = "run",
) {
  const output: string[] = [];
  const ctx: CommandRunContext = {
    args,
    cwd: "/tmp/content-agent-test",
    mode,
    out: (line) => output.push(line),
    fail(message, code) {
      throw Object.assign(new Error(message), { code });
    },
  };
  return { ctx, output };
}
function command(specs: CommandSpec[], verb: string) {
  const spec = specs.find((item) => item.verb === verb);
  if (!spec) throw new Error(`Missing command ${verb}`);
  return spec;
}
const revision = ContentContextRevisionSchema.parse({
  schemaVersion: 1,
  projectId: "idea",
  revisionId: "context-one",
  createdAt: at,
  brief: { summary: "The full source context", thesis: "A clear thesis" },
  videoProjectIds: ["video-one"],
  decisions: [],
  references: [],
  corrections: [],
  sourceIdentities: [
    { videoProjectId: "video-one", sourceSha256: hash, transcriptSha256: hash },
  ],
});
const renderDescriptor = {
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
  altText: "Captioned reframed clip",
};
function media(kind: "image" | "video") {
  return ContentMediaAssetSchema.parse({
    schemaVersion: 1,
    projectId: "idea",
    assetId: kind === "image" ? "image-one" : "clip-one",
    kind,
    origin: kind === "image" ? "attachment" : "edited-clip",
    createdAt: at,
    altText: "Reviewed media",
    original: {
      file: kind === "image" ? "content/image-one.png" : "content/clip-one.mp4",
      sha256: hash,
      mediaType: kind === "image" ? "image/png" : "video/mp4",
      width: 1080,
      height: 1920,
      bytes: 256,
      ...(kind === "video" ? { durationSec: 12 } : {}),
    },
    variants: {},
    recipe:
      kind === "image"
        ? { kind: "image", fit: "contain" }
        : renderDescriptor.recipe,
  });
}
function links(kind: "image" | "video") {
  const url = `http://100.83.90.33:8150/content/${kind === "image" ? "image-one.png" : "clip-one.mp4"}`;
  return ContentAssetLinksSchema.parse({
    url,
    downloadUrl: `${url}?download=1`,
    reviewUrl: "http://100.83.90.33:8150/projects/idea?tab=content",
    sha256: hash,
    mediaType: kind === "image" ? "image/png" : "video/mp4",
  });
}

test("every content command plans offline and run refuses plan before files/network/secrets", async () => {
  let network = 0,
    files = 0,
    secrets = 0;
  const specs = buildContentAgentSpecs(
    async () => {
      network++;
      throw new Error("No network");
    },
    async () => {
      files++;
      throw new Error("No files");
    },
    () => {
      secrets++;
      throw new Error("No environment lookup");
    },
  );
  for (const spec of specs) {
    for (const file of [undefined, "missing.json"]) {
      const { ctx } = context(
        { project: "idea", ...(file ? { file } : {}) },
        "plan",
      );
      expect((await spec.plan(ctx)).length).toBeGreaterThan(0);
      await expect(Promise.resolve().then(() => spec.run(ctx))).rejects.toThrow(
        "plan mode",
      );
    }
  }
  expect({ network, files, secrets }).toEqual({
    network: 0,
    files: 0,
    secrets: 0,
  });
});

test("publish requires confirmation and an exact valid digest before CSRF or any POST", async () => {
  const calls: string[] = [];
  const specs = buildContentAgentSpecs(async (input) => {
    calls.push(input);
    throw new Error("Unexpected network");
  });
  const inputs: CommandRunContext["args"][] = [
    { project: "idea", publication: "publication-one", digest: hash },
    { project: "idea", publication: "publication-one", confirm: true },
    {
      project: "idea",
      publication: "publication-one",
      confirm: true,
      digest: "wrong",
    },
  ];
  for (const args of inputs) {
    await expect(
      Promise.resolve().then(() =>
        command(specs, "content-publish").run(context(args).ctx),
      ),
    ).rejects.toThrow();
  }
  expect(calls).toEqual([]);
});

test("source one-of validation rejects missing or ambiguous sources without network", async () => {
  let calls = 0;
  const specs = buildContentAgentSpecs(async () => {
    calls++;
    throw new Error("Unexpected network");
  });
  const inputs: CommandRunContext["args"][] = [
    { project: "idea" },
    { project: "idea", video: "video-one", key: "exact-import" },
  ];
  for (const args of inputs) {
    await expect(
      Promise.resolve().then(() =>
        command(specs, "content-source").run(context(args).ctx),
      ),
    ).rejects.toThrow("Choose one");
  }
  expect(calls).toBe(0);
});

test("source attachment preserves its context revision and context read preserves raw/corrected transcripts and feedback", async () => {
  const calls: Array<{ url: URL; init?: RequestInit }> = [];
  const bundle = {
    project: { schemaVersion: 1, id: "idea", name: "Idea", clientIds: [] },
    context: revision,
    transcripts: [
      {
        videoProjectId: "video-one",
        clock: "original",
        rawWords: [{ word: "raw", start: 0, end: 1 }],
        correctedWords: [{ word: "corrected", start: 0, end: 1 }],
        available: true,
        stale: false,
      },
    ],
    feedback: [{ id: "note-one", text: "Review this passage", state: "open" }],
    pieces: [],
  };
  const specs = buildContentAgentSpecs(async (input, init) => {
    const url = new URL(input);
    calls.push({ url, init });
    if (url.pathname === "/api/csrf")
      return Response.json({ ok: true, token: "token" });
    if (url.pathname.endsWith("project-source")) {
      expect(
        ContentCommandSchemas.source.parse(JSON.parse(String(init?.body))),
      ).toEqual({ projectId: "idea", videoProjectId: "video-one" });
      return Response.json({ ok: true, data: revision });
    }
    return Response.json({ ok: true, data: bundle });
  });
  const source = context({ project: "idea", video: "video-one" });
  await command(specs, "content-source").run(source.ctx);
  expect(
    ContentContextRevisionSchema.parse(JSON.parse(source.output.join(""))),
  ).toEqual(revision);
  const read = context({ project: "idea" });
  await command(specs, "content-context").run(read.ctx);
  expect(JSON.parse(read.output.join(""))).toEqual(bundle);
  expect(calls.filter((call) => call.init?.method === "POST")).toHaveLength(1);
  expect(calls.at(-1)?.init?.method).toBe("GET");
});

test("JSON draft descriptor validates actual copy and preserves ordered X thread and image IDs", async () => {
  const descriptor = {
    pieceId: "piece-one",
    title: "Reviewed copy",
    intent: "Explain the idea",
    citations: [{ kind: "idea", note: "Original thought" }],
    variants: {
      twitter: {
        format: "thread",
        thread: [
          {
            text: "First actual tweet",
            imageAssetIds: ["image-two", "image-one"],
          },
          { text: "Second actual tweet", imageAssetIds: ["image-three"] },
        ],
      },
      instagram: {
        format: "carousel",
        text: "Separate Instagram copy",
        imageAssetIds: ["image-three", "image-one"],
      },
    },
  };
  const received: unknown[] = [];
  const specs = buildContentAgentSpecs(
    async (input, init) => {
      if (new URL(input).pathname === "/api/csrf")
        return Response.json({ ok: true, token: "token" });
      const draft = ContentCommandSchemas.draft.parse(
        JSON.parse(String(init?.body)),
      );
      received.push(draft);
      return Response.json({
        ok: true,
        data: {
          ...draft,
          expectedRevisionId: undefined,
          schemaVersion: 1,
          revisionId: "revision-one",
          contextRevisionId: "context-one",
          createdAt: at,
        },
      });
    },
    async (path) => {
      expect(path).toBe("/tmp/content-agent-test/draft.json");
      return JSON.stringify(descriptor);
    },
  );
  const { ctx, output } = context({ project: "idea", file: "draft.json" });
  await command(specs, "content-draft").run(ctx);
  const saved = ContentPieceRevisionSchema.parse(JSON.parse(output.join("")));
  expect(saved.variants.twitter?.thread).toEqual(
    descriptor.variants.twitter.thread,
  );
  expect(saved.variants.instagram?.imageAssetIds).toEqual([
    "image-three",
    "image-one",
  ]);
  expect(ContentCommandSchemas.draft.parse(received[0]).projectId).toBe("idea");
});

test("invalid JSON copy and mismatched descriptor project fail before CSRF", async () => {
  let calls = 0;
  for (const descriptor of [
    {
      pieceId: "piece-one",
      title: "Wrong",
      intent: "Wrong",
      variants: { twitter: { format: "post", text: "" } },
    },
    {
      projectId: "another-project",
      pieceId: "piece-one",
      title: "Wrong",
      intent: "Wrong",
      variants: { twitter: { format: "post", text: "copy" } },
    },
  ]) {
    const specs = buildContentAgentSpecs(
      async () => {
        calls++;
        throw new Error("Unexpected network");
      },
      async () => JSON.stringify(descriptor),
    );
    await expect(
      Promise.resolve().then(() =>
        command(specs, "content-draft").run(
          context({ project: "idea", file: "draft.json" }).ctx,
        ),
      ),
    ).rejects.toThrow();
  }
  expect(calls).toBe(0);
});

test("context --file updates via POST and --file is an image JSON descriptor, not its attachment", async () => {
  const bodies: unknown[] = [];
  const specs = buildContentAgentSpecs(
    async (input, init) => {
      const url = new URL(input);
      if (url.pathname === "/api/csrf")
        return Response.json({ ok: true, token: "token" });
      bodies.push(JSON.parse(String(init?.body)));
      if (url.pathname.endsWith("project-context"))
        return Response.json({ ok: true, data: revision });
      return Response.json({
        ok: true,
        data: { asset: media("image"), links: links("image") },
      });
    },
    async (path) =>
      JSON.stringify(
        path.endsWith("context.json")
          ? { brief: { thesis: "Revised" }, decisions: ["Use reviewed images"] }
          : {
              file: "/attachments/existing.png",
              platforms: ["instagram"],
              altText: "Image review",
            },
      ),
  );
  await command(specs, "content-context").run(
    context({ project: "idea", file: "context.json" }).ctx,
  );
  await command(specs, "content-image").run(
    context({ project: "idea", file: "image.json" }).ctx,
  );
  expect(ContentCommandSchemas.context.parse(bodies[0]).brief?.thesis).toBe(
    "Revised",
  );
  expect(ContentCommandSchemas.image.parse(bodies[1]).file).toBe(
    "/attachments/existing.png",
  );
  expect(
    command(specs, "content-image").args.find((arg) => arg.name === "file")
      ?.description,
  ).toContain("NOT an image/video attachment path");
});

test("failed render outputs no links and never cancels, retries, publishes or polls", async () => {
  const paths: string[] = [];
  const specs = buildContentAgentSpecs(
    async (input) => {
      const path = new URL(input).pathname;
      paths.push(path);
      return path === "/api/csrf"
        ? Response.json({ ok: true, token: "token" })
        : Response.json({ ok: false, error: "Decode failed" }, { status: 400 });
    },
    async () => JSON.stringify(renderDescriptor),
  );
  const { ctx, output } = context({ project: "idea", file: "render.json" });
  await expect(command(specs, "content-render").run(ctx)).rejects.toThrow(
    "Decode failed",
  );
  expect(output).toEqual([]);
  expect(paths).toEqual(["/api/csrf", "/api/agent/content-render"]);
});

test("successful image and MP4 render return verified actual assets/URIs without an abort deadline", async () => {
  for (const kind of ["image", "video"] as const) {
    const calls: Array<{ url: URL; init?: RequestInit }> = [];
    const specs = buildContentAgentSpecs(
      async (input, init) => {
        const url = new URL(input);
        calls.push({ url, init });
        return url.pathname === "/api/csrf"
          ? Response.json({ ok: true, token: "token" })
          : Response.json({
              ok: true,
              data: { asset: media(kind), links: links(kind) },
            });
      },
      async () =>
        JSON.stringify(
          kind === "video"
            ? renderDescriptor
            : {
                file: "/attachments/photo.png",
                platforms: ["instagram"],
                altText: "Photo",
              },
        ),
    );
    const { ctx, output } = context({ project: "idea", file: "media.json" });
    await command(
      specs,
      kind === "video" ? "content-render" : "content-image",
    ).run(ctx);
    expect(JSON.parse(output.join(""))).toEqual({
      asset: media(kind),
      links: links(kind),
    });
    expect(calls.at(-1)?.init?.signal).toBeUndefined();
    expect(calls.filter((call) => call.init?.method === "POST")).toHaveLength(
      1,
    );
    expect(links(kind).url).toContain("100.83.90.33");
    expect(links(kind).url).toEndWith(kind === "video" ? ".mp4" : ".png");
  }
});

test("malformed success/CSRF envelopes and wrong media hashes are rejected without fabricated output", async () => {
  for (const bad of ["csrf", "envelope", "hash"] as const) {
    const specs = buildContentAgentSpecs(
      async (input) => {
        if (new URL(input).pathname === "/api/csrf")
          return Response.json(
            bad === "csrf"
              ? { ok: true, token: "" }
              : { ok: true, token: "token" },
          );
        return Response.json(
          bad === "envelope"
            ? { data: {} }
            : {
                ok: true,
                data: {
                  asset: media("video"),
                  links: { ...links("video"), sha256: "b".repeat(64) },
                },
              },
        );
      },
      async () => JSON.stringify(renderDescriptor),
    );
    const { ctx, output } = context({ project: "idea", file: "render.json" });
    await expect(command(specs, "content-render").run(ctx)).rejects.toThrow();
    expect(output).toHaveLength(0);
  }
});

test("content transcript reads the exact frozen asset/clip clock via JSON without CSRF or source substitution", async () => {
  const paths: URL[] = [];
  const document = {
    language: "en",
    clock: "clip",
    words: [{ word: "Frozen", start: 0, end: 1 }],
  };
  const specs = buildContentAgentSpecs(async (input, init) => {
    const url = new URL(input);
    paths.push(url);
    expect(init?.method).toBe("GET");
    return Response.json({ ok: true, data: document });
  });
  const { ctx, output } = context({ project: "idea", asset: "clip-one" });
  await command(specs, "content-transcript").run(ctx);
  expect(paths).toHaveLength(1);
  expect(paths[0]?.pathname).toBe("/api/agent/content-transcript");
  expect(paths[0]?.searchParams.get("projectId")).toBe("idea");
  expect(paths[0]?.searchParams.get("assetId")).toBe("clip-one");
  expect(paths[0]?.searchParams.get("format")).toBe("json");
  expect(JSON.parse(output.join(""))).toEqual(document);
});

test("full registration remains unique and Studio project-create/list/show remain separate", () => {
  const specs = allSpecs();
  const names = specs.map((spec) => spec.verb);
  expect(new Set(names).size).toBe(names.length);
  for (const suffix of ["create", "list", "show"]) {
    expect(names).toContain(`project-${suffix}`);
    expect(names).toContain(`content-project-${suffix}`);
  }
  expect(names).toContain("video-export");
});
