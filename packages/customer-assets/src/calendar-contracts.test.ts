import { describe, expect, test } from 'bun:test';
import {
  calendarProposalSchema,
  calendarFormatSchema,
  calendarTermsSchema,
  calendarPublicUrlSchema,
  calendarWeeklyPlanSnapshotSchema,
  calendarProductionBindingSchema,
  calendarReviewSchema,
  calendarPublicationConfigurationSchema,
  calendarCostSchema,
  calendarInvoiceSchema,
  calendarPaymentSchema,
  calendarPackageActionSchema,
  type CalendarProposal,
} from './calendar-contracts';

const digest = 'a'.repeat(64);
function proposal(): CalendarProposal {
  return {
    id: 'package-one',
    clientId: 'client-one',
    studioClientId: 'studio-one',
    title: 'Private engagement',
    period: { start: '2026-10-12', end: '2026-10-18' },
    ownership: { owner: 'client', visibility: 'private' },
    weeklyPlans: [
      {
        id: 'week-one',
        week: '2026-10-12',
        revision: 1,
        digest,
        items: [
          { id: 'item-one', title: 'First' },
          { id: 'item-two', title: 'Second' },
        ],
      },
    ],
    posts: ['one', 'two'].map((suffix, index) => ({
      id: `post-${suffix}`,
      calendarItemId: `item-${suffix}`,
      weeklyPlanId: 'week-one',
      sequence: index + 1,
      dependsOn: index ? ['post-one'] : [],
      title: suffix,
      brief: 'Real customer workflow',
      format: 'video',
      platforms: ['instagram'],
      dueAt: `2026-10-${13 + index}T20:00:00.000Z`,
    })),
    terms: {
      currency: 'PEN',
      priceMinor: 30000,
      deliverables: [{ format: 'video', platforms: ['instagram'], count: 2 }],
      customerRevisionRounds: 1,
      revisionAllowanceScope: 'package',
      turnaroundDays: 2,
      exclusions: [],
      addons: [],
      paymentGate: 'none',
      sequentialPolicy: 'predecessor-approved',
    },
  };
}
function rejected(change: (value: CalendarProposal) => void) {
  const value = proposal();
  change(value);
  expect(calendarProposalSchema.safeParse(value).success).toBe(false);
}
const studio = {
  projectId: 'studio-project',
  assetId: 'asset-one',
  revisionId: 'g:opaque-007',
  rootHash: digest,
};
const content = {
  projectId: 'content-project',
  pieceId: 'piece-one',
  revisionId: 'content:007',
  contextRevisionId: 'context:009',
};

