import { describe, expect, test } from 'bun:test';
import {
  CalendarDomainError,
  CalendarPackageTemplateSchema,
  applyCalendarPackageAction,
  calendarPackageCustomerView,
  calendarDigest,
  calendarPackageReport,
  calendarPackageScopeAccepted,
  calendarProposalSchema,
  calendarPublicUrlSchema,
  calendarReviewSchema,
  createCalendarPackage,
  instantiateCalendarPackageProposal,
  proposalDigest,
  publicationDigest,
  reviewDigest,
  type CalendarActionContext,
  type CalendarPackageAction,
  type CalendarPackageState,
  type CalendarPackageCustomerView,
  type CalendarProposal,
  type CalendarMediaReview,
  type CalendarTextReview,
  type CalendarTextProductionBinding,
} from './calendar-contracts';

const hash = 'a'.repeat(64);
const at = '2026-10-13T15:00:00.000Z';
let eventSequence = 0;
function context(role: CalendarActionContext['actor']['role'] = 'operator'): CalendarActionContext {
  eventSequence += 1;
  return {
    eventId: `event-${eventSequence}`,
    at,
    actor: { id: `${role}-one`, role, clientId: 'client-one' },
  };
}
function proposal(count = 1): CalendarProposal {
  return {
    id: 'package-one',
    clientId: 'client-one',
    studioClientId: 'studio-client-one',
    title: 'Private weekly engagement',
    period: { start: '2026-10-12', end: '2026-10-18' },
    ownership: { owner: 'client', visibility: 'private' },
    weeklyPlans: [
      {
        id: 'week-one',
        week: '2026-10-12',
        revision: 1,
        digest: hash,
        items: Array.from({ length: count }, (_, index) => ({
          id: `item-${index + 1}`,
          title: `Post ${index + 1}`,
        })),
      },
    ],
    posts: Array.from({ length: count }, (_, index) => ({
      id: `post-${index + 1}`,
      calendarItemId: `item-${index + 1}`,
      weeklyPlanId: 'week-one',
      sequence: index + 1,
      dependsOn: index === 0 ? [] : [`post-${index}`],
      title: `Post ${index + 1}`,
      brief: 'Demonstrate a real customer workflow',
      format: 'video',
      platforms: ['instagram'],
      dueAt: `2026-10-${13 + index}T20:00:00.000Z`,
    })),
    terms: {
      currency: 'PEN',
      priceMinor: 30000,
      deliverables: [{ format: 'video', platforms: ['instagram'], count }],
      customerRevisionRounds: 1,
      revisionAllowanceScope: 'package',
      turnaroundDays: 2,
      exclusions: ['No social ad spend'],
      addons: [],
      paymentGate: 'none',
      sequentialPolicy: 'predecessor-approved',
    },
  };
}
async function exactReview(
  revision = 'g-one',
  caption = 'Exact caption',
): Promise<CalendarMediaReview> {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(caption));
  return {
    studio: {
      projectId: 'studio-project',
      assetId: 'asset-one',
      revisionId: revision,
      rootHash: hash,
    },
    content: {
      projectId: 'content-project',
      pieceId: 'piece-one',
      revisionId: `content-${revision}`,
      contextRevisionId: 'context-one',
    },
    delivery: {
      deliveryId: `delivery-${revision}`,
      outputId: 'output-one',
      sha256: hash,
      verified: true,
      visibility: 'client_visible',
    },
    caption,
    captionDigest: Array.from(new Uint8Array(bytes), (byte) =>
      byte.toString(16).padStart(2, '0'),
    ).join(''),
    mediaDigest: hash,
  };
}
async function apply(
  state: CalendarPackageState,
  action: CalendarPackageAction,
  role: CalendarActionContext['actor']['role'] = 'operator',
): Promise<CalendarPackageState> {
  return applyCalendarPackageAction(state, action, context(role));
}
async function accepted(input = proposal()): Promise<CalendarPackageState> {
  const state = await createCalendarPackage(input, context());
  return apply(state, { type: 'accept', proposalDigest: state.currentProposalDigest }, 'customer');
}
async function reviewable(
  state: CalendarPackageState,
  postId = 'post-1',
  revision = 'g-one',
): Promise<CalendarPackageState> {
  const review = await exactReview(revision);
  state = await apply(state, {
    type: 'bind-production',
    postId,
    binding: { studio: review.studio, content: review.content, verified: true },
  });
  const blocked = state.posts.find((post) => post.id === postId)!.stage === 'blocked';
  state = await apply(
    state,
    blocked
      ? {
          type: 'retry',
          postId,
          producerId: 'producer-one',
          attemptId: `production-${revision}`,
          reason: 'Correct the requested revision',
        }
      : { type: 'start', postId, producerId: 'producer-one', attemptId: `production-${revision}` },
  );
  return apply(state, { type: 'bind-review', postId, review });
}
async function approved(): Promise<CalendarPackageState> {
  let state = await reviewable(await accepted());
  state = await apply(
    state,
    { type: 'approve', postId: 'post-1', reviewDigest: state.posts[0]!.activeReviewDigest! },
    'customer',
  );
  return state;
}
const configuration = {
  targets: [{ platform: 'instagram' as const, profileId: 'profile-one', accountId: 'account-one' }],
  profileDigest: hash,
  scheduleAt: '2026-10-15T15:00:00.000Z',
  payloadDigest: hash,
};
async function authorized(): Promise<CalendarPackageState> {
  let state = await apply(await approved(), {
    type: 'configure-publication',
    postId: 'post-1',
    configuration,
  });
  return apply(
    state,
    {
      type: 'authorize-publication',
      postId: 'post-1',
      reviewDigest: state.posts[0]!.activeReviewDigest!,
      publicationDigest: state.posts[0]!.publication.digest!,
    },
    'customer',
  );
}

function expectCustomerProjectionPrivacy(view: CalendarPackageCustomerView): void {
  const serialized = JSON.stringify(view);
  for (const secret of [
    'INTERNAL_ONLY',
    'actorId',
    'operator-one',
    'customer-one',
    'agent-one',
    'actionDigest',
    'evidence',
    'producerId',
    'internalCorrections',
    'knownActualCostMinor',
    'realizedMarginMinor',
  ])
    expect(serialized.includes(secret)).toBe(false);
  expect('costs' in view).toBe(false);
  expect('events' in view).toBe(false);
  for (const post of view.posts) {
    expect('binding' in post).toBe(false);
    expect('attempts' in post).toBe(false);
  }
}

