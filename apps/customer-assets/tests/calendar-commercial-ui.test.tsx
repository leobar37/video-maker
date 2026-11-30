import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import type {
  CalendarPackageResource,
  CalendarTemplateRecord,
  MeInfo,
} from '@videomaker/customer-assets';
import {
  applyCalendarPackageAction,
  calendarPackageCustomerView,
  calendarPackageReport,
  createCalendarPackage,
  type CalendarPackageState,
  type CalendarProposal,
} from '@videomaker/customer-assets/calendar';
import type * as ApiModule from '../src/api/client';

vi.mock('../src/api/client', async (original) => {
  const actual = await original<typeof ApiModule>();
  return {
    ...actual,
    portal: {
      listCalendarPackages: vi.fn(),
      getCalendarPackage: vi.fn(),
      createCalendarPackage: vi.fn(),
      applyCalendarPackageAction: vi.fn(),
      getCalendarPackageReport: vi.fn(),
      listCalendarTemplates: vi.fn(),
      saveCalendarTemplate: vi.fn(),
      createCalendarPackageFromTemplate: vi.fn(),
    },
  };
});
const session = vi.hoisted(() => ({
  value: {
    me: { kind: 'member', role: 'member', userId: 'member-one', email: 'client@example.test' },
  } as MeInfo,
}));
vi.mock('../src/features/auth/session', () => ({ useSession: () => ({ me: session.value }) }));

import { ApiClientError, portal } from '../src/api/client';
import {
  CalendarCommercialPanel,
  parseCalendarMinorUnits,
} from '../src/features/calendars/CalendarCommercialPanel';
import { CalendarTemplateManager } from '../src/features/calendars/CalendarTemplateManager';
import { CalendarPackagesPage } from '../src/features/calendars/CalendarPackagesPage';
import {
  calendarReportKey,
  calendarTemplatesKey,
  useCalendarReport,
  useCalendarTemplates,
} from '../src/features/calendars/hooks';

const sdk = vi.mocked(portal, true);
const CLIENT = 'client-one';
const AT = '2026-10-13T15:00:00.000Z';
const HASH = 'a'.repeat(64);
let proposal: CalendarProposal;
let state: CalendarPackageState;
let resource: CalendarPackageResource;
let template: CalendarTemplateRecord;

function mount(
  children: ReactNode,
  cache = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  }),
) {
  return { ...render(<QueryClientProvider client={cache}>{children}</QueryClientProvider>), cache };
}
function commercial(operator = true) {
  return mount(
    <CalendarCommercialPanel
      userId={operator ? 'operator-one' : 'member-one'}
      clientId={CLIENT}
      resource={resource}
      operator={operator}
    />,
  );
}
function manager(operator = true, clientId = CLIENT) {
  return mount(
    <CalendarTemplateManager
      userId="operator-one"
      clientId={clientId}
      operator={operator}
      onCreated={vi.fn()}
    />,
  );
}
async function fillInvoice({
  amount = '10000',
  url = 'https://billing.example.test/invoices/invoice-1',
  evidence = 'Factura externa declarada',
} = {}) {
  const form = within(await screen.findByRole('form', { name: 'Registrar factura externo' }));
  fireEvent.change(form.getByRole('textbox', { name: /^ID estable de factura/ }), {
    target: { value: 'invoice-1' },
  });
  fireEvent.change(form.getByRole('textbox', { name: /^Importe de factura en unidades menores/ }), {
    target: { value: amount },
  });
  fireEvent.change(form.getByRole('textbox', { name: /^Enlace HTTPS de factura/ }), {
    target: { value: url },
  });
  fireEvent.change(form.getByRole('textbox', { name: /^Evidencia de factura/ }), {
    target: { value: evidence },
  });
}

