import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { z } from "zod";
import { assertCsrf, dashboardCsrfToken } from "@/server/app";
import {
  listVideos,
  openVideo,
  getVideo,
  findPauses,
  saveCuts,
  exportClean,
  approveEdit,
  createClip,
  prepareUpload,
  confirmUpload,
  checkUpload,
  listHistory,
  getTranscript,
  getVideoArtifactLinks,
  saveVideoFeedback,
} from "@/server/videos";
import type { UiResult } from "./contracts";
import { CreatorPlatformSchema, SocialCopySchema } from "@videomaker/schemas";

const Project = z.object({
  projectId: z.string().regex(/^[a-z0-9][a-z0-9-]*$/),
});
const Mutation = Project.extend({ csrf: z.string() });
function secure(token: string) {
  const request = getRequest();
  const headers = new Headers(request.headers);
  headers.set("x-dashboard-csrf", token);
  assertCsrf(new Request(request.url, { headers }));
}
async function result<T>(operation: () => Promise<T>): Promise<UiResult<T>> {
  try {
    return { ok: true, data: await operation() };
  } catch (error) {
    return {
      ok: false,
      error:
        error instanceof Error
          ? error.message
          : "The operation failed. No publication was retried.",
    };
  }
}
export const getToken = createServerFn({ method: "GET" }).handler(
  () => dashboardCsrfToken,
);
export const getLibrary = createServerFn({ method: "GET" }).handler(() =>
  result(listVideos),
);
export const openSource = createServerFn({ method: "POST" })
  .validator(z.object({ sourceKey: z.string().min(1), csrf: z.string() }))
  .handler(({ data }) => {
    secure(data.csrf);
    return result(async () => ({ projectId: await openVideo(data.sourceKey) }));
  });
export const getWorkspace = createServerFn({ method: "GET" })
  .validator(Project)
  .handler(({ data }) => result(() => getVideo(data.projectId)));
export const suggestCuts = createServerFn({ method: "POST" })
  .validator(Mutation)
  .handler(({ data }) => {
    secure(data.csrf);
    return result(() => findPauses(data.projectId));
  });
const Removal = z.object({
  id: z.string().min(1),
  startFrame: z.number().int().nonnegative(),
  endFrame: z.number().int().positive(),
  reason: z.enum(["pause", "manual"]),
  approved: z.boolean(),
  confirmedSpeech: z.boolean().optional(),
});
export const saveCutList = createServerFn({ method: "POST" })
  .validator(Mutation.extend({ ranges: z.array(Removal) }))
  .handler(({ data }) => {
    secure(data.csrf);
    return result(() => saveCuts(data.projectId, data.ranges));
  });
export const renderClean = createServerFn({ method: "POST" })
  .validator(Mutation.extend({ revisionId: z.string().min(1) }))
  .handler(({ data }) => {
    secure(data.csrf);
    return result(() => exportClean(data.projectId, data.revisionId));
  });
export const approveEdition = createServerFn({ method: "POST" })
  .validator(Mutation.extend({ editionId: z.string().min(1) }))
  .handler(({ data }) => {
    secure(data.csrf);
    return result(() => approveEdit(data.projectId, data.editionId));
  });
export const cutClip = createServerFn({ method: "POST" })
  .validator(
    Mutation.extend({
      editionId: z.string().min(1),
      title: z.string().trim().min(1).max(150),
      startSec: z.number().nonnegative(),
      endSec: z.number().positive(),
    }),
  )
  .handler(({ data }) => {
    secure(data.csrf);
    return result(() => createClip(data));
  });
const Upload = Mutation.extend({
  kind: z.enum(["edition", "clip"]),
  artifactId: z.string().min(1),
  title: z.string().trim().min(1),
  description: z.string().trim().min(1),
  accountIds: z.array(z.string().min(1)).min(1),
  platformContent: z
    .partialRecord(CreatorPlatformSchema, SocialCopySchema)
    .optional(),
});
export const prepareMedia = createServerFn({ method: "POST" })
  .validator(Upload)
  .handler(({ data }) => {
    secure(data.csrf);
    return result(() => prepareUpload(data));
  });
export const publishMedia = createServerFn({ method: "POST" })
  .validator(
    Mutation.extend({
      publicationId: z.string().min(1),
      digest: z.string().regex(/^[a-f0-9]{64}$/),
    }),
  )
  .handler(({ data }) => {
    secure(data.csrf);
    return result(() => confirmUpload(data));
  });
export const refreshMedia = createServerFn({ method: "POST" })
  .validator(Mutation.extend({ publicationId: z.string().min(1) }))
  .handler(({ data }) => {
    secure(data.csrf);
    return result(() => checkUpload(data));
  });
export const getHistory = createServerFn({ method: "GET" }).handler(() =>
  result(listHistory),
);
export const reviewTranscript = createServerFn({ method: "GET" })
  .validator(Project.extend({ edited: z.boolean().default(false) }))
  .handler(({ data }) =>
    result(() => getTranscript(data.projectId, data.edited)),
  );

const Artifact = Project.extend({
  kind: z.enum(["original", "edition", "clip"]),
  artifactId: z.string().optional(),
});
export const getArtifactLinks = createServerFn({ method: "GET" })
  .validator(Artifact)
  .handler(({ data }) => {
    const request = getRequest();
    const url = new URL(request.url);
    return result(() =>
      getVideoArtifactLinks(
        data,
        Number(url.port || (url.protocol === "https:" ? 443 : 80)),
      ),
    );
  });
export const saveReviewFeedback = createServerFn({ method: "POST" })
  .validator(
    Artifact.extend({
      csrf: z.string(),
      timeSec: z.number().finite().nonnegative().optional(),
      text: z.string().trim().min(1).max(2000),
    }),
  )
  .handler(({ data }) => {
    secure(data.csrf);
    const { projectId, csrf, ...feedback } = data;
    return result(() => saveVideoFeedback(projectId, feedback));
  });
