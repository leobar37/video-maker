import { z } from 'zod';

const identifier = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]*$/);
const text = z.string().min(1).max(10000);
const integer = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const positiveInteger = integer.min(1);
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const date = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((value) => {
    const parsed = new Date(`${value}T00:00:00.000Z`);
    return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
  }, 'Invalid calendar date');
const instant = z.iso.datetime({ offset: true });
const currency = z.string().regex(/^[A-Z]{3}$/);

/** Public links only: signed links, credential parameters and fragments are not persisted. */
export const calendarPublicUrlSchema = z
  .string()
  .url()
  .max(2048)
  .superRefine((value, ctx) => {
    try {
      const url = new URL(value);
      if (
        url.protocol !== 'https:' ||
        url.username ||
        url.password ||
        url.hash ||
        url.search ||
        url.port ||
        /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|0\.|224\.|\[)/i.test(
          url.hostname,
        ) ||
        !url.hostname.includes('.') ||
        /\.(local|internal)$/i.test(url.hostname)
      ) {
        ctx.addIssue({
          code: 'custom',
          message: 'Expected a public HTTPS URL without credentials or secrets',
        });
      }
    } catch {
      ctx.addIssue({ code: 'custom', message: 'Invalid public URL' });
    }
  });

export const calendarActorSchema = z
  .object({
    id: identifier,
    role: z.enum(['operator', 'customer', 'agent']),
    clientId: identifier,
  })
  .strict();
export const calendarActionContextSchema = z
  .object({
    eventId: identifier,
    at: instant,
    actor: calendarActorSchema,
  })
  .strict();
export const calendarPlatformSchema = z.enum([
  'instagram',
  'tiktok',
  'youtube',
  'linkedin',
  'x',
  'facebook',
]);
export const calendarFormatSchema = z.enum(['video', 'image', 'carousel', 'text', 'story']);
const platforms = z
  .array(calendarPlatformSchema)
  .min(1)
  .max(6)
  .refine((items) => new Set(items).size === items.length, 'Duplicate platform');
export const calendarDeliverableSchema = z
  .object({
    format: calendarFormatSchema,
    platforms,
    count: positiveInteger,
  })
  .strict();
export const calendarTermsSchema = z
  .object({
    currency,
    priceMinor: integer,
    deliverables: z.array(calendarDeliverableSchema).min(1).max(100),
    customerRevisionRounds: integer,
    revisionAllowanceScope: z.enum(['package', 'post']).default('package'),
    turnaroundDays: positiveInteger,
    exclusions: z.array(text).max(100),
    addons: z
      .array(z.object({ id: identifier, description: text, priceMinor: integer }).strict())
      .max(100),
    overage: z.object({ description: text, priceMinor: integer }).strict().optional(),
    paymentGate: z.enum(['none', 'deposit', 'paid']),
    depositMinor: integer.optional(),
    sequentialPolicy: z.enum(['predecessor-approved', 'predecessor-delivered']),
  })
  .strict()
  .superRefine((terms, ctx) => {
    if (
      terms.paymentGate === 'deposit' &&
      (terms.depositMinor === undefined || terms.depositMinor > terms.priceMinor)
    ) {
      ctx.addIssue({
        code: 'custom',
        message: 'Deposit gate requires a deposit no greater than the price',
      });
    }
    if (terms.paymentGate !== 'deposit' && terms.depositMinor !== undefined) {
      ctx.addIssue({ code: 'custom', message: 'Deposit is only valid for a deposit gate' });
    }
    if (new Set(terms.addons.map((addon) => addon.id)).size !== terms.addons.length) {
      ctx.addIssue({ code: 'custom', message: 'Duplicate addon id' });
    }
  });
export const calendarWeeklyPlanSnapshotSchema = z
  .object({
    id: identifier,
    week: date.refine(
      (value) => new Date(`${value}T00:00:00Z`).getUTCDay() === 1,
      'Weekly plans must begin on Monday',
    ),
    revision: positiveInteger,
    digest: hash,
    items: z
      .array(z.object({ id: identifier, title: text, description: text.optional() }).strict())
      .min(1)
      .max(500),
  })
  .strict();