describe('calendar proposal contracts', () => {
  test('portable public export provides schemas, templates and transitions', () => {
    expect(typeof createCalendarPackage).toBe('function');
    expect(typeof applyCalendarPackageAction).toBe('function');
    const input = proposal();
    const template = CalendarPackageTemplateSchema.parse({
      id: 'offer-one',
      name: 'Explicit offer',
      description: 'Input-defined commercial terms',
      terms: input.terms,
      periodDays: 7,
    });
    const { terms: _terms, ...details } = input;
    const instantiated = instantiateCalendarPackageProposal(template, {
      ...details,
      terms: { priceMinor: 40000 },
    });
    expect(instantiated.terms.priceMinor).toBe(40000);
    expect(template.terms.priceMinor).toBe(30000);
    expect(() =>
      CalendarPackageTemplateSchema.parse({
        id: 'offer',
        name: 'No fabricated amounts',
        description: 'Invalid',
        periodDays: 7,
      }),
    ).toThrow();
    const { revisionAllowanceScope: _scope, ...defaultTerms } = input.terms;
    expect(
      calendarProposalSchema.parse({ ...input, terms: defaultTerms }).terms.revisionAllowanceScope,
    ).toBe('package');
  });

  test('candidate validates integer money, complete counts, ordered dependencies and private ownership', () => {
    expect(calendarProposalSchema.safeParse(proposal(2)).success).toBe(true);
    const invalidCandidates: CalendarProposal[] = [];
    let invalid = proposal();
    invalid.terms.priceMinor = 1.5;
    invalidCandidates.push(invalid);
    invalid = proposal();
    invalid.terms.priceMinor = Number.MAX_SAFE_INTEGER + 1;
    invalidCandidates.push(invalid);
    invalid = proposal();
    invalid.terms.priceMinor = -1;
    invalidCandidates.push(invalid);
    invalid = proposal();
    invalid.terms.deliverables[0]!.count = 2;
    invalidCandidates.push(invalid);
    invalid = proposal();
    invalid.posts[0]!.dependsOn = ['post-1'];
    invalidCandidates.push(invalid);
    invalid = proposal();
    invalid.posts[0]!.dependsOn = ['missing'];
    invalidCandidates.push(invalid);
    invalid = proposal();
    invalid.posts[0]!.sequence = 2;
    invalidCandidates.push(invalid);
    invalid = proposal();
    invalid.weeklyPlans[0]!.week = '2026-10-13';
    invalidCandidates.push(invalid);
    invalid = proposal();
    invalid.posts[0]!.dueAt = '2026-10-19T12:00:00Z';
    invalidCandidates.push(invalid);
    invalid = proposal();
    invalid.period.start = '2026-02-30';
    invalidCandidates.push(invalid);
    for (const candidate of invalidCandidates)
      expect(calendarProposalSchema.safeParse(candidate).success).toBe(false);
    expect(
      calendarProposalSchema.safeParse({
        ...proposal(),
        ownership: { owner: 'company', visibility: 'public' },
      }).success,
    ).toBe(false);
    expect(
      calendarProposalSchema.safeParse({ ...proposal(), filesystemPath: '/private/project' })
        .success,
    ).toBe(false);
  });

  test('last-day deadline uses Lima date rather than UTC; pinned weeks remain Monday-based', () => {
    const input = proposal();
    input.period = { start: '2026-10-26', end: '2026-10-31' };
    input.weeklyPlans[0]!.week = '2026-10-26';
    input.posts[0]!.dueAt = '2026-11-01T04:59:59.000Z';
    expect(calendarProposalSchema.safeParse(input).success).toBe(true);
    input.posts[0]!.dueAt = '2026-11-01T05:00:00.000Z';
    expect(calendarProposalSchema.safeParse(input).success).toBe(false);
  });

  test('tuple identity keys do not collide when ids contain colons', () => {
    const input = proposal(2);
    input.weeklyPlans = [
      {
        id: 'a:b',
        week: '2026-10-12',
        revision: 1,
        digest: hash,
        items: [{ id: 'c', title: 'First' }],
      },
      {
        id: 'a',
        week: '2026-10-12',
        revision: 1,
        digest: hash,
        items: [{ id: 'b:c', title: 'Second' }],
      },
    ];
    input.posts[0]!.weeklyPlanId = 'a:b';
    input.posts[0]!.calendarItemId = 'c';
    input.posts[1]!.weeklyPlanId = 'a';
    input.posts[1]!.calendarItemId = 'b:c';
    expect(calendarProposalSchema.safeParse(input).success).toBe(true);
  });

  test('public metadata rejects credential URLs and secret fields; verified ID-less businesses are supported', () => {
    for (const url of [
      'http://example.com',
      'https://user:pass@example.com/invoice',
      'https://example.com/?token=secret',
      'https://example.com/?q=signed',
      'https://example.com/#secret',
      'https://127.0.0.1',
      'https://10.1.2.3',
      'https://example.com:444',
    ]) {
      expect(calendarPublicUrlSchema.safeParse(url).success).toBe(false);
    }
    expect(
      calendarPublicUrlSchema.safeParse('https://invoices.example.com/invoice/one').success,
    ).toBe(true);
    const input = proposal();
    input.context = {
      stuff: { appId: 'stuff-app' },
      avileo: {
        origin: 'https://avileo.example.com',
        businessName: 'DEEX',
        storefrontUrl: 'https://store.example.com/deex',
        verifiedAt: at,
      },
    };
    expect(calendarProposalSchema.safeParse(input).success).toBe(true);
    delete input.context.avileo!.storefrontUrl;
    expect(calendarProposalSchema.safeParse(input).success).toBe(false);
    expect(
      calendarProposalSchema.safeParse({
        ...proposal(),
        context: {
          avileo: {
            origin: 'https://avileo.example.com',
            businessId: 'one',
            businessName: 'DEEX',
            verifiedAt: at,
            apiKey: 'secret',
          },
        },
      }).success,
    ).toBe(false);
  });
});

describe('commercial agreement, pure audit and actors', () => {
  test('commercial acceptance never approves media, grants portfolio rights or authorizes publication', async () => {
    const state = await accepted();
    expect(state.acceptances).toHaveLength(1);
    expect(state.posts[0]!.approval).toBeUndefined();
    expect(state.posts[0]!.publication.authorization).toBeUndefined();
    expect(state.portfolioConsents).toHaveLength(0);
    expect(calendarPackageScopeAccepted(state)).toBe(true);
    const started = await apply(state, {
      type: 'start',
      postId: 'post-1',
      producerId: 'producer',
      attemptId: 'attempt-one',
    });
    expect(started.currentProposalDigest).toBe(state.currentProposalDigest);
    expect(await proposalDigest(started.proposalRevisions[0]!.proposal)).toBe(
      state.currentProposalDigest,
    );
    expect(started.acceptances).toEqual(state.acceptances);
    expect(state.posts[0]!.stage).toBe('queued');
    expect(state.events).toHaveLength(2);
    expect(started.events.slice(0, 2)).toEqual(state.events);
    expect(started.events[2]!.action).toEqual({
      type: 'start',
      postId: 'post-1',
      producerId: 'producer',
      attemptId: 'attempt-one',
    });
  });

  test('unaccepted and stale scope cannot start; pending amendments pause only new fulfillment', async () => {
    const draft = await createCalendarPackage(proposal(), context());
    await expect(
      apply(draft, { type: 'start', postId: 'post-1', producerId: 'one', attemptId: 'attempt' }),
    ).rejects.toThrow('not been accepted');
    await expect(
      apply(draft, { type: 'accept', proposalDigest: 'b'.repeat(64) }, 'customer'),
    ).rejects.toThrow('no longer current');
    const state = await approved();
    const amended = proposal();
    amended.terms.priceMinor += 100;
    const pending = await apply(state, {
      type: 'amend',
      proposal: amended,
      reason: 'Price-only adjustment',
    });
    expect(calendarPackageScopeAccepted(pending)).toBe(false);
    expect(pending.posts[0]!.approval).toEqual(state.posts[0]!.approval);
    const next = await apply(
      pending,
      { type: 'accept', proposalDigest: pending.currentProposalDigest },
      'customer',
    );
    expect(next.acceptances).toHaveLength(2);
    expect(next.acceptances[1]!.kind).toBe('amendment');
    expect(next.posts[0]!.approval).toEqual(state.posts[0]!.approval);
  });

  test('all customer decisions reject agents and cross-client actors, including actor spoofing', async () => {
    const draft = await createCalendarPackage(proposal(), context());
    await expect(
      apply(draft, { type: 'accept', proposalDigest: draft.currentProposalDigest }, 'agent'),
    ).rejects.toThrow('not authorized');
    const wrong = context('customer');
    wrong.actor.clientId = 'client-other';
    await expect(
      applyCalendarPackageAction(
        draft,
        { type: 'accept', proposalDigest: draft.currentProposalDigest },
        wrong,
      ),
    ).rejects.toThrow('not authorized');
    await expect(
      applyCalendarPackageAction(
        draft,
        {
          type: 'accept',
          proposalDigest: draft.currentProposalDigest,
          actor: { role: 'customer' },
        } as unknown as CalendarPackageAction,
        context('agent'),
      ),
    ).rejects.toThrow();
    const state = await approved();
    for (const action of [
      { type: 'approve', postId: 'post-1', reviewDigest: state.posts[0]!.activeReviewDigest! },
      {
        type: 'request-changes',
        postId: 'post-1',
        reviewDigest: state.posts[0]!.activeReviewDigest!,
        comment: 'Revise',
      },
      { type: 'portfolio-consent', granted: true, proposalDigest: state.currentProposalDigest },
      { type: 'revoke-publication', postId: 'post-1', reason: 'Stop' },
    ] as CalendarPackageAction[])
      await expect(apply(state, action, 'agent')).rejects.toThrow('not authorized');
  });

  test('portfolio rights are an explicit reversible decision, independent of acceptance and media approval', async () => {
    const original = await accepted();
    let state = await apply(
      original,
      { type: 'portfolio-consent', granted: true, proposalDigest: original.currentProposalDigest },
      'customer',
    );
    state = await apply(
      state,
      { type: 'portfolio-consent', granted: false, proposalDigest: original.currentProposalDigest },
      'customer',
    );
    expect(state.portfolioConsents.map((consent) => consent.granted)).toEqual([true, false]);
    expect(state.acceptances).toEqual(original.acceptances);
    expect(state.posts[0]!.approval).toBeUndefined();
    expect(state.posts[0]!.publication.authorization).toBeUndefined();
  });

  test('duplicate event IDs and failed actions never append history or mutate input', async () => {
    const state = await accepted();
    const input = JSON.stringify(state);
    const duplicated = context();
    duplicated.eventId = state.events[0]!.eventId;
    await expect(
      applyCalendarPackageAction(
        state,
        { type: 'start', postId: 'post-1', producerId: 'one', attemptId: 'attempt' },
        duplicated,
      ),
    ).rejects.toBeInstanceOf(CalendarDomainError);
    await expect(
      apply(state, {
        type: 'deliver',
        postId: 'post-1',
        reviewDigest: hash,
        evidence: 'Not approved',
      }),
    ).rejects.toThrow();
    expect(JSON.stringify(state)).toBe(input);
  });

  test('content amendments invalidate effective approval but preserve review and decisions', async () => {
    const state = await authorized();
    const amendment = proposal();
    amendment.posts[0]!.brief = 'Different required content';
    const next = await apply(state, {
      type: 'amend',
      proposal: amendment,
      reason: 'Changed brief',
    });
    expect(next.posts[0]!.approval).toBeUndefined();
    expect(next.posts[0]!.activeReviewDigest).toBeUndefined();
    expect(next.posts[0]!.publication.authorization).toBeUndefined();
    expect(next.posts[0]!.reviews).toEqual(state.posts[0]!.reviews);
    expect(next.posts[0]!.decisions).toEqual(state.posts[0]!.decisions);
    expect(next.posts[0]!.publication.authorizations).toEqual(
      state.posts[0]!.publication.authorizations,
    );
    const acceptedAmendment = await apply(
      next,
      { type: 'accept', proposalDigest: next.currentProposalDigest },
      'customer',
    );
    expect(acceptedAmendment.posts[0]!.approval).toBeUndefined();
  });

  test('delivered posts cannot disappear, be rebound or be rewritten by an amendment', async () => {
    let state = await reviewable(await accepted(proposal(2)));
    state = await apply(
      state,
      { type: 'approve', postId: 'post-1', reviewDigest: state.posts[0]!.activeReviewDigest! },
      'customer',
    );
    state = await apply(state, {
      type: 'deliver',
      postId: 'post-1',
      reviewDigest: state.posts[0]!.activeReviewDigest!,
      evidence: 'Delivered exact output',
    });
    const changed = proposal(2);
    changed.posts[0]!.title = 'Rewrite';
    await expect(
      apply(state, { type: 'amend', proposal: changed, reason: 'Invalid rewrite' }),
    ).rejects.toThrow('delivered post');
    const removed = proposal(2);
    removed.posts.shift();
    removed.posts[0]!.sequence = 1;
    removed.posts[0]!.dependsOn = [];
    removed.weeklyPlans[0]!.items.shift();
    removed.terms.deliverables[0]!.count = 1;
    await expect(
      apply(state, { type: 'amend', proposal: removed, reason: 'Invalid drop' }),
    ).rejects.toThrow('delivered post');
    const changedPrice = proposal(2);
    changedPrice.terms.priceMinor = 32000;
    const valid = await apply(state, {
      type: 'amend',
      proposal: changedPrice,
      reason: 'Price only',
    });
    expect(valid.posts[0]!.delivery).toEqual(state.posts[0]!.delivery);
  });
});

