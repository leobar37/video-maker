import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import {
  AgentCsrfSchema,
  AgentResponseSchema,
  ContentAssetLinksSchema,
  ContentCommandSchemas,
  ContentContextRevisionSchema,
  ContentFeedbackSchema,
  ContentMediaAssetSchema,
  ContentPieceRevisionSchema,
  ContentPublicationSchema,
  CreatorPlatformSchema,
  PublishingProfileSchema,
  StudioIdSchema,
} from "@videomaker/schemas";
import type {
  CommandArgSpec,
  CommandRunContext,
  CommandSpec,
} from "../spec-types";

type Fetcher = (input: string, init?: RequestInit) => Promise<Response>;
type Method = "GET" | "POST";
type InputSchema = { parse: (input: unknown) => Record<string, unknown> };
const PROJECT: CommandArgSpec = {
  name: "project",
  kind: "string",
  required: true,
  description:
    "Exact content project ID; not the separate Studio project commands.",
};
const FILE: CommandArgSpec = {
  name: "file",
  kind: "string",
  required: true,
  description:
    "JSON command descriptor file, NOT an image/video attachment path. For content-image, descriptor.file is the machine-local bitmap path.",
};
const PUBLICATION: CommandArgSpec = {
  name: "publication",
  kind: "string",
  required: true,
  description: "Exact existing prepared publication ID.",
};
const value = (ctx: CommandRunContext, key: string) =>
  typeof ctx.args[key] === "string" ? String(ctx.args[key]) : undefined;
const project = (ctx: CommandRunContext) => ({
  projectId: StudioIdSchema.parse(value(ctx, "project")),
});