export const calendarProposalPostSchema = z
  .object({
    id: identifier,
    calendarItemId: identifier,
    weeklyPlanId: identifier,
    sequence: positiveInteger,
    dependsOn: z.array(identifier).max(500),
    title: text,
    brief: text,
    format: calendarFormatSchema,
    platforms,
    dueAt: instant,
  })
  .strict();
export const calendarProposalSchema = z
  .object({
    id: identifier,
    clientId: identifier,
    studioClientId: identifier,
    title: text,
    period: z.object({ start: date, end: date }).strict(),
    ownership: z.object({ owner: z.literal('client'), visibility: z.literal('private') }).strict(),
    context: z
      .object({
        stuff: z
          .object({ publicUrl: calendarPublicUrlSchema.optional(), appId: identifier.optional() })
          .strict()
          .refine(
            (stuff) => Boolean(stuff.publicUrl || stuff.appId),
            'Stuff requires a public URL or app reference',
          )
          .optional(),
        avileo: z
          .object({
            origin: calendarPublicUrlSchema.refine((value) => {
              try {
                return new URL(value).pathname === '/';
              } catch {
                return false;
              }
            }, 'Expected an origin'),
            businessId: identifier.optional(),
            businessName: text,
            storefrontUrl: calendarPublicUrlSchema.optional(),
            verifiedAt: instant,
          })
          .strict()
          .refine(
            (avileo) => Boolean(avileo.businessId || avileo.storefrontUrl),
            'Business without an ID requires a verified storefront',
          )
          .optional(),
      })
      .strict()
      .optional(),
    weeklyPlans: z.array(calendarWeeklyPlanSnapshotSchema).min(1).max(100),
    posts: z.array(calendarProposalPostSchema).min(1).max(500),
    terms: calendarTermsSchema,
  })
  .strict()
  .superRefine((proposal, ctx) => {
    const fail = (message: string) => ctx.addIssue({ code: 'custom', message });
    if (proposal.period.start > proposal.period.end) fail('Period start must precede end');
    const plans = new Map(proposal.weeklyPlans.map((plan) => [plan.id, plan]));
    if (plans.size !== proposal.weeklyPlans.length) fail('Duplicate weekly plan id');
    const plannedItems = new Set<string>();
    for (const plan of proposal.weeklyPlans) {
      if (new Set(plan.items.map((item) => item.id)).size !== plan.items.length)
        fail('Duplicate calendar item id');
      const weekEnd = new Date(`${plan.week}T00:00:00Z`).getTime() + 7 * 86400000;
      if (
        plan.week > proposal.period.end ||
        weekEnd <= new Date(`${proposal.period.start}T00:00:00Z`).getTime()
      )
        fail('Weekly plan does not overlap package period');
      for (const item of plan.items) plannedItems.add(JSON.stringify([plan.id, item.id]));
    }
    const posts = new Map(proposal.posts.map((post) => [post.id, post]));
    if (posts.size !== proposal.posts.length) fail('Duplicate post id');
    const usedItems = new Set<string>();
    for (const [index, post] of proposal.posts.entries()) {
      if (post.sequence !== index + 1) fail('Posts must have contiguous ordered sequences');
      const itemKey = JSON.stringify([post.weeklyPlanId, post.calendarItemId]);
      if (!plannedItems.has(itemKey) || usedItems.has(itemKey))
        fail('Post must bind one unique pinned calendar item');
      usedItems.add(itemKey);
      const dueInstant = new Date(post.dueAt);
      if (Number.isFinite(dueInstant.getTime())) {
        const parts = new Intl.DateTimeFormat('en-CA', {
          timeZone: 'America/Lima',
          year: 'numeric',
          month: '2-digit',
          day: '2-digit',
        }).formatToParts(dueInstant);
        const dueDate = `${parts.find((entry) => entry.type === 'year')!.value}-${parts.find((entry) => entry.type === 'month')!.value}-${parts.find((entry) => entry.type === 'day')!.value}`;
        if (dueDate < proposal.period.start || dueDate > proposal.period.end)
          fail('Post deadline is outside period');
        const plan = plans.get(post.weeklyPlanId);
        if (
          plan &&
          (dueDate < plan.week ||
            new Date(`${dueDate}T00:00:00Z`).getTime() >=
              new Date(`${plan.week}T00:00:00Z`).getTime() + 7 * 86400000)
        )
          fail('Post deadline must belong to its pinned week');
      }
      if (
        new Set(post.dependsOn).size !== post.dependsOn.length ||
        post.dependsOn.some((id) => !posts.has(id) || posts.get(id)!.sequence >= post.sequence)
      )
        fail('Dependencies must be unique earlier posts');
      if (index > 0 && new Date(proposal.posts[index - 1]!.dueAt).getTime() > dueInstant.getTime())
        fail('Sequential post deadlines must not run backwards');
    }
    if (plannedItems.size !== usedItems.size)
      fail('Every pinned calendar item must have a package post');
    const mixKey = (item: { format: string; platforms: string[] }) =>
      `${item.format}:${[...item.platforms].sort().join(',')}`;
    const actual = new Map<string, number>();
    for (const post of proposal.posts)
      actual.set(mixKey(post), (actual.get(mixKey(post)) ?? 0) + 1);
    const included = new Map<string, number>();
    for (const deliverable of proposal.terms.deliverables) {
      const key = mixKey(deliverable);
      if (included.has(key)) fail('Duplicate deliverable mix');
      included.set(key, deliverable.count);
    }
    if (
      actual.size !== included.size ||
      [...actual].some(([key, count]) => included.get(key) !== count)
    )
      fail('Included deliverable counts must exactly match the post mix');
  });
