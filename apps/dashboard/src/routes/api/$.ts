/**
 * /api/$ — dispatcher server-only del dashboard. Ningún componente cliente
 * importa módulos de dominio: todo pasa por aquí (patrón api/v1 del repo).
 * Validación Zod en cada ruta; errores redactados; CSRF en mutaciones.
 */
import { createFileRoute } from '@tanstack/react-router';
import { z } from 'zod';
import path from 'node:path';
import {
  assertCsrf, clipsService, confirmPublication, dashboardCsrfToken, editContext, preparePublication, refreshStatus,
} from '@/server/app';
import { createStudioContext, buildStudioCatalog } from '@videomaker/studio';
import { FeedbackInputSchema, PreparePublicationInputSchema, ConfirmPublicationInputSchema, StatusInputSchema } from '@videomaker/schemas';

function json(data: unknown, status = 200): Response {
  return new Response(`${JSON.stringify(data)}\n`, { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
}

function fail(error: unknown): Response {
  const statusCode = typeof (error as { statusCode?: number })?.statusCode === 'number' ? (error as { statusCode: number }).statusCode : 400;
  const message = error instanceof Error ? error.message : 'internal error (redacted)';
  const stack = error instanceof Error ? (error.stack ?? '').split('\n').slice(1, 4).map((line) => line.replace(/\(.*\)/, '').trim()).join(' | ') : undefined;
  return json({ ok: false, error: message, where: stack }, statusCode);
}

async function handle(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const route = url.pathname.replace(/^\/api/, '');
  try {
    if (request.method === 'GET' && route === '/edit') {
      const parsed = z.object({ projectId: z.string(), clipId: z.string() }).parse(Object.fromEntries(url.searchParams));
      return json(await editContext(parsed));
    }
    if (request.method === 'GET' && route === '/vtt') {
      const sourceProject = url.searchParams.get('source');
      const importRef = url.searchParams.get('import');
      const vtt = sourceProject !== null
        ? await clipsService.buildVttForSource(sourceProject)
        : importRef !== null
          ? await clipsService.buildVttForImport(importRef)
          : null;
      if (vtt === null) return json({ ok: false, error: 'no transcript for this track' }, 404);
      return new Response(vtt, { headers: { 'content-type': 'text/vtt; charset=utf-8', 'cache-control': 'no-store' } });
    }
    if (request.method === 'GET' && route === '/publications') {
      return json({ ok: true, publications: await clipsService.listPublications() });
    }
    if (request.method === 'GET' && route === '/csrf') {
      return json({ ok: true, token: dashboardCsrfToken });
    }
    if (request.method === 'GET' && route === '/catalog') {
      try {
        const studio = createStudioContext(path.resolve(process.cwd(), 'workspace'));
        const catalog = await buildStudioCatalog(studio);
        return json({ ok: true, entries: catalog.entries });
      } catch (error) {
        return json({ ok: false, entries: [], error: error instanceof Error ? error.message : 'catálogo no disponible' });
      }
    }
    if (request.method === 'GET' && route === '/state') {
      const [projects, imports] = await Promise.all([clipsService.listProjects(), clipsService.listImports()]);
      return json({ ok: true, projects, imports });
    }
    if (request.method === 'GET' && route === '/clip') {
      const parsed = z.object({ projectId: z.string(), clipId: z.string() }).parse(Object.fromEntries(url.searchParams));
      const lookup = await clipsService.getClip(parsed.projectId, parsed.clipId);
      if (lookup === null) return json({ ok: false, error: 'unknown clip' }, 404);
      const feedback = await clipsService.readFeedback(parsed.projectId);
      return json({ ok: true, project: lookup.project, clip: lookup.clip, feedback: feedback.clips[parsed.clipId] ?? { items: [] } });
    }
    if (request.method === 'POST' && route === '/feedback') {
      assertCsrf(request);
      const input = FeedbackInputSchema.parse(await request.json());
      const doc = await clipsService.saveFeedback(input);
      return json(doc);
    }
    if (request.method === 'POST' && route === '/publish/prepare') {
      assertCsrf(request);
      const input = PreparePublicationInputSchema.parse(await request.json());
      const result = await preparePublication(input);
      return json({ ok: true, ...result });
    }
    if (request.method === 'POST' && route === '/publish/confirm') {
      assertCsrf(request);
      const input = ConfirmPublicationInputSchema.parse(await request.json());
      const review = await confirmPublication(input);
      return json({ ok: true, state: review.state, digest: review.digest, targets: review.targets, results: review.results, updatedAt: review.updatedAt });
    }
    if (request.method === 'POST' && route === '/publish/status') {
      assertCsrf(request);
      const input = StatusInputSchema.parse(await request.json());
      const review = await refreshStatus(input);
      return json({ ok: true, state: review.state, digest: review.digest, targets: review.targets, results: review.results, updatedAt: review.updatedAt });
    }
    return json({ ok: false, error: 'unknown route' }, 404);
  } catch (error) {
    return fail(error);
  }
}

export const Route = createFileRoute('/api/$')({
  server: {
    handlers: {
      GET: ({ request }) => handle(request),
      POST: ({ request }) => handle(request),
    },
  },
});
