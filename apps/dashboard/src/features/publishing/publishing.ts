/**
 * Server functions de publicación: CSRF por cabecera + validator Zod;
 * orquestación delegada a server/app (serializada por clip). Resultados
 * serializables y redactados: nunca stack traces ni secretos.
 */
import { createServerFn } from '@tanstack/react-start';
import { getRequest } from '@tanstack/react-start/server';
import { z } from 'zod';
import {
  assertCsrf, confirmClip, dashboardCsrfToken, prepareClip, refreshClip,
  type PrepareResult,
} from '@/server/app';

const PublishInput = z.object({
  projectId: z.string(),
  clipId: z.string(),
  title: z.string().optional(),
  description: z.string().optional(),
  digest: z.string().optional(),
  targets: z.array(z.object({ platform: z.string(), accountId: z.string() })).optional(),
});

export interface PublishResult {
  ok: boolean;
  state?: string;
  digest?: string;
  blockers?: string[];
  targets?: Array<{ platform: string; accountId: string; username: string }>;
  results?: Array<{ platform: string; accountId: string; state: string; remoteId?: string; url?: string; detail?: string }>;
  updatedAt?: string;
  error?: string;
}

function ok(result: PrepareResult): PublishResult {
  return { ok: true, state: result.state, digest: result.digest, blockers: result.blockers, targets: result.targets };
}

function okReview(review: Awaited<ReturnType<typeof confirmClip>>): PublishResult {
  return {
    ok: true, state: review.state, digest: review.digest ?? undefined, targets: review.targets,
    results: review.results, updatedAt: review.updatedAt,
  };
}

function failed(error: unknown): PublishResult {
  return { ok: false, error: error instanceof Error ? error.message : 'error interno (redactado)' };
}

export const getCsrfToken = createServerFn({ method: 'GET' }).handler(() => dashboardCsrfToken);

export const preparePublication = createServerFn({ method: 'POST' })
  .validator(PublishInput)
  .handler(async ({ data }) => {
    assertCsrf(getRequest());
    try {
      return ok(await prepareClip(data));
    } catch (error) {
      return failed(error);
    }
  });

export const confirmPublication = createServerFn({ method: 'POST' })
  .validator(PublishInput)
  .handler(async ({ data }) => {
    assertCsrf(getRequest());
    try {
      return okReview(await confirmClip(data));
    } catch (error) {
      return failed(error);
    }
  });

export const refreshPublicationStatus = createServerFn({ method: 'POST' })
  .validator(PublishInput)
  .handler(async ({ data }) => {
    assertCsrf(getRequest());
    try {
      return okReview(await refreshClip(data));
    } catch (error) {
      return failed(error);
    }
  });

export { dashboardCsrfToken };
