import { beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { env } from 'cloudflare:test';
import {
  calendarDigest,
  type CalendarMediaReview,
  type CalendarPackageAction,
  type CalendarProductionBinding,
  type CalendarProposal,
  type CalendarReview,
} from '@videomaker/customer-assets/calendar';
import type {
  CalendarPackageResource,
  CalendarPackageReport,
  CalendarPackageHistoryView,
  CalendarPackageSummary,
  Page,
} from '@videomaker/customer-assets';
import {
  agentGrant,
  clientAsset,
  deliveryOutput,
  deliveryRevision,
  membership,
  idempotencyRecord,
} from '../src/server/db/schema';
import { listCalendarPackageHistory } from '../src/server/calendar-store';
import {
  apiCall,
  createAgent,
  expectError,
  json,
  setupPortalFixture,
  stageDelivery,
  MP4_BYTES,
  PNG_BYTES,
  sha256Hex,
  type AgentIdentity,
  type PortalFixture,
  type StagedDelivery,
} from './portal-fixture';

let fixture: PortalFixture;
let producer: AgentIdentity;
let reader: AgentIdentity;
interface MediaFixture {
  assetId: string;
  review: CalendarMediaReview;
  outputKey: string;
}
let media: MediaFixture;
let otherMedia: MediaFixture;
let foreignMedia: MediaFixture;
let carousel: MediaFixture;

function proposal(
  count = 1,
  format: CalendarProposal['posts'][number]['format'] = 'video',
): CalendarProposal {
  return {
    id: `calendar-${crypto.randomUUID()}`,
    clientId: fixture.clientA.id,
    studioClientId: fixture.clientA.studioClientId,
    title: 'Calendario privado del cliente',
    period: { start: '2026-10-12', end: '2026-10-18' },
    ownership: { owner: 'client', visibility: 'private' },
    weeklyPlans: [
      {
        id: 'week-one',
        week: '2026-10-12',
        revision: 1,
        digest: 'a'.repeat(64),
        items: Array.from({ length: count }, (_, i) => ({
          id: `item-${i + 1}`,
          title: `Post ${i + 1}`,
        })),
      },
    ],
    posts: Array.from({ length: count }, (_, i) => ({
      id: `post-${i + 1}`,
      calendarItemId: `item-${i + 1}`,
      weeklyPlanId: 'week-one',
      sequence: i + 1,
      dependsOn: i === 0 ? [] : [`post-${i}`],
      title: `Post ${i + 1}`,
      brief: 'Mostrar el flujo real del cliente',
      format,
      platforms: ['instagram'],
      dueAt: `2026-10-${13 + i}T20:00:00.000Z`,
    })),
    terms: {
      currency: 'PEN',
      priceMinor: 30000,
      deliverables: [{ format, platforms: ['instagram'], count }],
      customerRevisionRounds: 1,
      revisionAllowanceScope: 'package',
      turnaroundDays: 2,
      exclusions: ['Sin inversión publicitaria'],
      addons: [],
      paymentGate: 'none',
      sequentialPolicy: 'predecessor-approved',
    },
  };
}

function path(id?: string, tail?: string, clientId = fixture.clientA.id) {
  return `/api/v1/clients/${clientId}/calendar-packages${id ? `/${id}` : ''}${tail ? `/${tail}` : ''}`;
}

async function create(input = proposal(), key = crypto.randomUUID()) {
  const response = await apiCall(fixture.deps, {
    method: 'POST',
    path: path(),
    cookie: fixture.adminCookie,
    body: { proposal: input },
    idempotencyKey: key,
  });
  expect(response.status).toBe(201);
  expect(response.headers.get('cache-control')).toBe('private, no-store');
  return json<CalendarPackageResource>(response);
}

function actionCall(
  resource: CalendarPackageResource,
  action: CalendarPackageAction,
  identity: { cookie?: string; apiKey?: string } = { cookie: fixture.adminCookie },
  key = crypto.randomUUID(),
  expectedRevision = resource.package.revision,
) {
  return apiCall(fixture.deps, {
    method: 'POST',
    path: path(resource.package.id, 'actions'),
    ...identity,
    body: { expectedRevision, action },
    idempotencyKey: key,
  });
}

async function act(
  resource: CalendarPackageResource,
  action: CalendarPackageAction,
  identity: { cookie?: string; apiKey?: string } = { cookie: fixture.adminCookie },
  key = crypto.randomUUID(),
) {
  const response = await actionCall(resource, action, identity, key);
  expect(response.status).toBe(200);
  return json<CalendarPackageResource>(response);
}

async function accept(resource: CalendarPackageResource) {
  return act(
    resource,
    { type: 'accept', proposalDigest: resource.package.currentProposalDigest },
    { cookie: fixture.memberACookie },
  );
}

async function reviewable(
  resource: CalendarPackageResource,
  review: CalendarMediaReview = media.review,
  postId = 'post-1',
) {
  resource = await act(resource, {
    type: 'bind-production',
    postId,
    binding: { studio: review.studio, verified: true },
  });
  resource = await act(resource, {
    type: 'start',
    postId,
    producerId: 'operator-producer',
    attemptId: crypto.randomUUID(),
  });
  return act(resource, { type: 'bind-review', postId, review });
}

async function makeMedia(clientId: string, outputs?: StagedDelivery['outputs']) {
  const staged = await stageDelivery(fixture.deps, {
    principal: { cookie: fixture.adminCookie },
    clientId,
    outputs,
  });
  const [delivery] = await fixture.db
    .select()
    .from(deliveryRevision)
    .where(eq(deliveryRevision.id, staged.deliveryId));
  const rows = await fixture.db
    .select()
    .from(deliveryOutput)
    .where(eq(deliveryOutput.deliveryId, staged.deliveryId));
  const primary = rows.find((row) => row.name === (outputs ? outputs[0]!.name : 'clip.mp4'))!;
  const selected = outputs
    ? outputs.map((item) => rows.find((row) => row.name === item.name)!)
    : [primary];
  const pins = selected.map((row) => ({
    deliveryId: staged.deliveryId,
    outputId: row.id,
    sha256: row.sha256,
    verified: true as const,
    visibility: 'client_visible' as const,
  }));
  const caption = 'Caption exacto';
  const response = await apiCall(fixture.deps, {
    method: 'PATCH',
    path: `/api/v1/client-assets/${staged.assetId}/visibility`,
    cookie: fixture.adminCookie,
    body: { visibility: 'client_visible' },
  });
  expect(response.status).toBe(200);
  return {
    assetId: staged.assetId,
    outputKey: primary.objectKey!,
    review: {
      studio: {
        projectId: delivery!.projectId,
        assetId: delivery!.assetId,
        revisionId: delivery!.revisionId,
        rootHash: delivery!.rootHash,
      },
      delivery: pins[0]!,
      ...(pins.length > 1 ? { additionalMedia: pins.slice(1) } : {}),
      caption,
      captionDigest: sha256Hex(new TextEncoder().encode(caption)),
      mediaDigest:
        pins.length > 1 ? await calendarDigest(pins.map((pin) => pin.sha256)) : primary.sha256,
    },
  } satisfies MediaFixture;
}

async function historyCount(id: string) {
  return (await listCalendarPackageHistory(env.DB, fixture.clientA.id, id))!.length;
}

const configuration = {
  targets: [{ platform: 'instagram' as const, profileId: 'profile-one', accountId: 'account-one' }],
  profileDigest: 'b'.repeat(64),
  scheduleAt: null,
  payloadDigest: 'c'.repeat(64),
};

// One fixture per disposable worker: immutable calendar history deliberately cannot be wiped between scenarios.
beforeAll(async () => {
  fixture = await setupPortalFixture();
  producer = await createAgent(fixture.db, fixture.auth, {
    userId: fixture.users.admin.id,
    workspaceId: fixture.workspaceId,
    clientIds: [fixture.clientA.id],
    scopes: ['calendars:read', 'calendars:write', 'deliveries:read'],
  });
  reader = await createAgent(fixture.db, fixture.auth, {
    userId: fixture.users.admin.id,
    workspaceId: fixture.workspaceId,
    clientIds: [fixture.clientA.id],
    scopes: ['calendars:read'],
  });
  media = await makeMedia(fixture.clientA.id);
  otherMedia = await makeMedia(fixture.clientA.id);
  foreignMedia = await makeMedia(fixture.clientB.id);
  const secondImage = new Uint8Array([...PNG_BYTES, 1, 2]);
  carousel = await makeMedia(fixture.clientA.id, [
    { name: 'slide-1.png', bytes: PNG_BYTES, mediaType: 'image/png', sha256: sha256Hex(PNG_BYTES) },
    {
      name: 'slide-2.png',
      bytes: secondImage,
      mediaType: 'image/png',
      sha256: sha256Hex(secondImage),
    },
  ]);
}, 120000);

describe('authenticated client calendar package API', { timeout: 60000 }, () => {
  it('requires authentication, strict bodies, matching ownership and mandatory idempotency keys', async () => {
    const anonymous = await apiCall(fixture.deps, { method: 'GET', path: path() });
    await expectError(anonymous, 401, 'unauthorized');
    expect(anonymous.headers.get('cache-control')).toBe('private, no-store');
    expect(anonymous.headers.get('vary')).toBe('Cookie, X-Api-Key');
    await expectError(
      await apiCall(fixture.deps, {
        method: 'POST',
        path: path(),
        cookie: fixture.adminCookie,
        body: { proposal: proposal() },
      }),
      400,
      'bad_request',
    );
    await expectError(
      await apiCall(fixture.deps, {
        method: 'POST',
        path: path(),
        cookie: fixture.adminCookie,
        body: { proposal: proposal(), actor: { role: 'customer', id: 'forged' } },
        idempotencyKey: crypto.randomUUID(),
      }),
      400,
      'bad_request',
    );
    const wrong = proposal();
    wrong.studioClientId = fixture.clientB.studioClientId;
    await expectError(
      await apiCall(fixture.deps, {
        method: 'POST',
        path: path(),
        cookie: fixture.adminCookie,
        body: { proposal: wrong },
        idempotencyKey: crypto.randomUUID(),
      }),
      400,
      'bad_request',
    );
    await expectError(
      await apiCall(fixture.deps, {
        method: 'POST',
        path: path(),
        cookie: fixture.memberACookie,
        body: { proposal: proposal() },
        idempotencyKey: crypto.randomUUID(),
      }),
      403,
      'forbidden',
    );
    await expectError(
      await apiCall(fixture.deps, {
        method: 'POST',
        path: path(),
        cookie: fixture.adminCookie,
        rawBody: new TextEncoder().encode('{'),
        idempotencyKey: crypto.randomUUID(),
      }),
      400,
      'bad_request',
    );
  });

  it('serves the full accepted sequential workflow, exact revisions, distinct consent and publication uncertainty', async () => {
    let resource = await create(proposal(2));
    resource = await act(
      resource,
      {
        type: 'proposal-feedback',
        proposalDigest: resource.package.currentProposalDigest,
        decision: 'request-changes',
        comment: 'Revisar idea antes de producir',
        postId: 'post-1',
      },
      { cookie: fixture.memberACookie },
    );
    expect(resource.package.proposalFeedback).toHaveLength(1);
    await expectError(
      await actionCall(resource, {
        type: 'start',
        postId: 'post-1',
        producerId: 'operator-producer',
        attemptId: 'before-accept',
      }),
      409,
      'conflict',
    );
    resource = await accept(resource);
    expect(resource.package.scopeAccepted).toBe(true);
    expect(resource.package.posts[0]!.approval).toBeUndefined();
    await expectError(
      await actionCall(resource, {
        type: 'start',
        postId: 'post-2',
        producerId: 'operator-producer',
        attemptId: 'out-of-sequence',
      }),
      409,
      'conflict',
    );
    resource = await reviewable(resource);
    let digest = resource.package.posts[0]!.activeReviewDigest!;
    const commentKey = crypto.randomUUID();
    const commentInput = {
      expectedRevision: resource.package.revision,
      action: {
        type: 'comment',
        postId: 'post-1',
        reviewDigest: digest,
        comment: 'Ajustar cierre',
      },
    };
    const originalComment = await actionCall(
      resource,
      commentInput.action as CalendarPackageAction,
      { cookie: fixture.memberACookie },
      commentKey,
    );
    resource = await json<CalendarPackageResource>(originalComment);
    const count = await historyCount(resource.package.id);
    const replay = await apiCall(fixture.deps, {
      method: 'POST',
      path: path(resource.package.id, 'actions'),
      cookie: fixture.memberACookie,
      body: commentInput,
      idempotencyKey: commentKey,
    });
    expect(replay.status).toBe(200);
    expect(replay.headers.get('idempotency-replayed')).toBe('true');
    expect((await json<CalendarPackageResource>(replay)).package.revision).toBe(
      resource.package.revision,
    );
    expect(await historyCount(resource.package.id)).toBe(count);
    const changesKey = crypto.randomUUID();
    const changesInput = {
      expectedRevision: resource.package.revision,
      action: {
        type: 'request-changes' as const,
        postId: 'post-1',
        reviewDigest: digest,
        comment: 'Un cambio de cliente',
      },
    };
    resource = await act(
      resource,
      changesInput.action,
      { cookie: fixture.memberACookie },
      changesKey,
    );
    const changesCount = await historyCount(resource.package.id);
    const changesReplay = await apiCall(fixture.deps, {
      method: 'POST',
      path: path(resource.package.id, 'actions'),
      cookie: fixture.memberACookie,
      body: changesInput,
      idempotencyKey: changesKey,
    });
    expect(changesReplay.status).toBe(200);
    expect(
      (await json<CalendarPackageResource>(changesReplay)).package.posts[0]!
        .customerRevisionRoundsUsed,
    ).toBe(1);
    expect(await historyCount(resource.package.id)).toBe(changesCount);
    expect(resource.package.posts[0]!.customerRevisionRoundsUsed).toBe(1);
    resource = await act(resource, {
      type: 'internal-correction',
      postId: 'post-1',
      reason: 'Corrección interna',
    });
    expect(resource.package.posts[0]!.customerRevisionRoundsUsed).toBe(1);
    resource = await act(resource, {
      type: 'retry',
      postId: 'post-1',
      producerId: 'operator-producer',
      attemptId: 'corrected-attempt',
      reason: 'Aplicar ajustes',
    });
    const corrected = {
      ...media.review,
      caption: 'Caption corregido',
      captionDigest: sha256Hex(new TextEncoder().encode('Caption corregido')),
    };
    resource = await act(resource, { type: 'bind-review', postId: 'post-1', review: corrected });
    digest = resource.package.posts[0]!.activeReviewDigest!;
    await expectError(
      await actionCall(
        resource,
        {
          type: 'request-changes',
          postId: 'post-1',
          reviewDigest: digest,
          comment: 'No hay ronda incluida restante',
        },
        { cookie: fixture.memberACookie },
      ),
      409,
      'conflict',
    );
    resource = await act(
      resource,
      { type: 'approve', postId: 'post-1', reviewDigest: digest },
      { cookie: fixture.memberACookie },
    );
    expect(resource.package.posts[0]!.publication.authorization).toBeUndefined();
    resource = await act(resource, {
      type: 'configure-publication',
      postId: 'post-1',
      configuration,
    });
    const pubDigest = resource.package.posts[0]!.publication.digest!;
    await expectError(
      await actionCall(resource, {
        type: 'record-publication',
        postId: 'post-1',
        attemptId: 'publish-one',
        status: 'submitted',
        evidence: 'Receipt',
      }),
      409,
      'conflict',
    );
    resource = await act(resource, {
      type: 'deliver',
      postId: 'post-1',
      reviewDigest: digest,
      evidence: 'Entrega confirmada',
    });
    expect(resource.package.posts[0]!.stage).toBe('delivered');
    resource = await act(
      resource,
      {
        type: 'authorize-publication',
        postId: 'post-1',
        reviewDigest: digest,
        publicationDigest: pubDigest,
      },
      { cookie: fixture.memberACookie },
    );
    resource = await act(resource, {
      type: 'record-publication',
      postId: 'post-1',
      attemptId: 'publish-one',
      status: 'submitted',
      evidence: 'Submission receipt',
    });
    resource = await act(resource, {
      type: 'record-publication',
      postId: 'post-1',
      attemptId: 'publish-one',
      status: 'pending',
      evidence: 'Provider pending',
    });
    const pendingCount = await historyCount(resource.package.id);
    await expectError(
      await actionCall(resource, {
        type: 'record-publication',
        postId: 'post-1',
        attemptId: 'publish-two',
        status: 'submitted',
        evidence: 'Unsafe resubmission',
      }),
      409,
      'conflict',
    );
    expect(await historyCount(resource.package.id)).toBe(pendingCount);
    resource = await act(resource, {
      type: 'reconcile-publication',
      postId: 'post-1',
      attemptId: 'publish-one',
      status: 'published',
      externalId: 'social-receipt-one',
      evidence: 'Reconciled receipt',
      url: 'https://example.com/post/one',
    });
    resource = await act(
      resource,
      { type: 'revoke-publication', postId: 'post-1', reason: 'Cliente revoca' },
      { cookie: fixture.memberACookie },
    );
    expect(resource.package.posts[0]!.stage).toBe('delivered');
    expect(resource.package.posts[0]!.approval?.digest).toBe(digest);
    resource = await act(
      resource,
      {
        type: 'portfolio-consent',
        proposalDigest: resource.package.currentProposalDigest,
        granted: false,
      },
      { cookie: fixture.memberACookie },
    );
    resource = await act(resource, {
      type: 'start',
      postId: 'post-2',
      producerId: 'operator-producer',
      attemptId: 'second-post',
    });
    expect(resource.package.posts[1]!.stage).toBe('in-production');
  });

  it('provides sanitized list/detail/history and operator-only accounting/report/full state', async () => {
    let resource = await accept(await create());
    resource = await act(resource, {
      type: 'record-invoice',
      invoice: {
        id: 'invoice-one',
        status: 'issued',
        amountMinor: 30000,
        currency: 'PEN',
        url: 'https://example.com/invoice/one',
        evidence: 'Internal accounting evidence',
      },
    });
    resource = await act(resource, {
      type: 'record-payment',
      payment: {
        id: 'payment-one',
        invoiceId: 'invoice-one',
        status: 'confirmed',
        kind: 'collection',
        amountMinor: 10000,
        currency: 'PEN',
        evidence: 'Bank reconciliation secret',
      },
    });
    resource = await act(resource, {
      type: 'record-cost',
      cost: {
        id: 'cost-one',
        kind: 'provider',
        status: 'unknown',
        amountMinor: null,
        currency: 'PEN',
        postId: 'post-1',
        evidence: 'Private cost source',
      },
    });
    const member = await apiCall(fixture.deps, {
      method: 'GET',
      path: path(resource.package.id),
      cookie: fixture.memberACookie,
    });
    const memberText = await member.text();
    expect(member.status).toBe(200);
    for (const forbiddenText of [
      'operatorState',
      'actorId',
      'actor',
      'costs',
      'margin',
      'Bank reconciliation',
      'Private cost source',
      'objectKey',
      'provenanceJson',
    ])
      expect(memberText).not.toContain(forbiddenText);
    const memberResource = JSON.parse(memberText) as CalendarPackageResource;
    expect(memberResource.package.invoices[0]!.amountMinor).toBe(30000);
    const history = await apiCall(fixture.deps, {
      method: 'GET',
      path: path(resource.package.id, 'history'),
      cookie: fixture.memberACookie,
    });
    const events = await json<CalendarPackageHistoryView>(history);
    expect(events.events.length).toBe(resource.package.revision);
    expect(
      events.events.every((event) =>
        Object.keys(event).every((key) => ['eventId', 'at', 'type', 'postId'].includes(key)),
      ),
    ).toBe(true);
    await expectError(
      await apiCall(fixture.deps, {
        method: 'GET',
        path: path(resource.package.id, 'report'),
        cookie: fixture.memberACookie,
      }),
      403,
      'forbidden',
    );
    await expectError(
      await apiCall(fixture.deps, {
        method: 'GET',
        path: path(resource.package.id, 'report'),
        apiKey: reader.apiKey,
      }),
      403,
      'forbidden',
    );
    const report = await apiCall(fixture.deps, {
      method: 'GET',
      path: path(resource.package.id, 'report'),
      cookie: fixture.adminCookie,
    });
    const reportBody = await json<CalendarPackageReport>(report);
    expect(reportBody.confirmedCollectedNetMinor).toBe(10000);
    expect(reportBody.actualCostMinor).toBeNull();
    expect(reportBody.realizedMarginMinor).toBeNull();
    const agentState = await apiCall(fixture.deps, {
      method: 'GET',
      path: path(resource.package.id),
      apiKey: producer.apiKey,
    });
    expect((await json<CalendarPackageResource>(agentState)).operatorState).toBeDefined();
    const readState = await apiCall(fixture.deps, {
      method: 'GET',
      path: path(resource.package.id),
      apiKey: reader.apiKey,
    });
    expect((await json<CalendarPackageResource>(readState)).operatorState).toBeUndefined();
    const listing = await apiCall(fixture.deps, {
      method: 'GET',
      path: path(),
      cookie: fixture.memberACookie,
    });
    const summaries = await json<Page<CalendarPackageSummary>>(listing);
    expect(summaries.items.find((item) => item.id === resource.package.id)).toMatchObject({
      scopeAccepted: true,
      posts: { total: 1 },
    });
  });

  it('denies cross-client reads/actions, revoked membership/grants and forged actors before replay', async () => {
    const input = proposal();
    const createKey = crypto.randomUUID();
    let resource = await create(input, createKey);
    for (const tail of [undefined, 'history', 'report']) {
      await expectError(
        await apiCall(fixture.deps, {
          method: 'GET',
          path: path(resource.package.id, tail),
          cookie: fixture.memberBCookie,
        }),
        404,
        'not_found',
      );
    }
    await expectError(
      await apiCall(fixture.deps, {
        method: 'GET',
        path: path(resource.package.id, undefined, fixture.clientB.id),
        cookie: fixture.memberBCookie,
      }),
      404,
      'not_found',
    );
    await expectError(
      await actionCall(
        resource,
        { type: 'accept', proposalDigest: resource.package.currentProposalDigest },
        { cookie: fixture.memberBCookie },
      ),
      404,
      'not_found',
    );
    for (const identity of [{ cookie: fixture.adminCookie }, { apiKey: producer.apiKey }]) {
      await expectError(
        await actionCall(
          resource,
          { type: 'accept', proposalDigest: resource.package.currentProposalDigest },
          identity,
        ),
        403,
        'forbidden',
      );
    }
    await expectError(
      await apiCall(fixture.deps, {
        method: 'POST',
        path: path(resource.package.id, 'actions'),
        cookie: fixture.memberACookie,
        body: {
          expectedRevision: resource.package.revision,
          action: {
            type: 'accept',
            proposalDigest: resource.package.currentProposalDigest,
            actor: { id: 'forged-operator', role: 'operator', clientId: fixture.clientA.id },
          },
        },
        idempotencyKey: crypto.randomUUID(),
      }),
      400,
      'bad_request',
    );
    const acceptance = {
      expectedRevision: resource.package.revision,
      action: { type: 'accept' as const, proposalDigest: resource.package.currentProposalDigest },
    };
    const acceptKey = crypto.randomUUID();
    resource = await act(resource, acceptance.action, { cookie: fixture.memberACookie }, acceptKey);
    await fixture.db
      .update(membership)
      .set({ status: 'revoked' })
      .where(
        and(
          eq(membership.userId, fixture.users.member.id),
          eq(membership.portalClientId, fixture.clientA.id),
        ),
      );
    try {
      await expectError(
        await apiCall(fixture.deps, {
          method: 'POST',
          path: path(resource.package.id, 'actions'),
          cookie: fixture.memberACookie,
          body: acceptance,
          idempotencyKey: acceptKey,
        }),
        404,
        'not_found',
      );
      await expectError(
        await apiCall(fixture.deps, {
          method: 'GET',
          path: path(resource.package.id),
          cookie: fixture.memberACookie,
        }),
        404,
        'not_found',
      );
    } finally {
      await fixture.db
        .update(membership)
        .set({ status: 'active' })
        .where(
          and(
            eq(membership.userId, fixture.users.member.id),
            eq(membership.portalClientId, fixture.clientA.id),
          ),
        );
    }
    await fixture.db
      .update(agentGrant)
      .set({ revokedMs: Date.now() })
      .where(eq(agentGrant.keyId, producer.keyId));
    try {
      await expectError(
        await apiCall(fixture.deps, {
          method: 'GET',
          path: path(resource.package.id),
          apiKey: producer.apiKey,
        }),
        404,
        'not_found',
      );
    } finally {
      await fixture.db
        .update(agentGrant)
        .set({ revokedMs: null })
        .where(eq(agentGrant.keyId, producer.keyId));
    }
    const replay = await apiCall(fixture.deps, {
      method: 'POST',
      path: path(),
      cookie: fixture.adminCookie,
      body: { proposal: input },
      idempotencyKey: createKey,
    });
    expect((await json<CalendarPackageResource>(replay)).package.revision).toBe(1);
    expect(await historyCount(resource.package.id)).toBe(2);
  });

  it('binds replay to actor/client/package/operation and maps stale version/digest/quota to atomic 409', async () => {
    const key = crypto.randomUUID();
    const input = proposal();
    const first = await create(input, key);
    await create(proposal(), key); // Same raw key is independent for another package.
    await expectError(
      await apiCall(fixture.deps, {
        method: 'POST',
        path: path(),
        cookie: fixture.adminCookie,
        body: { proposal: { ...input, title: 'Divergent replay' } },
        idempotencyKey: key,
      }),
      409,
      'conflict',
    );
    let resource = await accept(first);
    const before = await historyCount(resource.package.id);
    await expectError(
      await actionCall(
        resource,
        { type: 'portfolio-consent', proposalDigest: 'f'.repeat(64), granted: true },
        { cookie: fixture.memberACookie },
      ),
      409,
      'conflict',
    );
    await expectError(
      await actionCall(
        resource,
        { type: 'start', postId: 'post-1', producerId: 'producer', attemptId: 'stale' },
        { cookie: fixture.adminCookie },
        crypto.randomUUID(),
        1,
      ),
      409,
      'conflict',
    );
    expect(await historyCount(resource.package.id)).toBe(before);
    resource = await reviewable(resource);
    const digest = resource.package.posts[0]!.activeReviewDigest!;
    const actorKey = crypto.randomUUID();
    const oldRevision = resource.package.revision;
    resource = await act(
      resource,
      { type: 'comment', postId: 'post-1', reviewDigest: digest, comment: 'Operator comment' },
      { cookie: fixture.adminCookie },
      actorKey,
    );
    const actorReplay = await actionCall(
      resource,
      { type: 'comment', postId: 'post-1', reviewDigest: digest, comment: 'Operator comment' },
      { apiKey: producer.apiKey },
      actorKey,
      oldRevision,
    );
    await expectError(actorReplay, 409, 'conflict');
    expect(actorReplay.headers.get('idempotency-replayed')).toBeNull();
    await expectError(
      await actionCall(
        resource,
        { type: 'approve', postId: 'post-1', reviewDigest: 'f'.repeat(64) },
        { cookie: fixture.memberACookie },
      ),
      409,
      'conflict',
    );
  });

  it('only permits scoped assigned agent production; accounting and human decisions cannot be impersonated', async () => {
    let resource = await accept(await create());
    const producerId = `key:${producer.keyId}`;
    await expectError(
      await actionCall(
        resource,
        { type: 'start', postId: 'post-1', producerId: 'forged-producer', attemptId: 'forged' },
        { apiKey: producer.apiKey },
      ),
      403,
      'forbidden',
    );
    await expectError(
      await actionCall(
        resource,
        { type: 'start', postId: 'post-1', producerId, attemptId: 'no-write-scope' },
        { apiKey: reader.apiKey },
      ),
      403,
      'forbidden',
    );
    resource = await act(
      resource,
      {
        type: 'bind-production',
        postId: 'post-1',
        binding: { studio: media.review.studio, verified: true },
      },
      { apiKey: producer.apiKey },
    );
    resource = await act(
      resource,
      { type: 'start', postId: 'post-1', producerId, attemptId: 'assigned-agent-attempt' },
      { apiKey: producer.apiKey },
    );
    const otherProducer = await createAgent(fixture.db, fixture.auth, {
      userId: fixture.users.admin.id,
      workspaceId: fixture.workspaceId,
      clientIds: [fixture.clientA.id],
      scopes: ['calendars:read', 'calendars:write'],
    });
    await expectError(
      await actionCall(
        resource,
        { type: 'block', postId: 'post-1', reason: 'Not my attempt' },
        { apiKey: otherProducer.apiKey },
      ),
      403,
      'forbidden',
    );
    resource = await act(
      resource,
      { type: 'bind-review', postId: 'post-1', review: media.review },
      { apiKey: producer.apiKey },
    );
    for (const action of [
      {
        type: 'approve',
        postId: 'post-1',
        reviewDigest: resource.package.posts[0]!.activeReviewDigest!,
      },
      {
        type: 'portfolio-consent',
        proposalDigest: resource.package.currentProposalDigest,
        granted: true,
      },
      {
        type: 'record-payment',
        payment: {
          id: 'agent-payment',
          kind: 'collection',
          status: 'confirmed',
          amountMinor: 1,
          currency: 'PEN',
          evidence: 'Agent cannot attest',
        },
      },
    ] as CalendarPackageAction[]) {
      await expectError(
        await actionCall(resource, action, { apiKey: producer.apiKey }),
        403,
        'forbidden',
      );
    }
    await expectError(
      await actionCall(
        resource,
        {
          type: 'start',
          postId: 'post-1',
          producerId: 'member-forged',
          attemptId: 'member-forged',
        },
        { cookie: fixture.memberACookie },
      ),
      403,
      'forbidden',
    );
  });

  it('rejects hidden/pending/cross-client/mismatched media, content provenance and forged verification flags', async () => {
    let resource = await accept(await create());
    const before = await historyCount(resource.package.id);
    for (const studio of [
      foreignMedia.review.studio,
      { ...media.review.studio, rootHash: 'f'.repeat(64) },
      { ...media.review.studio, revisionId: 'unknown-opaque-revision' },
    ]) {
      await expectError(
        await actionCall(resource, {
          type: 'bind-production',
          postId: 'post-1',
          binding: { studio, verified: true },
        }),
        404,
        'not_found',
      );
    }
    await expectError(
      await actionCall(resource, {
        type: 'bind-production',
        postId: 'post-1',
        binding: {
          studio: media.review.studio,
          verified: true,
          content: {
            projectId: 'content-one',
            pieceId: 'piece-one',
            revisionId: 'opaque-content-revision',
            contextRevisionId: 'opaque-context-revision',
          },
        },
      }),
      404,
      'not_found',
    );
    expect(await historyCount(resource.package.id)).toBe(before);
    resource = await act(resource, {
      type: 'bind-production',
      postId: 'post-1',
      binding: { studio: media.review.studio, verified: true },
    });
    resource = await act(resource, {
      type: 'start',
      postId: 'post-1',
      producerId: 'operator-producer',
      attemptId: 'media-safety',
    });
    const reviewedCount = await historyCount(resource.package.id);
    await fixture.db
      .update(clientAsset)
      .set({ visibility: 'internal' })
      .where(eq(clientAsset.id, media.assetId));
    try {
      await expectError(
        await actionCall(resource, { type: 'bind-review', postId: 'post-1', review: media.review }),
        404,
        'not_found',
      );
    } finally {
      await fixture.db
        .update(clientAsset)
        .set({ visibility: 'client_visible' })
        .where(eq(clientAsset.id, media.assetId));
    }
    await fixture.db
      .update(deliveryRevision)
      .set({ status: 'pending' })
      .where(eq(deliveryRevision.id, media.review.delivery.deliveryId));
    try {
      await expectError(
        await actionCall(resource, { type: 'bind-review', postId: 'post-1', review: media.review }),
        404,
        'not_found',
      );
    } finally {
      await fixture.db
        .update(deliveryRevision)
        .set({ status: 'ready' })
        .where(eq(deliveryRevision.id, media.review.delivery.deliveryId));
    }
    for (const review of [
      { ...media.review, captionDigest: 'f'.repeat(64) },
      { ...media.review, mediaDigest: 'f'.repeat(64) },
      {
        ...media.review,
        delivery: { ...media.review.delivery, outputId: foreignMedia.review.delivery.outputId },
      },
      { ...media.review, delivery: { ...media.review.delivery, sha256: 'f'.repeat(64) } },
    ])
      await expectError(
        await actionCall(resource, { type: 'bind-review', postId: 'post-1', review }),
        404,
        'not_found',
      );
    await expectError(
      await apiCall(fixture.deps, {
        method: 'POST',
        path: path(resource.package.id, 'actions'),
        cookie: fixture.adminCookie,
        body: {
          expectedRevision: resource.package.revision,
          action: {
            type: 'bind-review',
            postId: 'post-1',
            review: { ...media.review, delivery: { ...media.review.delivery, verified: false } },
          },
        },
        idempotencyKey: crypto.randomUUID(),
      }),
      400,
      'bad_request',
    );
    expect(await historyCount(resource.package.id)).toBe(reviewedCount);
    // A ready row + final key + matching size still cannot authorize replaced R2 bytes.
    const corrupted = new Uint8Array(MP4_BYTES);
    corrupted[corrupted.length - 1] = corrupted[corrupted.length - 1]! ^ 1;
    await env.ASSETS.put(media.outputKey, corrupted, {
      httpMetadata: { contentType: 'video/mp4' },
    });
    try {
      await expectError(
        await actionCall(resource, { type: 'bind-review', postId: 'post-1', review: media.review }),
        404,
        'not_found',
      );
    } finally {
      await env.ASSETS.put(media.outputKey, MP4_BYTES, {
        httpMetadata: { contentType: 'video/mp4' },
      });
    }
  });

  it('rechecks visibility for customer actions, historical reads and idempotent replay', async () => {
    let resource = await reviewable(await accept(await create()));
    const digest = resource.package.posts[0]!.activeReviewDigest!;
    const key = crypto.randomUUID();
    const input = {
      expectedRevision: resource.package.revision,
      action: {
        type: 'comment' as const,
        postId: 'post-1',
        reviewDigest: digest,
        comment: 'Comentario privado',
      },
    };
    resource = await act(resource, input.action, { cookie: fixture.memberACookie }, key);
    const url = resource.media[0]!.contentUrl;
    expect(url).toBe(`/api/v1/deliveries/${media.review.delivery.deliveryId}/outputs/clip.mp4`);
    await fixture.db
      .update(clientAsset)
      .set({ visibility: 'internal' })
      .where(eq(clientAsset.id, media.assetId));
    try {
      await expectError(
        await actionCall(
          resource,
          { type: 'approve', postId: 'post-1', reviewDigest: digest },
          { cookie: fixture.memberACookie },
        ),
        404,
        'not_found',
      );
      for (const response of [
        await apiCall(fixture.deps, {
          method: 'GET',
          path: path(resource.package.id),
          cookie: fixture.memberACookie,
        }),
        await apiCall(fixture.deps, {
          method: 'POST',
          path: path(resource.package.id, 'actions'),
          cookie: fixture.memberACookie,
          body: input,
          idempotencyKey: key,
        }),
      ]) {
        expect(response.status).toBe(200);
        const text = await response.text();
        expect(text).not.toContain(media.review.delivery.deliveryId);
        expect(text).not.toContain(media.review.studio.revisionId);
        const hidden = JSON.parse(text) as CalendarPackageResource;
        expect(hidden.media).toEqual([]);
        expect(hidden.package.posts[0]!.reviews).toEqual([]);
      }
      await expectError(
        await apiCall(fixture.deps, { method: 'GET', path: url, cookie: fixture.memberACookie }),
        404,
        'not_found',
      );
    } finally {
      await fixture.db
        .update(clientAsset)
        .set({ visibility: 'client_visible' })
        .where(eq(clientAsset.id, media.assetId));
    }
    resource = await act(
      resource,
      { type: 'approve', postId: 'post-1', reviewDigest: digest },
      { cookie: fixture.memberACookie },
    );
    resource = await act(resource, {
      type: 'configure-publication',
      postId: 'post-1',
      configuration,
    });
    resource = await act(
      resource,
      {
        type: 'authorize-publication',
        postId: 'post-1',
        reviewDigest: digest,
        publicationDigest: resource.package.posts[0]!.publication.digest!,
      },
      { cookie: fixture.memberACookie },
    );
    resource = await act(resource, {
      type: 'bind-production',
      postId: 'post-1',
      binding: { studio: otherMedia.review.studio, verified: true },
    });
    expect(resource.package.posts[0]!.approval).toBeUndefined();
    expect(resource.package.posts[0]!.publication.authorization).toBeUndefined();
    expect(
      resource.package.posts[0]!.decisions.some((decision) => decision.digest === digest),
    ).toBe(true);
  });

  it('reviews text against accepted weekly pins without manufacturing an image or delivery', async () => {
    let resource = await accept(await create(proposal(1, 'text')));
    const binding: CalendarProductionBinding = {
      kind: 'text',
      verified: true,
      weeklyPlanId: 'week-one',
      calendarItemId: 'item-1',
      calendarRevision: 1,
      calendarDigest: 'a'.repeat(64),
    };
    await expectError(
      await actionCall(resource, {
        type: 'bind-production',
        postId: 'post-1',
        binding: { ...binding, calendarRevision: 2 },
      }),
      404,
      'not_found',
    );
    resource = await act(resource, { type: 'bind-production', postId: 'post-1', binding });
    resource = await act(resource, {
      type: 'start',
      postId: 'post-1',
      producerId: 'writer',
      attemptId: 'text-writing',
    });
    const caption = 'Una publicación solamente de texto';
    const review: CalendarReview = {
      kind: 'text',
      caption,
      captionDigest: sha256Hex(new TextEncoder().encode(caption)),
    };
    resource = await act(resource, { type: 'bind-review', postId: 'post-1', review });
    expect(resource.media).toEqual([]);
    const digest = resource.package.posts[0]!.activeReviewDigest!;
    resource = await act(
      resource,
      { type: 'approve', postId: 'post-1', reviewDigest: digest },
      { cookie: fixture.memberACookie },
    );
    resource = await act(resource, {
      type: 'deliver',
      postId: 'post-1',
      reviewDigest: digest,
      evidence: 'Texto entregado',
    });
    const member = await apiCall(fixture.deps, {
      method: 'GET',
      path: path(resource.package.id),
      cookie: fixture.memberACookie,
    });
    const memberResource = await json<CalendarPackageResource>(member);
    expect(memberResource.media).toEqual([]);
    expect(memberResource.package.posts[0]!.reviews[0]!.review).toMatchObject({
      kind: 'text',
      caption,
    });
    expect(memberResource.package.posts[0]!.stage).toBe('delivered');
  });

  it('verifies ordered carousel slides, image-only outputs and hides the whole exact review when one slide is unavailable', async () => {
    let resource = await accept(await create(proposal(1, 'carousel')));
    resource = await act(resource, {
      type: 'bind-production',
      postId: 'post-1',
      binding: { studio: carousel.review.studio, verified: true },
    });
    resource = await act(resource, {
      type: 'start',
      postId: 'post-1',
      producerId: 'designer',
      attemptId: 'carousel-design',
    });
    const singleSlide = { ...carousel.review };
    delete singleSlide.additionalMedia;
    singleSlide.mediaDigest = singleSlide.delivery.sha256;
    await expectError(
      await actionCall(resource, { type: 'bind-review', postId: 'post-1', review: singleSlide }),
      404,
      'not_found',
    );
    const wrongDigest = { ...carousel.review, mediaDigest: carousel.review.delivery.sha256 };
    await expectError(
      await actionCall(resource, { type: 'bind-review', postId: 'post-1', review: wrongDigest }),
      404,
      'not_found',
    );
    resource = await act(resource, {
      type: 'bind-review',
      postId: 'post-1',
      review: carousel.review,
    });
    expect(resource.media.map((item) => item.outputName)).toEqual(['slide-1.png', 'slide-2.png']);
    const digest = resource.package.posts[0]!.activeReviewDigest!;
    const second = carousel.review.additionalMedia![0]!;
    await fixture.db
      .update(deliveryOutput)
      .set({ finalizedMs: null })
      .where(eq(deliveryOutput.id, second.outputId));
    try {
      const hidden = await apiCall(fixture.deps, {
        method: 'GET',
        path: path(resource.package.id),
        cookie: fixture.memberACookie,
      });
      expect((await json<CalendarPackageResource>(hidden)).media).toEqual([]);
      await expectError(
        await actionCall(
          resource,
          { type: 'approve', postId: 'post-1', reviewDigest: digest },
          { cookie: fixture.memberACookie },
        ),
        404,
        'not_found',
      );
    } finally {
      await fixture.db
        .update(deliveryOutput)
        .set({ finalizedMs: Date.now() })
        .where(eq(deliveryOutput.id, second.outputId));
    }
    let wrongType = await accept(await create(proposal(1, 'carousel')));
    wrongType = await act(wrongType, {
      type: 'bind-production',
      postId: 'post-1',
      binding: { studio: media.review.studio, verified: true },
    });
    wrongType = await act(wrongType, {
      type: 'start',
      postId: 'post-1',
      producerId: 'designer',
      attemptId: 'wrong-slide-type',
    });
    const outputs = await fixture.db
      .select()
      .from(deliveryOutput)
      .where(eq(deliveryOutput.deliveryId, media.review.delivery.deliveryId));
    const image = outputs.find((row) => row.name === 'cover.png')!;
    const invalid = {
      ...media.review,
      additionalMedia: [
        {
          deliveryId: image.deliveryId,
          outputId: image.id,
          sha256: image.sha256,
          verified: true as const,
          visibility: 'client_visible' as const,
        },
      ],
      mediaDigest: await calendarDigest([media.review.delivery.sha256, image.sha256]),
    };
    await expectError(
      await actionCall(wrongType, { type: 'bind-review', postId: 'post-1', review: invalid }),
      404,
      'not_found',
    );
  });

  it('commits only one concurrent CAS transition and never appends audit for the losing request', async () => {
    const resource = await accept(await create());
    const before = await historyCount(resource.package.id);
    const results = await Promise.all([
      actionCall(
        resource,
        {
          type: 'portfolio-consent',
          proposalDigest: resource.package.currentProposalDigest,
          granted: true,
        },
        { cookie: fixture.memberACookie },
      ),
      actionCall(
        resource,
        {
          type: 'portfolio-consent',
          proposalDigest: resource.package.currentProposalDigest,
          granted: false,
        },
        { cookie: fixture.memberACookie },
      ),
    ]);
    expect(results.map((result) => result.status).sort()).toEqual([200, 409]);
    expect(await historyCount(resource.package.id)).toBe(before + 1);
    const current = await apiCall(fixture.deps, {
      method: 'GET',
      path: path(resource.package.id),
      cookie: fixture.memberACookie,
    });
    expect((await json<CalendarPackageResource>(current)).package.portfolioConsents).toHaveLength(
      1,
    );
  });

  it('recovers original committed revision/time/actor if the HTTP replay ledger is lost after commit', async () => {
    const input = proposal();
    const key = crypto.randomUUID();
    const created = await create(input, key);
    await accept(created);
    await fixture.db
      .delete(idempotencyRecord)
      .where(
        and(
          eq(idempotencyRecord.clientId, fixture.clientA.id),
          eq(idempotencyRecord.operation, `calendar-packages.create:${input.id}`),
        ),
      );
    const recovered = await create(input, key);
    expect(recovered.package.revision).toBe(1);
    expect(recovered.operatorState!.events).toEqual(created.operatorState!.events);
    expect(await historyCount(input.id)).toBe(2);
    await fixture.db
      .delete(idempotencyRecord)
      .where(
        and(
          eq(idempotencyRecord.clientId, fixture.clientA.id),
          eq(idempotencyRecord.operation, `calendar-packages.create:${input.id}`),
        ),
      );
    await expectError(
      await apiCall(fixture.deps, {
        method: 'POST',
        path: path(),
        cookie: fixture.adminCookie,
        body: { proposal: { ...input, title: 'Different payload after ledger loss' } },
        idempotencyKey: key,
      }),
      409,
      'conflict',
    );
    expect(await historyCount(input.id)).toBe(2);
  });

  it('grants exhausted customer rounds only through an accepted immutable amendment', async () => {
    let resource = await reviewable(await accept(await create()));
    resource = await act(
      resource,
      {
        type: 'request-changes',
        postId: 'post-1',
        reviewDigest: resource.package.posts[0]!.activeReviewDigest!,
        comment: 'Primera ronda',
      },
      { cookie: fixture.memberACookie },
    );
    resource = await act(resource, {
      type: 'retry',
      postId: 'post-1',
      producerId: 'operator-producer',
      attemptId: 'allowance-round-two',
      reason: 'Aplicar revisión',
    });
    resource = await act(resource, {
      type: 'bind-review',
      postId: 'post-1',
      review: {
        ...media.review,
        caption: 'Nuevo cierre',
        captionDigest: sha256Hex(new TextEncoder().encode('Nuevo cierre')),
      },
    });
    const digest = resource.package.posts[0]!.activeReviewDigest!;
    const historicAcceptance = resource.package.acceptances[0]!;
    const currentProposal = resource.package.proposalRevisions.at(-1)!.proposal;
    const amendment = {
      ...currentProposal,
      terms: { ...currentProposal.terms, customerRevisionRounds: 2 },
    };
    resource = await act(resource, {
      type: 'amend',
      proposal: amendment,
      reason: 'Una ronda adicional pactada',
    });
    expect(resource.package.scopeAccepted).toBe(false);
    expect(resource.package.acceptances[0]).toEqual(historicAcceptance);
    expect(resource.package.proposalRevisions).toHaveLength(2);
    await expectError(
      await actionCall(
        resource,
        {
          type: 'request-changes',
          postId: 'post-1',
          reviewDigest: digest,
          comment: 'Todavía no hay aceptación de la ronda adicional',
        },
        { cookie: fixture.memberACookie },
      ),
      409,
      'conflict',
    );
    resource = await accept(resource);
    resource = await act(
      resource,
      {
        type: 'request-changes',
        postId: 'post-1',
        reviewDigest: digest,
        comment: 'Ahora incluida por la aceptación',
      },
      { cookie: fixture.memberACookie },
    );
    expect(resource.package.acceptances).toHaveLength(2);
    expect(resource.package.acceptances[1]!.kind).toBe('amendment');
    expect(resource.package.posts[0]!.customerRevisionRoundsUsed).toBe(2);
    await expectError(
      await actionCall(
        resource,
        {
          type: 'proposal-feedback',
          proposalDigest: resource.package.currentProposalDigest,
          decision: 'reject',
          comment: 'No puede revocar aceptación',
        },
        { cookie: fixture.memberACookie },
      ),
      409,
      'conflict',
    );
  });

  it('keeps editorial approval but requires new customer authorization after target/schedule changes', async () => {
    let resource = await reviewable(await accept(await create()));
    const digest = resource.package.posts[0]!.activeReviewDigest!;
    resource = await act(
      resource,
      { type: 'approve', postId: 'post-1', reviewDigest: digest },
      { cookie: fixture.memberACookie },
    );
    resource = await act(resource, {
      type: 'configure-publication',
      postId: 'post-1',
      configuration,
    });
    const oldPublicationDigest = resource.package.posts[0]!.publication.digest!;
    resource = await act(
      resource,
      {
        type: 'authorize-publication',
        postId: 'post-1',
        reviewDigest: digest,
        publicationDigest: oldPublicationDigest,
      },
      { cookie: fixture.memberACookie },
    );
    resource = await act(resource, {
      type: 'configure-publication',
      postId: 'post-1',
      configuration: {
        ...configuration,
        scheduleAt: '2026-10-16T20:00:00.000Z',
        targets: [{ ...configuration.targets[0]!, accountId: 'new-account' }],
      },
    });
    expect(resource.package.posts[0]!.approval?.digest).toBe(digest);
    expect(resource.package.posts[0]!.publication.authorization).toBeUndefined();
    await expectError(
      await actionCall(
        resource,
        {
          type: 'authorize-publication',
          postId: 'post-1',
          reviewDigest: digest,
          publicationDigest: oldPublicationDigest,
        },
        { cookie: fixture.memberACookie },
      ),
      409,
      'conflict',
    );
    resource = await act(
      resource,
      {
        type: 'authorize-publication',
        postId: 'post-1',
        reviewDigest: digest,
        publicationDigest: resource.package.posts[0]!.publication.digest!,
      },
      { cookie: fixture.memberACookie },
    );
    expect(resource.package.posts[0]!.publication.authorizations).toHaveLength(2);
  });

  it('starts paid-gated work only after admin-attested confirmed external payment, not pending records', async () => {
    const input = proposal();
    input.terms.paymentGate = 'deposit';
    input.terms.depositMinor = 10000;
    let resource = await accept(await create(input));
    await expectError(
      await actionCall(resource, {
        type: 'start',
        postId: 'post-1',
        producerId: 'operator-producer',
        attemptId: 'unpaid-gate',
      }),
      409,
      'conflict',
    );
    const payment = {
      id: 'deposit-payment',
      kind: 'collection' as const,
      status: 'pending' as const,
      amountMinor: 10000,
      currency: 'PEN',
      evidence: 'External accounting pending',
    };
    resource = await act(resource, { type: 'record-payment', payment });
    await expectError(
      await actionCall(resource, {
        type: 'start',
        postId: 'post-1',
        producerId: 'operator-producer',
        attemptId: 'pending-gate',
      }),
      409,
      'conflict',
    );
    await expectError(
      await actionCall(
        resource,
        { type: 'record-payment', payment: { ...payment, status: 'confirmed' } },
        { cookie: fixture.memberACookie },
      ),
      403,
      'forbidden',
    );
    resource = await act(resource, {
      type: 'record-payment',
      payment: { ...payment, status: 'confirmed', evidence: 'Operator bank statement match' },
    });
    resource = await act(resource, {
      type: 'start',
      postId: 'post-1',
      producerId: 'operator-producer',
      attemptId: 'paid-gate',
    });
    expect(resource.package.posts[0]!.stage).toBe('in-production');
    await expectError(
      await apiCall(fixture.deps, {
        method: 'POST',
        path: path(resource.package.id, 'actions'),
        cookie: fixture.adminCookie,
        idempotencyKey: crypto.randomUUID(),
        body: {
          expectedRevision: resource.package.revision,
          action: {
            type: 'record-invoice',
            invoice: {
              id: 'credentials-not-allowed',
              status: 'issued',
              amountMinor: 1,
              currency: 'PEN',
              url: 'https://user:password@example.com/invoice',
              evidence: 'No credential URLs',
            },
          },
        },
      }),
      400,
      'bad_request',
    );
  });

  it('supports encoded opaque package IDs and story image reviews', async () => {
    const input = proposal(1, 'story');
    input.id = `calendar:story:${crypto.randomUUID()}`;
    let resource = await accept(await create(input));
    const [output] = await fixture.db
      .select()
      .from(deliveryOutput)
      .where(
        and(
          eq(deliveryOutput.deliveryId, media.review.delivery.deliveryId),
          eq(deliveryOutput.name, 'cover.png'),
        ),
      );
    const review: CalendarMediaReview = {
      ...media.review,
      delivery: { ...media.review.delivery, outputId: output!.id, sha256: output!.sha256 },
      mediaDigest: output!.sha256,
    };
    resource = await reviewable(resource, review);
    const response = await apiCall(fixture.deps, {
      method: 'GET',
      path: path(encodeURIComponent(input.id)),
      cookie: fixture.memberACookie,
    });
    expect(response.status).toBe(200);
    expect((await json<CalendarPackageResource>(response)).media[0]!.mediaType).toBe('image/png');
  });
});