describe('sequential fulfillment and exact review', () => {
  test('predecessor and one-active-job locks reject out-of-order production', async () => {
    let state = await accepted(proposal(3));
    await expect(
      apply(state, { type: 'start', postId: 'post-2', producerId: 'one', attemptId: 'skip' }),
    ).rejects.toThrow('predecessor');
    state = await apply(state, {
      type: 'start',
      postId: 'post-1',
      producerId: 'one',
      attemptId: 'first',
    });
    await expect(
      apply(state, { type: 'start', postId: 'post-2', producerId: 'two', attemptId: 'second' }),
    ).rejects.toThrow('Another production');
    state = await apply(state, { type: 'block', postId: 'post-1', reason: 'Provider needs retry' });
    state = await apply(state, {
      type: 'retry',
      postId: 'post-1',
      producerId: 'one',
      attemptId: 'first-retry',
      reason: 'Resolved',
    });
    expect(state.posts[0]!.attempts.map((attempt) => attempt.status)).toEqual([
      'blocked',
      'in-production',
    ]);
    const review = await exactReview();
    state = await apply(state, {
      type: 'bind-production',
      postId: 'post-1',
      binding: { studio: review.studio, content: review.content, verified: true },
    });
    state = await apply(state, { type: 'bind-review', postId: 'post-1', review });
    await expect(
      apply(state, {
        type: 'start',
        postId: 'post-2',
        producerId: 'one',
        attemptId: 'still-locked',
      }),
    ).rejects.toThrow('predecessor');
    state = await apply(
      state,
      { type: 'approve', postId: 'post-1', reviewDigest: state.posts[0]!.activeReviewDigest! },
      'customer',
    );
    state = await apply(state, {
      type: 'start',
      postId: 'post-2',
      producerId: 'two',
      attemptId: 'second',
    });
    expect(state.posts[1]!.stage).toBe('in-production');
  });

  test('delivered-predecessor policy does not unlock on editorial approval alone', async () => {
    const input = proposal(2);
    input.terms.sequentialPolicy = 'predecessor-delivered';
    let state = await reviewable(await accepted(input));
    state = await apply(
      state,
      { type: 'approve', postId: 'post-1', reviewDigest: state.posts[0]!.activeReviewDigest! },
      'customer',
    );
    await expect(
      apply(state, { type: 'start', postId: 'post-2', producerId: 'two', attemptId: 'second' }),
    ).rejects.toThrow('predecessor');
    state = await apply(state, {
      type: 'deliver',
      postId: 'post-1',
      reviewDigest: state.posts[0]!.activeReviewDigest!,
      evidence: 'Customer delivery',
    });
    state = await apply(state, {
      type: 'start',
      postId: 'post-2',
      producerId: 'two',
      attemptId: 'second',
    });
    expect(state.posts[1]!.stage).toBe('in-production');
  });

  test('review requires verified visible delivery, exact pointers and exact caption/media bytes', async () => {
    const review = await exactReview('g-ab620d7abc');
    expect(await reviewDigest(review)).toHaveLength(64);
    expect(
      calendarReviewSchema.safeParse({
        ...review,
        delivery: { ...review.delivery, visibility: 'internal' },
      }).success,
    ).toBe(false);
    expect(
      calendarReviewSchema.safeParse({
        ...review,
        delivery: { ...review.delivery, verified: false },
      }).success,
    ).toBe(false);
    await expect(reviewDigest({ ...review, caption: 'Changed caption' })).rejects.toThrow('hashes');
    await expect(reviewDigest({ ...review, mediaDigest: 'b'.repeat(64) })).rejects.toThrow(
      'hashes',
    );
    let state = await accepted();
    state = await apply(state, {
      type: 'start',
      postId: 'post-1',
      producerId: 'one',
      attemptId: 'attempt',
    });
    await expect(apply(state, { type: 'bind-review', postId: 'post-1', review })).rejects.toThrow(
      'production pointers',
    );
    state = await apply(state, {
      type: 'bind-production',
      postId: 'post-1',
      binding: { studio: review.studio, content: review.content, verified: true },
    });
    await expect(
      apply(state, {
        type: 'bind-review',
        postId: 'post-1',
        review: { ...review, studio: { ...review.studio, revisionId: 'g-other' } },
      }),
    ).rejects.toThrow('production pointers');
  });

  test('customer changes consume one round; internal corrections do not; amendment grants additional allowance', async () => {
    let state = await reviewable(await accepted());
    const firstDigest = state.posts[0]!.activeReviewDigest!;
    state = await apply(
      state,
      {
        type: 'comment',
        postId: 'post-1',
        reviewDigest: firstDigest,
        comment: 'Please explain the wording',
      },
      'customer',
    );
    expect(state.posts[0]!.customerRevisionRoundsUsed).toBe(0);
    state = await apply(
      state,
      {
        type: 'request-changes',
        postId: 'post-1',
        reviewDigest: firstDigest,
        comment: 'Change wording',
      },
      'customer',
    );
    expect(state.posts[0]!.customerRevisionRoundsUsed).toBe(1);
    await expect(
      apply(
        state,
        {
          type: 'request-changes',
          postId: 'post-1',
          reviewDigest: firstDigest,
          comment: 'Repeated',
        },
        'customer',
      ),
    ).rejects.toThrow();
    state = await apply(state, {
      type: 'internal-correction',
      postId: 'post-1',
      reason: 'Fix internal rendering defect',
    });
    expect(state.posts[0]!.customerRevisionRoundsUsed).toBe(1);
    // Binding changed pointers returns a blocked post to queued; either path still needs accepted scope.
    state = await reviewable(state, 'post-1', 'g-two');
    const secondDigest = state.posts[0]!.activeReviewDigest!;
    await expect(
      apply(state, { type: 'approve', postId: 'post-1', reviewDigest: firstDigest }, 'customer'),
    ).rejects.toThrow('no longer current');
    await expect(
      apply(
        state,
        {
          type: 'request-changes',
          postId: 'post-1',
          reviewDigest: secondDigest,
          comment: 'One more round',
        },
        'customer',
      ),
    ).rejects.toThrow('allowance is exhausted');
    const amendment = proposal();
    amendment.terms.customerRevisionRounds = 2;
    state = await apply(state, { type: 'amend', proposal: amendment, reason: 'Additional round' });
    await expect(
      apply(
        state,
        {
          type: 'request-changes',
          postId: 'post-1',
          reviewDigest: secondDigest,
          comment: 'Not yet accepted',
        },
        'customer',
      ),
    ).rejects.toThrow('allowance is exhausted');
    state = await apply(
      state,
      { type: 'accept', proposalDigest: state.currentProposalDigest },
      'customer',
    );
    state = await apply(
      state,
      {
        type: 'request-changes',
        postId: 'post-1',
        reviewDigest: secondDigest,
        comment: 'Included additional round',
      },
      'customer',
    );
    expect(state.posts[0]!.customerRevisionRoundsUsed).toBe(2);
    expect(state.posts[0]!.reviews).toHaveLength(2);
  });

  test('new review invalidates approval and publication, retaining old review decisions', async () => {
    let state = await authorized();
    const oldDigest = state.posts[0]!.activeReviewDigest!;
    state = await apply(state, {
      type: 'internal-correction',
      postId: 'post-1',
      reason: 'Exact media changed',
    });
    state = await reviewable(state, 'post-1', 'g-new');
    expect(state.posts[0]!.approval).toBeUndefined();
    expect(state.posts[0]!.publication.authorization).toBeUndefined();
    expect(state.posts[0]!.reviews).toHaveLength(2);
    expect(
      state.posts[0]!.decisions.some(
        (decision) => decision.digest === oldDigest && decision.kind === 'approve',
      ),
    ).toBe(true);
  });
});