export const calendarTemplateSchema = z
  .object({
    id: identifier,
    name: text,
    description: text,
    terms: calendarTermsSchema,
    periodDays: positiveInteger,
  })
  .strict();
export const CalendarPackageTemplateSchema = calendarTemplateSchema;
export const calendarStudioPointerSchema = z
  .object({
    projectId: identifier,
    assetId: identifier,
    revisionId: identifier,
    rootHash: hash,
  })
  .strict();
export const calendarContentPointerSchema = z
  .object({
    projectId: identifier,
    pieceId: identifier,
    revisionId: identifier,
    contextRevisionId: identifier,
  })
  .strict();
export const calendarMediaProductionBindingSchema = z
  .object({
    kind: z.literal('media').optional(),
    studio: calendarStudioPointerSchema,
    content: calendarContentPointerSchema.optional(),
    verified: z.literal(true),
  })
  .strict();
export const calendarTextProductionBindingSchema = z
  .object({
    kind: z.literal('text'),
    verified: z.literal(true),
    weeklyPlanId: identifier,
    calendarItemId: identifier,
    calendarRevision: positiveInteger,
    calendarDigest: hash,
  })
  .strict();
export const calendarProductionBindingSchema = z.union([
  calendarMediaProductionBindingSchema,
  calendarTextProductionBindingSchema,
]);
export const calendarReviewMediaPinSchema = z
  .object({
    deliveryId: identifier,
    outputId: identifier,
    sha256: hash,
    verified: z.literal(true),
    visibility: z.literal('client_visible'),
  })
  .strict();
export const calendarMediaReviewSchema = z
  .object({
    kind: z.literal('media').optional(),
    studio: calendarStudioPointerSchema,
    content: calendarContentPointerSchema.optional(),
    delivery: calendarReviewMediaPinSchema,
    additionalMedia: z.array(calendarReviewMediaPinSchema).min(1).max(499).optional(),
    caption: z.string().max(20000),
    captionDigest: hash,
    mediaDigest: hash,
  })
  .strict()
  .superRefine((review, ctx) => {
    const media = [review.delivery, ...(review.additionalMedia ?? [])];
    if (new Set(media.map((pin) => pin.outputId)).size !== media.length)
      ctx.addIssue({ code: 'custom', message: 'Duplicate review output' });
    if (media.some((pin) => pin.deliveryId !== review.delivery.deliveryId))
      ctx.addIssue({ code: 'custom', message: 'Review outputs must share delivery lineage' });
  });
export const calendarTextReviewSchema = z
  .object({
    kind: z.literal('text'),
    caption: z.string().max(20000),
    captionDigest: hash,
  })
  .strict();
export const calendarReviewSchema = z.union([calendarMediaReviewSchema, calendarTextReviewSchema]);
export const calendarPublicationConfigurationSchema = z
  .object({
    targets: z
      .array(
        z
          .object({
            platform: calendarPlatformSchema,
            profileId: identifier,
            accountId: identifier,
          })
          .strict(),
      )
      .min(1)
      .max(50),
    profileDigest: hash,
    scheduleAt: instant.nullable(),
    payloadDigest: hash,
  })
  .strict()
  .superRefine((configuration, ctx) => {
    const keys = configuration.targets.map(
      (target) => `${target.platform}:${target.profileId}:${target.accountId}`,
    );
    if (new Set(keys).size !== keys.length)
      ctx.addIssue({ code: 'custom', message: 'Duplicate publication target' });
  });
