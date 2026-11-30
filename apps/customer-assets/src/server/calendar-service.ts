import { and, eq } from 'drizzle-orm';
import {
  CalendarDomainError,
  applyCalendarPackageAction,
  calendarPackageCustomerView,
  calendarDigest,
  calendarPackageReport,
  calendarPackageScopeAccepted,
  calendarPackageStateSchema,
  createCalendarPackage,
  type ApplyCalendarPackageActionRequest,
  type CalendarActionContext,
  type CalendarPackageAction,
  type CalendarPackageCustomerView,
  type CalendarPackageHistoryView,
  type CalendarPackageState,
  type CalendarProductionBinding,
  type CalendarProposal,
  type CalendarProposalPost,
  type CalendarReview,
} from '@videomaker/customer-assets/calendar';
import type {
  CalendarPackageMedia,
  CalendarPackageResource,
  CalendarPackageSummary,
  Page,
} from '@videomaker/customer-assets';
import {
  PortalError,
  authorizeClient,
  badRequest,
  conflict,
  forbidden,
  fingerprintOf,
  notFound,
  principalId,
  type Principal,
  type RequestDeps,
} from './access';
import {
  CalendarStoreError,
  appendCalendarPackageRevision,
  createCalendarPackageRecord,
  listCalendarPackageHistory,
  listCalendarPackages,
  readCalendarPackage,
  type CalendarPackageRecord,
} from './calendar-store';
import { clientAsset, deliveryOutput, deliveryRevision } from './db/schema';
import { storageKeys } from './storage';
import { ingestStream, sha256Hex } from './uploads';

const customerActions: Partial<Record<CalendarPackageAction['type'], true>> = {
  accept: true,
  'portfolio-consent': true,
  comment: true,
  'request-changes': true,
  approve: true,
  'authorize-publication': true,
  'revoke-publication': true,
  'proposal-feedback': true,
};
const accountingActions: Partial<Record<CalendarPackageAction['type'], true>> = {
  'record-invoice': true,
  'record-payment': true,
};

/** Never include schema issue values, source identifiers or persistence diagnostics in errors. */
export function calendarError(error: unknown): unknown {
  if (error instanceof CalendarStoreError) {
    return error.status === 404
      ? notFound()
      : conflict('Calendar package revision conflicts with the current state.');
  }
  if (error instanceof CalendarDomainError) {
    return error.code === 'forbidden'
      ? forbidden('This calendar action is not permitted for this actor.')
      : conflict('Calendar action conflicts with the current state, digest or revision allowance.');
  }
  return error;
}

export function canReadCalendarOperatorState(principal: Principal): boolean {
  return (
    principal.kind === 'admin' ||
    (principal.kind === 'agent' && principal.grant?.scopes.includes('calendars:write') === true)
  );
}

/** Called before entering the replay ledger as well as by each service operation. */
export async function authorizeCalendar(
  deps: RequestDeps,
  principal: Principal,
  clientId: string,
  operation: 'read' | 'create' | 'action' | 'report',
  action?: CalendarPackageAction,
) {
  const authorized = await authorizeClient(
    deps.db,
    principal,
    clientId,
    operation === 'read' ? 'calendars:read' : 'calendars:write',
  );
  if (operation === 'create' || operation === 'report') {
    if (!canReadCalendarOperatorState(principal))
      throw forbidden('This calendar operation requires an operator.');
  }
  if (operation === 'action' && action) {
    if (principal.kind === 'member' && !customerActions[action.type])
      throw forbidden('Members may only make customer decisions and comments.');
    if (
      principal.kind !== 'member' &&
      customerActions[action.type] &&
      action.type !== 'comment' &&
      !(
        action.type === 'proposal-feedback' &&
        action.decision === 'comment' &&
        principal.kind === 'admin'
      )
    )
      throw forbidden('Only client members may make customer decisions.');
    if (accountingActions[action.type] && principal.kind !== 'admin')
      throw forbidden('External accounting attestations require an admin session.');
    if (
      principal.kind === 'agent' &&
      (action.type === 'start' || action.type === 'retry') &&
      action.producerId !== principalId(principal)
    )
      throw forbidden('Agent production must be assigned to the authenticated agent.');
  }
  return authorized.client;
}

