import { z } from 'zod';
import {
  calendarPackageActionSchema,
  calendarProposalSchema,
  CalendarPackageTemplateSchema,
} from '@videomaker/customer-assets/calendar';
import type {
  CalendarPackageResource,
  CalendarTemplatePackageRequest,
} from '@videomaker/customer-assets';
import { badRequest, notFound } from './access';
import type {
  RouteContext,
  jsonResponse,
  errorToResponse,
  parseJsonBody,
  idempotencyKeyOf,
  runIdempotent,
} from './api';
import {
  applyCalendarActionForClient,
  authorizeCalendar,
  calendarError,
  createCalendarPackageForClient,
  getCalendarPackage,
  getCalendarPackageHistory,
  getCalendarPackageReport,
  listCalendarPackageSummaries,
  sanitizeCalendarResource,
} from './calendar-service';
import {
  listCalendarTemplatesForClient,
  saveCalendarTemplateForClient,
  createCalendarPackageFromTemplateForClient,
} from './calendar-templates';

interface CalendarHttpHelpers {
  jsonResponse: typeof jsonResponse;
  errorToResponse: typeof errorToResponse;
  parseJsonBody: typeof parseJsonBody;
  idempotencyKeyOf: typeof idempotencyKeyOf;
  runIdempotent: typeof runIdempotent;
}

const createSchema = z.object({ proposal: calendarProposalSchema }).strict();
const actionSchema = z
  .object({
    expectedRevision: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    action: calendarPackageActionSchema,
  })
  .strict();

const templateWriteSchema = z
  .object({
    expectedRevision: z
      .number()
      .int()
      .nonnegative()
      .max(Number.MAX_SAFE_INTEGER - 1),
    template: CalendarPackageTemplateSchema,
  })
  .strict();
const templatePackageSchema = z
  .object({
    templateId: CalendarPackageTemplateSchema.shape.id,
    templateRevision: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    // The canonical instantiator validates the resulting complete proposal, including explicit overrides.
    input: z
      .object({
        clientId: z.string(),
        studioClientId: z.string(),
      })
      .passthrough(),
  })
  .strict();

/** Only mounted below the existing authenticated clients dispatcher. */
export async function handleCalendarApi(
  method: string,
  clientId: string,
  segments: string[],
  context: RouteContext,
  helpers: CalendarHttpHelpers,
): Promise<Response> {
  const { request, deps, principal } = context;
  let response: Response;
  try {
    if (segments[0] === 'calendar-templates') {
      if (segments.length !== 1) throw notFound('Unknown API route.');
      // Check live authorization before body parsing and before the HTTP replay ledger.
      await authorizeCalendar(deps, principal, clientId, method === 'GET' ? 'report' : 'create');
      if (method === 'GET') {
        response = helpers.jsonResponse(
          await listCalendarTemplatesForClient(deps, principal, clientId),
          200,
        );
      } else if (method === 'POST') {
        const input = templateWriteSchema.parse(await helpers.parseJsonBody(request));
        const key = helpers.idempotencyKeyOf(request);
        if (!key) throw badRequest('Idempotency-Key is required for calendar mutations.');
        response = await helpers.runIdempotent(
          deps.db,
          {
            principal,
            clientId,
            operation: 'calendar-templates.save',
            payload: input,
            rawKey: key,
          },
          201,
          () => saveCalendarTemplateForClient(deps, principal, clientId, input, key),
        );
      } else {
        throw notFound('Unknown API route.');
      }
      response.headers.set('cache-control', 'private, no-store');
      response.headers.set('vary', 'Cookie, X-Api-Key');
      return response;
    }
    let packageId = segments[1];
    if (packageId !== undefined) {
      try {
        packageId = decodeURIComponent(packageId);
      } catch {
        throw badRequest('Invalid calendar package identifier.');
      }
      if (packageId.length > 200 || !/^[a-zA-Z0-9][a-zA-Z0-9._:-]*$/.test(packageId))
        throw notFound();
    }
    const id = packageId;
    if (segments.length === 1 && method === 'GET') {
      response = helpers.jsonResponse(
        await listCalendarPackageSummaries(deps, principal, clientId),
        200,
      );
    } else if (segments.length === 2 && id === 'from-template' && method === 'POST') {
      await authorizeCalendar(deps, principal, clientId, 'create');
      const parsed = templatePackageSchema.parse(await helpers.parseJsonBody(request));
      const key = helpers.idempotencyKeyOf(request);
      if (!key) throw badRequest('Idempotency-Key is required for calendar mutations.');
      const input = parsed as unknown as CalendarTemplatePackageRequest;
      response = await helpers.runIdempotent(
        deps.db,
        {
          principal,
          clientId,
          operation: 'calendar-packages.from-template',
          payload: parsed,
          rawKey: key,
        },
        201,
        () => createCalendarPackageFromTemplateForClient(deps, principal, clientId, input, key),
      );
    } else if (segments.length === 2 && id && method === 'GET') {
      response = helpers.jsonResponse(await getCalendarPackage(deps, principal, clientId, id), 200);
    } else if (segments.length === 3 && id && segments[2] === 'history' && method === 'GET') {
      response = helpers.jsonResponse(
        await getCalendarPackageHistory(deps, principal, clientId, id),
        200,
      );
    } else if (segments.length === 3 && id && segments[2] === 'report' && method === 'GET') {
      response = helpers.jsonResponse(
        await getCalendarPackageReport(deps, principal, clientId, id),
        200,
      );
    } else if (segments.length === 1 && method === 'POST') {
      const input = createSchema.parse(await helpers.parseJsonBody(request));
      const key = helpers.idempotencyKeyOf(request);
      if (!key) throw badRequest('Idempotency-Key is required for calendar mutations.');
      await authorizeCalendar(deps, principal, clientId, 'create');
      response = await helpers.runIdempotent(
        deps.db,
        {
          principal,
          clientId,
          operation: `calendar-packages.create:${input.proposal.id}`,
          payload: input,
          rawKey: key,
        },
        201,
        () => createCalendarPackageForClient(deps, principal, clientId, input.proposal, key),
      );
    } else if (segments.length === 3 && id && segments[2] === 'actions' && method === 'POST') {
      const input = actionSchema.parse(await helpers.parseJsonBody(request));
      const key = helpers.idempotencyKeyOf(request);
      if (!key) throw badRequest('Idempotency-Key is required for calendar mutations.');
      await authorizeCalendar(deps, principal, clientId, 'action', input.action);
      response = await helpers.runIdempotent(
        deps.db,
        {
          principal,
          clientId,
          operation: `calendar-packages.action:${id}:${input.action.type}`,
          payload: input,
          rawKey: key,
        },
        200,
        () => applyCalendarActionForClient(deps, principal, clientId, id, input, key),
      );
    } else {
      throw notFound('Unknown API route.');
    }
    if (response.headers.get('idempotency-replayed') === 'true') {
      // Replay the original revision, but re-evaluate current access/visibility.
      const replay = (await response.json()) as CalendarPackageResource;
      response = helpers.jsonResponse(
        await sanitizeCalendarResource(deps, principal, clientId, replay),
        response.status,
        { 'idempotency-replayed': 'true' },
      );
    }
  } catch (error) {
    response = helpers.errorToResponse(
      error instanceof z.ZodError
        ? badRequest('Invalid calendar request body.')
        : calendarError(error),
      context.requestId,
    );
  }
  response.headers.set('cache-control', 'private, no-store');
  response.headers.set('vary', 'Cookie, X-Api-Key');
  return response;
}