describe('publication permission and receipt reconciliation', () => {
  test('account/schedule changes revoke publication consent without rewriting editorial approval', async () => {
    const state = await authorized();
    const changed = { ...configuration, scheduleAt: '2026-10-16T15:00:00.000Z' };
    const next = await apply(state, {
      type: 'configure-publication',
      postId: 'post-1',
      configuration: changed,
    });
    expect(next.posts[0]!.approval).toEqual(state.posts[0]!.approval);
    expect(next.posts[0]!.publication.authorization).toBeUndefined();
    await expect(
      apply(
        next,
        {
          type: 'authorize-publication',
          postId: 'post-1',
          reviewDigest: next.posts[0]!.activeReviewDigest!,
          publicationDigest: await publicationDigest(configuration),
        },
        'customer',
      ),
    ).rejects.toThrow('no longer current');
    await expect(
      apply(next, {
        type: 'record-publication',
        postId: 'post-1',
        attemptId: 'publish',
        status: 'submitted',
        evidence: 'Provider submit',
      }),
    ).rejects.toThrow('explicit publication consent');
  });

  test('unknown outcome cannot be resubmitted; reconciliation preserves attempt identity', async () => {
    let state = await authorized();
    state = await apply(state, {
      type: 'record-publication',
      postId: 'post-1',
      attemptId: 'publish-one',
      status: 'submitted',
      evidence: 'Provider request',
    });
    state = await apply(state, {
      type: 'record-publication',
      postId: 'post-1',
      attemptId: 'publish-one',
      status: 'uncertain',
      evidence: 'Connection closed before response',
    });
    await expect(
      apply(state, {
        type: 'record-publication',
        postId: 'post-1',
        attemptId: 'publish-two',
        status: 'submitted',
        retryOf: 'publish-one',
        evidence: 'Unsafe retry',
      }),
    ).rejects.toThrow('unknown outcomes');
    await expect(
      apply(state, {
        type: 'record-publication',
        postId: 'post-1',
        attemptId: 'publish-one',
        status: 'submitted',
        evidence: 'Unsafe second submit',
      }),
    ).rejects.toThrow('transition');
    state = await apply(state, {
      type: 'reconcile-publication',
      postId: 'post-1',
      attemptId: 'publish-one',
      status: 'published',
      externalId: 'external-one',
      url: 'https://social.example.com/post/one',
      evidence: 'Provider lookup found exact receipt',
    });
    expect(state.posts[0]!.publication.attempts).toHaveLength(1);
    expect(
      state.posts[0]!.publication.attempts[0]!.receipts.map((receipt) => receipt.status),
    ).toEqual(['submitted', 'uncertain', 'published']);
    expect(state.posts[0]!.stage).toBe('approved');
    state = await apply(state, {
      type: 'deliver',
      postId: 'post-1',
      reviewDigest: state.posts[0]!.activeReviewDigest!,
      evidence: 'Independent customer handoff',
    });
    expect(state.posts[0]!.stage).toBe('delivered');
  });

  test('definitive failure needs explicit retryOf and delivery does not imply social success', async () => {
    let state = await authorized();
    state = await apply(state, {
      type: 'record-publication',
      postId: 'post-1',
      attemptId: 'publish-one',
      status: 'scheduled',
      evidence: 'Provider schedule receipt',
    });
    state = await apply(state, {
      type: 'record-publication',
      postId: 'post-1',
      attemptId: 'publish-one',
      status: 'failed',
      evidence: 'Provider rejected job definitively',
    });
    await expect(
      apply(state, {
        type: 'record-publication',
        postId: 'post-1',
        attemptId: 'publish-two',
        status: 'submitted',
        evidence: 'Retry without acknowledgement',
      }),
    ).rejects.toThrow('explicit retryOf');
    state = await apply(state, {
      type: 'record-publication',
      postId: 'post-1',
      attemptId: 'publish-two',
      status: 'submitted',
      retryOf: 'publish-one',
      evidence: 'Explicit retry',
    });
    state = await apply(state, {
      type: 'deliver',
      postId: 'post-1',
      reviewDigest: state.posts[0]!.activeReviewDigest!,
      evidence: 'Customer received output',
    });
    expect(state.posts[0]!.stage).toBe('delivered');
    expect(state.posts[0]!.publication.attempts[1]!.status).toBe('submitted');
  });

  test('reconciliation records historical facts after revocation without allowing another submit', async () => {
    let state = await authorized();
    state = await apply(state, {
      type: 'record-publication',
      postId: 'post-1',
      attemptId: 'pending-attempt',
      status: 'submitted',
      evidence: 'Provider acknowledged submission',
    });
    state = await apply(state, {
      type: 'record-publication',
      postId: 'post-1',
      attemptId: 'pending-attempt',
      status: 'pending',
      evidence: 'Provider still processing',
    });
    state = await apply(
      state,
      { type: 'revoke-publication', postId: 'post-1', reason: 'Stop future submissions' },
      'customer',
    );
    state = await apply(state, {
      type: 'reconcile-publication',
      postId: 'post-1',
      attemptId: 'pending-attempt',
      status: 'published',
      externalId: 'historical-publication',
      evidence: 'Lookup confirms original already-submitted item',
    });
    expect(state.posts[0]!.publication.authorization).toBeUndefined();
    expect(state.posts[0]!.publication.attempts[0]!.status).toBe('published');
    await expect(
      apply(state, {
        type: 'record-publication',
        postId: 'post-1',
        attemptId: 'new-attempt',
        status: 'submitted',
        evidence: 'Not permitted',
      }),
    ).rejects.toThrow('explicit publication consent');
  });
});

