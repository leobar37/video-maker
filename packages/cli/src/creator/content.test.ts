import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import sharp from "sharp";
import {
  FilePublicationJournal,
  ZernioClient,
  ZernioPublisher,
  type ObjectMeta,
  type ObjectStore,
  type Publisher,
} from "@videomaker/providers";
import { CreatorIntentSchema, type CreatorPlatform } from "@videomaker/schemas";
import { makeTestDeps } from "../pipeline/test-support";
import {
  approvalDigest,
  DraftSchema,
  initProject,
  loadProject,
  PresetSchema,
  sha256,
  writeJson,
  type Draft,
} from "./model";
import { measureContent, CONTENT_IMAGE_LIMITS } from "./content";
import { planPublication, runCreatorQa } from "./qa";
import {
  publishCreator,
  statusCreator,
  reconcileCreator,
  type CreatorDeps,
} from "./workflow";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});
const basePresetPath = new URL(
  "../../../../presets/leobar.json",
  import.meta.url,
).pathname;
async function fixture(
  kind: "text" | "images" | "thread" = "text",
  platforms: CreatorPlatform[] = ["twitter", "linkedin"],
) {
  const root = await mkdtemp(join(tmpdir(), "creator-content-"));
  roots.push(root);
  const baseline = PresetSchema.parse(
    JSON.parse(await readFile(basePresetPath, "utf8")),
  );
  const preset = PresetSchema.parse({
    ...baseline,
    publishing: {
      ...baseline.publishing,
      targets: platforms.map((platform) => {
        const original = baseline.publishing.targets.find(
          (target) => target.platform === platform,
        );
        return (
          original ?? {
            platform,
            accountId: `account-${platform}`,
            username: `user-${platform}`,
          }
        );
      }),
    },
  });
  const presetPath = join(root, "preset.json");
  await writeFile(presetPath, JSON.stringify(preset));
  const project = join(root, "post");
  await initProject(
    project,
    "simple-post",
    "Original social project",
    false,
    presetPath,
  );
  const draft: Draft = {
    ...(await loadProject(project)).draft,
    mediaKind: kind,
    title: "Original title",
    content: "Original copy",
    syntheticMedia: false,
    ...(kind === "images"
      ? {
          images: ["originals/a.png", "originals/b.jpg"],
          platformImages: { twitter: ["originals/b.jpg", "originals/a.png"] },
        }
      : {}),
    ...(kind === "thread"
      ? {
          platformThreads: {
            twitter: [
              { content: "First root", images: ["originals/a.png"] },
              { content: "Second reply", images: ["originals/b.jpg"] },
            ],
          },
        }
      : {}),
  };
  await writeFile(
    join(project, "originals/a.png"),
    await sharp({
      create: { width: 24, height: 30, channels: 3, background: "#123456" },
    })
      .png()
      .toBuffer(),
  );
  await writeFile(
    join(project, "originals/b.jpg"),
    await sharp({
      create: { width: 32, height: 40, channels: 3, background: "#654321" },
    })
      .jpeg()
      .toBuffer(),
  );
  await writeJson(project, "publication/draft.json", draft);
  const calls: Array<{
    method: string;
    path: string;
    body?: Record<string, unknown>;
  }> = [];
  const posts: Record<string, Record<string, unknown>> = {};
  const controls = {
    pending: false,
    wrongProfile: false,
    unhealthy: false,
    operationStatus: undefined as string | undefined,
    beforeValidate: undefined as (() => Promise<void>) | undefined,
  };
  const fetchImpl = Object.assign(
    async (
      input: string | URL | Request,
      init?: RequestInit,
    ): Promise<Response> => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      const path = url.pathname.replace(/^.*\/v1/, "");
      const method = init?.method ?? "GET";
      const body =
        typeof init?.body === "string"
          ? (JSON.parse(init.body) as Record<string, unknown>)
          : undefined;
      calls.push({ method, path, ...(body ? { body } : {}) });
      let answer: unknown;
      let status = 200;
      if (path === "/profiles")
        answer = {
          profiles: [
            {
              _id: controls.wrongProfile
                ? "other"
                : preset.publishing.profile.id,
              name: preset.publishing.profile.name,
            },
          ],
        };
      else if (path === "/accounts") {
        expect(url.searchParams.get("profileId")).toBe(
          preset.publishing.profile.id,
        );
        answer = {
          accounts: preset.publishing.targets.map((target) => ({
            _id: target.accountId,
            platform: target.platform,
            username: target.username,
          })),
        };
      } else if (path === "/accounts/health")
        answer = {
          accounts: preset.publishing.targets.map((target) => ({
            accountId: target.accountId,
            status: controls.unhealthy ? "expired" : "healthy",
            canPost: !controls.unhealthy,
          })),
        };
      else if (path === "/posts" && method === "POST") {
        const key = new Headers(init?.headers).get("idempotency-key")!;
        const intent = CreatorIntentSchema.parse(
          JSON.parse(
            await readFile(
              join(
                project,
                "publication/intents",
                `${key.slice("creator:".length)}.json`,
              ),
              "utf8",
            ),
          ),
        );
        expect(intent.mediaKind).toBe(kind);
        expect(intent.videoSha256).toBeUndefined();
        const targets = body!.platforms as Array<Record<string, unknown>>;
        const remote = {
          ...body,
          _id: `remote-${targets[0]!.platform}`,
          profileId: preset.publishing.profile.id,
          idempotencyKey: key,
          createdAt: intent.evidence!.submittedAt,
          ...(controls.operationStatus
            ? { status: controls.operationStatus }
            : {}),
          platforms: targets.map((target) => ({
            ...target,
            status: controls.pending ? "processing" : "published",
            platformPostUrl: `https://social.example/${target.platform}`,
          })),
        };
        posts[String(remote._id)] = remote;
        status = controls.pending ? 202 : 201;
        answer = { post: remote };
      } else if (path.startsWith("/posts/"))
        answer = { post: posts[decodeURIComponent(path.slice(7))] };
      else if (path === "/posts")
        answer = {
          posts: Object.values(posts),
          pagination: {
            page: 1,
            limit: 100,
            total: Object.keys(posts).length,
            pages: 1,
          },
        };
      else throw new Error(`Unexpected request: ${method} ${path}`);
      return new Response(JSON.stringify(answer), {
        status,
        headers: { "content-type": "application/json" },
      });
    },
    { preconnect: () => {} },
  );
  const client = new ZernioClient({
    apiKey: "fake",
    fetchImpl,
    maxAttempts: 1,
  });
  const media = makeTestDeps();
  media.fetchImpl = fetchImpl;
  media.process = {
    async run() {
      throw new Error("Nonvideo QA must not execute ffmpeg/ffprobe");
    },
  };
  media.ffmpeg = {
    async run() {
      throw new Error("Nonvideo QA must not measure loudness");
    },
  };
  media.publisher = async (journalPath): Promise<Publisher> => {
    const publisher = new ZernioPublisher(client, {
      journal: new FilePublicationJournal(journalPath),
    });
    return {
      id: publisher.id,
      accounts: (ctx) => publisher.accounts(ctx),
      validate: async (post, ctx) => {
        await controls.beforeValidate?.();
        return publisher.validate(post, ctx);
      },
      publish: (post, ctx) => publisher.publish(post, ctx),
      schedule: (post, ctx) => publisher.schedule(post, ctx),
      status: (key, ctx) => publisher.status(key, ctx),
      reconcile: (key, ctx) => publisher.reconcile(key, ctx),
    };
  };
  const objects: Record<string, { bytes: Uint8Array; meta: ObjectMeta }> = {};
  let storageCalls = 0;
  const store: ObjectStore = {
    async head(key) {
      return objects[key]?.meta ?? null;
    },
    async put(key, bytes, options) {
      const meta = {
        key,
        bytes: bytes.length,
        sha256: sha256(bytes),
        contentType: options.contentType,
        publicUrl: `https://cdn.example/${key}`,
      };
      objects[key] = { bytes, meta };
      return meta;
    },
    async get(key) {
      if (!objects[key]) throw new Error("Missing");
      return objects[key]!.bytes;
    },
    async inspect(key) {
      if (!objects[key]) throw new Error("Missing");
      return objects[key]!.meta;
    },
  };
  const deps: CreatorDeps = {
    media,
    client: async () => client,
    storage: async () => {
      storageCalls++;
      return store;
    },
  };
  await runCreatorQa(project, media);
  const plan = await planPublication(project, 0);
  expect(plan.digest).toBeDefined();
  await writeJson(project, "publication/draft.json", {
    ...draft,
    approval: { approved: true, digest: plan.digest },
  });
  return {
    project,
    draft,
    preset,
    deps,
    calls,
    posts,
    controls,
    objects,
    storageCalls: () => storageCalls,
  };
}

