import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type {
  MeInfo,
  Page,
  CalendarPackageResource,
  CalendarPackageSummary,
} from '@videomaker/customer-assets';
import type * as ApiModule from '../src/api/client';
import {
  applyCalendarPackageAction,
  calendarPackageCustomerView,
  createCalendarPackage,
} from '@videomaker/customer-assets/calendar';
import type { CalendarPackageState, CalendarProposal } from '@videomaker/customer-assets/calendar';

vi.mock('../src/api/client', async (original) => {
  const actual = await original<typeof ApiModule>();
  return {
    ...actual,
    portal: {
      listCalendarPackages: vi.fn(),
      getCalendarPackage: vi.fn(),
      createCalendarPackage: vi.fn(),
      applyCalendarPackageAction: vi.fn(),
    },
  };
});
const session = vi.hoisted(() => ({
  value: {
    me: { kind: 'member', role: 'member', userId: 'user-one', email: 'client@example.test' },
  } as MeInfo,
}));
vi.mock('../src/features/auth/session', () => ({ useSession: () => ({ me: session.value }) }));

import { ApiClientError, portal } from '../src/api/client';
import {
  CalendarPackagesPage,
  safeCalendarMediaUrl,
} from '../src/features/calendars/CalendarPackagesPage';
import { calendarPackageKey, calendarPackagesKey } from '../src/features/calendars/hooks';

const sdk = vi.mocked(portal, true);
const CLIENT = 'client-one';
const HASH = 'a'.repeat(64);
const REVIEW = 'b'.repeat(64);
const PUBLICATION = 'c'.repeat(64);
const AT = '2026-10-13T15:00:00.000Z';
let resource: CalendarPackageResource;
let proposal: CalendarProposal;

function acceptFixtureState(state: CalendarPackageState) {
  return applyCalendarPackageAction(
    state,
    { type: 'accept', proposalDigest: state.currentProposalDigest },
    {
      eventId: 'event-accept',
      at: AT,
      actor: { id: 'user-one', role: 'customer', clientId: CLIENT },
    },
  );
}
async function fixture({ accepted = false } = {}): Promise<CalendarPackageResource> {
  proposal = {
    id: 'package-one',
    clientId: CLIENT,
    studioClientId: 'studio-client-one',
    title: 'Plan de dos semanas',
    period: { start: '2026-10-12', end: '2026-10-25' },
    ownership: { owner: 'client', visibility: 'private' },
    weeklyPlans: [
      {
        id: 'week-one',
        week: '2026-10-12',
        revision: 1,
        digest: HASH,
        items: [{ id: 'item-one', title: 'Producto real' }],
      },
      {
        id: 'week-two',
        week: '2026-10-19',
        revision: 1,
        digest: HASH,
        items: [{ id: 'item-two', title: 'Historia del equipo' }],
      },
    ],
    posts: [
      {
        id: 'post-one',
        calendarItemId: 'item-one',
        weeklyPlanId: 'week-one',
        sequence: 1,
        dependsOn: [],
        title: 'Producto real',
        brief: 'Demostrar el producto',
        format: 'image',
        platforms: ['instagram'],
        dueAt: '2026-10-14T15:00:00.000Z',
      },
      {
        id: 'post-two',
        calendarItemId: 'item-two',
        weeklyPlanId: 'week-two',
        sequence: 2,
        dependsOn: ['post-one'],
        title: 'Historia del equipo',
        brief: 'Presentar al equipo',
        format: 'text',
        platforms: ['linkedin'],
        dueAt: '2026-10-21T15:00:00.000Z',
      },
    ],
    terms: {
      currency: 'PEN',
      priceMinor: 30000,
      deliverables: [
        { format: 'image', platforms: ['instagram'], count: 1 },
        { format: 'text', platforms: ['linkedin'], count: 1 },
      ],
      customerRevisionRounds: 2,
      revisionAllowanceScope: 'package',
      turnaroundDays: 2,
      exclusions: ['No incluye anuncios'],
      addons: [],
      paymentGate: 'none',
      sequentialPolicy: 'predecessor-approved',
    },
  };
  let state = await createCalendarPackage(proposal, {
    eventId: 'event-one',
    at: AT,
    actor: { id: 'operator-one', role: 'operator', clientId: CLIENT },
  });
  if (accepted) state = await acceptFixtureState(state);
  const view = calendarPackageCustomerView(state);
  view.posts[0]!.stage = 'review';
  view.posts[0]!.activeReviewDigest = REVIEW;
  view.posts[0]!.reviews = [
    {
      revision: 1,
      digest: REVIEW,
      at: AT,
      review: {
        studio: {
          projectId: 'project-one',
          assetId: 'asset-one',
          revisionId: 'revision-one',
          rootHash: HASH,
        },
        delivery: {
          deliveryId: 'delivery-one',
          outputId: 'output-one',
          sha256: HASH,
          verified: true,
          visibility: 'client_visible',
        },
        caption: 'Caption exacto <script>no ejecutar</script>',
        captionDigest: HASH,
        mediaDigest: HASH,
      },
    },
  ];
  view.posts[0]!.publication.configuration = {
    targets: [{ platform: 'instagram', accountId: 'account-one', profileId: 'profile-one' }],
    profileDigest: HASH,
    payloadDigest: HASH,
    scheduleAt: '2026-10-20T15:00:00.000Z',
  };
  view.posts[0]!.publication.digest = PUBLICATION;
  return {
    package: view,
    media: [
      {
        deliveryId: 'delivery-one',
        outputId: 'output-one',
        outputName: 'image.png',
        mediaType: 'image/png',
        sha256: HASH,
        contentUrl: '/api/v1/deliveries/delivery-one/outputs/image.png',
      },
    ],
    operatorState: state,
  };
}
function summary(value: CalendarPackageResource): CalendarPackageSummary {
  const current = value.package.proposalRevisions.find(
    (entry) => entry.digest === value.package.currentProposalDigest,
  )!;
  const posts = value.package.posts.filter((post) =>
    current.proposal.posts.some((planned) => planned.id === post.id),
  );
  return {
    id: value.package.id,
    title: current.proposal.title,
    revision: value.package.revision,
    period: current.proposal.period,
    scopeAccepted: value.package.scopeAccepted,
    posts: {
      total: current.proposal.posts.length,
      approved: posts.filter((post) => post.stage === 'approved' || post.stage === 'delivered')
        .length,
      delivered: posts.filter((post) => post.stage === 'delivered').length,
    },
  };
}
function mount(
  clientId = CLIENT,
  cache = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  }),
) {
  const result = render(
    <QueryClientProvider client={cache}>
      <CalendarPackagesPage clientId={clientId} />
    </QueryClientProvider>,
  );
  return { ...result, cache };
}
async function ready() {
  await screen.findByRole('heading', { name: 'Plan de dos semanas' });
}

