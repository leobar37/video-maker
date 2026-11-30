import { test, expect } from "bun:test";
import {
  mkdtemp,
  mkdir,
  readFile,
  writeFile,
  rm,
  copyFile,
} from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { defaultCreatorDeps } from "@videomaker/cli/creator";
import { CreatorPresetSchema } from "@videomaker/schemas";
import {
  FilePublicationJournal,
  ZernioClient,
  ZernioPublisher,
} from "@videomaker/providers";
import type { ObjectMeta, ObjectStore, FetchLike } from "@videomaker/providers";
import { sha256Hex } from "@videomaker/core";
const exec = promisify(execFile);

test("original -> reviewed cut-only edition -> approved-source clip -> changed-edit upload blocked", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "source-first-e2e-"));
  const prior = process.env.VM_REPO_ROOT;
  process.env.VM_REPO_ROOT = root;
  try {
    await mkdir(path.join(root, "imports/mac/Movies"), { recursive: true });
    await mkdir(path.join(root, "presets"));
    const source = "imports/mac/Movies/fixture.mp4";
    await exec("ffmpeg", [
      "-nostdin",
      "-v",
      "error",
      "-n",
      "-f",
      "lavfi",
      "-i",
      "testsrc2=size=320x180:rate=30:duration=8",
      "-f",
      "lavfi",
      "-i",
      "aevalsrc=if(between(t\\,2\\,4)\\,0\\,0.5*sin(2*PI*440*t)):s=48000:d=8",
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      path.join(root, source),
    ]);
    const { stat } = await import("node:fs/promises");
    const size = (await stat(path.join(root, source))).size;
    const transcript = `${source}.transcript.json`;
    await writeFile(
      path.join(root, transcript),
      JSON.stringify({
        schemaVersion: 1,
        language: "en",
        words: [{ word: "after", start: 5, end: 5.5 }],
      }),
    );
    await writeFile(
      path.join(root, "imports/manifest.json"),
      JSON.stringify({
        schemaVersion: 1,
        updatedAt: new Date().toISOString(),
        files: [
          {
            target: "mac",
            root: "Movies",
            relPath: "fixture.mp4",
            localPath: source,
            bytes: size,
            mtimeMs: 0,
            importedAt: new Date().toISOString(),
            durationSec: 8,
            width: 320,
            height: 180,
            transcript: {
              jsonPath: transcript,
              mdPath: `${source}.transcript.md`,
              language: "en",
              words: 1,
            },
          },
        ],
      }),
    );
    await copyFile(
      path.resolve(import.meta.dir, "../../../presets/leobar.json"),
      path.join(root, "presets/leobar.json"),
    );
    // Runtime loading is deliberate: the fixture root must be selected before the service initializes.
    const api = await import("../src/server/videos");
    const before = await api.listVideos();
    expect(before).toHaveLength(1);
    expect(before[0]!.projectId).toBeNull();
    expect(before[0]!.clipCount).toBe(0);
    const id = await api.openVideo("mac/Movies/fixture.mp4");
    const initial = await api.getVideo(id);
    expect(initial.edition).toBeNull();
    expect(initial.workflow.source.sha256).toMatch(/^[a-f0-9]{64}$/);
    await expect(
      api.createClip({
        projectId: id,
        editionId: "missing",
        title: "Invalid",
        startSec: 0,
        endSec: 1,
      }),
    ).rejects.toThrow("Approve");
    const proposed = await api.findPauses(id);
    expect(proposed.ranges.length).toBeGreaterThan(0);
    expect(proposed.ranges.every((r) => !r.approved)).toBe(true);
    const revision = await api.saveCuts(
      id,
      proposed.ranges.map((r) => ({ ...r, approved: true })),
    );
    const queued = await api.exportClean(id, revision.revisionId);
    expect(queued.state).toBe("queued");
    await api.waitForVideoJobs(id);
    const rendered = await api.getVideo(id);
    expect(rendered.jobs.at(-1)?.state).toBe("succeeded");
    expect(rendered.edition?.probe.durationFrames).toBeLessThan(240);
    expect(rendered.edition?.probe.width).toBe(320);
    const remapped = JSON.parse(
      await readFile(
        path.join(root, rendered.edition!.transcriptPath!),
        "utf8",
      ),
    );
    expect(remapped.words[0].start).toBeLessThan(5);
    const unchanged = (await stat(path.join(root, source))).size;
    expect(unchanged).toBe(size);
    const approved = await api.approveEdit(id, revision.revisionId);
    expect(approved.approvedAt).toBeDefined();
    await api.createClip({
      projectId: id,
      editionId: approved.editionId,
      title: "First clean clip",
      startSec: 1,
      endSec: 3,
    });
    await api.waitForVideoJobs(id);
    const clipped = await api.getVideo(id);
    expect(clipped.clips).toHaveLength(1);
    expect(clipped.clips[0]!.parentEditionSha256).toBe(approved.sha256);
    expect(clipped.clips[0]!.subtitles).toBe(false);
    const reused = await api.exportClean(id, revision.revisionId);
    await api.waitForVideoJobs(id);
    expect(reused.jobId).toBeDefined();
    expect((await api.getVideo(id)).edition!.sha256).toBe(approved.sha256);
    // Real canonical publishing, but every provider/storage call is local fake I/O.
    const config = CreatorPresetSchema.parse(
      JSON.parse(
        await readFile(path.join(root, "presets/leobar.json"), "utf8"),
      ),
    );
    config.editing.audio.lufsTolerance = 99; // Fixture-only: test orchestration, not the source's target loudness.
    await writeFile(
      path.join(root, "presets/leobar.json"),
      JSON.stringify(config),
    );
    let submits = 0;
    const review = await import("../src/server/agent-review");
    expect((await api.getVideo(id)).publishingProfile).toBeNull();
    await expect(
      api.prepareUpload({
        projectId: id,
        kind: "clip",
        artifactId: clipped.clips[0]!.clipId,
        title: "fixture",
        description: "fixture",
        accountIds: [config.publishing.targets[0]!.accountId],
      }),
    ).rejects.toThrow("profile");
    await expect(
      api.setVideoProfile(id, "../presets/leobar.json"),
    ).rejects.toThrow("explicit");
    const profile = await api.setVideoProfile(id, "presets/leobar.json");
    expect(profile.profile.id).toBe(config.publishing.profile.id);
    expect(
      review.formatTranscriptText({
        clock: "edition",
        language: "en",
        words: [
          { word: " Hello", start: 1, end: 1.2 },
          { word: " world.", start: 1.3, end: 1.7 },
          { word: " Later", start: 15, end: 15.5 },
        ],
      }),
    ).toBe(
      "Transcript · edition clock · en\n\n[0:01] Hello world.\n\n[0:15] Later\n",
    );
    const mockRunner = (listener: string, ip = "100.83.90.33", code = 0) => ({
      run: async (command: string) => ({
        code: command === "tailscale" ? code : 0,
        stdout: command === "ss" ? listener : ip,
        stderr: "",
      }),
    });
    expect(
      await review.resolveReviewOrigin(
        8150,
        mockRunner("LISTEN 0 511 0.0.0.0:8150 0.0.0.0:*"),
      ),
    ).toBe("http://100.83.90.33:8150");
    await expect(
      review.resolveReviewOrigin(
        8150,
        mockRunner("LISTEN 0 511 127.0.0.1:8150 0.0.0.0:*"),
      ),
    ).rejects.toThrow("all interfaces");
    await expect(
      review.resolveReviewOrigin(
        8150,
        mockRunner("LISTEN 0 511 0.0.0.0:8150 0.0.0.0:*", "", 1),
      ),
    ).rejects.toThrow("Tailscale");
    const links = review.makeArtifactLinks("http://100.83.90.33:8150", {
      projectId: id,
      kind: "edition",
      artifactId: approved.editionId,
      sha256: approved.sha256,
      hasTranscript: true,
    });
    expect(links.mp4Url).toEndWith(".mp4");
    expect(links.downloadUrl).toEndWith("download=1");
    expect(links.transcriptUrl).toContain("/api/agent/transcript");
    expect(
      await api.resolveWorkflowMedia([
        id,
        "edition",
        `${approved.editionId}.mp4`,
      ]),
    ).not.toBeNull();
    await Promise.all([
      api.saveVideoFeedback(id, {
        kind: "original",
        text: "Keep the introduction",
      }),
      api.saveVideoFeedback(id, {
        kind: "original",
        timeSec: 2,
        text: "Review this pause",
      }),
    ]);
    expect((await api.getVideo(id)).feedback).toHaveLength(2);
    let pending = true;
    type OfflinePost = {
      _id: string;
      profileId: string;
      idempotencyKey: string;
      platforms: Array<{
        platform: string;
        accountId: string;
        status: string;
        platformPostUrl: string;
      }>;
    };
    let post: OfflinePost | undefined;
    const account = config.publishing.targets.find(
      (t) => t.platform === "tiktok",
    )!;
    const fakeFetch: FetchLike = Object.assign(
      async (input: string | URL | Request, init?: RequestInit) => {
        const url = new URL(
          input instanceof Request ? input.url : String(input),
        );
        const endpoint = url.pathname.replace(/^.*\/v1/, "");
        const method = init?.method ?? "GET";
        let answer: unknown;
        let status = 200;
        if (endpoint === "/profiles")
          answer = {
            profiles: [
              {
                _id: config.publishing.profile.id,
                name: config.publishing.profile.name,
              },
            ],
          };
        else if (endpoint === "/accounts")
          answer = {
            accounts: [
              {
                _id: account.accountId,
                platform: account.platform,
                username: account.username,
              },
            ],
          };
        else if (endpoint === "/accounts/health")
          answer = {
            accounts: [
              {
                accountId: account.accountId,
                status: "healthy",
                canPost: true,
              },
            ],
          };
        else if (endpoint.endsWith("/tiktok/creator-info"))
          answer = {
            creator: {
              nickname: "offline",
              avatarUrl: "https://example.com/avatar.png",
              isVerified: false,
              canPostMore: true,
            },
            privacyLevels: [{ value: "PUBLIC_TO_EVERYONE", label: "Everyone" }],
            postingLimits: {
              maxVideoDurationSec: 600,
              interactionSettings: {
                allow_comment: {
                  enabled: true,
                  required: true,
                  default: true,
                  label: "Comments",
                },
                allow_duet: {
                  enabled: true,
                  required: true,
                  default: false,
                  label: "Duet",
                },
                allow_stitch: {
                  enabled: true,
                  required: true,
                  default: false,
                  label: "Stitch",
                },
              },
            },
          };
        else if (endpoint === "/posts" && method === "POST") {
          submits++;
          const key = new Headers(init?.headers).get("idempotency-key")!;
          expect(key).toBeTruthy();
          post = {
            _id: "offline-only-post",
            profileId: config.publishing.profile.id,
            idempotencyKey: key,
            platforms: [
              {
                platform: "tiktok",
                accountId: account.accountId,
                status: pending ? "pending" : "published",
                platformPostUrl:
                  "https://www.tiktok.com/@theleonbar37/video/123456789",
              },
            ],
          };
          answer = { post };
          status = pending ? 207 : 201;
        } else if (endpoint === "/posts")
          answer = {
            posts: post ? [post] : [],
            pagination: { page: 1, limit: 100, total: post ? 1 : 0, pages: 1 },
          };
        else if (endpoint.startsWith("/posts/")) {
          if (post)
            post.platforms[0]!.status = pending ? "pending" : "published";
          answer = { post };
        } else
          throw new Error(`Unexpected fake request: ${method} ${endpoint}`);
        return new Response(JSON.stringify(answer), {
          status,
          headers: { "content-type": "application/json" },
        });
      },
      { preconnect: () => {} },
    );
    const client = new ZernioClient({
      apiKey: "offline-test-only",
      fetchImpl: fakeFetch,
      maxAttempts: 1,
    });
    const deps = defaultCreatorDeps();
    deps.media.fetchImpl = fakeFetch;
    deps.media.publisher = async (journalPath) =>
      new ZernioPublisher(client, {
        journal: new FilePublicationJournal(journalPath),
      });
    const objects = new Map<string, { bytes: Uint8Array; meta: ObjectMeta }>();
    const storage: ObjectStore = {
      head: async (key) => objects.get(key)?.meta ?? null,
      put: async (key, bytes, options) => {
        const meta = {
          key,
          bytes: bytes.length,
          sha256: sha256Hex(bytes),
          contentType: options.contentType,
          publicUrl: `https://example.com/media/${key}`,
        };
        objects.set(key, { bytes, meta });
        return meta;
      },
      get: async (key) => objects.get(key)!.bytes,
      inspect: async (key) => objects.get(key)!.meta,
    };
    deps.client = async () => client;
    deps.storage = async () => storage;
    deps.media.ffmpeg = {
      run: async () => ({
        exitCode: 0,
        stdout: "",
        stderr: [
          "Summary:",
          " Integrated loudness:",
          " I: -16.0 LUFS",
          " Loudness range:",
          " LRA: 3.0 LU",
          " True peak:",
          " Peak: -2.0 dBFS",
        ].join("\n"),
      }),
    };
    const copy = {
      kind: "clip" as const,
      artifactId: clipped.clips[0]!.clipId,
      platformContent: {
        tiktok: {
          title: "TikTok-specific title",
          description: "TikTok-specific description",
          tags: [],
        },
        youtube: {
          title: "YouTube-specific title",
          description: "Long-form YouTube description",
          tags: [],
        },
      },
      accountIds: [account.accountId],
    };
    const savedCopy = await api.setVideoCopy(id, copy);
    expect((await api.setVideoCopy(id, copy)).updatedAt).toBe(
      savedCopy.updatedAt,
    );
    const publication = await api.prepareUpload(
      {
        projectId: id,
        kind: "clip",
        artifactId: clipped.clips[0]!.clipId,
        title: "Clean fixture",
        description: "Offline integration proof",
        accountIds: [account.accountId],
      },
      deps,
    );
    expect(publication.state).toBe("prepared");
    const confirmInput = {
      projectId: id,
      publicationId: publication.publicationId,
      digest: publication.digest!,
    };
    const canonicalDraft = JSON.parse(
      await readFile(
        path.join(
          root,
          publication.creatorProjectPath,
          "publication/draft.json",
        ),
        "utf8",
      ),
    );
    expect(canonicalDraft.platformTitles.tiktok).toBe("TikTok-specific title");
    expect(canonicalDraft.platformContent.tiktok).toBe(
      "TikTok-specific description",
    );
    expect(canonicalDraft.platformContent.youtube).toBeUndefined(); // Only selected targets enter the submission.
    expect((await api.getVideo(id)).publications[0]?.reviewReady).toBe(true);
    await writeFile(
      path.join(root, "presets/other.json"),
      JSON.stringify({
        ...config,
        id: "other",
        publishing: {
          ...config.publishing,
          profile: { id: "different-profile", name: "different" },
        },
      }),
    );
    await api.setVideoProfile(id, "presets/other.json");
    expect((await api.getVideo(id)).publications[0]?.reviewReady).toBe(false);
    await expect(api.confirmUpload(confirmInput, deps)).rejects.toThrow(
      "profile changed",
    );
    expect(submits).toBe(0);
    await api.setVideoProfile(id, "presets/leobar.json");
    await api.setVideoCopy(id, {
      ...copy,
      platformContent: {
        ...copy.platformContent,
        tiktok: {
          ...copy.platformContent.tiktok,
          description: "Changed after review",
        },
      },
    });
    expect((await api.getVideo(id)).publications[0]?.reviewReady).toBe(false);
    await expect(api.confirmUpload(confirmInput, deps)).rejects.toThrow(
      "descriptions changed",
    );
    expect(submits).toBe(0);
    await api.setVideoCopy(id, copy);
    expect((await api.getVideo(id)).publications[0]?.reviewReady).toBe(true);
    const first = await api.confirmUpload(confirmInput, deps);
    expect(first.state).toBe("pending");
    expect(submits).toBe(1);
    await api.confirmUpload(confirmInput, deps);
    expect(submits).toBe(1);
    pending = false;
    const verified = await api.checkUpload(
      { projectId: id, publicationId: publication.publicationId },
      deps,
    );
    expect(verified.state).toBe("published");
    expect(verified.results[0]?.url).toContain("tiktok.com");
    expect((await api.listHistory())[0]?.state).toBe("published");
    await api.saveCuts(id, []);
    expect((await api.getVideo(id)).workflow.approvedEditionId).toBeNull();
    await expect(
      api.prepareUpload({
        projectId: id,
        kind: "clip",
        artifactId: clipped.clips[0]!.clipId,
        title: "Do not publish old edit",
        description: "test",
        accountIds: ["6ab44f6c8d284ffb2137f74c"],
      }),
    ).rejects.toThrow("Approve");
    expect((await api.listHistory())[0]?.state).toBe("published"); // Historical receipt survives a new draft.
    expect(await api.resolveWorkflowMedia([id, "original"])).not.toBeNull();
    await expect(api.resolveWorkflowMedia(["..", "original"])).rejects.toThrow(
      "Invalid",
    );
  } finally {
    if (prior === undefined) delete process.env.VM_REPO_ROOT;
    else process.env.VM_REPO_ROOT = prior;
    await rm(root, { recursive: true, force: true });
  }
}, 120_000);