export const calendarPublicationStatusSchema = z.enum([
  'scheduled',
  'submitted',
  'pending',
  'uncertain',
  'published',
  'failed',
]);
export const calendarInvoiceSchema = z
  .object({
    id: identifier,
    status: z.enum(['issued', 'overdue', 'paid', 'void']),
    amountMinor: integer,
    currency,
    url: calendarPublicUrlSchema,
    evidence: text,
  })
  .strict();
export const calendarPaymentSchema = z
  .object({
    id: identifier,
    invoiceId: identifier.optional(),
    kind: z.enum(['collection', 'refund']),
    status: z.enum(['pending', 'confirmed', 'failed']),
    amountMinor: integer,
    currency,
    url: calendarPublicUrlSchema.optional(),
    evidence: text,
  })
  .strict();
export const calendarCostSchema = z
  .object({
    id: identifier,
    postId: identifier.optional(),
    kind: z.enum(['provider', 'labor', 'other']),
    status: z.enum(['unknown', 'estimated', 'actual']),
    amountMinor: integer.nullable(),
    currency,
    evidence: text,
  })
  .strict()
  .superRefine((cost, ctx) => {
    if ((cost.status === 'unknown') !== (cost.amountMinor === null))
      ctx.addIssue({
        code: 'custom',
        message: 'Unknown cost must be null; known cost must be integer money',
      });
  });

export const calendarPackageActionSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('propose'), proposal: calendarProposalSchema }).strict(),
  z.object({ type: z.literal('amend'), proposal: calendarProposalSchema, reason: text }).strict(),
  z.object({ type: z.literal('accept'), proposalDigest: hash }).strict(),
  z
    .object({
      type: z.literal('proposal-feedback'),
      proposalDigest: hash,
      decision: z.enum(['comment', 'request-changes', 'reject']),
      comment: text,
      postId: identifier.optional(),
    })
    .strict(),
  z
    .object({ type: z.literal('portfolio-consent'), granted: z.boolean(), proposalDigest: hash })
    .strict(),
  z
    .object({
      type: z.literal('bind-production'),
      postId: identifier,
      binding: calendarProductionBindingSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal('start'),
      postId: identifier,
      producerId: identifier,
      attemptId: identifier,
    })
    .strict(),
  z.object({ type: z.literal('block'), postId: identifier, reason: text }).strict(),
  z
    .object({
      type: z.literal('retry'),
      postId: identifier,
      producerId: identifier,
      attemptId: identifier,
      reason: text,
    })
    .strict(),
  z.object({ type: z.literal('internal-correction'), postId: identifier, reason: text }).strict(),
  z
    .object({ type: z.literal('bind-review'), postId: identifier, review: calendarReviewSchema })
    .strict(),
  z
    .object({ type: z.literal('comment'), postId: identifier, reviewDigest: hash, comment: text })
    .strict(),
  z
    .object({
      type: z.literal('request-changes'),
      postId: identifier,
      reviewDigest: hash,
      comment: text,
    })
    .strict(),
  z.object({ type: z.literal('approve'), postId: identifier, reviewDigest: hash }).strict(),
  z
    .object({ type: z.literal('deliver'), postId: identifier, reviewDigest: hash, evidence: text })
    .strict(),
  z
    .object({
      type: z.literal('configure-publication'),
      postId: identifier,
      configuration: calendarPublicationConfigurationSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal('authorize-publication'),
      postId: identifier,
      reviewDigest: hash,
      publicationDigest: hash,
    })
    .strict(),
  z.object({ type: z.literal('revoke-publication'), postId: identifier, reason: text }).strict(),
  z
    .object({
      type: z.literal('record-publication'),
      postId: identifier,
      attemptId: identifier,
      status: calendarPublicationStatusSchema,
      evidence: text,
      externalId: identifier.optional(),
      url: calendarPublicUrlSchema.optional(),
      retryOf: identifier.optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal('reconcile-publication'),
      postId: identifier,
      attemptId: identifier,
      status: z.enum(['published', 'failed']),
      evidence: text,
      externalId: identifier.optional(),
      url: calendarPublicUrlSchema.optional(),
    })
    .strict(),
  z.object({ type: z.literal('record-invoice'), invoice: calendarInvoiceSchema }).strict(),
  z.object({ type: z.literal('record-payment'), payment: calendarPaymentSchema }).strict(),
  z.object({ type: z.literal('record-cost'), cost: calendarCostSchema }).strict(),
]);
const attestation = z.object({ eventId: identifier, at: instant, actorId: identifier }).strict();
const editorialDecision = attestation
  .extend({
    digest: hash,
    kind: z.enum(['comment', 'request-changes', 'approve']),
    comment: text.optional(),
  })
  .strict();