describe('commercial accounting, unknown costs and privacy', () => {
  test('invoice paid does not prove collection; only human-attested payments unlock payment gates', async () => {
    const input = proposal();
    input.terms.paymentGate = 'deposit';
    input.terms.depositMinor = 10000;
    let state = await accepted(input);
    const invoice = {
      id: 'invoice-one',
      status: 'paid' as const,
      amountMinor: 30000,
      currency: 'PEN',
      url: 'https://invoices.example.com/one',
      evidence: 'Operator external accounting note',
    };
    await expect(apply(state, { type: 'record-invoice', invoice }, 'agent')).rejects.toThrow(
      'not authorized',
    );
    state = await apply(state, { type: 'record-invoice', invoice });
    await expect(
      apply(state, { type: 'start', postId: 'post-1', producerId: 'one', attemptId: 'attempt' }),
    ).rejects.toThrow('payment gate');
    const payment = {
      id: 'payment-one',
      invoiceId: 'invoice-one',
      kind: 'collection' as const,
      status: 'pending' as const,
      amountMinor: 10000,
      currency: 'PEN',
      evidence: 'Awaiting external confirmation',
    };
    state = await apply(state, { type: 'record-payment', payment });
    await expect(
      apply(
        state,
        { type: 'record-payment', payment: { ...payment, status: 'confirmed' } },
        'agent',
      ),
    ).rejects.toThrow('not authorized');
    expect(calendarPackageReport(state, { at }).confirmedCollectedNetMinor).toBe(0);
    state = await apply(state, {
      type: 'record-payment',
      payment: { ...payment, status: 'confirmed', evidence: 'Human checked external settlement' },
    });
    expect(calendarPackageReport(state, { at }).confirmedCollectedNetMinor).toBe(10000);
    await expect(
      apply(state, { type: 'record-payment', payment: { ...payment, status: 'confirmed' } }),
    ).rejects.toThrow('pending payment');
    state = await apply(state, {
      type: 'start',
      postId: 'post-1',
      producerId: 'one',
      attemptId: 'attempt',
    });
    expect(state.posts[0]!.stage).toBe('in-production');
    await expect(
      apply(state, {
        type: 'record-payment',
        payment: { ...payment, id: 'wrong-currency', currency: 'USD', status: 'confirmed' },
      }),
    ).rejects.toThrow('currency');
    await expect(
      apply(state, {
        type: 'record-payment',
        payment: {
          ...payment,
          id: 'refund',
          kind: 'refund',
          amountMinor: 10001,
          status: 'confirmed',
        },
      }),
    ).rejects.toThrow('refunds');
  });

  test('package quota is shared across posts; explicit post quota is independent', async () => {
    for (const scope of ['package', 'post'] as const) {
      const input = proposal(2);
      input.terms.revisionAllowanceScope = scope;
      let state = await reviewable(await accepted(input));
      state = await apply(
        state,
        {
          type: 'request-changes',
          postId: 'post-1',
          reviewDigest: state.posts[0]!.activeReviewDigest!,
          comment: 'Use first allowance',
        },
        'customer',
      );
      state = await reviewable(state, 'post-1', `g-${scope}-corrected`);
      state = await apply(
        state,
        { type: 'approve', postId: 'post-1', reviewDigest: state.posts[0]!.activeReviewDigest! },
        'customer',
      );
      state = await reviewable(state, 'post-2', `g-${scope}-second`);
      const change: CalendarPackageAction = {
        type: 'request-changes',
        postId: 'post-2',
        reviewDigest: state.posts[1]!.activeReviewDigest!,
        comment: 'Second post allowance',
      };
      if (scope === 'package') {
        await expect(apply(state, change, 'customer')).rejects.toThrow('allowance is exhausted');
        expect(calendarPackageReport(state, { at }).customerRevisionRoundsRemaining).toBe(0);
        const invalidAmendment = proposal(2);
        invalidAmendment.terms.customerRevisionRounds = 0;
        await expect(
          apply(state, {
            type: 'amend',
            proposal: invalidAmendment,
            reason: 'Cannot erase consumed quota',
          }),
        ).rejects.toThrow('consumed package');
      } else {
        state = await apply(state, change, 'customer');
        const report = calendarPackageReport(state, { at });
        expect(report.customerRevisionRoundsUsed).toBe(2);
        expect(report.customerRevisionRoundsRemaining).toBeNull();
        expect(report.postRevisionAllowances.map((item) => item.remaining)).toEqual([0, 0]);
      }
    }
  });

  test('unknown provider costs are null, explicit cost records replace estimates without double counting', async () => {
    let state = await accepted();
    let report = calendarPackageReport(state, { at });
    expect(report.actualCostMinor).toBeNull();
    expect(report.estimatedCostMinor).toBeNull();
    expect(report.realizedMarginMinor).toBeNull();
    expect(report.unknownProviderPostIds).toEqual(['post-1']);
    const cost = {
      id: 'provider-one',
      postId: 'post-1',
      kind: 'provider' as const,
      status: 'unknown' as const,
      amountMinor: null,
      currency: 'PEN',
      evidence: 'Provider cost not supplied',
    };
    state = await apply(state, { type: 'record-cost', cost }, 'agent');
    report = calendarPackageReport(state, { at });
    expect(report.unknownCostIds).toEqual(['provider-one']);
    expect(report.projectedMarginMinor).toBeNull();
    await expect(
      apply(state, { type: 'record-cost', cost: { ...cost, amountMinor: 0 } }),
    ).rejects.toThrow();
    state = await apply(state, {
      type: 'record-cost',
      cost: { ...cost, status: 'estimated', amountMinor: 5000, evidence: 'Explicit estimate' },
    });
    report = calendarPackageReport(state, { at });
    expect(report.estimatedCostMinor).toBe(5000);
    expect(report.actualCostMinor).toBeNull();
    expect(report.projectedMarginMinor).toBe(25000);
    state = await apply(state, {
      type: 'record-cost',
      cost: { ...cost, status: 'actual', amountMinor: 5500, evidence: 'Actual external amount' },
    });
    report = calendarPackageReport(state, { at });
    expect(report.estimatedCostMinor).toBe(5500);
    expect(report.actualCostMinor).toBe(5500);
    expect(report.knownActualCostMinor).toBe(5500);
    expect(state.costs).toHaveLength(3);
    await expect(
      apply(state, { type: 'record-cost', cost: { ...cost, status: 'actual', amountMinor: 5500 } }),
    ).rejects.toThrow('Cost updates');
  });

  test('safe totals reject overflow while explicitly attested zero costs remain known', async () => {
    let state = await accepted();
    const payment = {
      id: 'large-one',
      kind: 'collection' as const,
      status: 'confirmed' as const,
      amountMinor: Number.MAX_SAFE_INTEGER,
      currency: 'PEN',
      evidence: 'Human attestation',
    };
    state = await apply(state, { type: 'record-payment', payment });
    await expect(
      apply(state, {
        type: 'record-payment',
        payment: { ...payment, id: 'overflow', amountMinor: 1 },
      }),
    ).rejects.toThrow('safe integer');
    state = await apply(state, {
      type: 'record-cost',
      cost: {
        id: 'zero',
        postId: 'post-1',
        kind: 'provider',
        status: 'actual',
        amountMinor: 0,
        currency: 'PEN',
        evidence: 'Explicitly no provider charge',
      },
    });
    expect(calendarPackageReport(state, { at }).actualCostMinor).toBe(0);
  });

  test('customer view retains exact decision pins and consent history without internal financial/operational payloads', async () => {
    let state = await authorized();
    state = await apply(state, {
      type: 'record-cost',
      cost: {
        id: 'internal-cost',
        postId: 'post-1',
        kind: 'labor',
        status: 'actual',
        amountMinor: 12345,
        currency: 'PEN',
        evidence: 'INTERNAL_ONLY_COST_NOTE',
      },
    });
    state = await apply(state, {
      type: 'record-invoice',
      invoice: {
        id: 'invoice',
        status: 'issued',
        amountMinor: 30000,
        currency: 'PEN',
        url: 'https://invoices.example.com/one',
        evidence: 'INTERNAL_ONLY_INVOICE_NOTE',
      },
    });
    const view = calendarPackageCustomerView(state);
    expect(view.revision).toBe(state.revision);
    expect(view.currentProposalDigest).toBe(state.currentProposalDigest);
    expect(view.posts[0]!.activeReviewDigest).toBe(state.posts[0]!.activeReviewDigest);
    expect(view.posts[0]!.reviews[0]!.review).toEqual(state.posts[0]!.reviews[0]!.review);
    expect(view.posts[0]!.publication.authorizations).toHaveLength(1);
    const serialized = JSON.stringify(view);
    for (const secret of [
      'INTERNAL_ONLY',
      'internal-cost',
      'actorId',
      'operator-one',
      'actionDigest',
      'providerId',
      'knownActualCostMinor',
      'realizedMarginMinor',
      'internalCorrections',
      'producerId',
    ])
      expect(serialized.includes(secret)).toBe(false);
    expect('costs' in view).toBe(false);
    expect('events' in view).toBe(false);
    expect('binding' in view.posts[0]!).toBe(false);
  });

  test('revision requests fail closed when the accepted proposal allowance cannot be resolved', async () => {
    const state = await reviewable(await accepted());
    for (const { acceptances, message } of [
      {
        acceptances: [],
        message: 'Post has no accepted revision allowance',
      },
      {
        acceptances: state.acceptances.map((acceptance) => ({
          ...acceptance,
          proposalDigest: hash,
        })),
        message: 'Acceptance refers to an unknown proposal',
      },
    ]) {
      const unresolved = { ...state, acceptances };
      const before = structuredClone(unresolved);
      await expect(
        apply(
          unresolved,
          {
            type: 'request-changes',
            postId: 'post-1',
            reviewDigest: state.posts[0]!.activeReviewDigest!,
            comment: 'Request needs a real accepted allowance',
          },
          'customer',
        ),
      ).rejects.toThrow(message);
      expect(unresolved).toEqual(before);
    }
  });
});

