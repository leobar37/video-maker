import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { z } from "zod";
import {
  ContentCommandSchemas,
  CreatorPlatformSchema,
  StudioIdSchema,
} from "@videomaker/schemas";
import { assertCsrf } from "@/server/app";
import { contentService } from "@/server/projects";
import type { UiResult } from "./contracts";

const Project = z.object({ projectId: StudioIdSchema }).strict();
const Csrf = { csrf: z.string() };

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

export const getProjects = createServerFn({ method: "GET" }).handler(() =>
  result(() => contentService.list()),
);

export const openProject = createServerFn({ method: "POST" })
  .validator(Project.extend(Csrf))
  .handler(({ data }) => {
    secure(data.csrf);
    return result(() => contentService.open(data.projectId));
  });

export const createIdea = createServerFn({ method: "POST" })
  .validator(ContentCommandSchemas.create.safeExtend(Csrf))
  .handler(({ data }) => {
    secure(data.csrf);
    const { csrf, ...input } = data;
    return result(() =>
      contentService.create(ContentCommandSchemas.create.parse(input)),
    );
  });

export const getProject = createServerFn({ method: "GET" })
  .validator(Project)
  .handler(({ data }) =>
    result(() => contentService.workspace(data.projectId)),
  );

export const addContentFeedback = createServerFn({ method: "POST" })
  .validator(ContentCommandSchemas.feedback.safeExtend(Csrf))
  .handler(({ data }) => {
    secure(data.csrf);
    const { csrf, ...input } = data;
    return result(() =>
      contentService.addFeedback(ContentCommandSchemas.feedback.parse(input)),
    );
  });

export const prepareContent = createServerFn({ method: "POST" })
  .validator(ContentCommandSchemas.prepare.safeExtend(Csrf))
  .handler(({ data }) => {
    secure(data.csrf);
    const { csrf, ...input } = data;
    return result(() =>
      contentService.prepare(ContentCommandSchemas.prepare.parse(input)),
    );
  });

export const publishContent = createServerFn({ method: "POST" })
  .validator(ContentCommandSchemas.publish.safeExtend(Csrf))
  .handler(({ data }) => {
    secure(data.csrf);
    const { csrf, ...input } = data;
    return result(() =>
      contentService.publish(ContentCommandSchemas.publish.parse(input)),
    );
  });

export const checkContent = createServerFn({ method: "POST" })
  .validator(ContentCommandSchemas.check.safeExtend(Csrf))
  .handler(({ data }) => {
    secure(data.csrf);
    const { csrf, ...input } = data;
    return result(() =>
      contentService.check(ContentCommandSchemas.check.parse(input)),
    );
  });

export const getContentAssetLinks = createServerFn({ method: "GET" })
  .validator(
    Project.extend({
      assetId: StudioIdSchema,
      platform: CreatorPlatformSchema.optional(),
    }),
  )
  .handler(({ data }) => {
    const url = new URL(getRequest().url);
    return result(() =>
      contentService.assetLinks(
        data,
        Number(url.port || (url.protocol === "https:" ? 443 : 80)),
      ),
    );
  });

export const getContentHistory = createServerFn({ method: "GET" }).handler(() =>
  result(() => contentService.history()),
);
