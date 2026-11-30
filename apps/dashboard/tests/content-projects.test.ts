import { test, expect, afterEach } from "bun:test";
import { mkdtemp, mkdir, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { z } from "zod";
import { sha256Hex, sha256File } from "@videomaker/core";
import {
  CreatorPresetSchema,
  CreatorDraftSchema,
  contentVariantText,
  VideoWorkflowSchema,
  type ContentPublication,
} from "@videomaker/schemas";
import {
  FilePublicationJournal,
  ZernioClient,
  ZernioPublisher,
  type ObjectStore,
  type ObjectMeta,
  type FetchLike,
} from "@videomaker/providers";
import { makeTestDeps } from "../../../packages/cli/src/pipeline/test-support";
import type { CreatorDeps } from "@videomaker/cli/creator";
import { createContentServices } from "../src/server/projects/service";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});
const Wire = z
  .object({
    content: z.string(),
    title: z.string().optional(),
    profileId: z.string().optional(),
    mediaItems: z.array(
      z.object({ url: z.string(), type: z.string().optional() }).passthrough(),
    ),
    platforms: z.array(
      z
        .object({
          platform: z.string(),
          accountId: z.string(),
          customMedia: z
            .array(
              z
                .object({ url: z.string(), type: z.string().optional() })
                .passthrough(),
            )
            .optional(),
          platformSpecificData: z
            .object({
              threadItems: z
                .array(
                  z.object({
                    content: z.string(),
                    mediaItems: z.array(
                      z
                        .object({
                          url: z.string(),
                          type: z.string().optional(),
                        })
                        .passthrough(),
                    ),
                  }),
                )
                .optional(),
            })
            .passthrough()
            .optional(),
        })
        .passthrough(),
    ),
  })
  .passthrough();