function decodeRecord(record: CalendarPackageRecord): CalendarPackageState {
  try {
    const state = calendarPackageStateSchema.parse(JSON.parse(record.snapshotJson));
    if (
      state.id !== record.id ||
      state.clientId !== record.clientId ||
      state.revision !== record.revision
    )
      throw new Error('Invalid stored association');
    return state;
  } catch {
    throw new PortalError(500, 'internal', 'Calendar package could not be read.');
  }
}

async function loadState(
  deps: RequestDeps,
  clientId: string,
  id: string,
): Promise<CalendarPackageState> {
  const record = await readCalendarPackage(deps.env.DB, clientId, id);
  if (!record) throw notFound();
  return decodeRecord(record);
}

function assertProposalClient(
  proposal: CalendarProposal,
  client: { id: string; studioClientId: string },
) {
  if (proposal.clientId !== client.id || proposal.studioClientId !== client.studioClientId)
    throw badRequest('Proposal ownership must match the authorized client.');
}

function contextFor(
  principal: Principal,
  clientId: string,
  eventId: string,
): CalendarActionContext {
  return {
    eventId,
    at: new Date().toISOString(),
    actor: {
      id: principalId(principal),
      clientId,
      role:
        principal.kind === 'admin'
          ? 'operator'
          : principal.kind === 'member'
            ? 'customer'
            : 'agent',
    },
  };
}

interface CalendarMutationIdentity {
  idempotencyKey: string;
  eventId: string;
}

function mutationIdentity(
  principal: Principal,
  clientId: string,
  id: string,
  operation: string,
  key: string,
  payload: unknown,
) {
  const idempotencyKey = fingerprintOf({
    actor: principalId(principal),
    clientId,
    id,
    operation,
    key,
  });
  return { idempotencyKey, eventId: `calendar:${fingerprintOf({ idempotencyKey, payload })}` };
}

/** Recovers the exact committed snapshot if writing the HTTP replay ledger failed after the D1 commit. */
async function committedReplay(
  deps: RequestDeps,
  clientId: string,
  id: string,
  identity: CalendarMutationIdentity,
): Promise<CalendarPackageState | null> {
  const history = await listCalendarPackageHistory(deps.env.DB, clientId, id);
  const row = history?.find((entry) => entry.idempotencyKey === identity.idempotencyKey);
  if (!row) return null;
  if (row.eventId !== identity.eventId)
    throw conflict('Idempotency-Key has already been used with a different payload.');
  return decodeRecord({
    id,
    clientId,
    workspaceId: '',
    revision: row.revision,
    snapshotJson: row.snapshotJson,
    createdMs: row.createdMs,
    updatedMs: row.createdMs,
  });
}

async function verifyObject(deps: RequestDeps, output: typeof deliveryOutput.$inferSelect) {
  if (
    !output.objectKey ||
    output.finalizedMs === null ||
    output.objectKey !== storageKeys.deliveryOutputFinal(output.deliveryId, output.sha256)
  )
    throw notFound();
  const object = await deps.env.ASSETS.get(output.objectKey);
  if (
    !object ||
    object.size !== output.bytes ||
    object.httpMetadata?.contentType !== output.mediaType
  )
    throw notFound();
  // The final key and ready flag alone are not proof: re-hash streamed R2 bytes.
  const proof = await ingestStream(object.body, {
    declaredBytes: output.bytes,
    maxBytes: output.bytes,
  });
  if (
    !proof.ok ||
    proof.stats.bytes !== output.bytes ||
    proof.stats.sha256Hex !== output.sha256 ||
    proof.stats.mediaType !== output.mediaType
  )
    throw notFound();
}