/** No provider/secret lookup, process creation, polling or automatic POST retry. */
export function buildContentAgentSpecs(
  fetcher: Fetcher = fetch,
  readDescriptor: (path: string) => Promise<string> = (path) =>
    readFile(path, "utf8"),
  dashboardUrl: () => string | undefined = () => process.env.VM_DASHBOARD_URL,
): CommandSpec[] {
  async function api(
    ctx: CommandRunContext,
    command: string,
    data: Record<string, unknown>,
    method: Method,
  ) {
    const origin = new URL(
      value(ctx, "server") ?? dashboardUrl() ?? "http://127.0.0.1:8150",
    );
    if (
      !["http:", "https:"].includes(origin.protocol) ||
      origin.username ||
      origin.password
    )
      throw new Error("Invalid machine-local dashboard service URL.");
    const headers: Record<string, string> = {};
    if (method === "POST") {
      const response = await fetcher(new URL("/api/csrf", origin).href, {
        signal: AbortSignal.timeout(15000),
      });
      const csrf = AgentCsrfSchema.parse(await response.json());
      if (!response.ok)
        throw new Error("Could not obtain dashboard request protection.");
      headers["x-dashboard-csrf"] = csrf.token;
      headers["content-type"] = "application/json";
    }
    const url = new URL(`/api/agent/${command}`, origin);
    if (method === "GET")
      for (const [key, item] of Object.entries(data))
        if (item !== undefined) url.searchParams.set(key, String(item));
    let response: Response;
    try {
      response = await fetcher(url.href, {
        method,
        headers,
        ...(method === "POST"
          ? { body: JSON.stringify(data) }
          : { signal: AbortSignal.timeout(30000) }),
        // POST intentionally has no abort deadline: render/prepare/publish can
        // exceed 30 minutes. Never cancel or automatically retry a mutation.
      });
    } catch (error) {
      if (method === "POST")
        throw new Error(
          `${error instanceof Error ? error.message : "Connection failed"}. Outcome may be uncertain. Inspect the existing project/publication before any retry; nothing was cancelled or retried.`,
        );
      throw error;
    }
    const result = AgentResponseSchema.parse(await response.json());
    if (!response.ok || !result.ok)
      throw new Error(
        result.ok
          ? "Dashboard operation failed. No action was retried."
          : result.error,
      );
    return result.data;
  }

  async function fromFile(
    ctx: CommandRunContext,
  ): Promise<Record<string, unknown>> {
    const file = value(ctx, "file");
    if (!file)
      throw new Error(
        "--file must name a JSON command descriptor, not an attachment.",
      );
    const raw: unknown = JSON.parse(
      await readDescriptor(resolve(ctx.cwd, file)),
    );
    if (typeof raw !== "object" || raw === null || Array.isArray(raw))
      throw new Error("The JSON command descriptor must be an object.");
    return { ...raw };
  }

  async function projectFile(ctx: CommandRunContext, schema: InputSchema) {
    const raw = await fromFile(ctx);
    const { projectId } = project(ctx);
    if (raw.projectId !== undefined && raw.projectId !== projectId)
      throw new Error("Descriptor projectId must match the exact --project.");
    return schema.parse({ ...raw, projectId });
  }

  function spec(
    verb: string,
    command: string,
    summary: string,
    args: CommandArgSpec[],
    payload: (
      ctx: CommandRunContext,
    ) => Record<string, unknown> | Promise<Record<string, unknown>>,
    options: {
      method?: Method | ((ctx: CommandRunContext) => Method);
      confirm?: boolean;
      paid?: boolean;
      parseResponse?: (data: unknown) => unknown;
    } = {},
  ): CommandSpec {
    return {
      verb,
      summary,
      args: [
        ...args,
        {
          name: "server",
          kind: "string",
          description:
            "Internal dashboard API transport (or VM_DASHBOARD_URL). User-facing media/review links come only from verified Tailscale service URLs.",
        },
      ],
      supportsPlan: true,
      paid: options.paid,
      writes: options.method
        ? [
            "projects/<project>/editorial/*",
            "projects/<project>/project.json",
            "projects/<project>/review/profile*.json",
          ]
        : [],
      movesGates: verb === "content-publish" ? ["publish"] : [],
      plan(ctx) {
        const method =
          typeof options.method === "function"
            ? options.method(ctx)
            : (options.method ?? "GET");
        return [
          {
            action: `${method === "POST" ? "Execute" : "Read"} ${command} through the shared validated content service.${options.confirm ? " Requires explicit --confirm and the exact reviewed digest." : ""} Offline plan: no files, network, secrets or writes.`,
          },
        ];
      },
      async run(ctx) {
        if (ctx.mode !== "run")
          return ctx.fail("Refusing side effects in plan mode.", 2);
        if (options.confirm && ctx.args.confirm !== true)
          return ctx.fail(
            "Explicit --confirm and the exact reviewed --digest are required. No action was taken.",
            2,
          );
        try {
          // Payload/schema validation (including publish digest) precedes CSRF.
          const input = await payload(ctx);
          const method =
            typeof options.method === "function"
              ? options.method(ctx)
              : (options.method ?? "GET");
          const data = await api(ctx, command, input, method);
          ctx.out(
            JSON.stringify(
              options.parseResponse ? options.parseResponse(data) : data,
              null,
              2,
            ),
          );
          return { exitCode: 0 };
        } catch (error) {
          return ctx.fail(
            error instanceof Error
              ? error.message
              : "Content agent command failed. No publication was retried.",
            1,
          );
        }
      },
    };
  }

  const parseMedia = (data: unknown) => {
    if (
      typeof data !== "object" ||
      data === null ||
      !("asset" in data) ||
      !("links" in data)
    )
      throw new Error(
        "Media creation did not return an actual verified asset and Tailscale links.",
      );
    const asset = ContentMediaAssetSchema.parse(data.asset);
    const links = ContentAssetLinksSchema.parse(data.links);
    if (
      links.sha256 !== asset.original.sha256 ||
      links.mediaType !== asset.original.mediaType
    )
      throw new Error(
        "Returned media links do not identify the exact finished original asset.",
      );
    return { asset, links };
  };

  return [
    spec(
      "content-project-list",
      "project-list",
      "List shared content projects and unassigned recordings (not Studio project-list).",
      [],
      () => ({}),
    ),
    spec(
      "content-project-show",
      "project-show",
      "Read a full content workspace: pieces, assets, feedback and publication state.",
      [PROJECT],
      project,
    ),
    spec(
      "content-project-create",
      "project-create",
      "Create an idea-first content project without requiring a recording; separate from Studio project-create.",
      [
        {
          name: "id",
          kind: "string",
          description: "New exact content project ID (or descriptor.id).",
        },
        {
          name: "name",
          kind: "string",
          description: "Content project name (or descriptor.name).",
        },
        { name: "idea", kind: "string", description: "Optional seed idea." },
        { ...FILE, required: false },
      ],
      async (ctx) =>
        ContentCommandSchemas.create.parse(
          value(ctx, "file")
            ? await fromFile(ctx)
            : {
                id: value(ctx, "id"),
                name: value(ctx, "name"),
                ...(value(ctx, "idea") !== undefined
                  ? { idea: value(ctx, "idea") }
                  : {}),
              },
        ),
      { method: "POST" },
    ),
    spec(
      "content-project-open",
      "project-open",
      "Register/open the exact existing content project through the shared service.",
      [PROJECT],
      project,
      { method: "POST" },
    ),
    spec(
      "content-context",
      "project-context",
      "Without --file read the full brief, sources, transcripts, feedback and decisions. With --file apply a JSON context patch.",
      [PROJECT, { ...FILE, required: false }],
      (ctx) =>
        value(ctx, "file")
          ? projectFile(ctx, ContentCommandSchemas.context)
          : project(ctx),
      { method: (ctx) => (value(ctx, "file") ? "POST" : "GET") },
    ),
    spec(
      "content-source",
      "project-source",
      "Attach exactly one existing video --video or exact import --key to content context.",
      [
        PROJECT,
        {
          name: "video",
          kind: "string",
          description:
            "Exact existing video project ID; mutually exclusive with --key.",
        },
        {
          name: "key",
          kind: "string",
          description: "Exact import key; mutually exclusive with --video.",
        },
      ],
      (ctx) =>
        ContentCommandSchemas.source.parse({
          ...project(ctx),
          ...(value(ctx, "video") !== undefined
            ? { videoProjectId: value(ctx, "video") }
            : {}),
          ...(value(ctx, "key") !== undefined
            ? { sourceKey: value(ctx, "key") }
            : {}),
        }),
      {
        method: "POST",
        parseResponse: (data) => ContentContextRevisionSchema.parse(data),
      },
    ),
    spec(
      "content-profile",
      "project-profile",
      "Bind the exact configured publishing profile/preset to this content project.",
      [
        PROJECT,
        {
          name: "preset",
          kind: "string",
          required: true,
          description:
            "Exact configured presets/<client>.json; not a content descriptor or image.",
        },
      ],
      (ctx) =>
        ContentCommandSchemas.profile.parse({
          ...project(ctx),
          presetPath: value(ctx, "preset"),
        }),
      {
        method: "POST",
        parseResponse: (data) => PublishingProfileSchema.parse(data),
      },
    ),
    spec(
      "content-draft",
      "content-draft",
      "Save JSON network-specific copy, ordered X thread entries and ordered image asset IDs; never publishes.",
      [PROJECT, FILE],
      (ctx) => projectFile(ctx, ContentCommandSchemas.draft),
      {
        method: "POST",
        parseResponse: (data) => ContentPieceRevisionSchema.parse(data),
      },
    ),
    spec(
      "content-image",
      "content-image",
      "Create/reframe a reviewable image from a JSON descriptor. descriptor.file is an existing image attachment; --file itself is JSON.",
      [PROJECT, FILE],
      (ctx) => projectFile(ctx, ContentCommandSchemas.image),
      { method: "POST", parseResponse: parseMedia },
    ),
    spec(
      "content-render",
      "content-render",
      "Render a finished edited clip (captions/reframing/audio) from a JSON recipe; return actual MP4 asset and verified Tailscale review/download links.",
      [PROJECT, FILE],
      (ctx) => projectFile(ctx, ContentCommandSchemas.render),
      { method: "POST", parseResponse: parseMedia },
    ),
    spec(
      "content-feedback",
      "project-feedback",
      "Read all project feedback, including unresolved review comments.",
      [PROJECT],
      project,
      { parseResponse: (data) => ContentFeedbackSchema.array().parse(data) },
    ),
    spec(
      "content-note",
      "content-note",
      "Add review feedback from a JSON descriptor; no implicit resolution or publication.",
      [PROJECT, FILE],
      (ctx) => projectFile(ctx, ContentCommandSchemas.feedback),
      {
        method: "POST",
        parseResponse: (data) => ContentFeedbackSchema.parse(data),
      },
    ),
    spec(
      "content-resolve",
      "content-resolve",
      "Resolve/reject exact feedback with an explanation and optional exact revision via JSON descriptor.",
      [PROJECT, FILE],
      (ctx) => projectFile(ctx, ContentCommandSchemas.resolve),
      {
        method: "POST",
        parseResponse: (data) => ContentFeedbackSchema.parse(data),
      },
    ),
    spec(
      "content-prepare",
      "content-prepare",
      "Prepare reviewed network variants for exact account IDs from JSON; return the digest for explicit approval. Does not publish.",
      [PROJECT, FILE],
      (ctx) => projectFile(ctx, ContentCommandSchemas.prepare),
      {
        method: "POST",
        parseResponse: (data) => ContentPublicationSchema.parse(data),
      },
    ),
    spec(
      "content-publish",
      "content-publish",
      "Publish only the exact prepared publication and reviewed digest with explicit conversation confirmation.",
      [
        PROJECT,
        PUBLICATION,
        {
          name: "digest",
          kind: "string",
          required: true,
          description:
            "Exact 64-character lowercase SHA-256 digest reviewed by the user; never inferred.",
        },
        {
          name: "confirm",
          kind: "boolean",
          description:
            "Explicit user/conversation approval of this exact publication and digest.",
        },
      ],
      (ctx) =>
        ContentCommandSchemas.publish.parse({
          ...project(ctx),
          publicationId: value(ctx, "publication"),
          digest: value(ctx, "digest"),
          confirm: ctx.args.confirm === true,
        }),
      {
        method: "POST",
        confirm: true,
        paid: true,
        parseResponse: (data) => ContentPublicationSchema.parse(data),
      },
    ),
    spec(
      "content-check",
      "content-check",
      "Reconcile an existing publication attempt only; never resubmit it.",
      [PROJECT, PUBLICATION],
      (ctx) =>
        ContentCommandSchemas.check.parse({
          ...project(ctx),
          publicationId: value(ctx, "publication"),
        }),
      {
        method: "POST",
        parseResponse: (data) => ContentPublicationSchema.parse(data),
      },
    ),
    spec(
      "content-links",
      "content-links",
      "Return the exact asset's verified Tailscale view/download/review URLs, optionally for one network variant.",
      [
        PROJECT,
        {
          name: "asset",
          kind: "string",
          required: true,
          description: "Exact completed content media asset ID.",
        },
        {
          name: "platform",
          kind: "string",
          description:
            "Optional Creator platform (twitter is X), selecting the actual network media variant.",
        },
      ],
      (ctx) => ({
        ...project(ctx),
        assetId: StudioIdSchema.parse(value(ctx, "asset")),
        ...(value(ctx, "platform") !== undefined
          ? { platform: CreatorPlatformSchema.parse(value(ctx, "platform")) }
          : {}),
      }),
      { parseResponse: (data) => ContentAssetLinksSchema.parse(data) },
    ),
    spec(
      "content-transcript",
      "content-transcript",
      "Read the asset's frozen, SHA-verified caption transcript on its exact clip clock as JSON; never substitutes current source words.",
      [
        PROJECT,
        {
          name: "asset",
          kind: "string",
          required: true,
          description: "Exact finished styled clip asset ID.",
        },
      ],
      (ctx) => ({
        ...project(ctx),
        assetId: StudioIdSchema.parse(value(ctx, "asset")),
        format: "json",
      }),
    ),
  ];
}

export const contentAgentSpecs = buildContentAgentSpecs();