describe('calendar schema defensive boundaries', () => {
  test('portable complete proposal and default revision scope', () => {
    expect(calendarProposalSchema.parse(proposal())).toEqual(proposal());
    const { revisionAllowanceScope: _scope, ...terms } = proposal().terms;
    expect(calendarTermsSchema.parse(terms).revisionAllowanceScope).toBe('package');
    expect(
      calendarTermsSchema.parse({ ...terms, revisionAllowanceScope: 'post' })
        .revisionAllowanceScope,
    ).toBe('post');
    expect(
      calendarTermsSchema.safeParse({ ...terms, revisionAllowanceScope: 'weekly' }).success,
    ).toBe(false);
  });

  test('money is safe nonnegative integer minor units, not floats or coercible strings', () => {
    for (const priceMinor of [0, 1, Number.MAX_SAFE_INTEGER])
      expect(calendarTermsSchema.safeParse({ ...proposal().terms, priceMinor }).success).toBe(true);
    for (const priceMinor of [-1, 0.1, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, '30000'])
      expect(calendarTermsSchema.safeParse({ ...proposal().terms, priceMinor }).success).toBe(
        false,
      );
    for (const field of ['customerRevisionRounds', 'turnaroundDays'] as const)
      expect(calendarTermsSchema.safeParse({ ...proposal().terms, [field]: 0.5 }).success).toBe(
        false,
      );
    expect(calendarTermsSchema.safeParse({ ...proposal().terms, currency: 'pen' }).success).toBe(
      false,
    );
    expect(calendarTermsSchema.safeParse({ ...proposal().terms, turnaroundDays: 0 }).success).toBe(
      false,
    );
  });

  test('deposit input is present only for deposit gates and never exceeds package price', () => {
    const terms = proposal().terms;
    for (const depositMinor of [0, terms.priceMinor])
      expect(
        calendarTermsSchema.safeParse({ ...terms, paymentGate: 'deposit', depositMinor }).success,
      ).toBe(true);
    for (const depositMinor of [undefined, terms.priceMinor + 1, -1, 1.5])
      expect(
        calendarTermsSchema.safeParse({ ...terms, paymentGate: 'deposit', depositMinor }).success,
      ).toBe(false);
    for (const paymentGate of ['none', 'paid'])
      expect(
        calendarTermsSchema.safeParse({ ...terms, paymentGate, depositMinor: 0 }).success,
      ).toBe(false);
  });

  test('duplicate addon/platform/deliverable/weekly/item/post bindings are rejected', () => {
    rejected((p) => {
      p.terms.addons = Array(2).fill({ id: 'extra', description: 'Extra', priceMinor: 1 });
    });
    rejected((p) => {
      p.posts[0]!.platforms = ['instagram', 'instagram'];
    });
    rejected((p) => {
      p.terms.deliverables[0]!.platforms = ['instagram', 'instagram'];
    });
    rejected((p) => {
      p.terms.deliverables.push({ ...p.terms.deliverables[0]! });
    });
    rejected((p) => {
      p.weeklyPlans.push(structuredClone(p.weeklyPlans[0]!));
    });
    rejected((p) => {
      p.weeklyPlans[0]!.items[1]!.id = 'item-one';
    });
    rejected((p) => {
      p.posts[1]!.id = 'post-one';
    });
    rejected((p) => {
      p.posts[1]!.calendarItemId = 'item-one';
    });
  });

  test('real dates, Monday pins, overlap and Lima inclusive period boundaries', () => {
    for (const week of ['2026-02-30', '2026-10-13', 'not-a-date'])
      expect(
        calendarWeeklyPlanSnapshotSchema.safeParse({ ...proposal().weeklyPlans[0], week }).success,
      ).toBe(false);
    rejected((p) => {
      p.period.start = '2026-02-30';
    });
    rejected((p) => {
      p.period.start = '2026-10-19';
    });
    rejected((p) => {
      p.weeklyPlans[0]!.week = '2026-10-05';
    });
    rejected((p) => {
      p.weeklyPlans[0]!.week = '2026-10-19';
    });
    for (const dueAt of ['2026-10-12T05:00:00Z', '2026-10-19T04:59:59Z']) {
      const p = proposal();
      p.posts.forEach((post) => {
        post.dueAt = dueAt;
      });
      expect(calendarProposalSchema.safeParse(p).success).toBe(true);
    }
    for (const dueAt of ['2026-10-12T04:59:59Z', '2026-10-19T05:00:00Z'])
      rejected((p) => {
        p.posts.forEach((post) => {
          post.dueAt = dueAt;
        });
      });
    rejected((p) => {
      p.period.end = '2026-10-25';
      p.posts[1]!.dueAt = '2026-10-19T05:00:00Z';
    });
    const partial = proposal();
    partial.period.start = '2026-10-13';
    expect(calendarProposalSchema.safeParse(partial).success).toBe(true);
  });

  test('dependencies must be unique earlier posts; deadlines and sequences stay ordered', () => {
    rejected((p) => {
      p.posts[0]!.dependsOn = ['post-two'];
    });
    rejected((p) => {
      p.posts[0]!.dependsOn = ['post-two'];
      p.posts[1]!.dependsOn = ['post-one'];
    });
    rejected((p) => {
      p.posts[0]!.dependsOn = ['post-one'];
    });
    rejected((p) => {
      p.posts[1]!.dependsOn = ['missing'];
    });
    rejected((p) => {
      p.posts[1]!.dependsOn = ['post-one', 'post-one'];
    });
    rejected((p) => {
      p.posts[1]!.sequence = 3;
    });
    rejected((p) => {
      p.posts[1]!.dueAt = '2026-10-12T20:00:00Z';
    });
    rejected((p) => {
      p.posts[0]!.weeklyPlanId = 'missing';
    });
    rejected((p) => {
      p.posts[0]!.calendarItemId = 'missing';
    });
    rejected((p) => {
      p.weeklyPlans[0]!.items.push({ id: 'unused', title: 'Unused' });
    });
  });

  test('deliverable totals exactly match format and unordered platform mix', () => {
    rejected((p) => {
      p.terms.deliverables[0]!.count = 1;
    });
    rejected((p) => {
      p.terms.deliverables[0]!.format = 'image';
    });
    rejected((p) => {
      p.terms.deliverables.push({ format: 'text', platforms: ['x'], count: 1 });
    });
    const p = proposal();
    p.posts.forEach((post) => {
      post.platforms = ['instagram', 'tiktok'];
    });
    p.terms.deliverables[0]!.platforms = ['tiktok', 'instagram'];
    expect(calendarProposalSchema.safeParse(p).success).toBe(true);
  });

  test('public context accepts verified ID-less business and storefront, not incomplete bindings', () => {
    const avileo = {
      origin: 'https://avileo.example',
      businessName: 'Real business',
      storefrontUrl: 'https://shop.example/catalog',
      verifiedAt: '2026-10-13T15:00:00Z',
    };
    expect(calendarProposalSchema.safeParse({ ...proposal(), context: { avileo } }).success).toBe(
      true,
    );
    expect(
      calendarProposalSchema.safeParse({
        ...proposal(),
        context: { avileo: { ...avileo, storefrontUrl: undefined } },
      }).success,
    ).toBe(false);
    expect(
      calendarProposalSchema.safeParse({
        ...proposal(),
        context: { avileo: { ...avileo, storefrontUrl: undefined, businessId: 'business-one' } },
      }).success,
    ).toBe(true);
    for (const invalid of [
      { ...avileo, origin: 'https://avileo.example/api' },
      { ...avileo, origin: 'not a URL' },
      { ...avileo, verifiedAt: undefined },
    ])
      expect(
        calendarProposalSchema.safeParse({ ...proposal(), context: { avileo: invalid } }).success,
      ).toBe(false);
    for (const stuff of [{ appId: 'app-one' }, { publicUrl: 'https://stuff.example/app' }])
      expect(calendarProposalSchema.safeParse({ ...proposal(), context: { stuff } }).success).toBe(
        true,
      );
    for (const stuff of [{}, { appId: '' }, { publicUrl: 'https://stuff.example/?token=secret' }])
      expect(calendarProposalSchema.safeParse({ ...proposal(), context: { stuff } }).success).toBe(
        false,
      );
  });

  test('public URLs reject credentials, secrets, unsafe protocols and private host classes', () => {
    expect(calendarPublicUrlSchema.safeParse('https://public.example/path').success).toBe(true);
    for (const url of [
      'not a URL',
      'http://public.example',
      'ftp://public.example',
      'https://user@public.example',
      'https://user:pass@public.example',
      'https://public.example/?token=x',
      'https://public.example/#secret',
      'https://public.example:8443',
      'https://localhost',
      'https://intranet',
      'https://host.local',
      'https://host.internal',
      'https://127.0.0.1',
      'https://10.0.0.1',
      'https://192.168.1.1',
      'https://172.16.0.1',
      'https://172.31.0.1',
      'https://169.254.1.1',
      'https://100.64.0.1',
      'https://100.127.0.1',
      'https://0.0.0.0',
      'https://224.0.0.1',
      'https://[::1]',
    ])
      expect(calendarPublicUrlSchema.safeParse(url).success).toBe(false);
  });

  test('ownership is exclusively client-private with strict unknown-key rejection', () => {
    for (const ownership of [
      { owner: 'operator', visibility: 'private' },
      { owner: 'client', visibility: 'public' },
      { owner: 'client', visibility: 'private', portfolio: true },
    ])
      expect(calendarProposalSchema.safeParse({ ...proposal(), ownership }).success).toBe(false);
    expect(calendarProposalSchema.safeParse({ ...proposal(), secret: 'not allowed' }).success).toBe(
      false,
    );
  });

  test('production pointers preserve exact opaque string revision IDs without numeric coercion', () => {
    const binding = { studio, content, verified: true };
    expect(calendarProductionBindingSchema.parse(binding)).toEqual(binding);
    for (const revisionId of [1, '', ' revision ', 'revision/one']) {
      expect(
        calendarProductionBindingSchema.safeParse({ ...binding, studio: { ...studio, revisionId } })
          .success,
      ).toBe(false);
      expect(
        calendarProductionBindingSchema.safeParse({
          ...binding,
          content: { ...content, revisionId },
        }).success,
      ).toBe(false);
      expect(
        calendarProductionBindingSchema.safeParse({
          ...binding,
          content: { ...content, contextRevisionId: revisionId },
        }).success,
      ).toBe(false);
    }
    expect(calendarProductionBindingSchema.safeParse({ ...binding, verified: false }).success).toBe(
      false,
    );
    const review = {
      studio,
      content,
      delivery: {
        deliveryId: 'delivery',
        outputId: 'output',
        sha256: digest,
        verified: true,
        visibility: 'client_visible',
      },
      caption: '',
      captionDigest: digest,
      mediaDigest: digest,
    };
    expect(calendarReviewSchema.safeParse(review).success).toBe(true);
    expect(
      calendarReviewSchema.safeParse({
        ...review,
        delivery: { ...review.delivery, visibility: 'private' },
      }).success,
    ).toBe(false);
    expect(calendarReviewSchema.safeParse({ ...review, mediaDigest: 'A'.repeat(64) }).success).toBe(
      false,
    );
  });

  test('publication target uniqueness uses the complete platform/profile/account tuple', () => {
    const target = { platform: 'instagram', profileId: 'profile-one', accountId: 'account-one' };
    const configuration = {
      targets: [target],
      profileDigest: digest,
      payloadDigest: digest,
      scheduleAt: null,
    };
    expect(calendarPublicationConfigurationSchema.safeParse(configuration).success).toBe(true);
    expect(
      calendarPublicationConfigurationSchema.safeParse({
        ...configuration,
        targets: [target, target],
      }).success,
    ).toBe(false);
    expect(
      calendarPublicationConfigurationSchema.safeParse({
        ...configuration,
        targets: [target, { ...target, accountId: 'account-two' }],
      }).success,
    ).toBe(true);
    expect(
      calendarPublicationConfigurationSchema.safeParse({
        ...configuration,
        scheduleAt: '2026-10-13T10:00:00-05:00',
      }).success,
    ).toBe(true);
    expect(
      calendarPublicationConfigurationSchema.safeParse({
        ...configuration,
        scheduleAt: '2026-10-13T10:00:00',
      }).success,
    ).toBe(false);
  });

  test('unknown costs cannot masquerade as zero and known costs require integer money', () => {
    const cost = { id: 'cost-one', kind: 'provider', currency: 'PEN', evidence: 'Provider quote' };
    expect(
      calendarCostSchema.safeParse({ ...cost, status: 'unknown', amountMinor: null }).success,
    ).toBe(true);
    for (const status of ['estimated', 'actual']) {
      expect(calendarCostSchema.safeParse({ ...cost, status, amountMinor: 0 }).success).toBe(true);
      expect(calendarCostSchema.safeParse({ ...cost, status, amountMinor: null }).success).toBe(
        false,
      );
      expect(calendarCostSchema.safeParse({ ...cost, status, amountMinor: 0.5 }).success).toBe(
        false,
      );
    }
    expect(
      calendarCostSchema.safeParse({ ...cost, status: 'unknown', amountMinor: 0 }).success,
    ).toBe(false);
  });

  test('financial and publication actions retain nested safety and discriminated strictness', () => {
    const invoice = {
      id: 'invoice-one',
      status: 'issued',
      amountMinor: 0,
      currency: 'PEN',
      url: 'https://billing.example/invoice',
      evidence: 'Issued',
    };
    const payment = {
      id: 'payment-one',
      kind: 'refund',
      status: 'confirmed',
      amountMinor: 0,
      currency: 'PEN',
      evidence: 'Receipt',
    };
    expect(calendarInvoiceSchema.safeParse(invoice).success).toBe(true);
    expect(calendarPaymentSchema.safeParse(payment).success).toBe(true);
    expect(calendarPackageActionSchema.safeParse({ type: 'record-invoice', invoice }).success).toBe(
      true,
    );
    expect(
      calendarPackageActionSchema.safeParse({
        type: 'record-payment',
        payment: { ...payment, amountMinor: -1 },
      }).success,
    ).toBe(false);
    expect(
      calendarPackageActionSchema.safeParse({
        type: 'record-invoice',
        invoice: { ...invoice, url: 'https://billing.example/?signature=secret' },
      }).success,
    ).toBe(false);
    const action = {
      type: 'reconcile-publication',
      postId: 'post-one',
      attemptId: 'attempt-one',
      status: 'published',
      evidence: 'Confirmed',
    };
    expect(calendarPackageActionSchema.safeParse(action).success).toBe(true);
    expect(calendarPackageActionSchema.safeParse({ ...action, status: 'pending' }).success).toBe(
      false,
    );
    expect(
      calendarPackageActionSchema.safeParse({
        type: 'accept',
        proposalDigest: digest,
        granted: true,
      }).success,
    ).toBe(false);
    expect(calendarPackageActionSchema.safeParse({ type: 'unknown' }).success).toBe(false);
  });

  test('all canonical formats include story without weakening deliverable matching', () => {
    for (const format of ['image', 'video', 'carousel', 'text', 'story'] as const) {
      expect(calendarFormatSchema.parse(format)).toBe(format);
      const input = proposal();
      for (const post of input.posts) post.format = format;
      input.terms.deliverables[0]!.format = format;
      expect(calendarProposalSchema.safeParse(input).success).toBe(true);
    }
    expect(calendarFormatSchema.safeParse('slideshow').success).toBe(false);
  });

  test('text bindings and reviews are strict branches with no artificial media', () => {
    const binding = {
      kind: 'text',
      verified: true,
      weeklyPlanId: 'week-one',
      calendarItemId: 'item-one',
      calendarRevision: 1,
      calendarDigest: digest,
    };
    const review = { kind: 'text', caption: 'Exact text', captionDigest: digest };
    expect(calendarProductionBindingSchema.parse(binding)).toEqual(binding);
    expect(calendarReviewSchema.parse(review)).toEqual(review);
    expect(calendarProductionBindingSchema.safeParse({ ...binding, studio }).success).toBe(false);
    expect(calendarProductionBindingSchema.safeParse({ ...binding, verified: false }).success).toBe(
      false,
    );
    for (const calendarRevision of [0, '1', 1.5])
      expect(
        calendarProductionBindingSchema.safeParse({ ...binding, calendarRevision }).success,
      ).toBe(false);
    for (const extra of [
      { mediaDigest: digest },
      { studio },
      { delivery: {} },
      { additionalMedia: [] },
    ])
      expect(calendarReviewSchema.safeParse({ ...review, ...extra }).success).toBe(false);
    expect(
      calendarReviewSchema.safeParse({ caption: review.caption, captionDigest: digest }).success,
    ).toBe(false);
    expect(
      calendarPackageActionSchema.safeParse({
        type: 'bind-review',
        postId: 'post-one',
        review,
      }).success,
    ).toBe(true);
  });

  test('legacy media pins survive optional media discriminant and selected outputs are verified unique lineage', () => {
    const delivery = {
      deliveryId: 'delivery-one',
      outputId: 'output-one',
      sha256: digest,
      verified: true,
      visibility: 'client_visible',
    };
    const review = {
      studio,
      content,
      delivery,
      caption: 'Caption',
      captionDigest: digest,
      mediaDigest: digest,
    };
    expect(calendarProductionBindingSchema.parse({ studio, verified: true })).toEqual({
      studio,
      verified: true,
    });
    expect(calendarReviewSchema.parse(review)).toEqual(review);
    expect(calendarReviewSchema.safeParse({ ...review, kind: 'media' }).success).toBe(true);
    const pin = { ...delivery, outputId: 'output-two' };
    const additionalMedia = [pin, { ...pin, outputId: 'output-three' }];
    expect(calendarReviewSchema.parse({ ...review, additionalMedia })).toEqual({
      ...review,
      additionalMedia,
    });
    for (const invalid of [
      [],
      [delivery],
      [pin, pin],
      [{ ...pin, deliveryId: 'another-delivery' }],
      [{ ...pin, verified: false }],
      [{ ...pin, visibility: 'internal' }],
      [{ ...pin, sha256: 'bad' }],
      [{ ...pin, contentUrl: 'https://untrusted.example.com/media' }],
    ])
      expect(calendarReviewSchema.safeParse({ ...review, additionalMedia: invalid }).success).toBe(
        false,
      );
  });

  test('proposal feedback is typed, requires exact digest and rejects undeclared actors', () => {
    const feedback = {
      type: 'proposal-feedback',
      proposalDigest: digest,
      decision: 'request-changes',
      comment: 'Adjust the calendar before acceptance',
      postId: 'post-one',
    };
    expect(calendarPackageActionSchema.parse(feedback)).toEqual(feedback);
    expect(calendarPackageActionSchema.safeParse({ ...feedback, actor: 'customer' }).success).toBe(
      false,
    );
    expect(
      calendarPackageActionSchema.safeParse({ ...feedback, decision: 'approve' }).success,
    ).toBe(false);
    expect(
      calendarPackageActionSchema.safeParse({ ...feedback, proposalDigest: 'invalid' }).success,
    ).toBe(false);
    expect(calendarPackageActionSchema.safeParse({ ...feedback, comment: '' }).success).toBe(false);
  });
});