async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), "content-project-proof-"));
  roots.push(root);
  await mkdir(path.join(root, "presets"));
  const baseline = CreatorPresetSchema.parse(
    JSON.parse(
      await readFile(
        path.resolve(import.meta.dir, "../../../presets/leobar.json"),
        "utf8",
      ),
    ),
  );
  const preset = CreatorPresetSchema.parse({
    ...baseline,
    id: "proof-client",
    publishing: {
      ...baseline.publishing,
      profile: { id: "proof-profile", name: "Proof profile" },
      targets: [
        {
          platform: "twitter",
          accountId: "proof-x",
          username: "proof",
          constraints: { maxTextCharacters: 280 },
        },
        {
          platform: "linkedin",
          accountId: "proof-li",
          username: "Proof Author",
          constraints: { maxTextCharacters: 3000 },
        },
      ],
    },
  });
  await writeFile(
    path.join(root, "presets/proof-client.json"),
    JSON.stringify(preset),
  );
  const media = makeTestDeps();
  const controls = {
    pending: false,
    posts: 0,
    storageCalls: 0,
    stopAfterFirst: false,
  };
  const wireBodies: Array<z.infer<typeof Wire>> = [];
  const posts = new Map<string, Record<string, unknown>>();
  const fetcher: FetchLike = Object.assign(
    async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      const endpoint = url.pathname.replace(/^.*\/v1/, "");
      const method = init?.method ?? "GET";
      let data: unknown;
      let status = 200;
      if (endpoint === "/profiles")
        data = {
          profiles: [
            {
              _id: preset.publishing.profile.id,
              name: preset.publishing.profile.name,
            },
          ],
        };
      else if (endpoint === "/accounts")
        data = {
          accounts: preset.publishing.targets.map((t) => ({
            _id: t.accountId,
            platform: t.platform,
            username: t.username,
          })),
        };
      else if (endpoint === "/accounts/health")
        data = {
          accounts: preset.publishing.targets.map((t) => ({
            accountId: t.accountId,
            status: "healthy",
            canPost: true,
          })),
        };
      else if (endpoint === "/posts" && method === "POST") {
        const body = Wire.parse(JSON.parse(String(init?.body)));
        wireBodies.push(body);
        controls.posts++;
        const key = new Headers(init?.headers).get("idempotency-key");
        if (!key) throw new Error("Missing idempotency key");
        const id = `proof-post-${controls.posts}`;
        const post = {
          ...body,
          _id: id,
          profileId: preset.publishing.profile.id,
          idempotencyKey: key,
          createdAt: media.clock.now().toISOString(),
          status: controls.pending ? "processing" : "published",
          platforms: body.platforms.map((t) => ({
            ...t,
            status: controls.pending ? "processing" : "published",
            platformPostUrl: `https://social.example/${t.platform}/${id}`,
          })),
        };
        posts.set(id, post);
        data = { post };
        status = controls.pending ? 202 : 201;
      } else if (endpoint === "/posts")
        data = {
          posts: [...posts.values()],
          pagination: { page: 1, limit: 100, total: posts.size, pages: 1 },
        };
      else if (endpoint.startsWith("/posts/"))
        data = { post: posts.get(decodeURIComponent(endpoint.slice(7))) };
      else throw new Error(`Unexpected fake call ${method} ${endpoint}`);
      return Response.json(data, { status });
    },
    { preconnect: () => {} },
  );
  const client = new ZernioClient({
    apiKey: "offline-proof-only",
    fetchImpl: fetcher,
    maxAttempts: 1,
  });
  media.fetchImpl = fetcher;
  media.publisher = async (journal) =>
    new ZernioPublisher(client, {
      journal: new FilePublicationJournal(journal),
    });
  const objects = new Map<string, { bytes: Uint8Array; meta: ObjectMeta }>();
  const store: ObjectStore = {
    head: async (key) => objects.get(key)?.meta ?? null,
    put: async (key, bytes, options) => {
      const meta = {
        key,
        bytes: bytes.length,
        sha256: sha256Hex(bytes),
        contentType: options.contentType,
        publicUrl: `https://cdn.example/${key}`,
      };
      objects.set(key, { bytes, meta });
      return meta;
    },
    get: async (key) => {
      const object = objects.get(key);
      if (!object) throw new Error("Object not found");
      return object.bytes;
    },
    inspect: async (key) => {
      const object = objects.get(key);
      if (!object) throw new Error("Object not found");
      return object.meta;
    },
  };
  const deps: CreatorDeps = {
    media,
    client: async () => {
      if (controls.stopAfterFirst && controls.posts > 0)
        throw new Error("Simulated interruption between destinations");
      return client;
    },
    storage: async () => {
      controls.storageCalls++;
      return store;
    },
  };
  const service = createContentServices(root, {
    creatorDeps: deps,
    origin: async (port) => `http://100.83.90.33:${port}`,
  });
  return { root, service, preset, controls, wireBodies, posts, deps };
}
const plain = (text: string) => ({
  format: "post" as const,
  text,
  hook: "",
  callToAction: "",
  imageAssetIds: [],
  hashtags: [],
});
async function idea(f: Awaited<ReturnType<typeof fixture>>) {
  return f.service.create({
    id: "idea",
    name: "A useful idea",
    idea: "A coding harness is not the model. Explain the difference without inventing results.",
  });
}
async function draft(
  f: Awaited<ReturnType<typeof fixture>>,
  text = "The model and the harness solve different problems.",
) {
  return f.service.saveDraft({
    projectId: "idea",
    pieceId: "thought",
    title: "Model versus harness",
    intent: "Explain a practical distinction",
    citations: [{ kind: "idea", note: "From our conversation" }],
    variants: { linkedin: plain(text) },
  });
}