async function findProductionDelivery(
  deps: RequestDeps,
  clientId: string,
  workspaceId: string,
  binding: Pick<Exclude<CalendarProductionBinding, { kind: 'text' }>, 'studio' | 'content'>,
  deliveryId?: string,
  visible = false,
) {
  const studio = binding.studio;
  const [row] = await deps.db
    .select({ delivery: deliveryRevision, asset: clientAsset })
    .from(deliveryRevision)
    .innerJoin(clientAsset, eq(clientAsset.deliveryId, deliveryRevision.id))
    .where(
      and(
        eq(deliveryRevision.clientId, clientId),
        eq(clientAsset.clientId, clientId),
        eq(deliveryRevision.workspaceId, workspaceId),
        eq(deliveryRevision.projectId, studio.projectId),
        eq(deliveryRevision.assetId, studio.assetId),
        eq(deliveryRevision.revisionId, studio.revisionId),
        eq(deliveryRevision.rootHash, studio.rootHash),
        eq(deliveryRevision.status, 'ready'),
        ...(deliveryId ? [eq(deliveryRevision.id, deliveryId)] : []),
        ...(visible ? [eq(clientAsset.visibility, 'client_visible')] : []),
      ),
    )
    .limit(1);
  if (!row) throw notFound();
  if (binding.content) {
    // Delivered provenance is the existing operator-attested record, never caller verification flags.
    let provenance: unknown;
    try {
      provenance = JSON.parse(row.delivery.provenanceJson ?? 'null');
    } catch {
      throw notFound();
    }
    if (
      !provenance ||
      typeof provenance !== 'object' ||
      !('content' in provenance) ||
      fingerprintOf(provenance.content) !== fingerprintOf(binding.content)
    )
      throw notFound();
  }
  return row.delivery;
}

function verifyTextBinding(
  view: Pick<CalendarPackageCustomerView, 'proposalRevisions' | 'acceptances'>,
  postId: string,
  binding: CalendarProductionBinding | undefined,
  definition: CalendarProposalPost | undefined,
) {
  if (
    !binding ||
    binding.kind !== 'text' ||
    !definition ||
    definition.id !== postId ||
    definition.format !== 'text'
  )
    throw notFound();
  const accepted = view.proposalRevisions.filter((revision) =>
    view.acceptances.some((acceptance) => acceptance.proposalDigest === revision.digest),
  );
  const matches = accepted.some(({ proposal }) => {
    const post = proposal.posts.find((item) => item.id === postId);
    const weekly = proposal.weeklyPlans.find((item) => item.id === binding.weeklyPlanId);
    return (
      post &&
      fingerprintOf(post) === fingerprintOf(definition) &&
      post.weeklyPlanId === binding.weeklyPlanId &&
      post.calendarItemId === binding.calendarItemId &&
      weekly !== undefined &&
      weekly.revision === binding.calendarRevision &&
      weekly.digest === binding.calendarDigest &&
      weekly.items.some((item) => item.id === binding.calendarItemId)
    );
  });
  if (!matches) throw notFound();
}