beforeEach(async () => {
  vi.clearAllMocks();
  session.value = {
    me: { kind: 'member', role: 'member', userId: 'user-one', email: 'client@example.test' },
  };
  resource = await fixture();
  sdk.listCalendarPackages.mockImplementation(async () => ({
    items: [summary(resource)],
    nextCursor: null,
  }));
  sdk.getCalendarPackage.mockImplementation(async () => structuredClone(resource));
  sdk.applyCalendarPackageAction.mockImplementation(async (_client, _id, input) => {
    resource.package.revision += 1;
    if (input.action.type === 'accept') {
      resource.operatorState = await acceptFixtureState(resource.operatorState!);
      const accepted = calendarPackageCustomerView(resource.operatorState);
      resource.package.scopeAccepted = accepted.scopeAccepted;
      resource.package.acceptances = accepted.acceptances;
      resource.package.commercialSummary = accepted.commercialSummary;
      resource.package.timeline = accepted.timeline;
    }
    if (input.action.type === 'approve')
      resource.package.posts[0]!.approval = { digest: REVIEW, at: AT };
    if (input.action.type === 'authorize-publication')
      resource.package.posts[0]!.publication.authorization = {
        reviewDigest: REVIEW,
        publicationDigest: PUBLICATION,
        at: AT,
      };
    if (input.action.type === 'portfolio-consent')
      resource.package.portfolioConsents.push({
        granted: input.action.granted,
        proposalDigest: input.action.proposalDigest,
        at: AT,
      });
    return structuredClone(resource);
  });
  sdk.createCalendarPackage.mockResolvedValue(resource);
});