describe('customer projections across consent, publication and accounting', () => {
  test('portfolio grant and revoke remain separate from acceptance and disclose no actors', async () => {
    let state = await accepted();
    const digest = state.currentProposalDigest;
    state = await apply(
      state,
      { type: 'portfolio-consent', granted: true, proposalDigest: digest },
      'customer',
    );
    const granted = calendarPackageCustomerView(state);
    expect(granted.portfolioConsents).toEqual([{ granted: true, proposalDigest: digest, at }]);
    expectCustomerProjectionPrivacy(granted);
    state = await apply(
      state,
      { type: 'portfolio-consent', granted: false, proposalDigest: digest },
      'customer',
    );
    const revoked = calendarPackageCustomerView(state);
    expect(revoked.portfolioConsents).toEqual([
      { granted: true, proposalDigest: digest, at },
      { granted: false, proposalDigest: digest, at },
    ]);
    expect(revoked.acceptances).toEqual(granted.acceptances);
    expect(revoked.scopeAccepted).toBe(true);
    expectCustomerProjectionPrivacy(revoked);
  });

  test('pending and published receipt histories expose only public status and optional receipt identity', async () => {
    for (const withUrl of [false, true]) {
      let state = await authorized();
      const reviewDigest = state.posts[0]!.activeReviewDigest!;
      const publicationDigest = state.posts[0]!.publication.digest!;
      state = await apply(state, {
        type: 'record-publication',
        postId: 'post-1',
        attemptId: 'public-attempt',
        status: 'submitted',
        evidence: 'INTERNAL_ONLY_PROVIDER_REQUEST',
      });
      state = await apply(state, {
        type: 'record-publication',
        postId: 'post-1',
        attemptId: 'public-attempt',
        status: 'pending',
        evidence: 'INTERNAL_ONLY_PROVIDER_PENDING',
      });
      const pending = calendarPackageCustomerView(state);
      const initialReceipts = [
        { status: 'submitted', at },
        { status: 'pending', at },
      ];
      expect(pending.posts[0]!.publication.attempts).toEqual([
        {
          id: 'public-attempt',
          reviewDigest,
          publicationDigest,
          status: 'pending',
          receipts: initialReceipts,
        },
      ]);
      expectCustomerProjectionPrivacy(pending);
      state = await apply(
        state,
        { type: 'revoke-publication', postId: 'post-1', reason: 'INTERNAL_ONLY_REVOKE_NOTE' },
        'customer',
      );
      const publicIdentity = {
        externalId: 'external-publication',
        ...(withUrl ? { url: 'https://social.example.com/post/customer' } : {}),
      };
      state = await apply(state, {
        type: 'reconcile-publication',
        postId: 'post-1',
        attemptId: 'public-attempt',
        status: 'published',
        ...publicIdentity,
        evidence: 'INTERNAL_ONLY_PROVIDER_LOOKUP',
      });
      state = await apply(state, {
        type: 'deliver',
        postId: 'post-1',
        reviewDigest,
        evidence: 'INTERNAL_ONLY_DELIVERY_NOTE',
      });
      const published = calendarPackageCustomerView(state);
      expect(published.posts[0]!.stage).toBe('delivered');
      expect(published.posts[0]!.delivery).toEqual({ digest: reviewDigest, at });
      expect(published.posts[0]!.publication.authorization).toBeUndefined();
      expect(published.posts[0]!.publication.authorizations).toEqual([
        { granted: true, reviewDigest, publicationDigest, at },
        { granted: false, at },
      ]);
      expect(published.posts[0]!.publication.attempts).toEqual([
        {
          id: 'public-attempt',
          reviewDigest,
          publicationDigest,
          status: 'published',
          ...publicIdentity,
          receipts: [...initialReceipts, { status: 'published', at, ...publicIdentity }],
        },
      ]);
      expectCustomerProjectionPrivacy(published);
    }
  });

  test('external confirmed payment history retains customer accounting facts but hides settlement evidence and costs', async () => {
    let state = await accepted();
    const invoice = {
      id: 'external-invoice',
      status: 'issued' as const,
      amountMinor: 30000,
      currency: 'PEN',
      url: 'https://invoices.example.com/customer',
    };
    state = await apply(state, {
      type: 'record-invoice',
      invoice: { ...invoice, evidence: 'INTERNAL_ONLY_INVOICE_NOTE' },
    });
    const payment = {
      id: 'external-payment',
      invoiceId: invoice.id,
      kind: 'collection' as const,
      amountMinor: 10000,
      currency: 'PEN',
      url: 'https://payments.example.com/customer',
    };
    state = await apply(state, {
      type: 'record-payment',
      payment: { ...payment, status: 'pending', evidence: 'INTERNAL_ONLY_PENDING_SETTLEMENT' },
    });
    state = await apply(state, {
      type: 'record-payment',
      payment: { ...payment, status: 'confirmed', evidence: 'INTERNAL_ONLY_HUMAN_CONFIRMATION' },
    });
    state = await apply(state, {
      type: 'record-cost',
      cost: {
        id: 'INTERNAL_ONLY_PROVIDER_COST',
        postId: 'post-1',
        kind: 'provider',
        status: 'actual',
        amountMinor: 5500,
        currency: 'PEN',
        evidence: 'INTERNAL_ONLY_PROVIDER_BILL',
      },
    });
    const view = calendarPackageCustomerView(state);
    expect(view.invoices).toEqual([{ ...invoice, at }]);
    expect(view.payments).toEqual([
      { ...payment, status: 'pending', at },
      { ...payment, status: 'confirmed', at },
    ]);
    expect(calendarPackageReport(state, { at }).confirmedCollectedNetMinor).toBe(10000);
    expect(view.timeline.map((event) => event.type)).toEqual(
      state.events.map((event) => event.type),
    );
    expectCustomerProjectionPrivacy(view);
  });
});

function formatProposal(format: CalendarProposal['posts'][number]['format']): CalendarProposal {
  const input = proposal();
  input.posts[0]!.format = format;
  input.terms.deliverables[0]!.format = format;
  return input;
}

function textBinding(state: CalendarPackageState): CalendarTextProductionBinding {
  const snapshot = state.proposalRevisions[state.proposalRevisions.length - 1]!.proposal;
  const post = snapshot.posts[0]!;
  const weekly = snapshot.weeklyPlans.find((plan) => plan.id === post.weeklyPlanId)!;
  return {
    kind: 'text',
    verified: true,
    weeklyPlanId: weekly.id,
    calendarItemId: post.calendarItemId,
    calendarRevision: weekly.revision,
    calendarDigest: weekly.digest,
  };
}

async function textReview(caption = 'Texto exacto: café ☕'): Promise<CalendarTextReview> {
  const media = await exactReview('g-text', caption);
  return { kind: 'text', caption: media.caption, captionDigest: media.captionDigest };
}

async function beginFormatReview(
  state: CalendarPackageState,
  review: CalendarMediaReview | CalendarTextReview,
  attemptId: string,
): Promise<CalendarPackageState> {
  state = await apply(state, {
    type: 'bind-production',
    postId: 'post-1',
    binding:
      review.kind === 'text'
        ? textBinding(state)
        : { studio: review.studio, content: review.content, verified: true },
  });
  return apply(
    state,
    state.posts[0]!.stage === 'blocked'
      ? {
          type: 'retry',
          postId: 'post-1',
          producerId: 'writer',
          attemptId,
          reason: 'Correct content',
        }
      : { type: 'start', postId: 'post-1', producerId: 'writer', attemptId },
  );
}

async function carouselReview(): Promise<CalendarMediaReview> {
  const review = await exactReview();
  review.additionalMedia = [
    { ...review.delivery, outputId: 'slide-2', sha256: 'b'.repeat(64) },
    { ...review.delivery, outputId: 'slide-3', sha256: 'c'.repeat(64) },
  ];
  review.mediaDigest = await calendarDigest([
    review.delivery.sha256,
    ...review.additionalMedia.map((pin) => pin.sha256),
  ]);
  return review;
}