async function verifyReview(
  deps: RequestDeps,
  clientId: string,
  workspaceId: string,
  review: CalendarReview,
  definition: CalendarProposalPost | undefined,
  view: Pick<CalendarPackageCustomerView, 'proposalRevisions' | 'acceptances'>,
  binding?: CalendarProductionBinding,
): Promise<CalendarPackageMedia[]> {
  if (review.captionDigest !== sha256Hex(new TextEncoder().encode(review.caption)))
    throw notFound();
  if (review.kind === 'text') {
    verifyTextBinding(view, definition?.id ?? '', binding, definition);
    return [];
  }
  if (!definition || definition.format === 'text') throw notFound();
  const pins = [review.delivery, ...(review.additionalMedia ?? [])];
  if (definition.format === 'carousel') {
    if (pins.length < 2 || new Set(pins.map((pin) => pin.outputId)).size !== pins.length)
      throw notFound();
  } else if (pins.length !== 1) throw notFound();
  const expectedDigest =
    pins.length === 1 ? pins[0]!.sha256 : await calendarDigest(pins.map((pin) => pin.sha256));
  if (review.mediaDigest !== expectedDigest) throw notFound();
  const delivery = await findProductionDelivery(
    deps,
    clientId,
    workspaceId,
    review,
    review.delivery.deliveryId,
    true,
  );
  const media: CalendarPackageMedia[] = [];
  for (const pin of pins) {
    if (pin.deliveryId !== delivery.id) throw notFound();
    const [output] = await deps.db
      .select()
      .from(deliveryOutput)
      .where(and(eq(deliveryOutput.deliveryId, delivery.id), eq(deliveryOutput.id, pin.outputId)))
      .limit(1);
    if (
      !output ||
      output.sha256 !== pin.sha256 ||
      !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(output.name)
    )
      throw notFound();
    if (
      (definition.format === 'image' || definition.format === 'carousel') &&
      !['image/jpeg', 'image/png', 'image/webp'].includes(output.mediaType)
    )
      throw notFound();
    if (definition.format === 'video' && output.mediaType !== 'video/mp4') throw notFound();
    await verifyObject(deps, output);
    media.push({
      deliveryId: delivery.id,
      outputId: output.id,
      outputName: output.name,
      mediaType: output.mediaType,
      sha256: output.sha256,
      contentUrl: `/api/v1/deliveries/${encodeURIComponent(delivery.id)}/outputs/${encodeURIComponent(output.name)}`,
    });
  }
  return media;
}

/** Re-applied to HTTP replay results: a historical response must not resurrect revoked media. */
export async function sanitizeCalendarResource(
  deps: RequestDeps,
  principal: Principal,
  clientId: string,
  resource: CalendarPackageResource,
): Promise<CalendarPackageResource> {
  const { client } = await authorizeClient(
    deps.db,
    principal,
    clientId,
    canReadCalendarOperatorState(principal) ? 'calendars:write' : 'calendars:read',
  );
  const view: CalendarPackageCustomerView = structuredClone(resource.package);
  if (view.clientId !== clientId || view.studioClientId !== client.studioClientId) throw notFound();
  const media = new Map<string, CalendarPackageMedia>();
  for (const post of view.posts) {
    const visibleReviews: typeof post.reviews = [];
    for (const entry of post.reviews) {
      try {
        const definition =
          entry.calendarPost ??
          [...view.proposalRevisions]
            .reverse()
            .flatMap((revision) => revision.proposal.posts)
            .find((definition) => definition.id === post.id);
        const proofs = await verifyReview(
          deps,
          clientId,
          client.workspaceId,
          entry.review,
          definition,
          view,
          entry.binding,
        );
        for (const proof of proofs) media.set(`${proof.deliveryId}:${proof.outputId}`, proof);
        visibleReviews.push(entry);
      } catch (error) {
        if (!(error instanceof PortalError && error.status === 404)) throw error;
      }
    }
    post.reviews = visibleReviews;
    const visibleDigests = new Set(visibleReviews.map((entry) => entry.digest));
    post.decisions = post.decisions.filter((entry) => visibleDigests.has(entry.digest));
    if (post.activeReviewDigest && !visibleDigests.has(post.activeReviewDigest))
      delete post.activeReviewDigest;
    if (post.approval && !visibleDigests.has(post.approval.digest)) delete post.approval;
    if (post.delivery && !visibleDigests.has(post.delivery.digest)) delete post.delivery;
    if (
      post.publication.authorization &&
      !visibleDigests.has(post.publication.authorization.reviewDigest)
    )
      delete post.publication.authorization;
    post.publication.authorizations = post.publication.authorizations.filter(
      (entry) => !entry.reviewDigest || visibleDigests.has(entry.reviewDigest),
    );
    post.publication.attempts = post.publication.attempts.filter((entry) =>
      visibleDigests.has(entry.reviewDigest),
    );
    if (!post.activeReviewDigest) {
      delete post.publication.configuration;
      delete post.publication.digest;
    }
  }
  return {
    package: view,
    media: [...media.values()],
    ...(canReadCalendarOperatorState(principal) && resource.operatorState
      ? { operatorState: resource.operatorState }
      : {}),
  };
}

