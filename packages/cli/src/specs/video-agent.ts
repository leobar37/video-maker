import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import {
  RenderJobSchema,
  ArtifactLinksSchema,
  AgentResponseSchema as Envelope,
  AgentCsrfSchema,
  AgentCopyFileSchema as CopyFile,
  AgentCutsFileSchema as CutsFile,
} from "@videomaker/schemas";
import type {
  CommandArgSpec,
  CommandRunContext,
  CommandSpec,
} from "../spec-types";

type Fetcher = (input: string, init?: RequestInit) => Promise<Response>;
const PROJECT: CommandArgSpec = {
  name: "project",
  kind: "string",
  required: true,
  description: "Exact video project ID from video-status.",
};
const ARTIFACT: CommandArgSpec = {
  name: "artifact",
  kind: "string",
  description: "Exact rendered edition or clip ID.",
};
const KIND: CommandArgSpec = {
  name: "kind",
  kind: "string",
  default: "original",
  description: "original, edition or clip.",
};
const FILE: CommandArgSpec = {
  name: "file",
  kind: "string",
  required: true,
  description: "Conversation-authored JSON input file.",
};
const CONFIRM: CommandArgSpec = {
  name: "confirm",
  kind: "boolean",
  description: "Explicit approval from the conversation, never inferred.",
};
const ASYNC: CommandArgSpec = {
  name: "async",
  kind: "boolean",
  description: "Return queued job without waiting for verified MP4 links.",
};
const TIMEOUT: CommandArgSpec = {
  name: "timeout",
  kind: "number",
  default: 3600,
  description: "Maximum export wait in seconds (1–3600).",
};
const value = (ctx: CommandRunContext, key: string) =>
  typeof ctx.args[key] === "string" ? String(ctx.args[key]) : undefined;
const project = (ctx: CommandRunContext) => ({
  projectId: value(ctx, "project"),
});
const artifact = (ctx: CommandRunContext) => ({
  ...project(ctx),
  kind: value(ctx, "kind") ?? "original",
  ...(value(ctx, "artifact") ? { artifactId: value(ctx, "artifact") } : {}),
});

