import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import {
  RemovalRangeSchema,
  CreatorPlatformSchema,
  SocialCopySchema,
} from "@videomaker/schemas";
import { assertCsrf } from "@/server/app";
import {
  handleContentAgentRequest,
  isContentAgentCommand,
} from "@/server/projects/agent";
import {
  listVideos,
  getVideo,
  openVideo,
  saveCuts,
  findPauses,
  exportClean,
  approveEdit,
  createClip,
  getVideoArtifactLinks,
  getArtifactTranscript,
  setVideoProfile,
  setVideoCopy,
  saveVideoFeedback,
  prepareUpload,
  confirmUpload,
  checkUpload,
} from "@/server/videos";
import {
  listPublishingPresets,
  formatTranscriptText,
} from "@/server/agent-review";

const Project = z.object({
  projectId: z.string().regex(/^[a-z0-9][a-z0-9-]*$/),
});
const Artifact = Project.extend({
  kind: z.enum(["original", "edition", "clip"]),
  artifactId: z
    .string()
    .regex(/^[a-z0-9][a-z0-9-]*$/)
    .optional(),
});
const PublishArtifact = Artifact.extend({
  kind: z.enum(["edition", "clip"]),
  artifactId: z.string().regex(/^[a-z0-9][a-z0-9-]*$/),
});
const schemas = {
  open: z.object({ key: z.string().min(1) }),
  cuts: Project.extend({ ranges: z.array(RemovalRangeSchema) }),
  suggest: Project,
  export: Project.extend({ revisionId: z.string().min(1) }),
  approve: Project.extend({
    editionId: z.string().min(1),
    confirm: z.literal(true),
  }),
  clip: Project.extend({
    editionId: z.string().min(1),
    title: z.string().trim().min(1),
    startSec: z.number().finite().nonnegative(),
    endSec: z.number().finite().positive(),
  }),
  profile: Project.extend({ presetPath: z.string().min(1) }),
  copy: PublishArtifact.extend({
    platformContent: z.partialRecord(CreatorPlatformSchema, SocialCopySchema),
    accountIds: z.array(z.string().min(1)).min(1),
  }),
  feedback: Artifact.extend({
    text: z.string().trim().min(1).max(2000),
    timeSec: z.number().finite().nonnegative().optional(),
  }),
  prepare: PublishArtifact,
  publish: Project.extend({
    publicationId: z.string().min(1),
    digest: z.string().regex(/^[a-f0-9]{64}$/),
    confirm: z.literal(true),
  }),
  check: Project.extend({ publicationId: z.string().min(1) }),
};
const json = (data: unknown, status = 200) =>
  Response.json(data, { status, headers: { "cache-control": "no-store" } });
export async function handleAgentRequest(request: Request): Promise<Response> {
  try {
    const url = new URL(request.url);
    const command = url.pathname.replace(/^\/api\/agent\//, "");
    if (isContentAgentCommand(command))
      return handleContentAgentRequest(request);
    if (request.method === "GET") {
      const query = Object.fromEntries(url.searchParams);
      switch (command) {
        case "status":
          return json({
            ok: true,
            data: query.projectId
              ? await getVideo(Project.parse(query).projectId)
              : await listVideos(),
          });
        case "profiles":
          return json({ ok: true, data: await listPublishingPresets() });
        case "feedback":
          return json({
            ok: true,
            data:
              (await getVideo(Project.parse(query).projectId)).feedback ?? [],
          });
        case "links":
          return json({
            ok: true,
            data: await getVideoArtifactLinks(
              Artifact.parse(query),
              Number(url.port || (url.protocol === "https:" ? 443 : 80)),
            ),
          });
        case "job": {
          const data = await getVideo(Project.parse(query).projectId);
          const job = data.jobs.find((j) => j.jobId === query.jobId);
          if (!job) throw new Error("Render job not found.");
          return json({ ok: true, data: job });
        }
        case "transcript": {
          const document = await getArtifactTranscript(Artifact.parse(query));
          if (query.format === "txt")
            return new Response(formatTranscriptText(document), {
              headers: {
                "content-type": "text/plain; charset=utf-8",
                "cache-control": "no-store",
              },
            });
          return json({ ok: true, data: document });
        }
        default:
          return json({ ok: false, error: "Unknown agent command." }, 404);
      }
    }
    if (request.method !== "POST")
      return json({ ok: false, error: "Method not allowed." }, 405);
    assertCsrf(request);
    const raw = await request.json();
    let data: unknown;
    switch (command) {
      case "open":
        data = { projectId: await openVideo(schemas.open.parse(raw).key) };
        break;
      case "cuts": {
        const input = schemas.cuts.parse(raw);
        data = await saveCuts(input.projectId, input.ranges);
        break;
      }
      case "suggest":
        data = await findPauses(schemas.suggest.parse(raw).projectId);
        break;
      case "export": {
        const input = schemas.export.parse(raw);
        data = await exportClean(input.projectId, input.revisionId);
        break;
      }
      case "approve": {
        const input = schemas.approve.parse(raw);
        data = await approveEdit(input.projectId, input.editionId);
        break;
      }
      case "clip":
        data = await createClip(schemas.clip.parse(raw));
        break;
      case "profile": {
        const input = schemas.profile.parse(raw);
        data = await setVideoProfile(input.projectId, input.presetPath);
        break;
      }
      case "copy": {
        const { projectId, ...input } = schemas.copy.parse(raw);
        data = await setVideoCopy(projectId, input);
        break;
      }
      case "feedback": {
        const { projectId, ...input } = schemas.feedback.parse(raw);
        data = await saveVideoFeedback(projectId, input);
        break;
      }
      case "prepare": {
        const input = schemas.prepare.parse(raw);
        const workspace = await getVideo(input.projectId);
        const draft = workspace.socialDrafts?.find(
          (d) => d.kind === input.kind && d.artifactId === input.artifactId,
        );
        if (!draft)
          throw new Error(
            "Ask the agent to prepare separate descriptions for the selected social networks first.",
          );
        for (const account of draft.accountIds) {
          const target = workspace.destinations.find(
            (t) => t.accountId === account,
          );
          if (
            !target ||
            !draft.platformContent[
              target.platform as keyof typeof draft.platformContent
            ]
          )
            throw new Error(
              "Every exact destination needs reviewed network-specific copy.",
            );
        }
        const first = Object.values(draft.platformContent)[0];
        if (!first) throw new Error("No publication copy exists.");
        data = await prepareUpload({
          ...input,
          title: first.title,
          description: first.description,
          accountIds: draft.accountIds,
        });
        break;
      }
      case "publish":
        data = await confirmUpload(schemas.publish.parse(raw));
        break;
      case "check":
        data = await checkUpload(schemas.check.parse(raw));
        break;
      default:
        return json({ ok: false, error: "Unknown agent command." }, 404);
    }
    return json({ ok: true, data });
  } catch (error) {
    return json(
      {
        ok: false,
        error:
          error instanceof Error ? error.message : "Agent operation failed.",
      },
      error instanceof Error && "statusCode" in error
        ? Number(error.statusCode)
        : 400,
    );
  }
}
export const Route = createFileRoute("/api/agent/$")({
  server: {
    handlers: {
      GET: ({ request }) => handleAgentRequest(request),
      POST: ({ request }) => handleAgentRequest(request),
    },
  },
});