test("a written idea is a canonical Studio project without video/profile; context and content revisions persist independently", async () => {
  const f = await fixture();
  const first = await idea(f);
  expect(first.videos).toHaveLength(0);
  expect(first.profile).toBeNull();
  expect(first.context.brief.summary).toContain("coding harness");
  const canonical = z
    .object({
      schemaVersion: z.literal(1),
      id: z.literal("idea"),
      name: z.string(),
      clientIds: z.array(z.string()),
    })
    .strict()
    .parse(
      JSON.parse(
        await readFile(path.join(f.root, "projects/idea/project.json"), "utf8"),
      ),
    );
  expect(canonical.clientIds).toEqual([]);
  const initial = await draft(f);
  const same = await draft(f);
  expect(same.revisionId).toBe(initial.revisionId);
  expect(same.createdAt).toBe(initial.createdAt);
  await f.service.updateContext({
    projectId: "idea",
    brief: { audience: "Developers choosing coding tools" },
    decisions: ["Avoid promises of guaranteed savings or virality."],
  });
  const stale = await f.service.workspace("idea");
  expect(stale.pieces[0]!.warnings.join(" ")).toContain(
    "earlier project brief",
  );
  expect(stale.contextHistory).toHaveLength(2);
  const updated = await draft(
    f,
    "Choose the workflow as carefully as the model.",
  );
  expect(updated.revisionId).not.toBe(initial.revisionId);
  expect((await f.service.workspace("idea")).pieces[0]!.revisions).toHaveLength(
    2,
  );
  const restored = createContentServices(f.root);
  expect((await restored.workspace("idea")).context.brief.audience).toContain(
    "Developers",
  );
  expect((await restored.list()).projects[0]!.contentCount).toBe(1);
  await expect(
    f.service.create({ id: "idea", name: "Overwrite" }),
  ).rejects.toThrow("already in use");
});

test("project context attaches multiple exact sources and applies approved transcript corrections without rewriting raw data", async () => {
  const f = await fixture();
  await idea(f);
  await mkdir(path.join(f.root, "imports"), { recursive: true });
  for (const id of ["recording-a", "recording-b"]) {
    const file = `imports/${id}.mp4`;
    const transcript = `${file}.transcript.json`;
    await writeFile(path.join(f.root, file), "source-fixture");
    await writeFile(
      path.join(f.root, transcript),
      JSON.stringify({
        schemaVersion: 1,
        language: "en",
        words: [
          { word: " Cloud", start: 1, end: 1.2 },
          { word: " Code", start: 1.25, end: 1.5 },
          { word: " helps.", start: 1.6, end: 2 },
        ],
      }),
    );
    await f.service.contextService.videos.saveWorkflow(
      VideoWorkflowSchema.parse({
        schemaVersion: 1,
        projectId: id,
        title: id,
        source: {
          importId: id,
          target: "mac",
          root: "Movies",
          relPath: `${id}.mp4`,
          localPath: file,
          sha256: await sha256File(path.join(f.root, file)),
          probe: {
            width: 320,
            height: 180,
            fps: 30,
            rationalFps: "30/1",
            durationSec: 3,
            durationFrames: 90,
            audioStreams: 0,
            sampleRate: 0,
            channels: 0,
          },
          transcriptPath: transcript,
        },
        currentRevisionId: null,
        approvedEditionId: null,
        publicationProjectPaths: [],
      }),
    );
    await f.service.attachSource({ projectId: "idea", videoProjectId: id });
  }
  const sourceFile = path.join(
    f.root,
    "imports/recording-a.mp4.transcript.json",
  );
  const original = await readFile(sourceFile, "utf8");
  await f.service.updateContext({
    projectId: "idea",
    corrections: [
      {
        id: "technical-name",
        videoProjectId: "recording-a",
        kind: "original",
        startSec: 1,
        endSec: 1.5,
        originalText: "Cloud Code",
        replacement: "Claude Code",
        reason: "Correct the tool name",
        approved: true,
      },
    ],
  });
  const bundle = await f.service.context("idea");
  expect(bundle.context.videoProjectIds).toEqual([
    "recording-a",
    "recording-b",
  ]);
  expect(bundle.transcripts[0]!.correctedWords[0]!.word).toBe("Claude Code");
  expect(bundle.transcripts[0]!.rawWords[0]!.word).toBe(" Cloud");
  expect(await readFile(sourceFile, "utf8")).toBe(original);
  await expect(
    f.service.saveDraft({
      projectId: "idea",
      pieceId: "bad-citation",
      title: "Bad",
      intent: "Test",
      citations: [
        { kind: "video", videoProjectId: "other", clock: "original" },
      ],
      variants: { linkedin: plain("No invented source.") },
    }),
  ).rejects.toThrow("not associated");
  await writeFile(sourceFile, original.replace("Cloud", "Changed"));
  expect((await f.service.context("idea")).transcripts[0]!.stale).toBe(true);
});