beforeEach(async () => {
  vi.resetAllMocks();
  session.value = {
    me: { kind: 'member', role: 'member', userId: 'member-one', email: 'client@example.test' },
  };
  proposal = {
    id: 'package-one',
    clientId: CLIENT,
    studioClientId: 'studio-one',
    title: 'Calendario comercial',
    period: { start: '2026-10-12', end: '2026-10-18' },
    ownership: { owner: 'client', visibility: 'private' },
    weeklyPlans: [
      {
        id: 'week-one',
        week: '2026-10-12',
        revision: 1,
        digest: HASH,
        items: [{ id: 'item-one', title: 'Producto real' }],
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
        brief: 'Demostrar producto',
        format: 'image',
        platforms: ['instagram'],
        dueAt: '2026-10-12T15:00:00.000Z',
      },
    ],
    terms: {
      currency: 'PEN',
      priceMinor: 10000,
      deliverables: [{ format: 'image', platforms: ['instagram'], count: 1 }],
      customerRevisionRounds: 2,
      revisionAllowanceScope: 'post',
      turnaroundDays: 3,
      exclusions: ['Publicidad no incluida'],
      addons: [{ id: 'addon-one', description: 'Formato adicional', priceMinor: 2000 }],
      overage: { description: 'Una ronda adicional acordada', priceMinor: 500 },
      paymentGate: 'none',
      sequentialPolicy: 'predecessor-approved',
    },
  };
  state = await createCalendarPackage(proposal, {
    eventId: 'created-one',
    at: AT,
    actor: { id: 'operator-one', role: 'operator', clientId: CLIENT },
  });
  resource = { package: calendarPackageCustomerView(state), media: [], operatorState: state };
  template = {
    id: 'offer-one',
    clientId: CLIENT,
    revision: 3,
    digest: HASH,
    createdAt: AT,
    template: {
      id: 'offer-one',
      name: 'Oferta editorial',
      description: 'Un contenido real',
      periodDays: 7,
      terms: proposal.terms,
    },
  };
  sdk.getCalendarPackage.mockImplementation(async () => structuredClone(resource));
  sdk.listCalendarPackages.mockImplementation(async () => ({
    items: [
      {
        id: resource.package.id,
        title: proposal.title,
        revision: resource.package.revision,
        period: proposal.period,
        scopeAccepted: resource.package.scopeAccepted,
        posts: { total: 1, approved: 0, delivered: 0 },
      },
    ],
    nextCursor: null,
  }));
  sdk.getCalendarPackageReport.mockImplementation(async () =>
    calendarPackageReport(state, { at: AT }),
  );
  sdk.listCalendarTemplates.mockImplementation(async () => ({
    items: [structuredClone(template)],
    nextCursor: null,
  }));
  sdk.applyCalendarPackageAction.mockResolvedValue(resource);
  sdk.saveCalendarTemplate.mockImplementation(async (_client, input) => ({
    ...template,
    id: input.template.id,
    revision: input.expectedRevision + 1,
    template: input.template,
  }));
  sdk.createCalendarPackageFromTemplate.mockResolvedValue(resource);
});