export function buildVideoAgentSpecs(
  fetcher: Fetcher = fetch,
  delay = (ms: number) => new Promise<void>((r) => setTimeout(r, ms)),
): CommandSpec[] {
  async function api(
    ctx: CommandRunContext,
    command: string,
    data: Record<string, unknown>,
    method: "GET" | "POST" = "GET",
  ) {
    const origin = new URL(
      value(ctx, "server") ??
        process.env.VM_DASHBOARD_URL ??
        "http://127.0.0.1:8150",
    );
    if (
      !["http:", "https:"].includes(origin.protocol) ||
      origin.username ||
      origin.password
    )
      throw new Error("Invalid dashboard service URL.");
    const headers: Record<string, string> = {};
    if (method === "POST") {
      const csrf = await fetcher(new URL("/api/csrf", origin).href, {
        signal: AbortSignal.timeout(15000),
      });
      const token = AgentCsrfSchema.parse(await csrf.json());
      if (!csrf.ok || !token.token)
        throw new Error("Could not obtain dashboard request protection.");
      headers["x-dashboard-csrf"] = token.token;
      headers["content-type"] = "application/json";
    }
    const url = new URL(`/api/agent/${command}`, origin);
    if (method === "GET")
      for (const [key, item] of Object.entries(data))
        if (item !== undefined) url.searchParams.set(key, String(item));
    const response = await fetcher(url.href, {
      method,
      headers,
      ...(method === "POST" ? { body: JSON.stringify(data) } : {}),
      signal: AbortSignal.timeout(
        ["prepare", "publish"].includes(command) ? 1800000 : 30000,
      ),
    });
    const result = Envelope.parse(await response.json());
    if (!response.ok || !result.ok)
      throw new Error(result.ok ? "Dashboard operation failed." : result.error);
    return result.data;
  }
  async function waitForExport(ctx: CommandRunContext, queued: unknown) {
    const first = RenderJobSchema.parse(queued);
    if (ctx.args.async === true) return queued;
    const seconds = Number(ctx.args.timeout ?? 3600);
    if (!Number.isFinite(seconds) || seconds < 1 || seconds > 3600)
      throw new Error("--timeout must be between 1 and3600 seconds.");
    const deadline = Date.now() + seconds * 1000;
    let job = first;
    while (job.state === "queued" || job.state === "running") {
      if (Date.now() >= deadline)
        throw new Error(
          `Export still running. Use video-status --project ${ctx.args.project}; it has not been cancelled.`,
        );
      await delay(1000);
      job = RenderJobSchema.parse(
        await api(ctx, "job", { ...project(ctx), jobId: first.jobId }),
      );
    }
    if (job.state !== "succeeded")
      throw new Error(
        job.error ?? `Export ${job.state}. Source files are intact.`,
      );
    const kind = job.kind === "long-edit" ? "edition" : "clip";
    const artifactId =
      job.artifactId ?? (kind === "edition" ? job.revisionId : undefined);
    if (!artifactId)
      throw new Error(
        "The completed legacy job has no exact output ID. Inspect video-status; no link was guessed.",
      );
    return {
      job,
      links: ArtifactLinksSchema.parse(
        await api(ctx, "links", { ...project(ctx), kind, artifactId }),
      ),
    };
  }
  function spec(
    command: string,
    args: CommandArgSpec[],
    payload: (
      ctx: CommandRunContext,
    ) => Record<string, unknown> | Promise<Record<string, unknown>>,
    options: {
      post?: boolean;
      wait?: boolean;
      confirm?: boolean;
      paid?: boolean;
    } = {},
  ): CommandSpec {
    return {
      verb: `video-${command}`,
      summary: `Agent-first ${command}; shared source-first workflow, no alternate publisher.`,
      args: [
        ...args,
        {
          name: "server",
          kind: "string",
          description:
            "Machine-local dashboard API endpoint; returned links always use verified Tailscale.",
        },
      ],
      supportsPlan: true,
      paid: options.paid,
      writes: options.post ? [`projects/<video>/editing/*`] : [],
      movesGates: command === "publish" ? ["publish"] : [],
      plan() {
        return [
          {
            action: `${options.post ? "Execute" : "Read"} ${command} through the shared video workflow.${options.wait ? " Wait for the exact output and verified Tailscale MP4/transcript links." : ""}${options.confirm ? " Requires explicit conversation approval." : ""} Plan makes no network calls, writes, or credential lookups.`,
          },
        ];
      },
      async run(ctx) {
        if (ctx.mode !== "run")
          return ctx.fail("Refusing side effects in plan mode.", 2);
        if (options.confirm && ctx.args.confirm !== true)
          return ctx.fail(
            "Explicit --confirm is required. No action was taken.",
            2,
          );
        const timeout = Number(ctx.args.timeout ?? 3600);
        if (
          options.wait &&
          (!Number.isFinite(timeout) || timeout < 1 || timeout > 3600)
        )
          return ctx.fail(
            "--timeout must be between 1 and 3600 seconds. No action was taken.",
            2,
          );
        try {
          const data = await api(
            ctx,
            command,
            await payload(ctx),
            options.post ? "POST" : "GET",
          );
          ctx.out(
            JSON.stringify(
              options.wait
                ? await waitForExport(ctx, data)
                : command === "links"
                  ? ArtifactLinksSchema.parse(data)
                  : data,
              null,
              2,
            ),
          );
          return { exitCode: 0 };
        } catch (error) {
          return ctx.fail(
            error instanceof Error ? error.message : "Agent command failed.",
            1,
          );
        }
      },
    };
  }
  async function fromFile(ctx: CommandRunContext): Promise<unknown> {
    return JSON.parse(
      await readFile(resolve(ctx.cwd, value(ctx, "file") ?? ""), "utf8"),
    );
  }
  return [
    spec("status", [{ ...PROJECT, required: false }], project),
    spec("profiles", [], () => ({})),
    spec(
      "open",
      [
        {
          name: "key",
          kind: "string",
          required: true,
          description: "Exact target/root/path import key.",
        },
      ],
      (ctx) => ({ key: value(ctx, "key") }),
      { post: true },
    ),
    spec(
      "profile",
      [
        PROJECT,
        {
          name: "preset",
          kind: "string",
          required: true,
          description: "Explicit configured presets/<client>.json.",
        },
      ],
      (ctx) => ({ ...project(ctx), presetPath: value(ctx, "preset") }),
      { post: true },
    ),
    spec(
      "copy",
      [PROJECT, KIND, ARTIFACT, FILE],
      async (ctx) => ({
        ...CopyFile.parse(await fromFile(ctx)),
        ...artifact(ctx),
      }),
      { post: true },
    ),
    spec(
      "cuts",
      [PROJECT, FILE],
      async (ctx) => {
        const file = CutsFile.parse(await fromFile(ctx));
        return {
          ...project(ctx),
          ranges: Array.isArray(file) ? file : file.ranges,
        };
      },
      { post: true },
    ),
    spec("suggest", [PROJECT], project, { post: true }),
    spec(
      "export",
      [
        PROJECT,
        {
          name: "revision",
          kind: "string",
          required: true,
          description: "Exact reviewed cut revision.",
        },
        ASYNC,
        TIMEOUT,
      ],
      (ctx) => ({ ...project(ctx), revisionId: value(ctx, "revision") }),
      { post: true, wait: true },
    ),
    spec(
      "approve",
      [
        PROJECT,
        {
          name: "edition",
          kind: "string",
          required: true,
          description: "Exact exported full-length edition.",
        },
        CONFIRM,
      ],
      (ctx) => ({
        ...project(ctx),
        editionId: value(ctx, "edition"),
        confirm: ctx.args.confirm === true,
      }),
      { post: true, confirm: true },
    ),
    spec(
      "clip",
      [
        PROJECT,
        {
          name: "edition",
          kind: "string",
          required: true,
          description: "Approved full-length edition.",
        },
        {
          name: "title",
          kind: "string",
          required: true,
          description: "Clip title.",
        },
        {
          name: "start",
          kind: "number",
          required: true,
          description: "In seconds on the edited clock.",
        },
        {
          name: "end",
          kind: "number",
          required: true,
          description: "Out seconds on the edited clock.",
        },
        ASYNC,
        TIMEOUT,
      ],
      (ctx) => ({
        ...project(ctx),
        editionId: value(ctx, "edition"),
        title: value(ctx, "title"),
        startSec: ctx.args.start,
        endSec: ctx.args.end,
      }),
      { post: true, wait: true },
    ),
    spec("transcript", [PROJECT, KIND, ARTIFACT], artifact),
    spec("links", [PROJECT, KIND, ARTIFACT], artifact),
    spec("feedback", [PROJECT], project),
    spec(
      "note",
      [
        PROJECT,
        KIND,
        ARTIFACT,
        {
          name: "text",
          kind: "string",
          required: true,
          description: "Feedback from the review/conversation.",
        },
        {
          name: "time",
          kind: "number",
          description: "Optional playhead seconds.",
        },
      ],
      (ctx) => ({
        ...artifact(ctx),
        text: value(ctx, "text"),
        ...(ctx.args.time !== undefined ? { timeSec: ctx.args.time } : {}),
      }),
      { post: true },
    ),
    spec("prepare", [PROJECT, KIND, ARTIFACT], artifact, { post: true }),
    spec(
      "publish",
      [
        PROJECT,
        {
          name: "publication",
          kind: "string",
          required: true,
          description: "Exact prepared publication ID.",
        },
        {
          name: "digest",
          kind: "string",
          required: true,
          description: "Exact reviewed approval digest.",
        },
        CONFIRM,
      ],
      (ctx) => ({
        ...project(ctx),
        publicationId: value(ctx, "publication"),
        digest: value(ctx, "digest"),
        confirm: ctx.args.confirm === true,
      }),
      { post: true, confirm: true, paid: true },
    ),
    spec(
      "check",
      [
        PROJECT,
        {
          name: "publication",
          kind: "string",
          required: true,
          description:
            "Existing publication attempt; GET reconciliation, never resubmits.",
        },
      ],
      (ctx) => ({ ...project(ctx), publicationId: value(ctx, "publication") }),
      { post: true },
    ),
  ];
}
export const videoAgentSpecs = buildVideoAgentSpecs();