test("text-only publication uses exact selected accounts, no media/storage, and GET reconciliation without a duplicate POST", async () => {
  const f = await fixture();
  await idea(f);
  const revision = await draft(f);
  await f.service.setProfile("idea", "presets/proof-client.json");
  const prepared = await f.service.prepare({
    projectId: "idea",
    pieceId: "thought",
    revisionId: revision.revisionId,
    accountIds: ["proof-li"],
  });
  expect(prepared.state).toBe("prepared");
  expect(prepared.targets).toHaveLength(1);
  expect(
    (await f.service.workspace("idea")).pieces[0]!.publications[0]!.reviewReady,
  ).toBe(true);
  await expect(
    f.service.publish({
      projectId: "idea",
      publicationId: prepared.publicationId,
      digest: "a".repeat(64),
      confirm: true,
    }),
  ).rejects.toThrow("exact");
  expect(f.controls.posts).toBe(0);
  f.controls.pending = true;
  const published = await f.service.publish({
    projectId: "idea",
    publicationId: prepared.publicationId,
    digest: prepared.digest,
    confirm: true,
  });
  expect(published.state).toBe("pending");
  expect(f.controls.posts).toBe(1);
  expect(f.controls.storageCalls).toBe(0);
  expect(f.wireBodies[0]!.mediaItems).toEqual([]);
  expect(f.wireBodies[0]!.content).toBe(
    contentVariantText(revision.variants.linkedin!),
  );
  await f.service.publish({
    projectId: "idea",
    publicationId: prepared.publicationId,
    digest: prepared.digest,
    confirm: true,
  });
  expect(f.controls.posts).toBe(1);
  for (const post of f.posts.values()) {
    post.status = "published";
    const platforms = z
      .array(z.record(z.string(), z.unknown()))
      .parse(post.platforms);
    post.platforms = platforms.map((target) => ({
      ...target,
      status: "published",
    }));
  }
  const checked = await f.service.check({
    projectId: "idea",
    publicationId: prepared.publicationId,
  });
  expect(checked.state).toBe("published");
  expect(f.controls.posts).toBe(1);
  expect((await f.service.history())[0]!.submittedAt).toBeTruthy();
  await f.service.updateContext({
    projectId: "idea",
    brief: { tone: "More concise" },
  });
  await draft(f, "New revision after publication.");
  expect((await f.service.history())[0]!.state).toBe("published");
  expect((await f.service.history())[0]!.text).toBe(
    contentVariantText(revision.variants.linkedin!),
  );
});

test("open feedback, context/profile/copy changes invalidate review while resolved notes retain revision evidence", async () => {
  const f = await fixture();
  await idea(f);
  let revision = await draft(f);
  await f.service.setProfile("idea", "presets/proof-client.json");
  let prepared = await f.service.prepare({
    projectId: "idea",
    pieceId: "thought",
    revisionId: revision.revisionId,
    accountIds: ["proof-li"],
  });
  const note = await f.service.addFeedback({
    projectId: "idea",
    pieceId: "thought",
    revisionId: revision.revisionId,
    text: "Make the hook more direct.",
    actor: "user",
  });
  expect(
    (await f.service.workspace("idea")).pieces[0]!.publications[0]!.reviewReady,
  ).toBe(false);
  await expect(
    f.service.publish({
      projectId: "idea",
      publicationId: prepared.publicationId,
      digest: prepared.digest,
      confirm: true,
    }),
  ).rejects.toThrow("feedback");
  revision = await draft(f, "Choose the harness, not just the model.");
  await f.service.resolveFeedback({
    projectId: "idea",
    feedbackId: note.id,
    state: "resolved",
    note: "Updated the actual copy.",
    revisionId: revision.revisionId,
  });
  expect(
    (await f.service.workspace("idea")).feedback[0]!.resolution?.revisionId,
  ).toBe(revision.revisionId);
  await expect(
    f.service.resolveFeedback({
      projectId: "idea",
      feedbackId: note.id,
      state: "resolved",
      note: "Rewrite history",
    }),
  ).rejects.toThrow("cannot be rewritten");
  prepared = await f.service.prepare({
    projectId: "idea",
    pieceId: "thought",
    revisionId: revision.revisionId,
    accountIds: ["proof-li"],
  });
  await writeFile(
    path.join(f.root, "presets/other.json"),
    JSON.stringify({
      ...f.preset,
      id: "other",
      publishing: {
        ...f.preset.publishing,
        profile: { id: "other-profile", name: "Other" },
      },
    }),
  );
  await f.service.setProfile("idea", "presets/other.json");
  await expect(
    f.service.publish({
      projectId: "idea",
      publicationId: prepared.publicationId,
      digest: prepared.digest,
      confirm: true,
    }),
  ).rejects.toThrow("profile changed");
  expect(f.controls.posts).toBe(0);
});