export const calendarPostStateSchema = z
  .object({
    id: identifier,
    stage: z.enum(['queued', 'in-production', 'blocked', 'review', 'approved', 'delivered']),
    binding: calendarProductionBindingSchema.optional(),
    attempts: z.array(
      z
        .object({
          id: identifier,
          producerId: identifier,
          at: instant,
          status: z.enum(['in-production', 'blocked', 'completed']),
          reason: text.optional(),
        })
        .strict(),
    ),
    blockedReason: text.optional(),
    customerRevisionRoundsUsed: integer,
    internalCorrections: z.array(attestation.extend({ reason: text }).strict()),
    reviews: z.array(
      attestation
        .extend({ revision: positiveInteger, digest: hash, review: calendarReviewSchema })
        .extend({
          binding: calendarTextProductionBindingSchema.optional(),
          calendarPost: calendarProposalPostSchema.optional(),
        })
        .strict(),
    ),
    activeReviewDigest: hash.optional(),
    decisions: z.array(editorialDecision),
    approval: attestation.extend({ digest: hash }).strict().optional(),
    delivery: attestation.extend({ digest: hash, evidence: text }).strict().optional(),
    publication: z
      .object({
        configuration: calendarPublicationConfigurationSchema.optional(),
        digest: hash.optional(),
        authorization: attestation
          .extend({ reviewDigest: hash, publicationDigest: hash })
          .strict()
          .optional(),
        authorizations: z.array(
          attestation
            .extend({
              granted: z.boolean(),
              reviewDigest: hash.optional(),
              publicationDigest: hash.optional(),
              reason: text.optional(),
            })
            .strict(),
        ),
        attempts: z.array(
          z
            .object({
              id: identifier,
              reviewDigest: hash,
              publicationDigest: hash,
              status: calendarPublicationStatusSchema,
              receipts: z.array(
                attestation
                  .extend({
                    status: calendarPublicationStatusSchema,
                    evidence: text,
                    externalId: identifier.optional(),
                    url: calendarPublicUrlSchema.optional(),
                  })
                  .strict(),
              ),
            })
            .strict(),
        ),
      })
      .strict(),
  })
  .strict();
export const calendarPackageStateSchema = z
  .object({
    schemaVersion: z.literal(1),
    id: identifier,
    clientId: identifier,
    studioClientId: identifier,
    revision: positiveInteger,
    currentProposalDigest: hash,
    proposalRevisions: z
      .array(
        attestation
          .extend({
            revision: positiveInteger,
            digest: hash,
            proposal: calendarProposalSchema,
            reason: text.optional(),
          })
          .strict(),
      )
      .min(1),
    acceptances: z.array(
      attestation
        .extend({
          proposalRevision: positiveInteger,
          proposalDigest: hash,
          kind: z.enum(['acceptance', 'amendment']),
        })
        .strict(),
    ),
    proposalFeedback: z
      .array(
        attestation
          .extend({
            proposalRevision: positiveInteger,
            proposalDigest: hash,
            decision: z.enum(['comment', 'request-changes', 'reject']),
            comment: text,
            postId: identifier.optional(),
          })
          .strict(),
      )
      .default([]),
    posts: z.array(calendarPostStateSchema).min(1),
    portfolioConsents: z.array(
      attestation.extend({ granted: z.boolean(), proposalDigest: hash }).strict(),
    ),
    invoices: z.array(attestation.extend({ invoice: calendarInvoiceSchema }).strict()),
    payments: z.array(attestation.extend({ payment: calendarPaymentSchema }).strict()),
    costs: z.array(attestation.extend({ cost: calendarCostSchema }).strict()),
    events: z
      .array(
        calendarActionContextSchema
          .extend({
            type: z.enum([
              'create',
              ...calendarPackageActionSchema.options.map((schema) => schema.shape.type.value),
            ]),
            actionDigest: hash,
            action: calendarPackageActionSchema.optional(),
            postId: identifier.optional(),
            proposalDigest: hash,
          })
          .strict(),
      )
      .min(1),
  })
  .strict();

