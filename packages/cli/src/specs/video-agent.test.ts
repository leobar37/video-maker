import { test, expect } from "bun:test";
import { buildVideoAgentSpecs } from "./video-agent";
import type { CommandRunContext } from "../spec-types";
function context(
  args: CommandRunContext["args"],
  mode: CommandRunContext["mode"] = "run",
) {
  const output: string[] = [];
  const ctx: CommandRunContext = {
    args,
    cwd: process.cwd(),
    mode,
    out: (line) => output.push(line),
    fail: (message, code) => {
      throw Object.assign(new Error(message), { code });
    },
  };
  return { ctx, output };
}
test("all agent commands plan without network, files, secrets or writes", async () => {
  let calls = 0;
  const specs = buildVideoAgentSpecs(async () => {
    calls++;
    throw new Error("No network allowed");
  });
  for (const spec of specs) {
    const { ctx } = context(
      { project: "test", file: "does-not-exist" },
      "plan",
    );
    expect((await spec.plan(ctx)).length).toBeGreaterThan(0);
    await expect(Promise.resolve().then(() => spec.run(ctx))).rejects.toThrow(
      "plan mode",
    );
  }
  expect(calls).toBe(0);
});
test("publishing and edit approval require explicit confirmation before obtaining CSRF", async () => {
  let calls = 0;
  const specs = buildVideoAgentSpecs(async () => {
    calls++;
    throw new Error("No network allowed");
  });
  for (const command of ["video-publish", "video-approve"]) {
    const { ctx } = context({ project: "test" });
    await expect(
      specs.find((s) => s.verb === command)!.run(ctx),
    ).rejects.toThrow("--confirm");
  }
  expect(calls).toBe(0);
});
test("export waits for its exact job and returns verified direct MP4/transcript links", async () => {
  const calls: Array<{ url: URL; init?: RequestInit }> = [];
  const specs = buildVideoAgentSpecs(
    async (input, init) => {
      const url = new URL(input);
      calls.push({ url, init });
      let data: unknown;
      if (url.pathname === "/api/csrf")
        return Response.json({ ok: true, token: "fixture-csrf" });
      if (url.pathname.endsWith("/export")) {
        expect(new Headers(init?.headers).get("x-dashboard-csrf")).toBe(
          "fixture-csrf",
        );
        expect(JSON.parse(String(init?.body))).toEqual({
          projectId: "video",
          revisionId: "edit-a",
        });
        data = {
          jobId: "job-a",
          state: "queued",
          kind: "long-edit",
          revisionId: "edit-a",
          artifactId: "edit-a",
          schemaVersion: 1,
          projectId: "video",
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          progress: 0,
        };
      } else if (url.pathname.endsWith("/job")) {
        expect(url.searchParams.get("jobId")).toBe("job-a");
        data = {
          jobId: "job-a",
          state: "succeeded",
          kind: "long-edit",
          revisionId: "edit-a",
          artifactId: "edit-a",
          schemaVersion: 1,
          projectId: "video",
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          progress: 1,
        };
      } else if (url.pathname.endsWith("/links")) {
        expect(url.searchParams.get("artifactId")).toBe("edit-a");
        data = {
          mp4Url:
            "http://100.83.90.33:8150/media/workflow/video/edition/edit-a.mp4",
          transcriptUrl:
            "http://100.83.90.33:8150/api/agent/transcript?projectId=video",
          sha256: "a".repeat(64),
          reviewUrl: "http://100.83.90.33:8150/projects/video?step=edit",
          downloadUrl:
            "http://100.83.90.33:8150/media/workflow/video/edition/edit-a.mp4?download=1",
        };
      } else throw new Error("Unexpected request");
      return Response.json({ ok: true, data });
    },
    async () => {},
  );
  const { ctx, output } = context({ project: "video", revision: "edit-a" });
  await specs.find((s) => s.verb === "video-export")!.run(ctx);
  const result = JSON.parse(output.join(""));
  expect(result.links.mp4Url).toEndWith(".mp4");
  expect(result.links.transcriptUrl).toContain("100.83.90.33");
  expect(calls.filter((c) => c.init?.method === "POST")).toHaveLength(1);
});
test("failed render does not fabricate links, approve, cancel or publish", async () => {
  const paths: string[] = [];
  const specs = buildVideoAgentSpecs(
    async (input) => {
      const path = new URL(input).pathname;
      paths.push(path);
      if (path === "/api/csrf")
        return Response.json({ ok: true, token: "test" });
      return Response.json({
        ok: true,
        data: {
          jobId: "job-a",
          state: "failed",
          kind: "clip",
          revisionId: "edit-a",
          error: "Decode failed",
          schemaVersion: 1,
          projectId: "video",
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          progress: 0,
        },
      });
    },
    async () => {},
  );
  const { ctx, output } = context({
    project: "video",
    edition: "edit-a",
    title: "clip",
    start: 1,
    end: 2,
  });
  await expect(
    specs.find((s) => s.verb === "video-clip")!.run(ctx),
  ).rejects.toThrow("Decode failed");
  expect(output).toHaveLength(0);
  expect(paths.some((p) => /links|publish|approve|cancel/.test(p))).toBe(false);
});

test("invalid export timeout fails before starting a job", async () => {
  let calls = 0;
  const specs = buildVideoAgentSpecs(async () => {
    calls++;
    throw new Error("Unexpected request");
  });
  const { ctx } = context({ project: "video", revision: "edit-a", timeout: 0 });
  await expect(
    specs.find((s) => s.verb === "video-export")!.run(ctx),
  ).rejects.toThrow("No action was taken");
  expect(calls).toBe(0);
});