describe('complete calendar format fulfillment', () => {
  test('legacy single-media digests are unchanged and image/video/story accept exactly one primary', async () => {
    const review = await exactReview();
    expect(await reviewDigest(review)).toBe(await calendarDigest(review));
    for (const format of ['image', 'video', 'story'] as const) {
      let state = await beginFormatReview(
        await accepted(formatProposal(format)),
        review,
        `single-${format}`,
      );
      await expect(
        apply(state, {
          type: 'bind-review',
          postId: 'post-1',
          review: await carouselReview(),
        }),
      ).rejects.toThrow('exactly one primary');
      await expect(
        apply(state, {
          type: 'bind-review',
          postId: 'post-1',
          review: await textReview(),
        }),
      ).rejects.toThrow('Media post requires media review');
      state = await apply(state, { type: 'bind-review', postId: 'post-1', review });
      state = await apply(
        state,
        {
          type: 'approve',
          postId: 'post-1',
          reviewDigest: state.posts[0]!.activeReviewDigest!,
        },
        'customer',
      );
      expect(state.posts[0]!.stage).toBe('approved');
      expect(calendarPackageCustomerView(state).posts[0]!.reviews[0]!.review).toEqual(review);
    }
  });

  test('carousel requires every selected slide, ordered hashes, unique IDs and one lineage', async () => {
    const review = await carouselReview();
    const state = await beginFormatReview(
      await accepted(formatProposal('carousel')),
      review,
      'carousel',
    );
    await expect(
      apply(state, {
        type: 'bind-review',
        postId: 'post-1',
        review: await exactReview(),
      }),
    ).rejects.toThrow('at least two');
    await expect(reviewDigest({ ...review, mediaDigest: review.delivery.sha256 })).rejects.toThrow(
      'hashes',
    );
    const reversed = { ...review, additionalMedia: [...review.additionalMedia!].reverse() };
    await expect(reviewDigest(reversed)).rejects.toThrow('hashes');
    for (const additionalMedia of [
      [{ ...review.delivery }],
      [{ ...review.additionalMedia![0]!, deliveryId: 'another-delivery' }],
      [review.additionalMedia![0]!, review.additionalMedia![0]!],
    ]) {
      expect(calendarReviewSchema.safeParse({ ...review, additionalMedia }).success).toBe(false);
    }
    const produced = await apply(state, { type: 'bind-review', postId: 'post-1', review });
    const projected = calendarPackageCustomerView(produced).posts[0]!.reviews[0]!.review;
    expect(projected.kind).not.toBe('text');
    if (projected.kind === 'text') throw new Error('Expected media review');
    expect([projected.delivery, ...projected.additionalMedia!].map((pin) => pin.outputId)).toEqual([
      'output-one',
      'slide-2',
      'slide-3',
    ]);
  });

  test('carousel reorder and slide changes revoke approval and publication without losing history', async () => {
    let review = await carouselReview();
    let state = await beginFormatReview(
      await accepted(formatProposal('carousel')),
      review,
      'first-carousel',
    );
    state = await apply(state, { type: 'bind-review', postId: 'post-1', review });
    const firstDigest = state.posts[0]!.activeReviewDigest!;
    state = await apply(
      state,
      { type: 'approve', postId: 'post-1', reviewDigest: firstDigest },
      'customer',
    );
    state = await apply(state, { type: 'configure-publication', postId: 'post-1', configuration });
    state = await apply(
      state,
      {
        type: 'authorize-publication',
        postId: 'post-1',
        reviewDigest: firstDigest,
        publicationDigest: state.posts[0]!.publication.digest!,
      },
      'customer',
    );
    for (const change of ['order', 'slide', 'missing'] as const) {
      const oldDigest = state.posts[0]!.activeReviewDigest!;
      state = await apply(state, { type: 'internal-correction', postId: 'post-1', reason: change });
      review = {
        ...review,
        additionalMedia:
          change === 'order'
            ? [...review.additionalMedia!].reverse()
            : change === 'missing'
              ? review.additionalMedia!.slice(0, 1)
              : review.additionalMedia!.map((pin, index) =>
                  index ? pin : { ...pin, sha256: 'd'.repeat(64) },
                ),
      };
      review.mediaDigest = await calendarDigest([
        review.delivery.sha256,
        ...review.additionalMedia!.map((pin) => pin.sha256),
      ]);
      state = await beginFormatReview(state, review, `carousel-${change}`);
      state = await apply(state, { type: 'bind-review', postId: 'post-1', review });
      expect(state.posts[0]!.activeReviewDigest).not.toBe(oldDigest);
      expect(state.posts[0]!.approval).toBeUndefined();
      expect(state.posts[0]!.publication.authorization).toBeUndefined();
      await expect(
        apply(state, { type: 'approve', postId: 'post-1', reviewDigest: oldDigest }, 'customer'),
      ).rejects.toThrow('no longer current');
      state = await apply(
        state,
        { type: 'approve', postId: 'post-1', reviewDigest: state.posts[0]!.activeReviewDigest! },
        'customer',
      );
    }
    expect(state.posts[0]!.reviews).toHaveLength(4);
    expect(state.posts[0]!.customerRevisionRoundsUsed).toBe(0);
    expect(state.posts[0]!.decisions[0]!.digest).toBe(firstDigest);
  });

  test('text is produced, approved and delivered without phantom media and independently authorized', async () => {
    const review = await textReview();
    let state = await beginFormatReview(
      await accepted(formatProposal('text')),
      review,
      'writer-one',
    );
    state = await apply(state, { type: 'bind-review', postId: 'post-1', review });
    const digest = state.posts[0]!.activeReviewDigest!;
    const record = state.posts[0]!.reviews[0]!;
    expect(digest).toBe(await reviewDigest(review, record.binding, record.calendarPost));
    state = await apply(
      state,
      { type: 'approve', postId: 'post-1', reviewDigest: digest },
      'customer',
    );
    state = await apply(state, { type: 'configure-publication', postId: 'post-1', configuration });
    expect(state.posts[0]!.publication.authorization).toBeUndefined();
    state = await apply(
      state,
      {
        type: 'authorize-publication',
        postId: 'post-1',
        reviewDigest: digest,
        publicationDigest: state.posts[0]!.publication.digest!,
      },
      'customer',
    );
    state = await apply(state, {
      type: 'deliver',
      postId: 'post-1',
      reviewDigest: digest,
      evidence: 'Text delivered',
    });
    const view = calendarPackageCustomerView(state);
    expect(view.posts[0]!.stage).toBe('delivered');
    expect(view.posts[0]!.reviews[0]!.review).toEqual(review);
    expect('delivery' in view.posts[0]!.reviews[0]!.review).toBe(false);
    expect(view.posts[0]!.reviews[0]!.binding).toEqual(textBinding(state));
    expectCustomerProjectionPrivacy(view);
  });

  test('text binding rejects stale source, wrong format, unaccepted scope and tampered caption', async () => {
    const draft = await createCalendarPackage(formatProposal('text'), context());
    await expect(
      apply(draft, { type: 'bind-production', postId: 'post-1', binding: textBinding(draft) }),
    ).rejects.toThrow('not been accepted');
    const state = await accepted(formatProposal('text'));
    for (const patch of [
      { weeklyPlanId: 'wrong-week' },
      { calendarItemId: 'wrong-item' },
      { calendarRevision: 2 },
      { calendarDigest: 'b'.repeat(64) },
    ]) {
      await expect(
        apply(state, {
          type: 'bind-production',
          postId: 'post-1',
          binding: { ...textBinding(state), ...patch },
        }),
      ).rejects.toThrow('exact accepted calendar');
    }
    const media = await exactReview();
    await expect(
      apply(state, {
        type: 'bind-production',
        postId: 'post-1',
        binding: { studio: media.studio, verified: true },
      }),
    ).rejects.toThrow('text production binding');
    const review = await textReview();
    const active = await beginFormatReview(state, review, 'text-boundary');
    await expect(
      apply(active, { type: 'bind-review', postId: 'post-1', review: media }),
    ).rejects.toThrow('text review');
    await expect(
      apply(active, {
        type: 'bind-review',
        postId: 'post-1',
        review: { ...review, caption: 'Edited' },
      }),
    ).rejects.toThrow('hashes');
    await expect(reviewDigest(review)).rejects.toThrow('exact accepted calendar context');
  });

  test('text content and source amendments invalidate approvals and pin new contextual digest', async () => {
    const review = await textReview();
    for (const change of ['brief', 'source'] as const) {
      let state = await beginFormatReview(
        await accepted(formatProposal('text')),
        review,
        `text-${change}`,
      );
      state = await apply(state, { type: 'bind-review', postId: 'post-1', review });
      const oldDigest = state.posts[0]!.activeReviewDigest!;
      state = await apply(
        state,
        { type: 'approve', postId: 'post-1', reviewDigest: oldDigest },
        'customer',
      );
      state = await apply(state, {
        type: 'configure-publication',
        postId: 'post-1',
        configuration,
      });
      state = await apply(
        state,
        {
          type: 'authorize-publication',
          postId: 'post-1',
          reviewDigest: oldDigest,
          publicationDigest: state.posts[0]!.publication.digest!,
        },
        'customer',
      );
      const amended = formatProposal('text');
      if (change === 'brief') amended.posts[0]!.brief = 'A different accepted editorial intent';
      else {
        amended.weeklyPlans[0]!.revision = 2;
        amended.weeklyPlans[0]!.digest = 'b'.repeat(64);
      }
      state = await apply(state, { type: 'amend', proposal: amended, reason: change });
      expect(state.posts[0]!.activeReviewDigest).toBeUndefined();
      expect(state.posts[0]!.approval).toBeUndefined();
      expect(state.posts[0]!.publication.authorization).toBeUndefined();
      await expect(
        apply(state, { type: 'approve', postId: 'post-1', reviewDigest: oldDigest }, 'customer'),
      ).rejects.toThrow('no longer current');
      state = await apply(
        state,
        { type: 'accept', proposalDigest: state.currentProposalDigest },
        'customer',
      );
      state = await beginFormatReview(state, review, `text-new-${change}`);
      state = await apply(state, { type: 'bind-review', postId: 'post-1', review });
      expect(state.posts[0]!.activeReviewDigest).not.toBe(oldDigest);
      expect(state.posts[0]!.reviews).toHaveLength(2);
      state = await apply(
        state,
        { type: 'approve', postId: 'post-1', reviewDigest: state.posts[0]!.activeReviewDigest! },
        'customer',
      );
      expect(state.posts[0]!.stage).toBe('approved');
    }
  });

  test('text customer changes retain quota and stale-digest safeguards', async () => {
    let review = await textReview();
    let state = await beginFormatReview(
      await accepted(formatProposal('text')),
      review,
      'text-quota-first',
    );
    state = await apply(state, { type: 'bind-review', postId: 'post-1', review });
    const oldDigest = state.posts[0]!.activeReviewDigest!;
    state = await apply(
      state,
      {
        type: 'request-changes',
        postId: 'post-1',
        reviewDigest: oldDigest,
        comment: 'Correct wording',
      },
      'customer',
    );
    review = await textReview('Texto corregido');
    state = await beginFormatReview(state, review, 'text-quota-second');
    state = await apply(state, { type: 'bind-review', postId: 'post-1', review });
    await expect(
      apply(
        state,
        {
          type: 'request-changes',
          postId: 'post-1',
          reviewDigest: state.posts[0]!.activeReviewDigest!,
          comment: 'More changes',
        },
        'customer',
      ),
    ).rejects.toThrow('allowance is exhausted');
    await expect(
      apply(state, { type: 'approve', postId: 'post-1', reviewDigest: oldDigest }, 'customer'),
    ).rejects.toThrow('no longer current');
    expect(state.posts[0]!.customerRevisionRoundsUsed).toBe(1);
  });
});

