import {
  calendarActionContextSchema,
  calendarPackageActionSchema,
  calendarPackageStateSchema,
  calendarProposalSchema,
  calendarReviewSchema,
  calendarProposalPostSchema,
  calendarTextProductionBindingSchema,
  calendarPublicationConfigurationSchema,
  calendarPackageReportSchema,
  CalendarPackageTemplateSchema,
  type CalendarActionContext,
  type CalendarPackageAction,
  type CalendarPackageState,
  type CalendarProposal,
  type CalendarProposalPost,
  type CalendarReview,
  type CalendarPublicationConfiguration,
  type CalendarPostState,
  type CalendarPackageReport,
  type CalendarPackageCustomerView,
  type CalendarPackageTemplate,
  type InstantiateCalendarPackageProposalInput,
  type CalendarProductionBinding,
  type CalendarTextProductionBinding,
} from './calendar-contracts';

export * from './calendar-contracts';

export class CalendarDomainError extends Error {
  constructor(
    public readonly code:
      | 'forbidden'
      | 'stale_digest'
      | 'invalid_transition'
      | 'duplicate_event'
      | 'quota_exhausted'
      | 'invalid_state',
    message: string,
  ) {
    super(message);
    this.name = 'CalendarDomainError';
  }
}

/** Stable object-key ordering, with array order retained as part of the agreement. */
function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    const encoded = JSON.stringify(value);
    if (encoded === undefined || (typeof value === 'number' && !Number.isFinite(value)))
      throw new CalendarDomainError('invalid_transition', 'Digest input must be JSON data');
    return encoded;
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const object = value as Record<string, unknown>;
  return `{${Object.keys(object)
    .filter((key) => object[key] !== undefined)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(object[key])}`)
    .join(',')}}`;
}

export async function calendarDigest(value: unknown): Promise<string> {
  const bytes = new TextEncoder().encode(canonicalJson(value));
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function proposalDigest(proposal: CalendarProposal): Promise<string> {
  return calendarDigest(calendarProposalSchema.parse(proposal));
}

export async function reviewDigest(
  review: CalendarReview,
  binding?: CalendarProductionBinding,
  calendarPost?: CalendarProposalPost,
): Promise<string> {
  const parsed = calendarReviewSchema.parse(review);
  // Caption hash is the hash of its exact UTF-8 bytes, not its JSON representation.
  const captionHash = await globalThis.crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(parsed.caption),
  );
  const captionDigest = Array.from(new Uint8Array(captionHash), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('');
  if (parsed.captionDigest !== captionDigest) {
    throw new CalendarDomainError(
      'invalid_transition',
      'Review caption/media hashes do not match exact UTF-8 content',
    );
  }
  if (parsed.kind === 'text') {
    requireCondition(
      binding?.kind === 'text' && calendarPost?.format === 'text',
      'Text review requires exact accepted calendar context',
    );
    requireCondition(
      binding.weeklyPlanId === calendarPost.weeklyPlanId &&
        binding.calendarItemId === calendarPost.calendarItemId,
      'Text review calendar pointers do not match',
    );
    return calendarDigest({
      review: parsed,
      binding: calendarTextProductionBindingSchema.parse(binding),
      calendarPost: scopeContent(calendarProposalPostSchema.parse(calendarPost)),
    });
  }
  const mediaDigest = parsed.additionalMedia
    ? await calendarDigest([
        parsed.delivery.sha256,
        ...parsed.additionalMedia.map((pin) => pin.sha256),
      ])
    : parsed.delivery.sha256;
  if (parsed.mediaDigest !== mediaDigest)
    throw new CalendarDomainError(
      'invalid_transition',
      'Review caption/media hashes do not match ordered delivery content',
    );
  return calendarDigest(parsed);
}

export async function publicationDigest(
  configuration: CalendarPublicationConfiguration,
): Promise<string> {
  return calendarDigest(calendarPublicationConfigurationSchema.parse(configuration));
}

export function instantiateCalendarPackageProposal(
  template: CalendarPackageTemplate,
  input: InstantiateCalendarPackageProposalInput,
): CalendarProposal {
  const parsed = CalendarPackageTemplateSchema.parse(template);
  const { terms, ...proposal } = input;
  // Explicit caller overrides only. No prices, quantities or allowances are fabricated.
  return calendarProposalSchema.parse({ ...proposal, terms: { ...parsed.terms, ...terms } });
}

function newPost(id: string): CalendarPostState {
  return {
    id,
    stage: 'queued',
    attempts: [],
    customerRevisionRoundsUsed: 0,
    internalCorrections: [],
    reviews: [],
    decisions: [],
    publication: { authorizations: [], attempts: [] },
  };
}

function assertActor(
  context: CalendarActionContext,
  clientId: string,
  roles: CalendarActionContext['actor']['role'][],
): void {
  if (context.actor.clientId !== clientId || !roles.includes(context.actor.role)) {
    throw new CalendarDomainError('forbidden', 'Actor is not authorized for this client decision');
  }
}

function requireCondition(condition: unknown, message: string): asserts condition {
  if (!condition) throw new CalendarDomainError('invalid_transition', message);
}

function currentProposal(state: CalendarPackageState): CalendarProposal {
  return state.proposalRevisions[state.proposalRevisions.length - 1]!.proposal;
}

export function calendarPackageScopeAccepted(state: CalendarPackageState): boolean {
  return state.acceptances.some(
    (acceptance) => acceptance.proposalDigest === state.currentProposalDigest,
  );
}

function safeSum(values: number[]): number {
  let sum = 0;
  for (const value of values) {
    sum += value;
    requireCondition(Number.isSafeInteger(sum), 'Money total exceeds safe integer range');
  }
  return sum;
}

function collectedNet(state: CalendarPackageState): number {
  const latest = new Map(state.payments.map((record) => [record.payment.id, record.payment]));
  return safeSum(
    [...latest.values()]
      .filter((payment) => payment.status === 'confirmed')
      .map((payment) => (payment.kind === 'refund' ? -payment.amountMinor : payment.amountMinor)),
  );
}

function scopeContent(post: CalendarProposalPost): string {
  return canonicalJson({
    calendarItemId: post.calendarItemId,
    weeklyPlanId: post.weeklyPlanId,
    title: post.title,
    brief: post.brief,
    format: post.format,
    platforms: [...post.platforms].sort(),
  });
}

function calendarSource(proposal: CalendarProposal, definition: CalendarProposalPost): string {
  const weekly = proposal.weeklyPlans.find((plan) => plan.id === definition.weeklyPlanId);
  return canonicalJson({ id: weekly?.id, revision: weekly?.revision, digest: weekly?.digest });
}

function validateTextBinding(
  binding: CalendarTextProductionBinding,
  definition: CalendarProposalPost,
  proposal: CalendarProposal,
): void {
  const weekly = proposal.weeklyPlans.find((plan) => plan.id === definition.weeklyPlanId);
  requireCondition(
    weekly &&
      definition.format === 'text' &&
      binding.weeklyPlanId === definition.weeklyPlanId &&
      binding.calendarItemId === definition.calendarItemId &&
      binding.calendarRevision === weekly?.revision &&
      binding.calendarDigest === weekly?.digest &&
      weekly.items.some((item) => item.id === definition.calendarItemId),
    'Text binding must match exact accepted calendar post and source',
  );
}

function validateReviewFormat(
  review: CalendarReview,
  binding: CalendarProductionBinding,
  definition: CalendarProposalPost,
  proposal: CalendarProposal,
): void {
  if (definition.format === 'text') {
    requireCondition(
      review.kind === 'text' && binding.kind === 'text',
      'Text post requires text review and production binding',
    );
    validateTextBinding(binding, definition, proposal);
    return;
  }
  requireCondition(
    review.kind !== 'text' && binding.kind !== 'text',
    'Media post requires media review and production binding',
  );
  requireCondition(
    canonicalJson(binding.studio) === canonicalJson(review.studio) &&
      canonicalJson(binding.content ?? null) === canonicalJson(review.content ?? null),
    'Review must match verified production pointers',
  );
  requireCondition(
    definition.format === 'carousel'
      ? Boolean(review.additionalMedia?.length)
      : !review.additionalMedia,
    definition.format === 'carousel'
      ? 'Carousel requires at least two ordered image outputs'
      : 'This format requires exactly one primary media output',
  );
}

function invalidateApproval(post: CalendarPostState, clearReview: boolean): void {
  delete post.approval;
  delete post.publication.authorization;
  if (clearReview) delete post.activeReviewDigest;
}

async function validateState(state: CalendarPackageState): Promise<void> {
  requireCondition(
    state.revision === state.events.length,
    'State revision and event history disagree',
  );
  requireCondition(
    new Set(state.events.map((event) => event.eventId)).size === state.events.length,
    'Duplicate historic event id',
  );
  requireCondition(
    new Set(state.posts.map((post) => post.id)).size === state.posts.length,
    'Duplicate historic post id',
  );
  requireCondition(
    state.currentProposalDigest ===
      state.proposalRevisions[state.proposalRevisions.length - 1]!.digest,
    'Current proposal pointer is invalid',
  );
  const events = new Map(state.events.map((event) => [event.eventId, event]));
  for (const [index, event] of state.events.entries()) {
    requireCondition(
      event.actor.clientId === state.clientId,
      'Historic actor belongs to another client',
    );
    requireCondition(
      index === 0 ? event.type === 'create' : event.type !== 'create',
      'Creation event ordering is invalid',
    );
    if (index > 0) {
      requireCondition(
        event.action &&
          event.action.type === event.type &&
          (await calendarDigest(event.action)) === event.actionDigest,
        'Historic action digest mismatch',
      );
      requireCondition(
        new Date(event.at).getTime() >= new Date(state.events[index - 1]!.at).getTime(),
        'Historic event time ordering is invalid',
      );
    } else {
      requireCondition(
        event.actionDigest ===
          (await calendarDigest({
            type: 'create',
            proposal: state.proposalRevisions[0]!.proposal,
          })),
        'Creation digest mismatch',
      );
    }
  }
  for (const [index, proposal] of state.proposalRevisions.entries()) {
    requireCondition(
      proposal.revision === index + 1 &&
        proposal.proposal.id === state.id &&
        proposal.proposal.clientId === state.clientId &&
        proposal.proposal.studioClientId === state.studioClientId,
      'Proposal identity or revision mismatch',
    );
    requireCondition(
      (await proposalDigest(proposal.proposal)) === proposal.digest,
      'Proposal snapshot digest mismatch',
    );
  }
  for (const acceptance of state.acceptances) {
    requireCondition(
      state.proposalRevisions.some(
        (proposal) =>
          proposal.revision === acceptance.proposalRevision &&
          proposal.digest === acceptance.proposalDigest,
      ),
      'Acceptance refers to an unknown proposal',
    );
    const event = events.get(acceptance.eventId);
    requireCondition(
      event?.actor.role === 'customer' &&
        event.actor.id === acceptance.actorId &&
        event.action?.type === 'accept' &&
        event.action.proposalDigest === acceptance.proposalDigest,
      'Acceptance lacks a matching customer event',
    );
  }
  for (const feedback of state.proposalFeedback) {
    const snapshot = state.proposalRevisions.find(
      (revision) =>
        revision.revision === feedback.proposalRevision &&
        revision.digest === feedback.proposalDigest,
    );
    const event = events.get(feedback.eventId);
    requireCondition(
      snapshot &&
        (!feedback.postId || snapshot.proposal.posts.some((post) => post.id === feedback.postId)) &&
        event?.actor.id === feedback.actorId &&
        (feedback.decision === 'comment'
          ? event.actor.role === 'customer' || event.actor.role === 'operator'
          : event.actor.role === 'customer') &&
        event.action?.type === 'proposal-feedback' &&
        event.action.proposalDigest === feedback.proposalDigest &&
        event.action.decision === feedback.decision &&
        event.action.comment === feedback.comment &&
        event.action.postId === feedback.postId,
      'Proposal feedback lacks exact proposal and authorized audit event',
    );
  }
  const proposal = currentProposal(state);
  requireCondition(
    proposal.posts.every((definition) => state.posts.some((post) => post.id === definition.id)),
    'Proposal post state is missing',
  );
  requireCondition(
    state.posts.filter((post) => post.stage === 'in-production').length <= 1,
    'Multiple production jobs are active',
  );
  for (const post of state.posts) {
    requireCondition(
      new Set(post.reviews.map((review) => review.digest)).size === post.reviews.length,
      'Duplicate review snapshot',
    );
    const changeDecisions = post.decisions.filter(
      (decision) => decision.kind === 'request-changes',
    );
    requireCondition(
      changeDecisions.length === post.customerRevisionRoundsUsed &&
        new Set(changeDecisions.map((decision) => decision.digest)).size === changeDecisions.length,
      'Revision accounting does not match unique customer decisions',
    );
    for (const decision of post.decisions) {
      const event = events.get(decision.eventId);
      requireCondition(
        event?.actor.id === decision.actorId &&
          event.action &&
          'reviewDigest' in event.action &&
          event.action.reviewDigest === decision.digest &&
          event.action.type === decision.kind,
        'Editorial decision lacks a matching audit event',
      );
      if (decision.kind !== 'comment')
        requireCondition(
          event.actor.role === 'customer',
          'Editorial decision was not made by a customer',
        );
    }
    for (const [index, review] of post.reviews.entries()) {
      requireCondition(
        review.revision === index + 1 &&
          (await reviewDigest(review.review, review.binding, review.calendarPost)) ===
            review.digest,
        'Review snapshot digest mismatch',
      );
    }
    requireCondition(
      !post.activeReviewDigest ||
        post.reviews.some((review) => review.digest === post.activeReviewDigest),
      'Active review does not exist',
    );
    if (post.activeReviewDigest) {
      const active = post.reviews.find((review) => review.digest === post.activeReviewDigest)!;
      const definition = proposal.posts.find((item) => item.id === post.id);
      requireCondition(definition && post.binding, 'Active review lacks scoped production binding');
      validateReviewFormat(active.review, post.binding, definition, proposal);
      if (active.review.kind === 'text')
        requireCondition(
          canonicalJson(active.binding) === canonicalJson(post.binding) &&
            active.calendarPost &&
            scopeContent(active.calendarPost) === scopeContent(definition),
          'Text review accepted calendar context is stale',
        );
    }
    requireCondition(
      !post.approval || post.approval.digest === post.activeReviewDigest,
      'Approval is stale',
    );
    if (post.approval)
      requireCondition(
        post.decisions.some(
          (decision) =>
            decision.kind === 'approve' &&
            decision.digest === post.approval!.digest &&
            decision.eventId === post.approval!.eventId,
        ),
        'Approval lacks an exact recorded customer decision',
      );
    requireCondition(
      !post.publication.authorization ||
        (post.approval?.digest === post.publication.authorization.reviewDigest &&
          post.publication.digest === post.publication.authorization.publicationDigest),
      'Publication authorization is stale',
    );
    if (post.publication.configuration)
      requireCondition(
        (await publicationDigest(post.publication.configuration)) === post.publication.digest,
        'Publication configuration digest mismatch',
      );
    requireCondition(
      post.stage !== 'delivered' ||
        Boolean(post.delivery && post.approval && post.delivery.digest === post.approval.digest),
      'Delivered post is missing exact approval',
    );
  }
}

export async function createCalendarPackage(
  proposalInput: CalendarProposal,
  contextInput: CalendarActionContext,
): Promise<CalendarPackageState> {
  const proposal = calendarProposalSchema.parse(proposalInput);
  const context = calendarActionContextSchema.parse(contextInput);
  assertActor(context, proposal.clientId, ['operator', 'agent']);
  const digest = await proposalDigest(proposal);
  const attestation = { eventId: context.eventId, at: context.at, actorId: context.actor.id };
  return calendarPackageStateSchema.parse({
    schemaVersion: 1,
    id: proposal.id,
    clientId: proposal.clientId,
    studioClientId: proposal.studioClientId,
    revision: 1,
    currentProposalDigest: digest,
    proposalRevisions: [{ ...attestation, revision: 1, digest, proposal }],
    acceptances: [],
    proposalFeedback: [],
    posts: proposal.posts.map((post) => newPost(post.id)),
    portfolioConsents: [],
    invoices: [],
    payments: [],
    costs: [],
    events: [
      {
        ...context,
        type: 'create',
        actionDigest: await calendarDigest({ type: 'create', proposal }),
        proposalDigest: digest,
      },
    ],
  });
}

/** The server injects context after authentication; actions never carry actor identity. */
export async function applyCalendarPackageAction(
  stateInput: CalendarPackageState,
  actionInput: CalendarPackageAction,
  contextInput: CalendarActionContext,
): Promise<CalendarPackageState> {
  // Zod creates a detached aggregate. Failed actions never mutate input or append audit events.
  const state = calendarPackageStateSchema.parse(stateInput);
  const action = calendarPackageActionSchema.parse(actionInput);
  const context = calendarActionContextSchema.parse(contextInput);
  assertActor(context, state.clientId, ['operator', 'customer', 'agent']);
  if (state.events.some((event) => event.eventId === context.eventId))
    throw new CalendarDomainError('duplicate_event', 'Event id has already been applied');
  requireCondition(
    new Date(context.at).getTime() >= new Date(state.events[state.events.length - 1]!.at).getTime(),
    'Event timestamp precedes current history',
  );
  await validateState(state);
  const humanDecisions: CalendarPackageAction['type'][] = [
    'accept',
    'portfolio-consent',
    'request-changes',
    'approve',
    'authorize-publication',
    'revoke-publication',
  ];
  if (humanDecisions.includes(action.type)) assertActor(context, state.clientId, ['customer']);
  else if (action.type === 'record-invoice' || action.type === 'record-payment')
    assertActor(context, state.clientId, ['operator']);
  else if (action.type === 'proposal-feedback')
    assertActor(
      context,
      state.clientId,
      action.decision === 'comment' ? ['operator', 'customer'] : ['customer'],
    );
  else if (action.type !== 'comment') assertActor(context, state.clientId, ['operator', 'agent']);
  const attestation = { eventId: context.eventId, at: context.at, actorId: context.actor.id };
  const proposal = currentProposal(state);
  const post =
    'postId' in action ? state.posts.find((item) => item.id === action.postId) : undefined;
  const definition =
    'postId' in action ? proposal.posts.find((item) => item.id === action.postId) : undefined;
  if ('postId' in action && action.type !== 'proposal-feedback') {
    requireCondition(post, 'Unknown post');
    // Historical comments and receipt reconciliation remain possible after removal from scope.
    requireCondition(
      definition || action.type === 'comment' || action.type === 'reconcile-publication',
      'Post is not in current proposed scope',
    );
  }
  const requireAccepted = () =>
    requireCondition(
      calendarPackageScopeAccepted(state),
      'Current commercial scope has not been accepted',
    );
  const requireCurrentReview = (digest: string) => {
    if (post?.activeReviewDigest !== digest)
      throw new CalendarDomainError('stale_digest', 'Review digest is no longer current');
    requireCondition(
      post.reviews.some((review) => review.digest === digest),
      'Review output is not available',
    );
  };
  const beginProduction = (producerId: string, attemptId: string) => {
    requireAccepted();
    requireCondition(post && definition, 'Unknown post');
    requireCondition(
      !state.posts.some((item) => item.stage === 'in-production'),
      'Another production job is active',
    );
    const predecessor = proposal.posts[definition.sequence - 2];
    const dependencies = [...definition.dependsOn, ...(predecessor ? [predecessor.id] : [])];
    for (const id of dependencies) {
      const dependency = state.posts.find((item) => item.id === id);
      requireCondition(
        dependency &&
          (proposal.terms.sequentialPolicy === 'predecessor-delivered'
            ? dependency.stage === 'delivered'
            : dependency.stage === 'approved' || dependency.stage === 'delivered'),
        'Sequential predecessor or dependency is not ready',
      );
    }
    const threshold =
      proposal.terms.paymentGate === 'paid'
        ? proposal.terms.priceMinor
        : proposal.terms.paymentGate === 'deposit'
          ? proposal.terms.depositMinor!
          : 0;
    requireCondition(
      collectedNet(state) >= threshold,
      'Confirmed external payment gate is not satisfied',
    );
    requireCondition(
      !state.posts.some((item) => item.attempts.some((attempt) => attempt.id === attemptId)),
      'Production attempt id already exists',
    );
    post.attempts.push({ id: attemptId, producerId, at: context.at, status: 'in-production' });
    post.stage = 'in-production';
    delete post.blockedReason;
  };

  switch (action.type) {
    case 'propose':
    case 'amend': {
      requireCondition(
        action.proposal.id === state.id &&
          action.proposal.clientId === state.clientId &&
          action.proposal.studioClientId === state.studioClientId,
        'Amendment cannot transfer package ownership',
      );
      requireCondition(
        action.type === 'amend' ? state.acceptances.length > 0 : state.acceptances.length === 0,
        'Use amend for an accepted engagement and propose for a draft',
      );
      if (
        state.acceptances.length > 0 ||
        state.invoices.length > 0 ||
        state.payments.length > 0 ||
        state.costs.length > 0
      )
        requireCondition(
          action.proposal.terms.currency === proposal.terms.currency,
          'Accepted or accounted currency cannot change',
        );
      if (action.proposal.terms.revisionAllowanceScope === 'package')
        requireCondition(
          action.proposal.terms.customerRevisionRounds >=
            safeSum(state.posts.map((post) => post.customerRevisionRoundsUsed)),
          'Amendment cannot erase consumed package revision rounds',
        );
      for (const historicPost of state.posts) {
        const next = action.proposal.posts.find((item) => item.id === historicPost.id);
        const old =
          proposal.posts.find((item) => item.id === historicPost.id) ??
          [...state.proposalRevisions]
            .reverse()
            .flatMap((revision) => revision.proposal.posts)
            .find((item) => item.id === historicPost.id);
        if (historicPost.stage === 'delivered')
          requireCondition(
            next && old && canonicalJson(next) === canonicalJson(old),
            'Amendment cannot remove or rewrite a delivered post',
          );
        if (historicPost.stage === 'delivered' && old?.format === 'text')
          requireCondition(
            next && calendarSource(proposal, old) === calendarSource(action.proposal, next),
            'Amendment cannot rewrite delivered text source',
          );
        if (historicPost.stage === 'in-production')
          requireCondition(
            next &&
              old &&
              scopeContent(next) === scopeContent(old) &&
              (old.format !== 'text' ||
                calendarSource(proposal, old) === calendarSource(action.proposal, next)),
            'Amendment cannot remove or change active production',
          );
        if (next && old)
          requireCondition(
            next.calendarItemId === old.calendarItemId && next.weeklyPlanId === old.weeklyPlanId,
            'Stable post ids cannot be rebound to different calendar items',
          );
        if (action.proposal.terms.revisionAllowanceScope === 'post')
          requireCondition(
            action.proposal.terms.customerRevisionRounds >= historicPost.customerRevisionRoundsUsed,
            'Amendment cannot erase consumed revision rounds',
          );
      }
      const digest = await proposalDigest(action.proposal);
      requireCondition(
        !state.proposalRevisions.some((revision) => revision.digest === digest),
        'Proposal revision already exists',
      );
      state.proposalRevisions.push({
        ...attestation,
        revision: state.proposalRevisions.length + 1,
        digest,
        proposal: action.proposal,
        ...(action.type === 'amend' ? { reason: action.reason } : {}),
      });
      state.currentProposalDigest = digest;
      for (const item of action.proposal.posts)
        if (!state.posts.some((existing) => existing.id === item.id))
          state.posts.push(newPost(item.id));
      // Effective approvals are invalidated immediately for changed content. Historic decisions remain.
      for (const item of state.posts) {
        const before = proposal.posts.find((definition) => definition.id === item.id);
        const after = action.proposal.posts.find((definition) => definition.id === item.id);
        if (
          before &&
          (!after ||
            scopeContent(before) !== scopeContent(after) ||
            (before.format === 'text' &&
              calendarSource(proposal, before) !== calendarSource(action.proposal, after)))
        ) {
          invalidateApproval(item, true);
          if (item.stage !== 'in-production' && item.stage !== 'delivered') item.stage = 'queued';
        }
      }
      break;
    }
    case 'accept': {
      if (action.proposalDigest !== state.currentProposalDigest)
        throw new CalendarDomainError('stale_digest', 'Proposal digest is no longer current');
      requireCondition(!calendarPackageScopeAccepted(state), 'Proposal is already accepted');
      state.acceptances.push({
        ...attestation,
        proposalRevision: state.proposalRevisions.length,
        proposalDigest: action.proposalDigest,
        kind: state.acceptances.length ? 'amendment' : 'acceptance',
      });
      break;
    }
    case 'proposal-feedback': {
      const snapshot = state.proposalRevisions.find(
        (revision) => revision.digest === action.proposalDigest,
      );
      if (!snapshot)
        throw new CalendarDomainError('stale_digest', 'Feedback proposal digest is unknown');
      requireCondition(
        !action.postId || snapshot.proposal.posts.some((post) => post.id === action.postId),
        'Feedback post must belong to the exact proposal revision',
      );
      if (action.decision !== 'comment') {
        if (action.proposalDigest !== state.currentProposalDigest)
          throw new CalendarDomainError(
            'stale_digest',
            'Feedback decision requires current proposal',
          );
        requireCondition(
          !calendarPackageScopeAccepted(state),
          'Accepted scope cannot be rejected through feedback',
        );
      }
      state.proposalFeedback.push({
        ...attestation,
        proposalRevision: snapshot.revision,
        proposalDigest: action.proposalDigest,
        decision: action.decision,
        comment: action.comment,
        ...(action.postId ? { postId: action.postId } : {}),
      });
      break;
    }
    case 'portfolio-consent':
      if (action.proposalDigest !== state.currentProposalDigest)
        throw new CalendarDomainError(
          'stale_digest',
          'Portfolio consent must reference current proposal',
        );
      state.portfolioConsents.push({
        ...attestation,
        granted: action.granted,
        proposalDigest: action.proposalDigest,
      });
      break;
    case 'bind-production': {
      requireCondition(
        post && post.stage !== 'delivered',
        'Delivered production binding is immutable',
      );
      requireCondition(definition, 'Unknown scoped post');
      if (definition.format === 'text') {
        requireAccepted();
        requireCondition(
          action.binding.kind === 'text',
          'Text post requires text production binding',
        );
        validateTextBinding(action.binding, definition, proposal);
      } else {
        requireCondition(
          action.binding.kind !== 'text',
          'Media post requires media production binding',
        );
      }
      if (post.binding && canonicalJson(post.binding) !== canonicalJson(action.binding)) {
        invalidateApproval(post, true);
        if (post.stage !== 'in-production') post.stage = 'queued';
      }
      post.binding = action.binding;
      break;
    }
    case 'start':
      requireCondition(post?.stage === 'queued', 'Start requires a queued post');
      beginProduction(action.producerId, action.attemptId);
      break;
    case 'retry':
      requireCondition(post?.stage === 'blocked', 'Retry requires a blocked post');
      beginProduction(action.producerId, action.attemptId);
      post!.attempts[post!.attempts.length - 1]!.reason = action.reason;
      break;
    case 'block': {
      requireCondition(post && post.stage === 'in-production', 'Block requires active production');
      post.stage = 'blocked';
      post.blockedReason = action.reason;
      const attempt = post.attempts[post.attempts.length - 1]!;
      attempt.status = 'blocked';
      attempt.reason = action.reason;
      break;
    }
    case 'internal-correction': {
      requireCondition(
        post && post.stage !== 'delivered',
        'Delivered post cannot enter correction',
      );
      post.internalCorrections.push({ ...attestation, reason: action.reason });
      invalidateApproval(post, true);
      post.stage = 'blocked';
      post.blockedReason = action.reason;
      const attempt = post.attempts[post.attempts.length - 1];
      if (attempt?.status === 'in-production') {
        attempt.status = 'blocked';
        attempt.reason = action.reason;
      }
      break;
    }
    case 'bind-review': {
      requireCondition(
        post && post.stage === 'in-production',
        'Review binding requires active production',
      );
      requireAccepted();
      requireCondition(post.binding && definition, 'Review requires verified production pointers');
      validateReviewFormat(action.review, post.binding, definition, proposal);
      const digest = await reviewDigest(action.review, post.binding, definition);
      requireCondition(
        !post.reviews.some((review) => review.digest === digest),
        'Review revision already exists; changed content requires a new exact digest',
      );
      post.reviews.push({
        ...attestation,
        revision: post.reviews.length + 1,
        digest,
        review: action.review,
        ...(action.review.kind === 'text'
          ? { binding: post.binding as CalendarTextProductionBinding, calendarPost: definition }
          : {}),
      });
      post.activeReviewDigest = digest;
      invalidateApproval(post, false);
      post.stage = 'review';
      delete post.blockedReason;
      post.attempts[post.attempts.length - 1]!.status = 'completed';
      break;
    }
    case 'comment':
      requireCondition(
        post?.reviews.some((review) => review.digest === action.reviewDigest),
        'Comment must refer to an exact known review',
      );
      post!.decisions.push({
        ...attestation,
        digest: action.reviewDigest,
        kind: 'comment',
        comment: action.comment,
      });
      break;
    case 'request-changes': {
      requireCurrentReview(action.reviewDigest);
      requireCondition(
        post && (post.stage === 'review' || post.stage === 'approved'),
        'Changes require a reviewable post',
      );
      requireCondition(
        !post.decisions.some(
          (decision) =>
            decision.kind === 'request-changes' && decision.digest === action.reviewDigest,
        ),
        'This review already consumed a customer revision round',
      );
      // A draft amendment cannot grant allowance before customer acceptance.
      const accepted = [...state.acceptances].reverse()[0];
      const acceptedProposal =
        accepted &&
        state.proposalRevisions.find((revision) => revision.digest === accepted.proposalDigest)
          ?.proposal;
      requireCondition(acceptedProposal !== undefined, 'Post has no accepted revision allowance');
      requireCondition(
        acceptedProposal.posts.some((item) => item.id === post.id),
        'Post has no accepted revision allowance',
      );
      const used =
        acceptedProposal.terms.revisionAllowanceScope === 'package'
          ? safeSum(state.posts.map((post) => post.customerRevisionRoundsUsed))
          : post.customerRevisionRoundsUsed;
      if (used >= acceptedProposal.terms.customerRevisionRounds)
        throw new CalendarDomainError(
          'quota_exhausted',
          'Customer revision allowance is exhausted; accept an amendment first',
        );
      post.customerRevisionRoundsUsed += 1;
      post.decisions.push({
        ...attestation,
        digest: action.reviewDigest,
        kind: 'request-changes',
        comment: action.comment,
      });
      invalidateApproval(post, false);
      post.stage = 'blocked';
      post.blockedReason = action.comment;
      break;
    }
    case 'approve':
      requireCurrentReview(action.reviewDigest);
      requireCondition(
        post?.stage === 'review',
        'Approval requires a fresh review, not a rejected or delivered revision',
      );
      post!.decisions.push({ ...attestation, digest: action.reviewDigest, kind: 'approve' });
      post!.approval = { ...attestation, digest: action.reviewDigest };
      post!.stage = 'approved';
      break;
    case 'deliver':
      requireCurrentReview(action.reviewDigest);
      requireCondition(
        post?.stage === 'approved' && post.approval?.digest === action.reviewDigest,
        'Delivery requires exact editorial approval',
      );
      post.delivery = { ...attestation, digest: action.reviewDigest, evidence: action.evidence };
      post.stage = 'delivered';
      break;
    case 'configure-publication': {
      requireCondition(post && definition, 'Unknown scoped post');
      requireCondition(
        action.configuration.targets.every((target) =>
          definition.platforms.includes(target.platform),
        ),
        'Publication targets exceed agreed platforms',
      );
      const digest = await publicationDigest(action.configuration);
      if (digest !== post.publication.digest) delete post.publication.authorization;
      post.publication.configuration = action.configuration;
      post.publication.digest = digest;
      break;
    }
    case 'authorize-publication':
      requireCurrentReview(action.reviewDigest);
      requireCondition(
        post?.approval?.digest === action.reviewDigest,
        'Publication consent requires exact editorial approval',
      );
      if (action.publicationDigest !== post.publication.digest)
        throw new CalendarDomainError(
          'stale_digest',
          'Publication configuration is no longer current',
        );
      post.publication.authorization = {
        ...attestation,
        reviewDigest: action.reviewDigest,
        publicationDigest: action.publicationDigest,
      };
      post.publication.authorizations.push({
        ...attestation,
        granted: true,
        reviewDigest: action.reviewDigest,
        publicationDigest: action.publicationDigest,
      });
      break;
    case 'revoke-publication':
      requireCondition(post, 'Unknown post');
      delete post.publication.authorization;
      post.publication.authorizations.push({
        ...attestation,
        granted: false,
        reason: action.reason,
      });
      break;
    case 'record-publication':
    case 'reconcile-publication': {
      requireCondition(post, 'Unknown post');
      const attempts = post.publication.attempts;
      let attempt = attempts.find((item) => item.id === action.attemptId);
      if (action.type === 'reconcile-publication') {
        requireCondition(
          attempt && (attempt.status === 'pending' || attempt.status === 'uncertain'),
          'Only pending/uncertain receipts can be reconciled',
        );
      } else {
        if (action.status === 'scheduled' || action.status === 'submitted') {
          requireAccepted();
          requireCondition(
            post.approval &&
              post.publication.authorization &&
              post.publication.authorization.reviewDigest === post.approval.digest &&
              post.publication.authorization.publicationDigest === post.publication.digest,
            'Current editorial approval and explicit publication consent are required',
          );
        }
        if (!attempt) {
          requireCondition(
            action.status === 'scheduled' || action.status === 'submitted',
            'New publication attempt must be scheduled or submitted',
          );
          const previous = attempts[attempts.length - 1];
          requireCondition(
            !previous || (previous.status === 'failed' && action.retryOf === previous.id),
            'Publication retry needs a definitive failed receipt and explicit retryOf; unknown outcomes never permit resubmission',
          );
          requireCondition(previous || !action.retryOf, 'retryOf refers to no prior attempt');
          requireCondition(
            !state.posts.some((item) =>
              item.publication.attempts.some((other) => other.id === action.attemptId),
            ),
            'Publication attempt id already exists',
          );
          attempt = {
            id: action.attemptId,
            reviewDigest: post.approval!.digest,
            publicationDigest: post.publication.digest!,
            status: action.status,
            receipts: [],
          };
          attempts.push(attempt);
        } else {
          requireCondition(!action.retryOf, 'retryOf is only valid for a new attempt');
          const transitions: Record<
            CalendarPostState['publication']['attempts'][number]['status'],
            string[]
          > = {
            scheduled: ['submitted', 'failed'],
            submitted: ['pending', 'uncertain', 'published', 'failed'],
            pending: ['uncertain', 'published', 'failed'],
            uncertain: [],
            published: [],
            failed: [],
          };
          requireCondition(
            transitions[attempt.status].includes(action.status),
            'Unsafe or duplicate publication status transition',
          );
          if (action.status === 'submitted')
            requireCondition(
              attempt.reviewDigest === post.approval?.digest &&
                attempt.publicationDigest === post.publication.digest,
              'Scheduled attempt no longer matches current approval/configuration',
            );
        }
      }
      requireCondition(attempt, 'Unknown publication attempt');
      if (action.status === 'published')
        requireCondition(
          action.externalId,
          'Published receipt requires an external publication id',
        );
      attempt.status = action.status;
      attempt.receipts.push({
        ...attestation,
        status: action.status,
        evidence: action.evidence,
        ...(action.externalId ? { externalId: action.externalId } : {}),
        ...(action.url ? { url: action.url } : {}),
      });
      break;
    }
    case 'record-invoice': {
      requireCondition(
        action.invoice.currency === proposal.terms.currency,
        'Invoice currency must match contract',
      );
      const previous = [...state.invoices]
        .reverse()
        .find((record) => record.invoice.id === action.invoice.id)?.invoice;
      if (previous) {
        requireCondition(
          previous.amountMinor === action.invoice.amountMinor &&
            previous.currency === action.invoice.currency &&
            previous.url === action.invoice.url,
          'Invoice money and external identity cannot change',
        );
        const transitions: Record<string, string[]> = {
          issued: ['overdue', 'paid', 'void'],
          overdue: ['paid', 'void'],
          paid: [],
          void: [],
        };
        requireCondition(
          transitions[previous.status]!.includes(action.invoice.status),
          'Invalid invoice attestation transition',
        );
      }
      state.invoices.push({ ...attestation, invoice: action.invoice });
      break;
    }
    case 'record-payment': {
      requireCondition(
        action.payment.currency === proposal.terms.currency,
        'Payment currency must match contract',
      );
      if (action.payment.invoiceId)
        requireCondition(
          state.invoices.some((record) => record.invoice.id === action.payment.invoiceId),
          'Unknown external invoice',
        );
      const previous = [...state.payments]
        .reverse()
        .find((record) => record.payment.id === action.payment.id)?.payment;
      if (previous) {
        requireCondition(
          previous.status === 'pending' && action.payment.status !== 'pending',
          'Only a pending payment can receive a final attestation',
        );
        requireCondition(
          previous.amountMinor === action.payment.amountMinor &&
            previous.kind === action.payment.kind &&
            previous.currency === action.payment.currency &&
            previous.invoiceId === action.payment.invoiceId &&
            previous.url === action.payment.url,
          'Payment identity and money cannot change',
        );
      }
      state.payments.push({ ...attestation, payment: action.payment });
      requireCondition(
        collectedNet(state) >= 0,
        'Confirmed refunds cannot exceed confirmed collections',
      );
      break;
    }
    case 'record-cost': {
      requireCondition(
        action.cost.currency === proposal.terms.currency,
        'Cost currency must match contract',
      );
      if (action.cost.postId)
        requireCondition(
          state.posts.some((item) => item.id === action.cost.postId),
          'Unknown cost attribution post',
        );
      const previous = [...state.costs]
        .reverse()
        .find((record) => record.cost.id === action.cost.id)?.cost;
      if (previous) {
        requireCondition(
          previous.kind === action.cost.kind &&
            previous.postId === action.cost.postId &&
            previous.currency === action.cost.currency,
          'Cost attribution cannot change',
        );
        requireCondition(
          previous.status !== 'actual' &&
            (action.cost.status === 'actual' ||
              (previous.status === 'unknown' && action.cost.status === 'estimated')),
          'Cost updates must progress from unknown/estimated to actual',
        );
      }
      state.costs.push({ ...attestation, cost: action.cost });
      break;
    }
  }
  state.revision += 1;
  requireCondition(
    Number.isSafeInteger(state.revision),
    'Package revision exceeds safe integer range',
  );
  state.events.push({
    ...context,
    type: action.type,
    actionDigest: await calendarDigest(action),
    ...('postId' in action ? { postId: action.postId } : {}),
    proposalDigest: state.currentProposalDigest,
    action,
  });
  // Validate money aggregates on every commit, not only when a report is requested.
  calendarPackageReport(state, { at: context.at });
  return calendarPackageStateSchema.parse(state);
}

export function calendarPackageReport(
  stateInput: CalendarPackageState,
  context: { at: string },
): CalendarPackageReport {
  const state = calendarPackageStateSchema.parse(stateInput);
  const at = calendarActionContextSchema.shape.at.parse(context.at);
  const proposal = currentProposal(state);
  const acceptance = state.acceptances[state.acceptances.length - 1];
  const contractedProposal = acceptance
    ? state.proposalRevisions.find((revision) => revision.digest === acceptance.proposalDigest)!
        .proposal
    : undefined;
  const allowanceTerms = contractedProposal?.terms ?? proposal.terms;
  const usedRounds = safeSum(state.posts.map((post) => post.customerRevisionRoundsUsed));
  const latestCosts = new Map(state.costs.map((record) => [record.cost.id, record.cost]));
  const costs = [...latestCosts.values()];
  const knownEstimatedCostMinor = safeSum(
    costs.filter((cost) => cost.amountMinor !== null).map((cost) => cost.amountMinor!),
  );
  const knownActualCostMinor = safeSum(
    costs.filter((cost) => cost.status === 'actual').map((cost) => cost.amountMinor!),
  );
  const unknownCostIds = costs.filter((cost) => cost.status === 'unknown').map((cost) => cost.id);
  // Every post needs an explicit provider cost (including an explicitly attested zero).
  const missingProviderPosts = proposal.posts.filter(
    (post) => !costs.some((cost) => cost.kind === 'provider' && cost.postId === post.id),
  );
  const estimatesComplete =
    costs.length > 0 && unknownCostIds.length === 0 && missingProviderPosts.length === 0;
  const costsComplete = estimatesComplete && costs.every((cost) => cost.status === 'actual');
  const revenue = collectedNet(state);
  const projectedMargin =
    estimatesComplete && contractedProposal
      ? safeSum([contractedProposal.terms.priceMinor, -knownEstimatedCostMinor])
      : null;
  const realizedMargin = costsComplete ? safeSum([revenue, -knownActualCostMinor]) : null;
  const scopedPosts = state.posts.filter((post) =>
    proposal.posts.some((definition) => definition.id === post.id),
  );
  const allowancePosts = state.posts.filter((post) =>
    (contractedProposal ?? proposal).posts.some((definition) => definition.id === post.id),
  );
  return calendarPackageReportSchema.parse({
    packageId: state.id,
    currency: proposal.terms.currency,
    contractedPriceMinor: contractedProposal?.terms.priceMinor ?? null,
    proposedPriceMinor: proposal.terms.priceMinor,
    confirmedCollectedNetMinor: revenue,
    estimatedCostMinor: estimatesComplete ? knownEstimatedCostMinor : null,
    actualCostMinor: costsComplete ? knownActualCostMinor : null,
    knownEstimatedCostMinor,
    knownActualCostMinor,
    unknownCostIds,
    unknownProviderPostIds: missingProviderPosts.map((post) => post.id),
    costsComplete,
    projectedMarginMinor: projectedMargin,
    realizedMarginMinor: realizedMargin,
    scopeAccepted: calendarPackageScopeAccepted(state),
    revisionAllowanceScope: allowanceTerms.revisionAllowanceScope,
    customerRevisionRoundsIncluded: allowanceTerms.customerRevisionRounds,
    customerRevisionRoundsUsed: usedRounds,
    customerRevisionRoundsRemaining:
      allowanceTerms.revisionAllowanceScope === 'package'
        ? Math.max(0, allowanceTerms.customerRevisionRounds - usedRounds)
        : null,
    postRevisionAllowances:
      allowanceTerms.revisionAllowanceScope === 'post'
        ? allowancePosts.map((post) => ({
            postId: post.id,
            included: allowanceTerms.customerRevisionRounds,
            used: post.customerRevisionRoundsUsed,
            remaining: Math.max(
              0,
              allowanceTerms.customerRevisionRounds - post.customerRevisionRoundsUsed,
            ),
          }))
        : [],
    totalPosts: scopedPosts.length,
    deliveredPosts: scopedPosts.filter((post) => post.stage === 'delivered').length,
    approvedPosts: scopedPosts.filter(
      (post) => post.stage === 'approved' || post.stage === 'delivered',
    ).length,
    latePostIds: proposal.posts
      .filter(
        (definition) =>
          new Date(definition.dueAt).getTime() < new Date(at).getTime() &&
          state.posts.find((post) => post.id === definition.id)?.stage !== 'delivered',
      )
      .map((post) => post.id),
    blockedPostIds: scopedPosts.filter((post) => post.stage === 'blocked').map((post) => post.id),
    waitingCustomerPostIds: scopedPosts
      .filter((post) => post.stage === 'review')
      .map((post) => post.id),
    timeline: state.events.map((event) => ({
      eventId: event.eventId,
      at: event.at,
      type: event.type,
      ...(event.postId ? { postId: event.postId } : {}),
    })),
  });
}

export function calendarPackageCustomerView(
  stateInput: CalendarPackageState,
): CalendarPackageCustomerView {
  const state = calendarPackageStateSchema.parse(stateInput);
  const report = calendarPackageReport(state, { at: state.events[state.events.length - 1]!.at });
  return {
    schemaVersion: state.schemaVersion,
    id: state.id,
    clientId: state.clientId,
    studioClientId: state.studioClientId,
    revision: state.revision,
    currentProposalDigest: state.currentProposalDigest,
    scopeAccepted: calendarPackageScopeAccepted(state),
    commercialSummary: {
      contractedPriceMinor: report.contractedPriceMinor,
      proposedPriceMinor: report.proposedPriceMinor,
      currency: report.currency,
      revisionAllowanceScope: report.revisionAllowanceScope,
      customerRevisionRoundsIncluded: report.customerRevisionRoundsIncluded,
      customerRevisionRoundsUsed: report.customerRevisionRoundsUsed,
      customerRevisionRoundsRemaining: report.customerRevisionRoundsRemaining,
      postRevisionAllowances: report.postRevisionAllowances,
    },
    proposalRevisions: state.proposalRevisions.map(({ revision, digest, proposal, at }) => ({
      revision,
      digest,
      proposal,
      at,
    })),
    acceptances: state.acceptances.map(({ proposalRevision, proposalDigest, kind, at }) => ({
      proposalRevision,
      proposalDigest,
      kind,
      at,
    })),
    proposalFeedback: state.proposalFeedback.map(
      ({ proposalRevision, proposalDigest, decision, comment, postId, at }) => ({
        proposalRevision,
        proposalDigest,
        decision,
        comment,
        ...(postId ? { postId } : {}),
        at,
      }),
    ),
    portfolioConsents: state.portfolioConsents.map(({ granted, proposalDigest, at }) => ({
      granted,
      proposalDigest,
      at,
    })),
    posts: state.posts.map((post) => ({
      id: post.id,
      stage: post.stage,
      customerRevisionRoundsUsed: post.customerRevisionRoundsUsed,
      ...(post.activeReviewDigest ? { activeReviewDigest: post.activeReviewDigest } : {}),
      reviews: post.reviews.map(({ revision, digest, review, binding, calendarPost, at }) => ({
        revision,
        digest,
        review,
        ...(binding ? { binding } : {}),
        ...(calendarPost ? { calendarPost } : {}),
        at,
      })),
      decisions: post.decisions.map(({ digest, kind, comment, at }) => ({
        digest,
        kind,
        ...(comment ? { comment } : {}),
        at,
      })),
      ...(post.approval
        ? { approval: { digest: post.approval.digest, at: post.approval.at } }
        : {}),
      ...(post.delivery
        ? { delivery: { digest: post.delivery.digest, at: post.delivery.at } }
        : {}),
      publication: {
        ...(post.publication.configuration
          ? { configuration: post.publication.configuration }
          : {}),
        ...(post.publication.digest ? { digest: post.publication.digest } : {}),
        ...(post.publication.authorization
          ? {
              authorization: {
                reviewDigest: post.publication.authorization.reviewDigest,
                publicationDigest: post.publication.authorization.publicationDigest,
                at: post.publication.authorization.at,
              },
            }
          : {}),
        authorizations: post.publication.authorizations.map(
          ({ granted, reviewDigest, publicationDigest, at }) => ({
            granted,
            ...(reviewDigest ? { reviewDigest } : {}),
            ...(publicationDigest ? { publicationDigest } : {}),
            at,
          }),
        ),
        attempts: post.publication.attempts.map((attempt) => {
          const receipt = attempt.receipts[attempt.receipts.length - 1];
          return {
            id: attempt.id,
            reviewDigest: attempt.reviewDigest,
            publicationDigest: attempt.publicationDigest,
            status: attempt.status,
            ...(receipt?.url ? { url: receipt.url } : {}),
            ...(receipt?.externalId ? { externalId: receipt.externalId } : {}),
            receipts: attempt.receipts.map(({ status, at, url, externalId }) => ({
              status,
              at,
              ...(url ? { url } : {}),
              ...(externalId ? { externalId } : {}),
            })),
          };
        }),
      },
    })),
    invoices: state.invoices.map(({ invoice: { evidence: _evidence, ...invoice }, at }) => ({
      ...invoice,
      at,
    })),
    payments: state.payments.map(({ payment: { evidence: _evidence, ...payment }, at }) => ({
      ...payment,
      at,
    })),
    timeline: state.events.map((event) => ({
      eventId: event.eventId,
      at: event.at,
      type: event.type,
      ...(event.postId ? { postId: event.postId } : {}),
    })),
  };
}

export const calendarCustomerPackageView = calendarPackageCustomerView;