test("real image adaptations and a native X thread publish their exact reviewed ordered media through canonical Zernio once", async () => {
  const f = await fixture();
  await idea(f);
  await f.service.setProfile("idea", "presets/proof-client.json");
  const image = await f.service.addImage({
    projectId: "idea",
    headline: "The harness is not the model",
    support: "Choose the workflow deliberately.",
    altText: "A graphic explaining that the harness and model are different.",
    platforms: ["twitter", "linkedin"],
  });
  expect(image.variants.twitter?.width).toBe(1200);
  expect(image.variants.linkedin?.height).toBe(627);
  const links = await f.service.assetLinks(
    { projectId: "idea", assetId: image.assetId, platform: "linkedin" },
    8150,
  );
  expect(links.url).toContain("100.83.90.33");
  expect(links.url).toEndWith("/linkedin.png");
  const revision = await f.service.saveDraft({
    projectId: "idea",
    pieceId: "multichannel",
    title: "Model and harness",
    intent: "Adapt the same idea for each network",
    variants: {
      twitter: {
        format: "thread",
        thread: [
          {
            text: "1/2 The harness is not the model.",
            imageAssetIds: [image.assetId],
          },
          {
            text: "2/2 Compare workflow control and model costs.",
            imageAssetIds: [],
          },
        ],
      },
      linkedin: {
        ...plain(
          "A practical distinction: separate the model from the harness.",
        ),
        imageAssetIds: [image.assetId],
      },
    },
    citations: [{ kind: "idea", note: "From our conversation" }],
  });
  const prepared = await f.service.prepare({
    projectId: "idea",
    pieceId: "multichannel",
    revisionId: revision.revisionId,
    accountIds: ["proof-x", "proof-li"],
  });
  expect(prepared.targets).toHaveLength(2);
  expect(f.controls.posts).toBe(0);
  const outcome = await f.service.publish({
    projectId: "idea",
    publicationId: prepared.publicationId,
    digest: prepared.digest,
    confirm: true,
  });
  expect(outcome.state).toBe("published");
  expect(f.controls.posts).toBe(2);
  const x = f.wireBodies.find(
    (body) => body.platforms[0]?.platform === "twitter",
  )!;
  expect(
    x.platforms[0]!.platformSpecificData?.threadItems?.map(
      (entry) => entry.content,
    ),
  ).toEqual(revision.variants.twitter!.thread!.map((entry) => entry.text));
  expect(x.mediaItems).toEqual([]);
  const li = f.wireBodies.find(
    (body) => body.platforms[0]?.platform === "linkedin",
  )!;
  expect(li.mediaItems).toHaveLength(1);
  expect(li.mediaItems[0]!.type).toBe("image");
  expect(li.content).toBe(contentVariantText(revision.variants.linkedin!));
  await f.service.publish({
    projectId: "idea",
    publicationId: prepared.publicationId,
    digest: prepared.digest,
    confirm: true,
  });
  expect(f.controls.posts).toBe(2);
  expect(
    (await f.service.history()).every((row) => row.mediaUrls?.length),
  ).toBe(true);
  const body = CreatorDraftSchema.parse(
    JSON.parse(
      await readFile(
        path.join(
          f.root,
          prepared.targets![1]!.creatorProjectPath,
          "publication/draft.json",
        ),
        "utf8",
      ),
    ),
  );
  expect(body.video).toBe("");
  expect(body.cover).toBe("");
});