describe('Commercial reporting and privacy', () => {
  it('mounts safe member billing without requesting report, templates or exposing supplied operator state', async () => {
    state.costs = [
      {
        eventId: 'secret-cost',
        at: AT,
        actorId: 'private-actor',
        cost: {
          id: 'cost-one',
          kind: 'provider',
          status: 'actual',
          amountMinor: 900,
          currency: 'PEN',
          evidence: 'private-evidence',
        },
      },
    ];
    resource.operatorState = state;
    resource.package.invoices = [
      {
        id: 'invoice-safe',
        status: 'paid',
        amountMinor: 10000,
        currency: 'PEN',
        url: 'https://billing.example.test/invoice',
        at: AT,
      },
    ];
    resource.package.payments = [
      {
        id: 'payment-safe',
        status: 'pending',
        kind: 'collection',
        amountMinor: 10000,
        currency: 'PEN',
        at: AT,
      },
    ];
    const { container } = mount(<CalendarPackagesPage clientId={CLIENT} />);
    await screen.findByRole('heading', { name: proposal.title });
    expect(screen.getByText(/Factura invoice-safe · paid/)).toBeTruthy();
    expect(screen.getByText(/Cobro payment-safe · pending/)).toBeTruthy();
    expect(sdk.getCalendarPackageReport).not.toHaveBeenCalled();
    expect(sdk.listCalendarTemplates).not.toHaveBeenCalled();
    expect(screen.queryByRole('form', { name: 'Registrar factura externo' })).toBeNull();
    expect(container.textContent).not.toContain('private-evidence');
    expect(container.textContent).not.toContain('private-actor');
    expect(screen.queryByText('Margen realizado')).toBeNull();
  });

  it('disables private hooks for nonoperators and scopes every key by user and client', () => {
    function DisabledQueries() {
      useCalendarReport('member-one', CLIENT, 'package-one', false);
      useCalendarTemplates('member-one', CLIENT, false);
      return null;
    }
    mount(<DisabledQueries />);
    expect(sdk.getCalendarPackageReport).not.toHaveBeenCalled();
    expect(sdk.listCalendarTemplates).not.toHaveBeenCalled();
    expect(calendarReportKey('user-a', CLIENT, 'package-one')).not.toEqual(
      calendarReportKey('user-b', CLIENT, 'package-one'),
    );
    expect(calendarTemplatesKey('user-a', CLIENT)).not.toEqual(
      calendarTemplatesKey('user-a', 'client-two'),
    );
  });

  it('keeps null margins unknown, labels known subtotal separately and shows missing costs/deadlines/allowances', async () => {
    commercial();
    const report = await screen.findByRole('region', { name: 'Informe comercial privado' });
    const projected = within(report).getByText('Margen proyectado').nextElementSibling;
    const realized = within(report).getByText('Margen realizado').nextElementSibling;
    expect(projected?.textContent).toBe('Desconocido / incompleto');
    expect(realized?.textContent).toBe('Desconocido / incompleto');
    expect(
      within(report).getByText(/Piezas sin coste de proveedor conocido: post-one/),
    ).toBeTruthy();
    expect(within(report).getByText(/Piezas atrasadas: post-one/)).toBeTruthy();
    expect(within(report).getByText(/post-one: 2 incluidas · 0 usadas · 2 restantes/)).toBeTruthy();
  });

  it('preserves accepted price when a higher-priced amendment is still proposed', async () => {
    state = await applyCalendarPackageAction(
      state,
      { type: 'accept', proposalDigest: state.currentProposalDigest },
      {
        eventId: 'accepted-one',
        at: AT,
        actor: { id: 'member-one', role: 'customer', clientId: CLIENT },
      },
    );
    state = await applyCalendarPackageAction(
      state,
      {
        type: 'amend',
        proposal: { ...proposal, terms: { ...proposal.terms, priceMinor: 15000 } },
        reason: 'Nuevo alcance explícito',
      },
      {
        eventId: 'amendment-one',
        at: AT,
        actor: { id: 'operator-one', role: 'operator', clientId: CLIENT },
      },
    );
    resource = { package: calendarPackageCustomerView(state), media: [], operatorState: state };
    commercial();
    const report = await screen.findByRole('region', { name: 'Informe comercial privado' });
    expect(
      within(report).getByText('Precio contratado (última aceptación)').nextElementSibling
        ?.textContent,
    ).toContain('10000 PEN');
    expect(
      within(report).getByText('Precio de la propuesta vigente').nextElementSibling?.textContent,
    ).toContain('15000 PEN');
    expect(within(report).getByText(/propuesta pendiente de aceptación/)).toBeTruthy();
  });

  it('distinguishes paid invoice from confirmed collections and refunds without treating pending as collected', async () => {
    resource.package.invoices = [
      {
        id: 'invoice-1',
        status: 'paid',
        amountMinor: 10000,
        currency: 'PEN',
        url: 'https://billing.example.test/invoice',
        at: AT,
      },
    ];
    resource.package.payments = [
      {
        id: 'payment-1',
        status: 'pending',
        kind: 'collection',
        amountMinor: 10000,
        currency: 'PEN',
        at: AT,
      },
      {
        id: 'refund-1',
        status: 'confirmed',
        kind: 'refund',
        amountMinor: 200,
        currency: 'PEN',
        at: AT,
      },
    ];
    commercial(false);
    expect(screen.getByText(/Factura invoice-1 · paid/)).toBeTruthy();
    expect(screen.getByText('Cobros confirmados: ninguno.')).toBeTruthy();
    expect(screen.getByText('Reembolsos confirmados: refund-1: 200 PEN.')).toBeTruthy();
    expect(sdk.getCalendarPackageReport).not.toHaveBeenCalled();
  });
});