async function resourceFor(deps: RequestDeps, principal: Principal, state: CalendarPackageState) {
  return sanitizeCalendarResource(deps, principal, state.clientId, {
    package: calendarPackageCustomerView(state),
    media: [],
    ...(canReadCalendarOperatorState(principal) ? { operatorState: state } : {}),
  });
}

export async function getCalendarPackage(
  deps: RequestDeps,
  principal: Principal,
  clientId: string,
  id: string,
) {
  await authorizeCalendar(deps, principal, clientId, 'read');
  return resourceFor(deps, principal, await loadState(deps, clientId, id));
}

export async function listCalendarPackageSummaries(
  deps: RequestDeps,
  principal: Principal,
  clientId: string,
): Promise<Page<CalendarPackageSummary>> {
  await authorizeCalendar(deps, principal, clientId, 'read');
  const records = await listCalendarPackages(deps.env.DB, clientId);
  return {
    items: records.map((record) => {
      const state = decodeRecord(record);
      const proposal = state.proposalRevisions[state.proposalRevisions.length - 1]!.proposal;
      return {
        id: state.id,
        title: proposal.title,
        revision: state.revision,
        period: proposal.period,
        scopeAccepted: calendarPackageScopeAccepted(state),
        posts: {
          total: proposal.posts.length,
          approved: state.posts.filter(
            (post) => post.stage === 'approved' || post.stage === 'delivered',
          ).length,
          delivered: state.posts.filter((post) => post.stage === 'delivered').length,
        },
      };
    }),
    nextCursor: null,
  };
}

export async function createCalendarPackageForClient(
  deps: RequestDeps,
  principal: Principal,
  clientId: string,
  proposal: CalendarProposal,
  key: string,
) {
  const client = await authorizeCalendar(deps, principal, clientId, 'create');
  assertProposalClient(proposal, client);
  const identity = mutationIdentity(principal, clientId, proposal.id, 'create', key, { proposal });
  const replay = await committedReplay(deps, clientId, proposal.id, identity);
  if (replay) return resourceFor(deps, principal, replay);
  const context = contextFor(principal, clientId, identity.eventId);
  const state = await createCalendarPackage(proposal, context);
  const stored = await createCalendarPackageRecord(deps.env.DB, {
    id: state.id,
    clientId,
    workspaceId: client.workspaceId,
    idempotencyKey: identity.idempotencyKey,
    snapshotJson: JSON.stringify(state),
    eventId: context.eventId,
    eventJson: JSON.stringify(state.events[state.events.length - 1]),
    atMs: Date.parse(context.at),
  });
  return resourceFor(deps, principal, decodeRecord(stored.record));
}