test("changed reviewed image bytes block a prepared publication before any provider POST", async () => {
  const f = await fixture();
  await idea(f);
  await f.service.setProfile("idea", "presets/proof-client.json");
  const image = await f.service.addImage({
    projectId: "idea",
    headline: "A useful distinction",
    altText: "Headline graphic",
    platforms: ["linkedin"],
  });
  const revision = await f.service.saveDraft({
    projectId: "idea",
    pieceId: "image-post",
    title: "Image post",
    intent: "Review the real image",
    variants: {
      linkedin: {
        ...plain("Review exact media before publishing."),
        imageAssetIds: [image.assetId],
      },
    },
    citations: [],
  });
  const prepared = await f.service.prepare({
    projectId: "idea",
    pieceId: "image-post",
    revisionId: revision.revisionId,
    accountIds: ["proof-li"],
  });
  await writeFile(
    path.join(f.root, image.variants.linkedin!.file),
    "changed bytes",
  );
  expect(
    (await f.service.workspace("idea")).pieces[0]!.publications[0]!.reviewReady,
  ).toBe(false);
  await expect(
    f.service.publish({
      projectId: "idea",
      publicationId: prepared.publicationId,
      digest: prepared.digest,
      confirm: true,
    }),
  ).rejects.toThrow();
  expect(f.controls.posts).toBe(0);
});

test("changing account subsets preserves each destination idempotency and never creates another attempt for a submitted revision", async () => {
  const f = await fixture();
  await idea(f);
  await f.service.setProfile("idea", "presets/proof-client.json");
  const revision = await f.service.saveDraft({
    projectId: "idea",
    pieceId: "subsets",
    title: "Account subset proof",
    intent: "Same revision on selected accounts",
    variants: {
      twitter: plain("A short X post."),
      linkedin: plain("A separate LinkedIn adaptation."),
    },
    citations: [],
  });
  const solo = await f.service.prepare({
    projectId: "idea",
    pieceId: "subsets",
    revisionId: revision.revisionId,
    accountIds: ["proof-x"],
  });
  const both = await f.service.prepare({
    projectId: "idea",
    pieceId: "subsets",
    revisionId: revision.revisionId,
    accountIds: ["proof-x", "proof-li"],
  });
  expect(solo.targets![0]!.creatorProjectPath).toBe(
    both.targets!.find((t) => t.accountId === "proof-x")!.creatorProjectPath,
  );
  await f.service.publish({
    projectId: "idea",
    publicationId: solo.publicationId,
    digest: solo.digest,
    confirm: true,
  });
  expect(f.controls.posts).toBe(1);
  await f.service.publish({
    projectId: "idea",
    publicationId: both.publicationId,
    digest: both.digest,
    confirm: true,
  });
  expect(f.controls.posts).toBe(2);
  expect(
    f.wireBodies.filter((body) => body.platforms[0]?.accountId === "proof-x"),
  ).toHaveLength(1);
  const alternate = CreatorPresetSchema.parse({
    ...f.preset,
    id: "expanded",
    identity: {
      ...f.preset.identity,
      tone: "Same author, updated profile configuration",
    },
  });
  await writeFile(
    path.join(f.root, "presets/expanded.json"),
    JSON.stringify(alternate),
  );
  await f.service.setProfile("idea", "presets/expanded.json");
  await expect(
    f.service.prepare({
      projectId: "idea",
      pieceId: "subsets",
      revisionId: revision.revisionId,
      accountIds: ["proof-x"],
    }),
  ).rejects.toThrow("already has an attempt");
  expect(f.controls.posts).toBe(2);
});