describe('Human-attested external accounting', () => {
  it.each(['1.9', 'NaN', 'Infinity', '9007199254740992', '-1', '1e2', ''])(
    'rejects invalid minor amount %s without truncation or a network action',
    async (amount) => {
      commercial();
      await screen.findByRole('heading', { name: 'Informe comercial del operador' });
      await fillInvoice({ amount });
      fireEvent.click(screen.getByRole('button', { name: 'Revisar registro de factura' }));
      expect(sdk.applyCalendarPackageAction).not.toHaveBeenCalled();
      expect(
        screen.queryByRole('button', { name: 'Confirmar registro externo con evidencia' }),
      ).toBeNull();
      expect(() => parseCalendarMinorUnits(amount)).toThrow();
    },
  );

  it.each([
    'http://billing.example.test/invoice',
    'https://name:password@billing.example.test/invoice',
    'https://billing.example.test/invoice?token=secret',
  ])('rejects unsafe external link %s', async (url) => {
    commercial();
    await screen.findByRole('heading', { name: 'Informe comercial del operador' });
    await fillInvoice({ url });
    fireEvent.click(screen.getByRole('button', { name: 'Revisar registro de factura' }));
    expect(sdk.applyCalendarPackageAction).not.toHaveBeenCalled();
    expect(
      screen.queryByRole('button', { name: 'Confirmar registro externo con evidencia' }),
    ).toBeNull();
  });

  it('requires evidence and explicit second-step confirmation, sending stable external ID, CAS and an idempotency key', async () => {
    commercial();
    await screen.findByRole('heading', { name: 'Informe comercial del operador' });
    await fillInvoice({ evidence: ' ' });
    fireEvent.click(screen.getByRole('button', { name: 'Revisar registro de factura' }));
    expect(screen.getByText('La evidencia de la declaración es obligatoria.')).toBeTruthy();
    await fillInvoice();
    fireEvent.click(screen.getByRole('button', { name: 'Revisar registro de factura' }));
    expect(sdk.applyCalendarPackageAction).not.toHaveBeenCalled();
    fireEvent.click(
      screen.getByRole('button', { name: 'Confirmar registro externo con evidencia' }),
    );
    await waitFor(() => expect(sdk.applyCalendarPackageAction).toHaveBeenCalledTimes(1));
    expect(sdk.applyCalendarPackageAction).toHaveBeenCalledWith(
      CLIENT,
      'package-one',
      {
        expectedRevision: 1,
        action: {
          type: 'record-invoice',
          invoice: {
            id: 'invoice-1',
            status: 'issued',
            amountMinor: 10000,
            currency: 'PEN',
            url: 'https://billing.example.test/invoices/invoice-1',
            evidence: 'Factura externa declarada',
          },
        },
      },
      expect.any(String),
    );
  });

  it('records unknown provider cost as null and confirmed payment as a separate action', async () => {
    commercial();
    await screen.findByRole('heading', { name: 'Informe comercial del operador' });
    const costForm = within(await screen.findByRole('form', { name: 'Registrar coste externo' }));
    fireEvent.change(costForm.getByRole('textbox', { name: /^ID estable de coste/ }), {
      target: { value: 'provider-cost-1' },
    });
    fireEvent.change(costForm.getByRole('textbox', { name: /^ID de pieza atribuida/ }), {
      target: { value: 'post-one' },
    });
    fireEvent.change(costForm.getByRole('textbox', { name: /^Evidencia de coste/ }), {
      target: { value: 'Importe todavía desconocido' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Revisar registro de coste' }));
    fireEvent.click(
      screen.getByRole('button', { name: 'Confirmar registro externo con evidencia' }),
    );
    await waitFor(() => expect(sdk.applyCalendarPackageAction).toHaveBeenCalledTimes(1));
    expect(sdk.applyCalendarPackageAction.mock.calls[0]?.[2].action).toEqual({
      type: 'record-cost',
      cost: {
        id: 'provider-cost-1',
        postId: 'post-one',
        kind: 'provider',
        status: 'unknown',
        amountMinor: null,
        currency: 'PEN',
        evidence: 'Importe todavía desconocido',
      },
    });
    await waitFor(() =>
      expect(
        (screen.getByRole('button', { name: 'Revisar registro de pago' }) as HTMLButtonElement)
          .disabled,
      ).toBe(false),
    );
    const paymentForm = within(await screen.findByRole('form', { name: 'Registrar pago externo' }));
    fireEvent.change(paymentForm.getByRole('textbox', { name: /^ID estable de pago/ }), {
      target: { value: 'payment-1' },
    });
    fireEvent.change(paymentForm.getByRole('textbox', { name: /^Estado de pago/ }), {
      target: { value: 'confirmed' },
    });
    fireEvent.change(
      paymentForm.getByRole('textbox', { name: /^Importe de pago en unidades menores/ }),
      { target: { value: '10000' } },
    );
    fireEvent.change(paymentForm.getByRole('textbox', { name: /^Evidencia de pago/ }), {
      target: { value: 'Comprobante externo confirmado por operador' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Revisar registro de pago' }));
    fireEvent.click(
      screen.getByRole('button', { name: 'Confirmar registro externo con evidencia' }),
    );
    await waitFor(() => expect(sdk.applyCalendarPackageAction).toHaveBeenCalledTimes(2));
    expect(sdk.applyCalendarPackageAction.mock.calls[1]?.[2].action).toEqual({
      type: 'record-payment',
      payment: {
        id: 'payment-1',
        kind: 'collection',
        status: 'confirmed',
        amountMinor: 10000,
        currency: 'PEN',
        evidence: 'Comprobante externo confirmado por operador',
      },
    });
  });

  it('blocks stale accounting after conflict until explicit refetch and never retries automatically', async () => {
    sdk.applyCalendarPackageAction.mockRejectedValueOnce(
      new ApiClientError(409, 'conflict', 'stale', 'request-one'),
    );
    commercial();
    await screen.findByRole('heading', { name: 'Informe comercial del operador' });
    await fillInvoice();
    fireEvent.click(screen.getByRole('button', { name: 'Revisar registro de factura' }));
    fireEvent.click(
      screen.getByRole('button', { name: 'Confirmar registro externo con evidencia' }),
    );
    await screen.findByText(/Conflicto comercial/);
    expect(sdk.applyCalendarPackageAction).toHaveBeenCalledTimes(1);
    expect(
      (screen.getByRole('button', { name: 'Revisar registro de factura' }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    const oldCalls = sdk.getCalendarPackageReport.mock.calls.length;
    fireEvent.click(
      screen.getByRole('button', { name: 'Actualizar informe y revisar versión comercial' }),
    );
    await waitFor(() =>
      expect(
        (screen.getByRole('button', { name: 'Revisar registro de factura' }) as HTMLButtonElement)
          .disabled,
      ).toBe(false),
    );
    expect(sdk.getCalendarPackageReport.mock.calls.length).toBeGreaterThan(oldCalls);
    expect(
      screen.queryByRole('button', { name: 'Confirmar registro externo con evidencia' }),
    ).toBeNull();
  });
});

describe('Scoped, exact reusable offer versions', () => {
  it('does not mount template controls or request templates for members', () => {
    manager(false);
    expect(sdk.listCalendarTemplates).not.toHaveBeenCalled();
    expect(screen.queryByRole('form', { name: 'Guardar versión de oferta' })).toBeNull();
  });

  it('mounts actual commercial reporting and templates on the admin calendar page, without placeholders', async () => {
    session.value = {
      me: { kind: 'admin', role: 'admin', userId: 'operator-one', email: 'admin@example.test' },
    };
    mount(<CalendarPackagesPage clientId={CLIENT} />);
    await screen.findByRole('heading', { name: 'Informe comercial del operador' });
    await screen.findByRole('heading', { name: 'Oferta editorial · versión 3' });
    expect(screen.queryByText(/siguiente fase/)).toBeNull();
    expect(screen.getByRole('form', { name: 'Registrar factura externo' })).toBeTruthy();
  });

  it('shows exact mix, terms, exclusions, addons and overage then saves a version with the selected CAS', async () => {
    manager();
    await screen.findByRole('heading', { name: 'Oferta editorial · versión 3' });
    expect(screen.getByText('1 × image · instagram')).toBeTruthy();
    expect(screen.getByText(/Publicidad no incluida/)).toBeTruthy();
    expect(screen.getByText(/Formato adicional · 2000 PEN/)).toBeTruthy();
    expect(screen.getByText(/Una ronda adicional acordada · 500 PEN/)).toBeTruthy();
    fireEvent.click(
      screen.getByRole('button', { name: 'Editar oferta offer-one desde versión 3' }),
    );
    const next = { ...template.template, name: 'Oferta explícita actualizada' };
    fireEvent.change(screen.getByLabelText('Oferta completa (JSON)'), {
      target: { value: JSON.stringify(next) },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar versión exacta de oferta' }));
    await waitFor(() =>
      expect(sdk.saveCalendarTemplate).toHaveBeenCalledWith(
        CLIENT,
        { expectedRevision: 3, template: next },
        expect.any(String),
      ),
    );
  });

  it('never fabricates a price for incomplete input and rejects fractional template revisions', async () => {
    manager();
    await screen.findByRole('heading', { name: 'Oferta editorial · versión 3' });
    const noPrice = {
      ...template.template,
      terms: { ...template.template.terms, priceMinor: undefined },
    };
    fireEvent.change(screen.getByLabelText('Oferta completa (JSON)'), {
      target: { value: JSON.stringify(noPrice) },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar versión exacta de oferta' }));
    expect(sdk.saveCalendarTemplate).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('Oferta completa (JSON)'), {
      target: { value: JSON.stringify(template.template) },
    });
    fireEvent.change(
      await screen.findByRole('textbox', { name: /^Revisión esperada de la oferta/ }),
      { target: { value: '1.9' } },
    );
    fireEvent.click(screen.getByRole('button', { name: 'Guardar versión exacta de oferta' }));
    expect(sdk.saveCalendarTemplate).not.toHaveBeenCalled();
  });

  it('creates only after canonical validation and confirmation from exact template revision and original source fragments', async () => {
    manager();
    await screen.findByRole('heading', { name: 'Oferta editorial · versión 3' });
    fireEvent.click(screen.getByRole('button', { name: 'Usar oferta offer-one versión 3' }));
    const { terms: _terms, ...input } = proposal;
    fireEvent.change(screen.getByLabelText('Fragmentos fuente del paquete (JSON)'), {
      target: { value: JSON.stringify({ ...input, clientId: 'client-two' }) },
    });
    fireEvent.click(
      screen.getByRole('button', { name: 'Revisar paquete desde versión seleccionada' }),
    );
    expect(screen.getByText('Los fragmentos pertenecen a otro cliente.')).toBeTruthy();
    expect(sdk.createCalendarPackageFromTemplate).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('Fragmentos fuente del paquete (JSON)'), {
      target: { value: JSON.stringify(input) },
    });
    fireEvent.click(
      screen.getByRole('button', { name: 'Revisar paquete desde versión seleccionada' }),
    );
    expect(sdk.createCalendarPackageFromTemplate).not.toHaveBeenCalled();
    fireEvent.click(
      screen.getByRole('button', { name: 'Crear paquete con esta oferta y fuentes exactas' }),
    );
    await waitFor(() =>
      expect(sdk.createCalendarPackageFromTemplate).toHaveBeenCalledWith(
        CLIENT,
        { templateId: 'offer-one', templateRevision: 3, input },
        expect.any(String),
      ),
    );
  });

  it('creates a new scoped offer with expected revision zero and no implicit commercial terms', async () => {
    manager();
    await screen.findByRole('heading', { name: 'Oferta editorial · versión 3' });
    const explicit = {
      ...template.template,
      id: 'new-offer',
      name: 'Oferta ingresada por operador',
    };
    fireEvent.change(screen.getByLabelText('Oferta completa (JSON)'), {
      target: { value: JSON.stringify(explicit) },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar versión exacta de oferta' }));
    await waitFor(() =>
      expect(sdk.saveCalendarTemplate).toHaveBeenCalledWith(
        CLIENT,
        { expectedRevision: 0, template: explicit },
        expect.any(String),
      ),
    );
  });

  it('requires a newly selected exact template version after a from-template conflict', async () => {
    sdk.createCalendarPackageFromTemplate.mockRejectedValueOnce(
      new ApiClientError(409, 'conflict', 'template changed', 'request-one'),
    );
    manager();
    await screen.findByRole('heading', { name: 'Oferta editorial · versión 3' });
    fireEvent.click(screen.getByRole('button', { name: 'Usar oferta offer-one versión 3' }));
    const { terms: _terms, ...input } = proposal;
    fireEvent.change(screen.getByLabelText('Fragmentos fuente del paquete (JSON)'), {
      target: { value: JSON.stringify(input) },
    });
    fireEvent.click(
      screen.getByRole('button', { name: 'Revisar paquete desde versión seleccionada' }),
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Crear paquete con esta oferta y fuentes exactas' }),
    );
    await screen.findByText(/Conflicto de versión/);
    expect(sdk.createCalendarPackageFromTemplate).toHaveBeenCalledTimes(1);
    template = { ...template, revision: 4 };
    fireEvent.click(screen.getByRole('button', { name: 'Actualizar ofertas y revisar versiones' }));
    await screen.findByRole('button', { name: 'Usar oferta offer-one versión 4' });
    await waitFor(() =>
      expect(
        (
          screen.getByRole('button', {
            name: 'Usar oferta offer-one versión 4',
          }) as HTMLButtonElement
        ).disabled,
      ).toBe(false),
    );
    expect(
      (
        screen.getByRole('button', {
          name: 'Revisar paquete desde versión seleccionada',
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    expect(
      screen.queryByRole('button', { name: 'Crear paquete con esta oferta y fuentes exactas' }),
    ).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Usar oferta offer-one versión 4' }));
    fireEvent.click(
      screen.getByRole('button', { name: 'Revisar paquete desde versión seleccionada' }),
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Crear paquete con esta oferta y fuentes exactas' }),
    );
    await waitFor(() => expect(sdk.createCalendarPackageFromTemplate).toHaveBeenCalledTimes(2));
    expect(sdk.createCalendarPackageFromTemplate.mock.calls[1]?.[1]).toEqual({
      templateId: 'offer-one',
      templateRevision: 4,
      input,
    });
    expect(sdk.createCalendarPackageFromTemplate.mock.calls[1]?.[2]).not.toBe(
      sdk.createCalendarPackageFromTemplate.mock.calls[0]?.[2],
    );
  });

  it('refetches on a template CAS conflict, requires explicit review and keeps client scopes separate', async () => {
    sdk.saveCalendarTemplate.mockRejectedValueOnce(
      new ApiClientError(409, 'conflict', 'stale', 'request-one'),
    );
    manager();
    await screen.findByRole('heading', { name: 'Oferta editorial · versión 3' });
    fireEvent.click(
      screen.getByRole('button', { name: 'Editar oferta offer-one desde versión 3' }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Guardar versión exacta de oferta' }));
    await screen.findByText(/Conflicto de versión/);
    expect(sdk.saveCalendarTemplate).toHaveBeenCalledTimes(1);
    expect(
      (
        screen.getByRole('button', {
          name: 'Guardar versión exacta de oferta',
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    template = { ...template, revision: 4 };
    fireEvent.click(screen.getByRole('button', { name: 'Actualizar ofertas y revisar versiones' }));
    await waitFor(() =>
      expect(
        (
          screen.getByRole('button', {
            name: 'Guardar versión exacta de oferta',
          }) as HTMLButtonElement
        ).disabled,
      ).toBe(false),
    );
    expect(
      (screen.getByRole('textbox', { name: /^Revisión esperada de la oferta/ }) as HTMLInputElement)
        .value,
    ).toBe('4');
    expect(sdk.listCalendarTemplates).toHaveBeenCalledWith(CLIENT);
    expect(calendarTemplatesKey('operator-one', CLIENT)).not.toEqual(
      calendarTemplatesKey('operator-one', 'client-two'),
    );
  });
});
