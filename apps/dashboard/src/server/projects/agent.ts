import { z } from "zod";
import {
  ContentCommandSchemas,
  CreatorPlatformSchema,
  StudioIdSchema,
} from "@videomaker/schemas";
import { assertCsrf } from "../app";
import { formatTranscriptText } from "../transcript-format";
import { contentService } from "./index";

export type ContentAgentService = Pick<
  typeof contentService,
  | "list"
  | "open"
  | "create"
  | "workspace"
  | "context"
  | "updateContext"
  | "attachSource"
  | "setProfile"
  | "saveDraft"
  | "addImage"
  | "renderClip"
  | "addFeedback"
  | "resolveFeedback"
  | "prepare"
  | "publish"
  | "check"
  | "history"
  | "assetLinks"
  | "assetTranscript"
>;

const Project = z.object({ projectId: StudioIdSchema }).strict();
const Asset = Project.extend({
  assetId: StudioIdSchema,
  platform: CreatorPlatformSchema.optional(),
});
const Transcript = Project.extend({
  assetId: StudioIdSchema,
  format: z.enum(["txt", "json"]).default("json"),
});
const json = (data: unknown, status = 200) =>
  Response.json(data, {
    status,
    headers: { "cache-control": "no-store" },
  });

export function isContentAgentCommand(command: string): boolean {
  return command.startsWith("project-") || command.startsWith("content-");
}

/** HTTP adapter only: validation and projection; all decisions remain in the facade. */
export function createContentAgentHandler(
  service: ContentAgentService = contentService,
  secure: (request: Request) => void = assertCsrf,
) {
  return async function handleContentAgentRequest(
    request: Request,
  ): Promise<Response> {
    try {
      const url = new URL(request.url);
      const command = url.pathname.replace(/^\/api\/agent\//, "");
      const port = Number(url.port || (url.protocol === "https:" ? 443 : 80));
      if (request.method === "GET") {
        const query = Object.fromEntries(url.searchParams);
        let data: unknown;
        switch (command) {
          case "project-list":
            data = await service.list();
            break;
          case "project-show":
            data = await service.workspace(Project.parse(query).projectId);
            break;
          case "project-context":
            data = await service.context(Project.parse(query).projectId);
            break;
          case "project-feedback":
          case "content-feedback":
            data = (await service.workspace(Project.parse(query).projectId))
              .feedback;
            break;
          case "content-links":
            data = await service.assetLinks(Asset.parse(query), port);
            break;
          case "content-transcript": {
            const { projectId, assetId, format } = Transcript.parse(query);
            const document = await service.assetTranscript({
              projectId,
              assetId,
            });
            if (format === "txt")
              return new Response(formatTranscriptText(document), {
                headers: {
                  "content-type": "text/plain; charset=utf-8",
                  "cache-control": "no-store",
                },
              });
            data = document;
            break;
          }
          case "content-history":
            data = await service.history();
            break;
          default:
            return json(
              { ok: false, error: "Unknown content agent command." },
              404,
            );
        }
        return json({ ok: true, data });
      }
      if (request.method !== "POST")
        return json({ ok: false, error: "Method not allowed." }, 405);
      secure(request);
      const raw: unknown = await request.json();
      let data: unknown;
      switch (command) {
        case "project-create":
          data = await service.create(ContentCommandSchemas.create.parse(raw));
          break;
        case "project-open":
          data = await service.open(Project.parse(raw).projectId);
          break;
        case "project-context":
          data = await service.updateContext(
            ContentCommandSchemas.context.parse(raw),
          );
          break;
        case "project-source":
          data = await service.attachSource(
            ContentCommandSchemas.source.parse(raw),
          );
          break;
        case "project-profile": {
          const input = ContentCommandSchemas.profile.parse(raw);
          data = await service.setProfile(input.projectId, input.presetPath);
          break;
        }
        case "content-draft":
          data = await service.saveDraft(
            ContentCommandSchemas.draft.parse(raw),
          );
          break;
        case "content-image": {
          const input = ContentCommandSchemas.image.parse(raw);
          const asset = await service.addImage(input);
          data = {
            asset,
            links: await service.assetLinks(
              { projectId: input.projectId, assetId: asset.assetId },
              port,
            ),
          };
          break;
        }
        case "content-render": {
          const input = ContentCommandSchemas.render.parse(raw);
          const asset = await service.renderClip(input);
          data = {
            asset,
            links: await service.assetLinks(
              { projectId: input.projectId, assetId: asset.assetId },
              port,
            ),
          };
          break;
        }
        case "content-note":
          data = await service.addFeedback(
            ContentCommandSchemas.feedback.parse(raw),
          );
          break;
        case "content-resolve":
          data = await service.resolveFeedback(
            ContentCommandSchemas.resolve.parse(raw),
          );
          break;
        case "content-prepare":
          data = await service.prepare(
            ContentCommandSchemas.prepare.parse(raw),
          );
          break;
        case "content-publish":
          data = await service.publish(
            ContentCommandSchemas.publish.parse(raw),
          );
          break;
        case "content-check":
          data = await service.check(ContentCommandSchemas.check.parse(raw));
          break;
        default:
          return json(
            { ok: false, error: "Unknown content agent command." },
            404,
          );
      }
      return json({ ok: true, data });
    } catch (error) {
      return json(
        {
          ok: false,
          error:
            error instanceof Error
              ? error.message
              : "Content agent operation failed. No publication was retried.",
        },
        error instanceof Error && "statusCode" in error
          ? Number(error.statusCode)
          : 400,
      );
    }
  };
}

export const handleContentAgentRequest = createContentAgentHandler();