describe("Canonical nonvideo creator publication", () => {
  test("text-only QA has no video processes/storage; exact reviewed profile/targets; duplicate confirm emits one POST per target", async () => {
    const f = await fixture();
    expect((await planPublication(f.project, 0)).blockers).toEqual([]);
    const first = await publishCreator(f.project, f.deps, {
      confirm: true,
      spendCap: 0,
    });
    expect(first.map((result) => result.state)).toEqual([
      "published",
      "published",
    ]);
    expect(f.storageCalls()).toBe(0);
    const submits = f.calls.filter((call) => call.method === "POST");
    expect(submits).toHaveLength(2);
    for (const call of submits) expect(call.body!.mediaItems).toEqual([]);
    await publishCreator(f.project, f.deps, { confirm: true, spendCap: 0 });
    expect(f.calls.filter((call) => call.method === "POST")).toHaveLength(2);
  });
  test("gallery preserves per-target order, copy and title; explicit image types without video thumbnails", async () => {
    const f = await fixture("images");
    const loaded = await loadProject(f.project);
    await writeJson(f.project, "publication/draft.json", {
      ...loaded.draft,
      platformContent: { twitter: "Adapted copy" },
      platformTitles: { twitter: "Adapted title" },
      approval: { approved: false, digest: null },
    });
    await runCreatorQa(f.project, f.deps.media);
    const plan = await planPublication(f.project, 0);
    const updated = (await loadProject(f.project)).draft;
    await writeJson(f.project, "publication/draft.json", {
      ...updated,
      approval: { approved: true, digest: plan.digest },
    });
    await publishCreator(f.project, f.deps, { confirm: true, spendCap: 0 });
    const bodies = f.calls
      .filter((call) => call.method === "POST")
      .map((call) => call.body!);
    const twitter = bodies[0]!;
    const linkedin = bodies[1]!;
    expect(twitter.content).toBe("Adapted copy");
    expect(twitter.title).toBe("Adapted title");
    const twitterImages = twitter.mediaItems as Array<{
      url: string;
      type: string;
      thumbnail?: string;
    }>;
    expect(twitterImages.map((item) => item.type)).toEqual(["image", "image"]);
    expect(twitterImages.every((item) => !item.thumbnail)).toBe(true);
    expect(twitterImages.map((item) => item.url)).toEqual(
      (linkedin.mediaItems as Array<{ url: string }>)
        .map((item) => item.url)
        .reverse(),
    );
    expect(Object.keys(f.objects)).toHaveLength(2);
    expect(
      (await statusCreator(f.project, f.deps)).map((item) => item.state),
    ).toEqual(["published", "published"]);
  });
  test("processing is pending; GET reconciliation uses immutable original evidence even after draft edits", async () => {
    const f = await fixture("images", ["twitter"]);
    f.controls.pending = true;
    const submitted = await publishCreator(f.project, f.deps, {
      confirm: true,
      spendCap: 0,
    });
    expect(submitted[0]!.state).toBe("pending");
    const remote = f.posts[submitted[0]!.remoteId!]!;
    (remote.platforms as Array<Record<string, unknown>>)[0]!.status =
      "published";
    const loaded = await loadProject(f.project);
    await writeJson(f.project, "publication/draft.json", {
      ...loaded.draft,
      content: "Changed current draft",
    });
    const result = await reconcileCreator(f.project, f.deps, {
      confirm: true,
      spendCap: 0,
    });
    expect(result[0]!.state).toBe("published");
    expect(f.calls.filter((call) => call.method === "POST")).toHaveLength(1);
    (remote.mediaItems as unknown[]).reverse();
    expect((await statusCreator(f.project, f.deps))[0]!.state).toBe(
      "uncertain",
    );
  });
  test("native thread uses a single operation with full ordered root/replies; root receipt never proves every item", async () => {
    const f = await fixture("thread", ["twitter"]);
    const result = await publishCreator(f.project, f.deps, {
      confirm: true,
      spendCap: 0,
    });
    expect(result[0]!.state).toBe("uncertain");
    const submit = f.calls.find((call) => call.method === "POST")!;
    const target = (
      submit.body!.platforms as Array<Record<string, unknown>>
    )[0]!;
    expect(target.customMedia).toEqual([]);
    const data = target.platformSpecificData as {
      threadItems: Array<{
        content: string;
        mediaItems: Array<{ type: string }>;
      }>;
    };
    expect(data.threadItems.map((item) => item.content)).toEqual([
      "First root",
      "Second reply",
    ]);
    expect(
      data.threadItems.every((item) => item.mediaItems[0]!.type === "image"),
    ).toBe(true);
    await publishCreator(f.project, f.deps, { confirm: true, spendCap: 0 });
    expect(f.calls.filter((call) => call.method === "POST")).toHaveLength(1);
    expect((await statusCreator(f.project, f.deps))[0]!.state).toBe(
      "uncertain",
    );
    f.posts[result[0]!.remoteId!]!.status = "published";
    const completed = await statusCreator(f.project, f.deps);
    expect(completed[0]!.state).toBe("published");
    expect(completed[0]!.detail).toContain(
      "individual item receipts unavailable",
    );
  });
  test("provider-proven native operation completion is published, without fabricated per-item receipts", async () => {
    const f = await fixture("thread", ["twitter"]);
    f.controls.operationStatus = "published";
    const result = await publishCreator(f.project, f.deps, {
      confirm: true,
      spendCap: 0,
    });
    expect(result[0]!.state).toBe("published");
    expect(result[0]!.detail).toContain("individual item receipts unavailable");
    expect(f.calls.filter((call) => call.method === "POST")).toHaveLength(1);
  });
  test("changing/reapproving content cannot bypass a prior uncertain native-operation key", async () => {
    const f = await fixture("thread", ["twitter"]);
    await publishCreator(f.project, f.deps, { confirm: true, spendCap: 0 });
    const draft = (await loadProject(f.project)).draft;
    await writeJson(f.project, "publication/draft.json", {
      ...draft,
      content: "A revised display/caption",
      approval: { approved: false, digest: null },
    });
    await runCreatorQa(f.project, f.deps.media);
    const plan = await planPublication(f.project, 0);
    await writeJson(f.project, "publication/draft.json", {
      ...(await loadProject(f.project)).draft,
      approval: { approved: true, digest: plan.digest },
    });
    await expect(
      publishCreator(f.project, f.deps, { confirm: true, spendCap: 0 }),
    ).rejects.toThrow("earlier target payload");
    expect(f.calls.filter((call) => call.method === "POST")).toHaveLength(1);
  });
  test("no confirm, no approval, changed image/copy/order/profile or expired remote account never submit", async () => {
    const f = await fixture("images", ["twitter"]);
    await expect(
      publishCreator(f.project, f.deps, { confirm: false, spendCap: 0 }),
    ).rejects.toThrow("confirm");
    const approved = (await loadProject(f.project)).draft;
    for (const modified of [
      { ...approved, approval: { approved: false, digest: null } },
      { ...approved, content: "Changed" },
      {
        ...approved,
        platformImages: { twitter: ["originals/a.png", "originals/b.jpg"] },
      },
    ]) {
      await writeJson(f.project, "publication/draft.json", modified);
      await expect(
        publishCreator(f.project, f.deps, { confirm: true, spendCap: 0 }),
      ).rejects.toThrow();
    }
    await writeJson(f.project, "publication/draft.json", approved);
    f.controls.wrongProfile = true;
    await expect(
      publishCreator(f.project, f.deps, { confirm: true, spendCap: 0 }),
    ).rejects.toThrow();
    f.controls.wrongProfile = false;
    f.controls.unhealthy = true;
    await expect(
      publishCreator(f.project, f.deps, { confirm: true, spendCap: 0 }),
    ).rejects.toThrow();
    f.controls.unhealthy = false;
    await writeFile(join(f.project, "originals/a.png"), "changed image");
    await expect(
      publishCreator(f.project, f.deps, { confirm: true, spendCap: 0 }),
    ).rejects.toThrow();
    expect(f.calls.filter((call) => call.method === "POST")).toHaveLength(0);
  });
  test("a locally edited reviewed profile invalidates QA and approval, even with a consistent new snapshot hash", async () => {
    const f = await fixture("text", ["twitter"]);
    const loaded = await loadProject(f.project);
    await writeJson(f.project, "preset.snapshot.json", {
      ...loaded.preset,
      publishing: {
        ...loaded.preset.publishing,
        profile: { name: "Other", id: "other-profile" },
      },
    });
    const bytes = await readFile(join(f.project, "preset.snapshot.json"));
    await writeJson(f.project, "creator-project.json", {
      ...loaded.manifest,
      preset: { ...loaded.manifest.preset, sha256: sha256(bytes) },
    });
    await expect(
      publishCreator(f.project, f.deps, { confirm: true, spendCap: 0 }),
    ).rejects.toThrow();
    expect(f.calls.filter((call) => call.method === "POST")).toHaveLength(0);
  });
  test("last wire guard catches copy change after provider validation and never retries the durable claim", async () => {
    const f = await fixture("text", ["twitter"]);
    f.controls.beforeValidate = async () => {
      const loaded = await loadProject(f.project);
      await writeJson(f.project, "publication/draft.json", {
        ...loaded.draft,
        content: "Changed after validation",
      });
    };
    const result = await publishCreator(f.project, f.deps, {
      confirm: true,
      spendCap: 0,
    });
    expect(result[0]!.state).toBe("uncertain");
    expect(f.calls.filter((call) => call.method === "POST")).toHaveLength(0);
  });
  test("legacy documents retain byte-identical digest serialization", async () => {
    const f = await fixture();
    const loaded = await loadProject(f.project);
    const { mediaKind: _kind, ...legacy } = loaded.draft;
    const parsed = DraftSchema.parse(legacy);
    expect(parsed).not.toHaveProperty("mediaKind");
    const content = {
      schemaVersion: 1,
      video: parsed.video,
      cover: parsed.cover,
      title: parsed.title,
      content: parsed.content,
      platformContent: parsed.platformContent,
      tags: parsed.tags,
      syntheticMedia: parsed.syntheticMedia,
    };
    const videoHash = "a".repeat(64),
      coverHash = "b".repeat(64);
    expect(
      approvalDigest(
        loaded.manifest,
        loaded.preset,
        parsed,
        videoHash,
        coverHash,
      ),
    ).toBe(
      sha256(
        JSON.stringify({
          project: loaded.manifest,
          content,
          videoHash,
          coverHash,
          publishing: loaded.preset.publishing,
        }),
      ),
    );
  });
  test("bitmap QA rejects SVG, spoofed/corrupt formats, oversized files, traversal and symlinks", async () => {
    const f = await fixture("images", ["twitter"]);
    const unsafe: Array<[string, Uint8Array | string]> = [
      ["originals/unsafe.svg", '<svg xmlns="http://www.w3.org/2000/svg"/>'],
      ["originals/spoof.png", "<svg/>"],
      ["originals/broken.jpg", "invalid"],
      ["originals/huge.png", new Uint8Array(CONTENT_IMAGE_LIMITS.bytes + 1)],
    ];
    for (const [path, bytes] of unsafe) {
      await writeFile(join(f.project, path), bytes);
      await expect(
        measureContent(
          f.project,
          { ...f.draft, images: [path], platformImages: {} },
          f.preset,
        ),
      ).rejects.toThrow();
    }
    await expect(
      measureContent(
        f.project,
        { ...f.draft, images: ["../escape.png"], platformImages: {} },
        f.preset,
      ),
    ).rejects.toThrow();
    await symlink(
      join(f.project, "originals/a.png"),
      join(f.project, "originals/link.png"),
    );
    await expect(
      measureContent(
        f.project,
        { ...f.draft, images: ["originals/link.png"], platformImages: {} },
        f.preset,
      ),
    ).rejects.toThrow("Symlink");
    await expect(
      measureContent(
        f.project,
        {
          ...f.draft,
          mediaKind: "text",
          images: [],
          platformImages: {},
          content: "\ud800",
        },
        f.preset,
      ),
    ).rejects.toThrow("UTF-8");
  });
  test("WebP bitmaps are completely decoded and dimensions/order bound to local QA", async () => {
    const f = await fixture("images", ["twitter"]);
    await writeFile(
      join(f.project, "originals/c.webp"),
      await sharp({
        create: { width: 23, height: 31, channels: 3, background: "#334455" },
      })
        .webp()
        .toBuffer(),
    );
    const qa = await measureContent(
      f.project,
      { ...f.draft, images: ["originals/c.webp"], platformImages: {} },
      f.preset,
    );
    expect(qa.images).toHaveLength(1);
    expect(qa.images[0]).toMatchObject({
      path: "originals/c.webp",
      format: "webp",
      width: 23,
      height: 31,
      decoded: true,
    });
  });
  test("nonvideo YouTube/TikTok, Instagram text, unsupported thread targets and excess galleries fail locally", async () => {
    const f = await fixture();
    for (const platform of ["youtube", "tiktok", "instagram"] as const) {
      const target =
        platform === "instagram"
          ? { platform, accountId: "instagram-test", username: "test" }
          : PresetSchema.parse(
              JSON.parse(await readFile(basePresetPath, "utf8")),
            ).publishing.targets.find((item) => item.platform === platform)!;
      const preset = PresetSchema.parse({
        ...f.preset,
        publishing: { ...f.preset.publishing, targets: [target] },
      });
      await expect(
        measureContent(f.project, f.draft, preset),
      ).rejects.toThrow();
    }
    await expect(
      measureContent(
        f.project,
        {
          ...f.draft,
          mediaKind: "thread",
          platformThreads: {
            twitter: [{ content: "Root" }, { content: "Reply" }],
          },
        },
        f.preset,
      ),
    ).rejects.toThrow("only twitter");
    await expect(
      measureContent(
        f.project,
        {
          ...f.draft,
          mediaKind: "images",
          images: Array.from({ length: 5 }, (_, i) => `originals/${i}.png`),
        },
        f.preset,
      ),
    ).rejects.toThrow("cap 4");
  });
});