describe('Calendarios del cliente: decisiones exactas e independientes', () => {
  it('renders all weeks and commercial terms, with planned versus produced pieces', async () => {
    mount();
    await ready();
    expect(screen.getAllByText('Semana 2026-10-12 · revisión 1').length).toBe(2);
    expect(screen.getAllByText('Semana 2026-10-19 · revisión 1').length).toBe(2);
    expect(screen.getAllByText('No incluye anuncios').length).toBe(2);
    expect(screen.getByText(/Producido: revisión 1/)).toBeTruthy();
    expect(screen.getByText(/Producido: todavía sin revisión visible/)).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Facturas y pagos externos' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Informe comercial del operador' })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Ofertas reutilizables del cliente' })).toBeNull();
    expect(screen.queryByLabelText('Oferta completa (JSON)')).toBeNull();
  });

  it('separates package acceptance, exact editorial approval and exact publication authorization with actor-free SDK payloads', async () => {
    mount();
    await ready();
    const digest = resource.package.currentProposalDigest;
    const editorial = screen.getByRole('button', {
      name: 'Aprobar este contenido y caption exactos',
    });
    const publication = screen.getByRole('button', {
      name: 'Autorizar estas cuentas y programación exactas',
    });
    expect((editorial as HTMLButtonElement).disabled).toBe(true);
    expect((publication as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(
      screen.getByRole('button', { name: 'Aceptar esta propuesta y términos exactos' }),
    );
    await waitFor(() => expect(sdk.applyCalendarPackageAction).toHaveBeenCalledTimes(1));
    expect(sdk.applyCalendarPackageAction.mock.calls[0]).toEqual([
      CLIENT,
      'package-one',
      { expectedRevision: 1, action: { type: 'accept', proposalDigest: digest } },
      expect.any(String),
    ]);
    await waitFor(() => expect((editorial as HTMLButtonElement).disabled).toBe(false));
    expect((publication as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(editorial);
    await waitFor(() => expect(sdk.applyCalendarPackageAction).toHaveBeenCalledTimes(2));
    expect(sdk.applyCalendarPackageAction.mock.calls[1]?.[2]).toEqual({
      expectedRevision: 2,
      action: { type: 'approve', postId: 'post-one', reviewDigest: REVIEW },
    });
    await waitFor(() => expect((publication as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(publication);
    await waitFor(() => expect(sdk.applyCalendarPackageAction).toHaveBeenCalledTimes(3));
    expect(sdk.applyCalendarPackageAction.mock.calls[2]?.[2]).toEqual({
      expectedRevision: 3,
      action: {
        type: 'authorize-publication',
        postId: 'post-one',
        reviewDigest: REVIEW,
        publicationDigest: PUBLICATION,
      },
    });
    expect(new Set(sdk.applyCalendarPackageAction.mock.calls.map((call) => call[3])).size).toBe(3);
    expect(
      sdk.applyCalendarPackageAction.mock.calls.every(
        (call) => !JSON.stringify(call[2]).includes('actor'),
      ),
    ).toBe(true);
  });

  it('supports proposed-plan feedback before any production review exists', async () => {
    resource.package.posts[0]!.reviews = [];
    delete resource.package.posts[0]!.activeReviewDigest;
    mount();
    await ready();
    fireEvent.change(screen.getByLabelText('Comentario sobre el calendario propuesto'), {
      target: { value: 'Cambiar la segunda semana' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Solicitar cambios del plan propuesto' }));
    await waitFor(() => expect(sdk.applyCalendarPackageAction).toHaveBeenCalledTimes(1));
    expect(sdk.applyCalendarPackageAction.mock.calls[0]?.[2]).toEqual({
      expectedRevision: 1,
      action: {
        type: 'proposal-feedback',
        proposalDigest: resource.package.currentProposalDigest,
        decision: 'request-changes',
        comment: 'Cambiar la segunda semana',
      },
    });
  });

  it('comments and requests changes on the exact visible review, not the proposal digest', async () => {
    resource = await fixture({ accepted: true });
    mount();
    await ready();
    expect(resource.package.commercialSummary.contractedPriceMinor).toBe(30000);
    expect(resource.package.acceptances[0]?.proposalDigest).toBe(
      resource.package.currentProposalDigest,
    );
    // TextAreaField includes its hint in the enclosing label's accessible name.
    const comment = await screen.findByRole('textbox', {
      name: /^Comentario para Producto real(?:\s|$)/,
    });
    fireEvent.change(comment, {
      target: { value: 'Ajustar el título' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Enviar comentario de esta revisión' }));
    await waitFor(() => expect(sdk.applyCalendarPackageAction).toHaveBeenCalledTimes(1));
    expect(sdk.applyCalendarPackageAction.mock.calls[0]?.[2]).toEqual({
      expectedRevision: 2,
      action: {
        type: 'comment',
        postId: 'post-one',
        reviewDigest: REVIEW,
        comment: 'Ajustar el título',
      },
    });
    const changes = screen.getByRole('button', { name: 'Solicitar cambios de esta revisión' });
    await waitFor(() => expect((changes as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(changes);
    await waitFor(() => expect(sdk.applyCalendarPackageAction).toHaveBeenCalledTimes(2));
    expect(sdk.applyCalendarPackageAction.mock.calls[1]?.[2]).toEqual({
      expectedRevision: 3,
      action: {
        type: 'request-changes',
        postId: 'post-one',
        reviewDigest: REVIEW,
        comment: 'Ajustar el título',
      },
    });
  });

  it('keeps exact-review comments available but requests disabled after accepted rounds are exhausted', async () => {
    resource = await fixture({ accepted: true });
    resource.package.posts[0]!.customerRevisionRoundsUsed = 2;
    resource.package.commercialSummary = {
      ...resource.package.commercialSummary,
      customerRevisionRoundsUsed: 2,
      customerRevisionRoundsRemaining: 0,
    };
    mount();
    await ready();
    fireEvent.change(
      await screen.findByRole('textbox', { name: /^Comentario para Producto real(?:\s|$)/ }),
      { target: { value: 'Comentario sin consumir otra ronda' } },
    );
    const changes = screen.getByRole('button', { name: 'Solicitar cambios de esta revisión' });
    expect((changes as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(changes);
    expect(sdk.applyCalendarPackageAction).not.toHaveBeenCalled();
    const comment = screen.getByRole('button', { name: 'Enviar comentario de esta revisión' });
    await waitFor(() => expect((comment as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(comment);
    await waitFor(() => expect(sdk.applyCalendarPackageAction).toHaveBeenCalledTimes(1));
    expect(sdk.applyCalendarPackageAction.mock.calls[0]?.[2]).toEqual({
      expectedRevision: 2,
      action: {
        type: 'comment',
        postId: 'post-one',
        reviewDigest: REVIEW,
        comment: 'Comentario sin consumir otra ronda',
      },
    });
    expect(resource.package.commercialSummary.customerRevisionRoundsRemaining).toBe(0);
  });

  it('grants and revokes portfolio independently from acceptance and publication', async () => {
    mount();
    await ready();
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Conceder consentimiento de portfolio para esta propuesta',
      }),
    );
    await waitFor(() => expect(sdk.applyCalendarPackageAction).toHaveBeenCalledTimes(1));
    expect(sdk.applyCalendarPackageAction.mock.calls[0]?.[2].action).toEqual({
      type: 'portfolio-consent',
      granted: true,
      proposalDigest: resource.package.currentProposalDigest,
    });
    const revoke = await screen.findByRole('button', {
      name: 'Revocar consentimiento de portfolio',
    });
    await waitFor(() => expect((revoke as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(revoke);
    await waitFor(() => expect(sdk.applyCalendarPackageAction).toHaveBeenCalledTimes(2));
    expect(sdk.applyCalendarPackageAction.mock.calls[1]?.[2].action).toEqual({
      type: 'portfolio-consent',
      granted: false,
      proposalDigest: resource.package.currentProposalDigest,
    });
    expect(resource.package.scopeAccepted).toBe(false);
    expect(resource.package.posts[0]!.publication.authorization).toBeUndefined();
  });

  it('revokes exact publication permission independently from editorial approval', async () => {
    resource = await fixture({ accepted: true });
    resource.package.posts[0]!.approval = { digest: REVIEW, at: AT };
    resource.package.posts[0]!.publication.authorization = {
      reviewDigest: REVIEW,
      publicationDigest: PUBLICATION,
      at: AT,
    };
    mount();
    await ready();
    fireEvent.change(screen.getByLabelText('Motivo de revocación para Producto real'), {
      target: { value: 'Cambiar cuenta' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Revocar permiso de publicación' }));
    await waitFor(() => expect(sdk.applyCalendarPackageAction).toHaveBeenCalledTimes(1));
    expect(sdk.applyCalendarPackageAction.mock.calls[0]?.[2].action).toEqual({
      type: 'revoke-publication',
      postId: 'post-one',
      reason: 'Cambiar cuenta',
    });
    expect(resource.package.posts[0]!.approval?.digest).toBe(REVIEW);
  });

  it('does not automatically retry stale conflicts; requires refetch acknowledgment before another decision', async () => {
    sdk.applyCalendarPackageAction.mockRejectedValueOnce(
      new ApiClientError(409, 'conflict', 'stale revision', 'request-one'),
    );
    mount();
    await ready();
    const accept = screen.getByRole('button', {
      name: 'Aceptar esta propuesta y términos exactos',
    });
    fireEvent.click(accept);
    await screen.findByText(/Conflicto: la versión cambió/);
    expect(sdk.applyCalendarPackageAction).toHaveBeenCalledTimes(1);
    expect((accept as HTMLButtonElement).disabled).toBe(true);
    resource.package.revision = 9;
    fireEvent.click(screen.getByRole('button', { name: 'Actualizar y revisar versión vigente' }));
    await waitFor(() => expect((accept as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(accept);
    await waitFor(() => expect(sdk.applyCalendarPackageAction).toHaveBeenCalledTimes(2));
    expect(sdk.applyCalendarPackageAction.mock.calls[1]?.[2].expectedRevision).toBe(9);
    expect(sdk.applyCalendarPackageAction.mock.calls[0]?.[3]).not.toBe(
      sdk.applyCalendarPackageAction.mock.calls[1]?.[3],
    );
  });

  it('keeps pending customer decisions disabled and offers only explicit same-key retry after an unknown network failure', async () => {
    const pending = Promise.withResolvers<CalendarPackageResource>();
    sdk.applyCalendarPackageAction.mockImplementationOnce(() => pending.promise);
    mount();
    await ready();
    fireEvent.click(
      screen.getByRole('button', { name: 'Aceptar esta propuesta y términos exactos' }),
    );
    await screen.findByText('Guardando decisión exacta…');
    expect(
      (
        screen.getByRole('button', {
          name: 'Conceder consentimiento de portfolio para esta propuesta',
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    expect(sdk.applyCalendarPackageAction).toHaveBeenCalledTimes(1);
    pending.reject(new Error('Resultado de red desconocido'));
    await screen.findByText('Resultado de red desconocido');
    const retry = screen.getByRole('button', { name: 'Reintentar el mismo envío (misma clave)' });
    await waitFor(() => expect((retry as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(retry);
    await waitFor(() => expect(sdk.applyCalendarPackageAction).toHaveBeenCalledTimes(2));
    expect(sdk.applyCalendarPackageAction.mock.calls[1]).toEqual(
      sdk.applyCalendarPackageAction.mock.calls[0],
    );
  });

  it('uses server-projected accepted price and allowance rather than pending proposed allowances', async () => {
    resource = await fixture({ accepted: true });
    const amendment = structuredClone(proposal);
    amendment.terms.customerRevisionRounds = 9;
    amendment.terms.priceMinor = 90000;
    resource.operatorState = await applyCalendarPackageAction(
      resource.operatorState!,
      { type: 'amend', proposal: amendment, reason: 'Rondas adicionales pendientes de aceptación' },
      {
        eventId: 'event-amend',
        at: AT,
        actor: { id: 'operator-one', role: 'operator', clientId: CLIENT },
      },
    );
    resource.package = {
      ...calendarPackageCustomerView(resource.operatorState),
      posts: resource.package.posts,
    };
    resource.package.posts[0]!.customerRevisionRoundsUsed = 2;
    resource.package.commercialSummary = {
      ...resource.package.commercialSummary,
      customerRevisionRoundsUsed: 2,
      customerRevisionRoundsRemaining: 0,
    };
    mount();
    await ready();
    expect(screen.getByText(/Precio aceptado:/).textContent).toContain('300');
    expect(screen.getByText(/Precio aceptado:/).textContent).toContain('900');
    expect(screen.getByText(/Asignación comercial vigente: 2 rondas/)).toBeTruthy();
    expect(screen.getByText(/Rondas agotadas/)).toBeTruthy();
    expect(
      (
        screen.getByRole('button', {
          name: 'Solicitar cambios de esta revisión',
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
  });

  it('never authorizes a changed review using historical editorial approval', async () => {
    resource = await fixture({ accepted: true });
    resource.package.posts[0]!.approval = { digest: HASH, at: AT };
    mount();
    await ready();
    expect(
      (
        screen.getByRole('button', {
          name: 'Autorizar estas cuentas y programación exactas',
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    expect(
      (
        screen.getByRole('button', {
          name: 'Aprobar este contenido y caption exactos',
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(false);
  });

  it('shows historical approval separately and never treats uncertain outcomes as published', async () => {
    resource.package.posts[0]!.decisions = [{ kind: 'approve', digest: HASH, at: AT }];
    resource.package.posts[0]!.publication.attempts = [
      {
        id: 'attempt-one',
        reviewDigest: HASH,
        publicationDigest: PUBLICATION,
        status: 'uncertain',
        receipts: [{ status: 'uncertain', at: AT }],
      },
    ];
    mount();
    await ready();
    expect(screen.getByText(/Aprobación editorial activa: no aprobada/)).toBeTruthy();
    expect(screen.getByText(/Aprobación histórica/)).toBeTruthy();
    expect(screen.getAllByText(/Resultado desconocido: requiere conciliación/).length).toBe(2);
    expect(screen.queryByText('Publicado: recibo registrado')).toBeNull();
  });
});

describe('Calendarios: protección de media, roles y estados', () => {
  it('renders only server-protected exact media URLs and plain captions', async () => {
    mount();
    await ready();
    expect(screen.getByRole('img').getAttribute('src')).toBe(
      '/api/v1/deliveries/delivery-one/outputs/image.png',
    );
    expect(document.querySelector('script')).toBeNull();
    expect(screen.getByText('Caption exacto <script>no ejecutar</script>')).toBeTruthy();
    for (const url of [
      'https://attacker.test/image.png',
      '//attacker.test/image.png',
      '/studio/private.png',
      '/api/v1/deliveries/delivery-one/outputs/image.png?token=secret',
    ]) {
      expect(safeCalendarMediaUrl({ ...resource.media[0]!, contentUrl: url })).toBeNull();
    }
  });

  it('disables approval when exact media is absent, hidden, mismatched or unsafe', async () => {
    resource = await fixture({ accepted: true });
    resource.media[0]!.contentUrl = '/studio/private.png';
    mount();
    await ready();
    expect(screen.queryByRole('img')).toBeNull();
    expect(screen.getByText(/Media no disponible o no verificada/)).toBeTruthy();
    expect(
      (
        screen.getByRole('button', {
          name: 'Aprobar este contenido y caption exactos',
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
  });

  it('renders text without invented media and approves its server review digest', async () => {
    resource = await fixture({ accepted: true });
    resource.package.posts[0]!.reviews[0]!.review = {
      kind: 'text',
      caption: 'Texto completo',
      captionDigest: HASH,
    };
    resource.media = [];
    mount();
    await ready();
    expect(screen.queryByRole('img')).toBeNull();
    expect(screen.getByText('Publicación de texto (sin archivo multimedia).')).toBeTruthy();
    fireEvent.click(
      screen.getByRole('button', { name: 'Aprobar este contenido y caption exactos' }),
    );
    await waitFor(() => expect(sdk.applyCalendarPackageAction).toHaveBeenCalledTimes(1));
    expect(sdk.applyCalendarPackageAction.mock.calls[0]?.[2].action).toEqual({
      type: 'approve',
      postId: 'post-one',
      reviewDigest: REVIEW,
    });
  });

  it('renders every carousel slide in pinned order with one approval for the entire review', async () => {
    resource = await fixture({ accepted: true });
    const review = resource.package.posts[0]!.reviews[0]!.review;
    if (review.kind === 'text') throw new Error('Expected media fixture');
    review.additionalMedia = [
      {
        deliveryId: 'delivery-one',
        outputId: 'output-two',
        sha256: HASH,
        verified: true,
        visibility: 'client_visible',
      },
    ];
    resource.media.unshift({
      deliveryId: 'delivery-one',
      outputId: 'output-two',
      outputName: 'slide-two.png',
      mediaType: 'image/png',
      sha256: HASH,
      contentUrl: '/api/v1/deliveries/delivery-one/outputs/slide-two.png',
    });
    mount();
    await ready();
    expect(screen.getAllByRole('img').map((element) => element.getAttribute('src'))).toEqual([
      '/api/v1/deliveries/delivery-one/outputs/image.png',
      '/api/v1/deliveries/delivery-one/outputs/slide-two.png',
    ]);
    expect(
      screen.getAllByRole('button', { name: 'Aprobar este contenido y caption exactos' }),
    ).toHaveLength(1);
  });

  it('hides operator controls for customers even if an accidental operatorState arrives', async () => {
    mount();
    await ready();
    expect(screen.queryByText('Operador: cumplimiento secuencial y recibos')).toBeNull();
    expect(screen.queryByLabelText(/^Acción operativa exacta \(JSON\)(?:\s|$)/)).toBeNull();
    expect(screen.queryByText('Operador: crear paquete desde propuesta completa')).toBeNull();
  });

  it('exposes only operational actions for admins and rejects forged customer/actor descriptors', async () => {
    session.value = {
      me: { kind: 'admin', role: 'admin', userId: 'operator-one', email: 'operator@example.test' },
    };
    mount();
    await ready();
    expect(
      screen.queryByRole('button', { name: 'Aceptar esta propuesta y términos exactos' }),
    ).toBeNull();
    expect(
      screen.queryByRole('button', { name: 'Aprobar este contenido y caption exactos' }),
    ).toBeNull();
    expect(screen.getByText('Operador: cumplimiento secuencial y recibos')).toBeTruthy();
    const operator = screen.getByText('Operador: cumplimiento secuencial y recibos');
    fireEvent.click(operator);
    expect((operator.closest('details') as HTMLDetailsElement).open).toBe(true);
    const descriptor = await screen.findByRole('textbox', {
      name: /^Acción operativa exacta \(JSON\)(?:\s|$)/,
    });
    fireEvent.change(descriptor, {
      target: {
        value: JSON.stringify({ type: 'approve', postId: 'post-one', reviewDigest: REVIEW }),
      },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Registrar acción operativa' }));
    expect(screen.getByText(/Este panel solo admite acciones operativas/)).toBeTruthy();
    fireEvent.change(descriptor, {
      target: {
        value: JSON.stringify({
          type: 'block',
          postId: 'post-one',
          reason: 'Esperando fuente',
          actor: { role: 'customer' },
        }),
      },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Registrar acción operativa' }));
    expect(sdk.applyCalendarPackageAction).not.toHaveBeenCalled();
    fireEvent.change(descriptor, {
      target: {
        value: JSON.stringify({ type: 'block', postId: 'post-one', reason: 'Esperando fuente' }),
      },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Registrar acción operativa' }));
    await waitFor(() => expect(sdk.applyCalendarPackageAction).toHaveBeenCalledTimes(1));
    expect(sdk.applyCalendarPackageAction.mock.calls[0]?.[2]).toEqual({
      expectedRevision: 1,
      action: { type: 'block', postId: 'post-one', reason: 'Esperando fuente' },
    });
  });

  it('creates a package through the SDK only with a valid client-owned proposal and an idempotency key', async () => {
    session.value = {
      me: { kind: 'admin', role: 'admin', userId: 'operator-one', email: 'operator@example.test' },
    };
    mount();
    await ready();
    fireEvent.click(screen.getByText('Operador: crear paquete desde propuesta completa'));
    const descriptor = screen.getByLabelText('Propuesta completa (JSON)');
    fireEvent.change(descriptor, {
      target: { value: JSON.stringify({ ...proposal, clientId: 'other-client' }) },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Crear paquete' }));
    expect(sdk.createCalendarPackage).not.toHaveBeenCalled();
    fireEvent.change(descriptor, { target: { value: JSON.stringify(proposal) } });
    fireEvent.click(screen.getByRole('button', { name: 'Crear paquete' }));
    await waitFor(() =>
      expect(sdk.createCalendarPackage).toHaveBeenCalledWith(
        CLIENT,
        { proposal },
        expect.any(String),
      ),
    );
  });

  it('provides sequential operator controls with exact actor-free payloads and one active-job gating', async () => {
    session.value = {
      me: { kind: 'admin', role: 'admin', userId: 'operator-one', email: 'operator@example.test' },
    };
    resource = await fixture({ accepted: true });
    resource.package.posts[0]!.stage = 'queued';
    resource.operatorState!.posts[0]!.binding = {
      verified: true,
      studio: {
        projectId: 'project-one',
        assetId: 'asset-one',
        revisionId: 'revision-one',
        rootHash: HASH,
      },
    };
    mount();
    await ready();
    fireEvent.click(screen.getByText('Operador: cumplimiento secuencial y recibos'));
    fireEvent.change(screen.getByLabelText('Productor asignado'), {
      target: { value: 'producer-one' },
    });
    const start = screen.getByRole('button', { name: 'Iniciar siguiente pieza' });
    expect((start as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(start);
    await waitFor(() => expect(sdk.applyCalendarPackageAction).toHaveBeenCalledTimes(1));
    expect(sdk.applyCalendarPackageAction.mock.calls[0]?.[2]).toEqual({
      expectedRevision: 2,
      action: {
        type: 'start',
        postId: 'post-one',
        producerId: 'producer-one',
        attemptId: expect.any(String),
      },
    });
    await waitFor(() =>
      expect(
        (
          screen.getByRole('button', {
            name: 'Actualizar y revisar versión vigente',
          }) as HTMLButtonElement
        ).disabled,
      ).toBe(false),
    );
    resource.package.posts[1]!.stage = 'in-production';
    fireEvent.click(screen.getByRole('button', { name: 'Actualizar y revisar versión vigente' }));
    await screen.findByText(/Trabajo activo: post-two/);
    expect((start as HTMLButtonElement).disabled).toBe(true);
  });

  it('hides the whole carousel when any exact slide is unavailable', async () => {
    resource = await fixture({ accepted: true });
    const review = resource.package.posts[0]!.reviews[0]!.review;
    if (review.kind === 'text') throw new Error('Expected media fixture');
    review.additionalMedia = [
      {
        deliveryId: 'delivery-one',
        outputId: 'missing-slide',
        sha256: HASH,
        verified: true,
        visibility: 'client_visible',
      },
    ];
    mount();
    await ready();
    expect(screen.queryByRole('img')).toBeNull();
    expect(
      (
        screen.getByRole('button', {
          name: 'Aprobar este contenido y caption exactos',
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
  });

  it('handles loading, list error and retry without treating failures as an empty list', async () => {
    sdk.listCalendarPackages.mockImplementationOnce(
      () => Promise.withResolvers<Page<CalendarPackageSummary>>().promise,
    );
    const loading = mount();
    expect(screen.getByText('Cargando calendarios…')).toBeTruthy();
    loading.unmount();
    sdk.listCalendarPackages.mockRejectedValueOnce(new Error('No se pudo cargar'));
    mount();
    await screen.findByText('No se pudo cargar');
    expect(screen.queryByText('Sin paquetes de calendario')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    await ready();
  });

  it('renders an honest empty state and separate detail errors', async () => {
    sdk.listCalendarPackages.mockResolvedValueOnce({ items: [], nextCursor: null });
    const empty = mount();
    await screen.findByText('Sin paquetes de calendario');
    expect(sdk.getCalendarPackage).not.toHaveBeenCalled();
    empty.unmount();
    sdk.getCalendarPackage.mockRejectedValueOnce(new Error('No se pudo verificar propuesta'));
    mount();
    await screen.findByText('No se pudo verificar propuesta');
    expect(
      screen.queryByRole('button', { name: 'Aceptar esta propuesta y términos exactos' }),
    ).toBeNull();
  });

  it('scopes list and detail caches by user AND client and does not display previous-client media while loading', async () => {
    const mounted = mount();
    await ready();
    expect(mounted.cache.getQueryData(calendarPackagesKey('user-one', CLIENT))).toBeTruthy();
    expect(
      mounted.cache.getQueryData(calendarPackageKey('user-one', CLIENT, 'package-one')),
    ).toBeTruthy();
    expect(calendarPackagesKey('user-two', CLIENT)).not.toEqual(
      calendarPackagesKey('user-one', CLIENT),
    );
    expect(calendarPackageKey('user-one', 'client-two', 'package-one')).not.toEqual(
      calendarPackageKey('user-one', CLIENT, 'package-one'),
    );
    sdk.listCalendarPackages.mockImplementationOnce(
      () => Promise.withResolvers<Page<CalendarPackageSummary>>().promise,
    );
    mounted.rerender(
      <QueryClientProvider client={mounted.cache}>
        <CalendarPackagesPage clientId="client-two" />
      </QueryClientProvider>,
    );
    expect(screen.getByText('Cargando calendarios…')).toBeTruthy();
    expect(screen.queryByRole('img')).toBeNull();
    expect(
      screen.queryByRole('button', { name: 'Aceptar esta propuesta y términos exactos' }),
    ).toBeNull();
    expect(sdk.listCalendarPackages).toHaveBeenLastCalledWith('client-two');
  });
});