describe('proposal feedback before production', () => {
  test('customers comment, request changes and reject exact proposal posts before acceptance', async () => {
    let state = await createCalendarPackage(proposal(), context());
    for (const decision of ['comment', 'request-changes', 'reject'] as const) {
      state = await apply(
        state,
        {
          type: 'proposal-feedback',
          proposalDigest: state.currentProposalDigest,
          decision,
          comment: `Calendar ${decision}`,
          postId: 'post-1',
        },
        'customer',
      );
    }
    expect(state.acceptances).toEqual([]);
    expect(state.posts[0]!.attempts).toEqual([]);
    expect(state.posts[0]!.reviews).toEqual([]);
    expect(state.posts[0]!.customerRevisionRoundsUsed).toBe(0);
    const view = calendarPackageCustomerView(state);
    expect(view.proposalFeedback.map((feedback) => feedback.decision)).toEqual([
      'comment',
      'request-changes',
      'reject',
    ]);
    expect(view.proposalFeedback[0]).toEqual({
      proposalRevision: 1,
      proposalDigest: state.currentProposalDigest,
      decision: 'comment',
      comment: 'Calendar comment',
      postId: 'post-1',
      at,
    });
    expectCustomerProjectionPrivacy(view);
    expect(JSON.stringify(view.proposalFeedback)).not.toContain('actorId');
    expect(JSON.stringify(view.proposalFeedback)).not.toContain('eventId');
  });

  test('feedback enforces roles, exact known proposal, scoped planned posts and current decisions', async () => {
    let state = await createCalendarPackage(proposal(), context());
    const firstDigest = state.currentProposalDigest;
    const action = {
      type: 'proposal-feedback' as const,
      proposalDigest: firstDigest,
      decision: 'comment' as const,
      comment: 'Calendar note',
    };
    await expect(apply(state, action, 'agent')).rejects.toThrow();
    state = await apply(state, action, 'operator');
    for (const decision of ['request-changes', 'reject'] as const) {
      await expect(apply(state, { ...action, decision }, 'operator')).rejects.toThrow();
      await expect(apply(state, { ...action, decision }, 'agent')).rejects.toThrow();
    }
    await expect(
      apply(state, { ...action, proposalDigest: 'b'.repeat(64) }, 'customer'),
    ).rejects.toThrow('unknown');
    await expect(apply(state, { ...action, postId: 'unplanned-post' }, 'customer')).rejects.toThrow(
      'exact proposal revision',
    );
    const next = proposal();
    next.posts[0]!.brief = 'A revised calendar';
    state = await apply(state, { type: 'propose', proposal: next });
    for (const decision of ['request-changes', 'reject'] as const)
      await expect(apply(state, { ...action, decision }, 'customer')).rejects.toThrow(
        'current proposal',
      );
    state = await apply(state, action, 'customer');
    expect(state.proposalFeedback[1]!.proposalRevision).toBe(1);
    expect(state.proposalFeedback[0]!.comment).toBe('Calendar note');
  });

  test('feedback never silently revokes accepted commercial scope', async () => {
    let state = await accepted();
    const digest = state.currentProposalDigest;
    for (const decision of ['request-changes', 'reject'] as const)
      await expect(
        apply(
          state,
          {
            type: 'proposal-feedback',
            proposalDigest: digest,
            decision,
            comment: 'Changed my mind',
          },
          'customer',
        ),
      ).rejects.toThrow('Accepted scope');
    state = await apply(
      state,
      {
        type: 'proposal-feedback',
        proposalDigest: digest,
        decision: 'comment',
        comment: 'Accepted scope note',
      },
      'customer',
    );
    expect(calendarPackageScopeAccepted(state)).toBe(true);
    const amendment = proposal();
    amendment.terms.priceMinor += 100;
    state = await apply(state, {
      type: 'amend',
      proposal: amendment,
      reason: 'New unaccepted offer',
    });
    state = await apply(
      state,
      {
        type: 'proposal-feedback',
        proposalDigest: state.currentProposalDigest,
        decision: 'reject',
        comment: 'Keep existing agreement',
      },
      'customer',
    );
    expect(state.acceptances).toHaveLength(1);
    expect(state.acceptances[0]!.proposalDigest).toBe(digest);
    expect(state.proposalFeedback).toHaveLength(2);
  });
});

describe('customer-safe effective commercial summary', () => {
  test('draft terms are explicitly proposed with no contracted price or internal accounting', async () => {
    const state = await createCalendarPackage(proposal(), context());
    const summary = calendarPackageCustomerView(state).commercialSummary;
    expect(summary).toEqual({
      contractedPriceMinor: null,
      proposedPriceMinor: 30000,
      currency: 'PEN',
      revisionAllowanceScope: 'package',
      customerRevisionRoundsIncluded: 1,
      customerRevisionRoundsUsed: 0,
      customerRevisionRoundsRemaining: 1,
      postRevisionAllowances: [],
    });
    expectCustomerProjectionPrivacy(calendarPackageCustomerView(state));
  });

  test('pending amendment cannot increase effective package allowance or contracted price', async () => {
    let state = await reviewable(await accepted());
    state = await apply(
      state,
      {
        type: 'request-changes',
        postId: 'post-1',
        reviewDigest: state.posts[0]!.activeReviewDigest!,
        comment: 'Included round',
      },
      'customer',
    );
    const amended = proposal();
    amended.terms.customerRevisionRounds = 3;
    amended.terms.priceMinor = 40000;
    state = await apply(state, { type: 'amend', proposal: amended, reason: 'Offer more rounds' });
    const summary = calendarPackageCustomerView(state).commercialSummary;
    expect(summary).toEqual({
      contractedPriceMinor: 30000,
      proposedPriceMinor: 40000,
      currency: 'PEN',
      revisionAllowanceScope: 'package',
      customerRevisionRoundsIncluded: 1,
      customerRevisionRoundsUsed: 1,
      customerRevisionRoundsRemaining: 0,
      postRevisionAllowances: [],
    });
    const report = calendarPackageReport(state, { at });
    expect(report.customerRevisionRoundsIncluded).toBe(summary.customerRevisionRoundsIncluded);
    expect(report.customerRevisionRoundsRemaining).toBe(0);
    state = await apply(
      state,
      { type: 'accept', proposalDigest: state.currentProposalDigest },
      'customer',
    );
    expect(calendarPackageCustomerView(state).commercialSummary).toEqual({
      ...summary,
      contractedPriceMinor: 40000,
      customerRevisionRoundsIncluded: 3,
      customerRevisionRoundsRemaining: 2,
    });
    expectCustomerProjectionPrivacy(calendarPackageCustomerView(state));
  });

  test('pending added posts receive no accepted per-post allowance until amendment acceptance', async () => {
    const input = proposal();
    input.terms.revisionAllowanceScope = 'post';
    let state = await accepted(input);
    const amended = proposal(2);
    amended.terms.revisionAllowanceScope = 'post';
    amended.terms.customerRevisionRounds = 3;
    state = await apply(state, { type: 'amend', proposal: amended, reason: 'Add post and rounds' });
    const summary = calendarPackageCustomerView(state).commercialSummary;
    expect(summary.customerRevisionRoundsIncluded).toBe(1);
    expect(summary.customerRevisionRoundsRemaining).toBeNull();
    expect(summary.postRevisionAllowances).toEqual([
      { postId: 'post-1', included: 1, used: 0, remaining: 1 },
    ]);
    expect(calendarPackageReport(state, { at }).postRevisionAllowances).toEqual(
      summary.postRevisionAllowances,
    );
    state = await apply(
      state,
      { type: 'accept', proposalDigest: state.currentProposalDigest },
      'customer',
    );
    expect(calendarPackageCustomerView(state).commercialSummary.postRevisionAllowances).toEqual([
      { postId: 'post-1', included: 3, used: 0, remaining: 3 },
      { postId: 'post-2', included: 3, used: 0, remaining: 3 },
    ]);
  });
});