test("reconciliation does not mark an interrupted multi-account publication fully published or submit unattempted accounts", async () => {
  const f = await fixture();
  await idea(f);
  await f.service.setProfile("idea", "presets/proof-client.json");
  const revision = await f.service.saveDraft({
    projectId: "idea",
    pieceId: "partial",
    title: "Interrupted publication",
    intent: "Track each destination",
    variants: {
      twitter: plain("First destination."),
      linkedin: plain("Second destination."),
    },
    citations: [],
  });
  const prepared = await f.service.prepare({
    projectId: "idea",
    pieceId: "partial",
    revisionId: revision.revisionId,
    accountIds: ["proof-x", "proof-li"],
  });
  f.controls.stopAfterFirst = true;
  await expect(
    f.service.publish({
      projectId: "idea",
      publicationId: prepared.publicationId,
      digest: prepared.digest,
      confirm: true,
    }),
  ).rejects.toThrow("no upload/publication");
  expect(f.controls.posts).toBe(1);
  f.controls.stopAfterFirst = false;
  const checked = await f.service.check({
    projectId: "idea",
    publicationId: prepared.publicationId,
  });
  expect(checked.state).not.toBe("published");
  expect(checked.results).toHaveLength(2);
  expect(
    checked.results.find((result) => result.accountId === "proof-li")?.state,
  ).toBe("not-started");
  expect(f.controls.posts).toBe(1);
  const partialView = await f.service.workspace("idea");
  expect(
    partialView.history.find((row) => row.accountId === "proof-li")?.state,
  ).toBe("not-started");
  expect(
    partialView.history.find((row) => row.accountId === "proof-li")
      ?.submittedAt,
  ).toBeNull();
  await f.service.publish({
    projectId: "idea",
    publicationId: prepared.publicationId,
    digest: prepared.digest,
    confirm: true,
  });
  expect(f.controls.posts).toBe(2);
});

test("new transcripts require a new context seal and reference fragments cannot persist credentials", async () => {
  const f = await fixture();
  await idea(f);
  await mkdir(path.join(f.root, "imports"));
  const source = "imports/pending.mp4";
  await writeFile(path.join(f.root, source), "source");
  const workflow = VideoWorkflowSchema.parse({
    schemaVersion: 1,
    projectId: "pending",
    title: "Pending transcript",
    source: {
      importId: "pending",
      target: "mac",
      root: "Movies",
      relPath: "pending.mp4",
      localPath: source,
      sha256: await sha256File(path.join(f.root, source)),
      probe: {
        width: 320,
        height: 180,
        fps: 30,
        rationalFps: "30/1",
        durationSec: 3,
        durationFrames: 90,
        audioStreams: 0,
        sampleRate: 0,
        channels: 0,
      },
    },
    currentRevisionId: null,
    approvedEditionId: null,
    publicationProjectPaths: [],
  });
  await f.service.contextService.videos.saveWorkflow(workflow);
  await f.service.attachSource({
    projectId: "idea",
    videoProjectId: "pending",
  });
  const transcript = `${source}.transcript.json`;
  await writeFile(
    path.join(f.root, transcript),
    JSON.stringify({
      schemaVersion: 1,
      language: "en",
      words: [{ word: " Hello", start: 1, end: 1.5 }],
    }),
  );
  await f.service.contextService.videos.saveWorkflow({
    ...workflow,
    source: { ...workflow.source, transcriptPath: transcript },
  });
  expect((await f.service.context("idea")).transcripts[0]!.stale).toBe(true);
  await expect(
    f.service.contextService.verifyContextSources(
      await f.service.contextService.currentContext("idea"),
    ),
  ).rejects.toThrow("transcript changed");
  await expect(
    f.service.contextService.correctedTranscript("idea", {
      videoProjectId: "pending",
      kind: "original",
    }),
  ).rejects.toThrow("transcript changed");
  await f.service.updateContext({
    projectId: "idea",
    brief: { summary: "Source transcript now reviewed" },
  });
  expect((await f.service.context("idea")).transcripts[0]!.stale).toBe(false);
  await expect(
    f.service.updateContext({
      projectId: "idea",
      references: [
        {
          id: "unsafe",
          label: "Unsafe",
          url: "https://example.com/callback#access_token=private",
        },
      ],
    }),
  ).rejects.toThrow("without credentials");
  await expect(
    f.service.updateContext({
      projectId: "idea",
      corrections: [
        {
          id: "bad-clock",
          videoProjectId: "pending",
          kind: "original",
          artifactId: "wrong-artifact",
          startSec: 1,
          endSec: 1.5,
          originalText: "Hello",
          replacement: "Hi",
          reason: "Test",
          approved: true,
        },
      ],
    }),
  ).rejects.toThrow("original has no artifact ID");
});