test("injected domain pin guard refuses submission and preserves immutable no-retry intent", async () => {
  const f = await fixture("images", ["twitter"]);
  let checks = 0;
  const results = await publishCreator(f.project, f.deps, {
    confirm: true,
    spendCap: 0,
    beforeSubmit: async () => {
      checks++;
      throw new Error("Content revision/profile pin changed");
    },
  });
  expect(checks).toBe(1);
  expect(results[0]!.state).toBe("uncertain");
  expect(f.calls.filter((call) => call.method === "POST")).toHaveLength(0);
  const intentPath = join(
    f.project,
    "publication/intents",
    `${results[0]!.idempotencyKey.slice("creator:".length)}.json`,
  );
  const intentBefore = await readFile(intentPath, "utf8");
  await publishCreator(f.project, f.deps, { confirm: true, spendCap: 0 });
  expect(await readFile(intentPath, "utf8")).toBe(intentBefore);
  expect(f.calls.filter((call) => call.method === "POST")).toHaveLength(0);
});

test("domain pin guard is rechecked after provider validation, before the wire attempt", async () => {
  const f = await fixture("text", ["twitter"]);
  let checks = 0;
  let changed = false;
  f.controls.beforeValidate = async () => {
    changed = true;
  };
  const results = await publishCreator(f.project, f.deps, {
    confirm: true,
    spendCap: 0,
    beforeSubmit: async () => {
      checks++;
      if (changed) throw new Error("Domain revision drifted after validation");
    },
  });
  expect(checks).toBe(2);
  expect(results[0]!.state).toBe("uncertain");
  expect(f.calls.filter((call) => call.method === "POST")).toHaveLength(0);
});

test("invalid UTF-8 draft bytes are rejected instead of silently replacing malformed copy", async () => {
  const f = await fixture("text", ["twitter"]);
  const draft = (await loadProject(f.project)).draft;
  const json = JSON.stringify(draft);
  const index = json.indexOf("Original copy");
  expect(index).toBeGreaterThan(0);
  const bytes = Buffer.concat([
    Buffer.from(json.slice(0, index)),
    Buffer.from([255]),
    Buffer.from(json.slice(index + "Original copy".length)),
  ]);
  await writeFile(join(f.project, "publication/draft.json"), bytes);
  await expect(runCreatorQa(f.project, f.deps.media)).rejects.toThrow();
  expect(f.calls).toHaveLength(0);
});