export async function applyCalendarActionForClient(
  deps: RequestDeps,
  principal: Principal,
  clientId: string,
  id: string,
  input: ApplyCalendarPackageActionRequest,
  key: string,
) {
  const action = input.action;
  const client = await authorizeCalendar(deps, principal, clientId, 'action', action);
  const identity = mutationIdentity(principal, clientId, id, `action:${action.type}`, key, input);
  const replay = await committedReplay(deps, clientId, id, identity);
  if (replay) return resourceFor(deps, principal, replay);
  const state = await loadState(deps, clientId, id);
  if (state.revision !== input.expectedRevision)
    throw conflict('Calendar package revision is stale.');
  if (action.type === 'propose' || action.type === 'amend')
    assertProposalClient(action.proposal, client);
  const post =
    'postId' in action ? state.posts.find((entry) => entry.id === action.postId) : undefined;
  if (
    principal.kind === 'agent' &&
    post &&
    ['block', 'internal-correction', 'bind-review', 'retry', 'deliver'].includes(action.type)
  ) {
    const attempt = post.attempts[post.attempts.length - 1];
    if (attempt && attempt.producerId !== principalId(principal))
      throw forbidden('This production attempt belongs to another producer.');
  }
  const definition = state.proposalRevisions[
    state.proposalRevisions.length - 1
  ]!.proposal.posts.find((entry) => entry.id === post?.id);
  if (action.type === 'bind-production') {
    if (action.binding.kind === 'text') {
      verifyTextBinding(state, action.postId, action.binding, definition);
    } else {
      if (definition?.format === 'text') throw notFound();
      const delivery = await findProductionDelivery(
        deps,
        clientId,
        client.workspaceId,
        action.binding,
      );
      const outputs = await deps.db
        .select()
        .from(deliveryOutput)
        .where(eq(deliveryOutput.deliveryId, delivery.id));
      if (!outputs.length) throw notFound();
      for (const output of outputs) await verifyObject(deps, output);
    }
  }
  if (action.type === 'bind-review')
    await verifyReview(
      deps,
      clientId,
      client.workspaceId,
      action.review,
      definition,
      state,
      post?.binding,
    );
  if ('reviewDigest' in action) {
    const review = post?.reviews.find((entry) => entry.digest === action.reviewDigest);
    if (!review) throw conflict('Review digest is unknown or stale.');
    await verifyReview(
      deps,
      clientId,
      client.workspaceId,
      review.review,
      review.calendarPost ?? definition,
      state,
      review.binding ?? post?.binding,
    );
  }
  if (
    action.type === 'record-publication' &&
    (action.status === 'scheduled' || action.status === 'submitted')
  ) {
    const review = post?.reviews.find((entry) => entry.digest === post.activeReviewDigest);
    if (!review) throw conflict('A current verified review is required.');
    await verifyReview(
      deps,
      clientId,
      client.workspaceId,
      review.review,
      review.calendarPost ?? definition,
      state,
      review.binding ?? post?.binding,
    );
  }
  const context = contextFor(principal, clientId, identity.eventId);
  const next = await applyCalendarPackageAction(state, action, context);
  const stored = await appendCalendarPackageRevision(deps.env.DB, {
    id,
    clientId,
    workspaceId: client.workspaceId,
    expectedRevision: input.expectedRevision,
    idempotencyKey: identity.idempotencyKey,
    snapshotJson: JSON.stringify(next),
    eventId: context.eventId,
    eventJson: JSON.stringify(next.events[next.events.length - 1]),
    atMs: Date.parse(context.at),
  });
  return resourceFor(deps, principal, decodeRecord(stored.record));
}

export async function getCalendarPackageHistory(
  deps: RequestDeps,
  principal: Principal,
  clientId: string,
  id: string,
): Promise<CalendarPackageHistoryView> {
  await authorizeCalendar(deps, principal, clientId, 'read');
  const rows = await listCalendarPackageHistory(deps.env.DB, clientId, id);
  if (!rows) throw notFound();
  return {
    events: rows.map((row) => {
      const state = decodeRecord({
        id,
        clientId,
        workspaceId: '',
        revision: row.revision,
        snapshotJson: row.snapshotJson,
        createdMs: row.createdMs,
        updatedMs: row.createdMs,
      });
      const event = state.events[state.events.length - 1]!;
      return {
        eventId: event.eventId,
        at: event.at,
        type: event.type,
        ...(event.postId ? { postId: event.postId } : {}),
      };
    }),
  };
}

export async function getCalendarPackageReport(
  deps: RequestDeps,
  principal: Principal,
  clientId: string,
  id: string,
) {
  await authorizeCalendar(deps, principal, clientId, 'report');
  return calendarPackageReport(await loadState(deps, clientId, id), {
    at: new Date().toISOString(),
  });
}