export const calendarPackageReportSchema = z
  .object({
    packageId: identifier,
    currency,
    contractedPriceMinor: integer.nullable(),
    proposedPriceMinor: integer,
    confirmedCollectedNetMinor: z
      .number()
      .int()
      .min(-Number.MAX_SAFE_INTEGER)
      .max(Number.MAX_SAFE_INTEGER),
    estimatedCostMinor: integer.nullable(),
    actualCostMinor: integer.nullable(),
    knownEstimatedCostMinor: integer,
    knownActualCostMinor: integer,
    unknownCostIds: z.array(identifier),
    unknownProviderPostIds: z.array(identifier),
    costsComplete: z.boolean(),
    projectedMarginMinor: z
      .number()
      .int()
      .min(-Number.MAX_SAFE_INTEGER)
      .max(Number.MAX_SAFE_INTEGER)
      .nullable(),
    realizedMarginMinor: z
      .number()
      .int()
      .min(-Number.MAX_SAFE_INTEGER)
      .max(Number.MAX_SAFE_INTEGER)
      .nullable(),
    scopeAccepted: z.boolean(),
    revisionAllowanceScope: z.enum(['package', 'post']),
    customerRevisionRoundsIncluded: integer,
    customerRevisionRoundsUsed: integer,
    customerRevisionRoundsRemaining: integer.nullable(),
    postRevisionAllowances: z.array(
      z
        .object({ postId: identifier, included: integer, used: integer, remaining: integer })
        .strict(),
    ),
    totalPosts: integer,
    deliveredPosts: integer,
    approvedPosts: integer,
    latePostIds: z.array(identifier),
    blockedPostIds: z.array(identifier),
    waitingCustomerPostIds: z.array(identifier),
    timeline: z.array(
      z
        .object({
          eventId: identifier,
          at: instant,
          type: z.string(),
          postId: identifier.optional(),
        })
        .strict(),
    ),
  })
  .strict();

export type CalendarActor = z.infer<typeof calendarActorSchema>;
export type CalendarActionContext = z.infer<typeof calendarActionContextSchema>;
export type CalendarPlatform = z.infer<typeof calendarPlatformSchema>;
export type CalendarFormat = z.infer<typeof calendarFormatSchema>;
export type CalendarTerms = z.infer<typeof calendarTermsSchema>;
export type CalendarWeeklyPlanSnapshot = z.infer<typeof calendarWeeklyPlanSnapshotSchema>;
export type CalendarProposalPost = z.infer<typeof calendarProposalPostSchema>;
export type CalendarProposal = z.infer<typeof calendarProposalSchema>;
export type CalendarTemplate = z.infer<typeof calendarTemplateSchema>;
export type CalendarPackageTemplate = CalendarTemplate;
export type InstantiateCalendarPackageProposalInput = Omit<CalendarProposal, 'terms'> & {
  terms?: Partial<CalendarTerms>;
};
export type CalendarProductionBinding = z.infer<typeof calendarProductionBindingSchema>;
export type CalendarMediaProductionBinding = z.infer<typeof calendarMediaProductionBindingSchema>;
export type CalendarTextProductionBinding = z.infer<typeof calendarTextProductionBindingSchema>;
export type CalendarReviewMediaPin = z.infer<typeof calendarReviewMediaPinSchema>;
export type CalendarMediaReview = z.infer<typeof calendarMediaReviewSchema>;
export type CalendarTextReview = z.infer<typeof calendarTextReviewSchema>;
export type CalendarReview = z.infer<typeof calendarReviewSchema>;
export type CalendarPublicationConfiguration = z.infer<
  typeof calendarPublicationConfigurationSchema
>;
export type CalendarPublicationStatus = z.infer<typeof calendarPublicationStatusSchema>;
export type CalendarInvoice = z.infer<typeof calendarInvoiceSchema>;
export type CalendarPayment = z.infer<typeof calendarPaymentSchema>;
export type CalendarCost = z.infer<typeof calendarCostSchema>;
export type CalendarPackageAction = z.infer<typeof calendarPackageActionSchema>;
export type CalendarPostState = z.infer<typeof calendarPostStateSchema>;
export type CalendarPackageState = z.infer<typeof calendarPackageStateSchema>;
export type CalendarPackageReport = z.infer<typeof calendarPackageReportSchema>;
export type CalendarCustomerCommercialSummary = Pick<
  CalendarPackageReport,
  | 'contractedPriceMinor'
  | 'proposedPriceMinor'
  | 'currency'
  | 'revisionAllowanceScope'
  | 'customerRevisionRoundsIncluded'
  | 'customerRevisionRoundsUsed'
  | 'customerRevisionRoundsRemaining'
  | 'postRevisionAllowances'
>;

/** Deliberate allowlist projection; never serialize domain state to members. */
export interface CalendarCustomerPackageView {
  schemaVersion: 1;
  id: string;
  clientId: string;
  studioClientId: string;
  revision: number;
  currentProposalDigest: string;
  scopeAccepted: boolean;
  commercialSummary: CalendarCustomerCommercialSummary;
  proposalRevisions: Array<{
    revision: number;
    digest: string;
    proposal: CalendarProposal;
    at: string;
  }>;
  acceptances: Array<{
    proposalRevision: number;
    proposalDigest: string;
    kind: 'acceptance' | 'amendment';
    at: string;
  }>;
  proposalFeedback: Array<{
    proposalRevision: number;
    proposalDigest: string;
    decision: 'comment' | 'request-changes' | 'reject';
    comment: string;
    postId?: string;
    at: string;
  }>;
  portfolioConsents: Array<{ granted: boolean; proposalDigest: string; at: string }>;
  posts: Array<{
    id: string;
    stage: CalendarPostState['stage'];
    customerRevisionRoundsUsed: number;
    activeReviewDigest?: string;
    reviews: Array<{
      revision: number;
      digest: string;
      review: CalendarReview;
      binding?: CalendarTextProductionBinding;
      calendarPost?: CalendarProposalPost;
      at: string;
    }>;
    decisions: Array<{
      digest: string;
      kind: 'comment' | 'request-changes' | 'approve';
      comment?: string;
      at: string;
    }>;
    approval?: { digest: string; at: string };
    delivery?: { digest: string; at: string };
    publication: {
      configuration?: CalendarPublicationConfiguration;
      digest?: string;
      authorization?: { reviewDigest: string; publicationDigest: string; at: string };
      authorizations: Array<{
        granted: boolean;
        reviewDigest?: string;
        publicationDigest?: string;
        at: string;
      }>;
      attempts: Array<{
        id: string;
        reviewDigest: string;
        publicationDigest: string;
        status: CalendarPublicationStatus;
        url?: string;
        externalId?: string;
        receipts: Array<{
          status: CalendarPublicationStatus;
          at: string;
          url?: string;
          externalId?: string;
        }>;
      }>;
    };
  }>;
  invoices: Array<Omit<CalendarInvoice, 'evidence'> & { at: string }>;
  payments: Array<Omit<CalendarPayment, 'evidence'> & { at: string }>;
  timeline: CalendarPackageReport['timeline'];
}
export type CalendarPackageCustomerView = CalendarCustomerPackageView;
export interface CreateCalendarPackageRequest {
  proposal: CalendarProposal;
}
export interface ApplyCalendarPackageActionRequest {
  expectedRevision: number;
  action: CalendarPackageAction;
}
export interface CalendarPackageHistoryView {
  events: CalendarPackageReport['timeline'];
}

// Safe ESM cycle: domain imports declarations, but invokes no schema at module initialization.
export {
  CalendarDomainError,
  calendarDigest,
  createCalendarPackage,
  applyCalendarPackageAction,
  proposalDigest,
  reviewDigest,
  publicationDigest,
  instantiateCalendarPackageProposal,
  calendarPackageScopeAccepted,
  calendarPackageReport,
  calendarPackageCustomerView,
  calendarCustomerPackageView,
} from './calendar-domain';
