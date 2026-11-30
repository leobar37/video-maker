import { beforeAll, describe, expect, it, vi } from 'vitest';
import { env } from 'cloudflare:test';
import { eq } from 'drizzle-orm';
import {
  calendarDigest,
  type CalendarPackageAction,
  type CalendarPackageTemplate,
  type CalendarProposal,
} from '@videomaker/customer-assets/calendar';
import type {
  CalendarPackageResource,
  CalendarPackageReport,
  CalendarTemplateRecord,
  CalendarTemplatePackageRequest,
  Page,
} from '@videomaker/customer-assets';
import { agentGrant, idempotencyRecord } from '../src/server/db/schema';
import {
  apiCall,
  createAgent,
  json,
  setupPortalFixture,
  type AgentIdentity,
  type PortalFixture,
} from './portal-fixture';

let fixture: PortalFixture;
let writer: AgentIdentity;
let reader: AgentIdentity;
beforeAll(async () => {
  fixture = await setupPortalFixture();
  writer = await createAgent(fixture.db, fixture.auth, {
    userId: fixture.users.admin.id,
    workspaceId: fixture.workspaceId,
    clientIds: [fixture.clientA.id],
    scopes: ['calendars:read', 'calendars:write'],
  });
  reader = await createAgent(fixture.db, fixture.auth, {
    userId: fixture.users.admin.id,
    workspaceId: fixture.workspaceId,
    clientIds: [fixture.clientA.id],
    scopes: ['calendars:read'],
  });
}, 120000);

function proposal(): CalendarProposal {
  return {
    id: `commercial-${crypto.randomUUID()}`,
    clientId: fixture.clientA.id,
    studioClientId: fixture.clientA.studioClientId,
    title: 'Oferta de octubre',
    period: { start: '2026-10-12', end: '2026-10-18' },
    ownership: { owner: 'client', visibility: 'private' },
    weeklyPlans: [
      {
        id: 'weekly-one',
        week: '2026-10-12',
        revision: 1,
        digest: 'a'.repeat(64),
        items: [{ id: 'item-one', title: 'Flujo real' }],
      },
    ],
    posts: [
      {
        id: 'post-one',
        calendarItemId: 'item-one',
        weeklyPlanId: 'weekly-one',
        sequence: 1,
        dependsOn: [],
        title: 'Flujo real',
        brief: 'Mostrar el flujo',
        format: 'video',
        platforms: ['instagram'],
        dueAt: '2026-10-15T20:00:00.000Z',
      },
    ],
    terms: {
      currency: 'PEN',
      priceMinor: 30000,
      deliverables: [{ format: 'video', platforms: ['instagram'], count: 1 }],
      customerRevisionRounds: 2,
      revisionAllowanceScope: 'package',
      turnaroundDays: 3,
      exclusions: ['No incluye inversión publicitaria'],
      addons: [{ id: 'extra', description: 'Pieza adicional', priceMinor: 7000 }],
      overage: { description: 'Ronda adicional aceptada por enmienda', priceMinor: 2500 },
      paymentGate: 'none',
      sequentialPolicy: 'predecessor-approved',
    },
  };
}
function template(): CalendarPackageTemplate {
  return {
    id: `offer:${crypto.randomUUID()}`,
    name: 'Oferta reutilizable',
    description: 'Términos definidos por el operador',
    periodDays: 7,
    terms: proposal().terms,
  };
}
function templatesPath(clientId = fixture.clientA.id) {
  return `/api/v1/clients/${clientId}/calendar-templates`;
}
function packagesPath(id?: string, tail?: string, clientId = fixture.clientA.id) {
  return `/api/v1/clients/${clientId}/calendar-packages${id ? `/${encodeURIComponent(id)}` : ''}${tail ? `/${tail}` : ''}`;
}
function saveCall(
  value: CalendarPackageTemplate,
  expectedRevision = 0,
  key = crypto.randomUUID(),
  identity = { cookie: fixture.adminCookie },
  clientId = fixture.clientA.id,
) {
  return apiCall(fixture.deps, {
    method: 'POST',
    path: templatesPath(clientId),
    ...identity,
    body: { expectedRevision, template: value },
    idempotencyKey: key,
  });
}
async function save(value = template(), revision = 0, key = crypto.randomUUID()) {
  const response = await saveCall(value, revision, key);
  expect(response.status).toBe(201);
  expect(response.headers.get('cache-control')).toBe('private, no-store');
  return json<CalendarTemplateRecord>(response);
}
function fromInput(value: CalendarTemplateRecord): CalendarTemplatePackageRequest {
  const { terms: _terms, ...input } = proposal();
  return { templateId: value.id, templateRevision: value.revision, input };
}
function fromCall(
  input: CalendarTemplatePackageRequest,
  key = crypto.randomUUID(),
  identity: { cookie?: string; apiKey?: string } = { cookie: fixture.adminCookie },
  clientId = fixture.clientA.id,
) {
  return apiCall(fixture.deps, {
    method: 'POST',
    path: packagesPath('from-template', undefined, clientId),
    ...identity,
    body: input,
    idempotencyKey: key,
  });
}
async function createFrom(value: CalendarTemplateRecord) {
  const response = await fromCall(fromInput(value));
  expect(response.status).toBe(201);
  return json<CalendarPackageResource>(response);
}
function actionCall(
  resource: CalendarPackageResource,
  action: unknown,
  cookie = fixture.adminCookie,
  key = crypto.randomUUID(),
  expectedRevision = resource.package.revision,
) {
  return apiCall(fixture.deps, {
    method: 'POST',
    path: packagesPath(resource.package.id, 'actions'),
    cookie,
    body: { expectedRevision, action },
    idempotencyKey: key,
  });
}
async function act(
  resource: CalendarPackageResource,
  action: CalendarPackageAction,
  cookie = fixture.adminCookie,
) {
  const response = await actionCall(resource, action, cookie);
  expect(response.status).toBe(200);
  return json<CalendarPackageResource>(response);
}
async function accept(resource: CalendarPackageResource) {
  return act(
    resource,
    { type: 'accept', proposalDigest: resource.package.currentProposalDigest },
    fixture.memberACookie,
  );
}
async function report(resource: CalendarPackageResource) {
  const response = await apiCall(fixture.deps, {
    method: 'GET',
    path: packagesPath(resource.package.id, 'report'),
    cookie: fixture.adminCookie,
  });
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toBe('private, no-store');
  return json<CalendarPackageReport>(response);
}
async function privateError(response: Response, status: number) {
  expect(response.status).toBe(status);
  expect(response.headers.get('cache-control')).toBe('private, no-store');
  expect(response.headers.get('vary')).toBe('Cookie, X-Api-Key');
  const text = await response.text();
  for (const hidden of [
    'template_json',
    'workspace_id',
    'actor_id',
    'payload_fingerprint',
    'SQLITE',
  ])
    expect(text).not.toContain(hidden);
}

describe(
  'routed reusable offers and human-attested commercial operations',
  { timeout: 60000 },
  () => {
    it('saves/list scoped offers with canonical digests and immutable revisions, freezes full package terms', async () => {
      const first = await save();
      expect(first.digest).toBe(await calendarDigest(first.template));
      expect(first.clientId).toBe(fixture.clientA.id);
      let resource = await createFrom(first);
      expect(resource.package.scopeAccepted).toBe(false);
      expect(resource.package.acceptances).toEqual([]);
      expect(resource.package.proposalRevisions[0]!.proposal.terms).toEqual(first.template.terms);
      resource = await accept(resource);
      const frozen = structuredClone(resource.package.proposalRevisions[0]);
      const second = await save(
        {
          ...first.template,
          terms: {
            ...first.template.terms,
            priceMinor: 50000,
            turnaroundDays: 5,
            customerRevisionRounds: 3,
            exclusions: ['Nueva exclusión'],
            addons: [],
          },
        },
        1,
      );
      expect(second.revision).toBe(2);
      expect(second.digest).not.toBe(first.digest);
      const listed = await json<Page<CalendarTemplateRecord>>(
        await apiCall(fixture.deps, {
          method: 'GET',
          path: templatesPath(),
          cookie: fixture.adminCookie,
        }),
      );
      expect(listed.items.find((item) => item.id === first.id)).toEqual(second);
      const oldPin = await createFrom(first);
      expect(oldPin.package.proposalRevisions[0]!.proposal.terms).toEqual(first.template.terms);
      const newPin = await createFrom(second);
      expect(newPin.package.proposalRevisions[0]!.proposal.terms).toEqual(second.template.terms);
      const retained = await json<CalendarPackageResource>(
        await apiCall(fixture.deps, {
          method: 'GET',
          path: packagesPath(resource.package.id),
          cookie: fixture.adminCookie,
        }),
      );
      expect(retained.package.proposalRevisions[0]).toEqual(frozen);
      expect(retained.package.currentProposalDigest).toBe(resource.package.currentProposalDigest);
      expect(retained.package.acceptances).toEqual(resource.package.acceptances);
      const history = await env.DB.prepare(
        'SELECT revision, digest, template_json FROM calendar_template_revision WHERE template_id = ? ORDER BY revision',
      )
        .bind(first.id)
        .all<{ revision: number; digest: string; template_json: string }>();
      expect(history.results.map((row) => row.revision)).toEqual([1, 2]);
      expect(JSON.parse(history.results[0]!.template_json)).toEqual(first.template);
      await expect(
        env.DB.prepare(
          'UPDATE calendar_template_revision SET digest = ? WHERE template_id = ? AND revision = 1',
        )
          .bind('f'.repeat(64), first.id)
          .run(),
      ).rejects.toThrow(/immutable/i);
      await expect(
        env.DB.prepare('DELETE FROM calendar_template_revision WHERE template_id = ?')
          .bind(first.id)
          .run(),
      ).rejects.toThrow(/immutable/i);
    });

    it('isolates identical raw replay keys by actor and client and permits only explicit proposal overrides', async () => {
      const key = crypto.randomUUID();
      const saved = await save(template(), 0, key);
      const agentValue = template();
      const agentResponse = await apiCall(fixture.deps, {
        method: 'POST',
        path: templatesPath(),
        apiKey: writer.apiKey,
        idempotencyKey: key,
        body: { expectedRevision: 0, template: agentValue },
      });
      expect(agentResponse.status).toBe(201);
      expect((await json<CalendarTemplateRecord>(agentResponse)).id).toBe(agentValue.id);
      const otherValue = template();
      const otherResponse = await saveCall(
        otherValue,
        0,
        key,
        { cookie: fixture.adminCookie },
        fixture.clientB.id,
      );
      expect(otherResponse.status).toBe(201);
      expect((await json<CalendarTemplateRecord>(otherResponse)).clientId).toBe(fixture.clientB.id);
      const input = fromInput(saved);
      input.input.terms = { priceMinor: 35000 };
      const created = await fromCall(input);
      expect(created.status).toBe(201);
      const resource = await json<CalendarPackageResource>(created);
      expect(resource.package.proposalRevisions[0]!.proposal.terms).toEqual({
        ...saved.template.terms,
        priceMinor: 35000,
      });
      expect(resource.package.scopeAccepted).toBe(false);
      expect(saved.template.terms.priceMinor).toBe(30000);
      await privateError(await saveCall(template(), 1), 404);
    });

    it('replays scoped saves/from-template including after HTTP ledger loss, rejects divergent keys and stale writers', async () => {
      const value = template();
      const key = crypto.randomUUID();
      const first = await save(value, 0, key);
      const replay = await saveCall(value, 0, key);
      expect(replay.headers.get('idempotency-replayed')).toBe('true');
      expect(await json<CalendarTemplateRecord>(replay)).toEqual(first);
      await privateError(await saveCall({ ...value, name: 'Divergent' }, 0, key), 409);
      await fixture.db
        .delete(idempotencyRecord)
        .where(eq(idempotencyRecord.operation, 'calendar-templates.save'));
      expect(await json<CalendarTemplateRecord>(await saveCall(value, 0, key))).toEqual(first);
      const variants = [40000, 45000].map((priceMinor) => ({
        ...value,
        terms: { ...value.terms, priceMinor },
      }));
      const raced = await Promise.all(variants.map((candidate) => saveCall(candidate, 1)));
      expect(raced.map((response) => response.status).sort()).toEqual([201, 409]);
      const rows = await env.DB.prepare(
        'SELECT COUNT(*) AS count FROM calendar_template_revision WHERE template_id = ?',
      )
        .bind(value.id)
        .first<{ count: number }>();
      expect(rows!.count).toBe(2);
      await privateError(await saveCall(value, 1), 409);
      const input = fromInput(first);
      const packageKey = crypto.randomUUID();
      const created = await fromCall(input, packageKey);
      expect(created.status).toBe(201);
      const resource = await json<CalendarPackageResource>(created);
      const packageReplay = await fromCall(input, packageKey);
      expect(packageReplay.headers.get('idempotency-replayed')).toBe('true');
      expect(await json<CalendarPackageResource>(packageReplay)).toEqual(resource);
      await privateError(await fromCall({ ...input, templateRevision: 2 }, packageKey), 409);
      await fixture.db
        .delete(idempotencyRecord)
        .where(eq(idempotencyRecord.operation, 'calendar-packages.from-template'));
      expect(await json<CalendarPackageResource>(await fromCall(input, packageKey))).toEqual(
        resource,
      );
      const concurrentInput = fromInput(first);
      const concurrentKey = crypto.randomUUID();
      const concurrent = await Promise.all([
        fromCall(concurrentInput, concurrentKey),
        fromCall(concurrentInput, concurrentKey),
      ]);
      expect(concurrent.map((response) => response.status)).toEqual([201, 201]);
      const concurrentResources = await Promise.all(
        concurrent.map((response) => json<CalendarPackageResource>(response)),
      );
      expect(concurrentResources[0]).toEqual(concurrentResources[1]);
      expect(concurrentResources[0]!.package.revision).toBe(1);
    });

    it('serializes simultaneous identical saves to one revision and injects actor/context instead of accepting caller metadata', async () => {
      const value = template();
      const key = crypto.randomUUID();
      const responses = await Promise.all([saveCall(value, 0, key), saveCall(value, 0, key)]);
      expect(responses.map((response) => response.status)).toEqual([201, 201]);
      const results = await Promise.all(
        responses.map((response) => json<CalendarTemplateRecord>(response)),
      );
      expect(results[0]).toEqual(results[1]);
      const row = await env.DB.prepare(
        'SELECT actor_id AS actorId, actor_role AS actorRole, COUNT(*) AS count FROM calendar_template_revision WHERE template_id = ?',
      )
        .bind(value.id)
        .first<{ actorId: string; actorRole: string; count: number }>();
      expect(row).toMatchObject({
        actorId: `user:${fixture.users.admin.id}`,
        actorRole: 'operator',
        count: 1,
      });
      await privateError(
        await apiCall(fixture.deps, {
          method: 'POST',
          path: templatesPath(),
          cookie: fixture.adminCookie,
          idempotencyKey: crypto.randomUUID(),
          body: {
            expectedRevision: 1,
            template: value,
            actor: { id: 'forged', role: 'operator' },
            createdAt: '2000-01-01T00:00:00Z',
          },
        }),
        400,
      );
    });

    it('keeps templates private including unauthenticated errors and denies customer create/list/cross-client access', async () => {
      const saved = await save();
      await privateError(
        await apiCall(fixture.deps, { method: 'GET', path: templatesPath() }),
        401,
      );
      await privateError(
        await apiCall(fixture.deps, { method: 'POST', path: templatesPath(), body: {} }),
        401,
      );
      await privateError(
        await apiCall(fixture.deps, { method: 'GET', path: packagesPath('from-template') }),
        401,
      );
      await privateError(
        await apiCall(fixture.deps, {
          method: 'GET',
          path: templatesPath(),
          cookie: fixture.memberACookie,
        }),
        403,
      );
      await privateError(
        await saveCall(saved.template, 1, crypto.randomUUID(), { cookie: fixture.memberACookie }),
        403,
      );
      await privateError(
        await fromCall(fromInput(saved), crypto.randomUUID(), { cookie: fixture.memberACookie }),
        403,
      );
      await privateError(
        await saveCall(
          saved.template,
          1,
          crypto.randomUUID(),
          { cookie: fixture.adminCookie },
          fixture.clientB.id,
        ),
        404,
      );
      await privateError(
        await fromCall(
          fromInput(saved),
          crypto.randomUUID(),
          { cookie: fixture.adminCookie },
          fixture.clientB.id,
        ),
        404,
      );
      const other = await json<Page<CalendarTemplateRecord>>(
        await apiCall(fixture.deps, {
          method: 'GET',
          path: templatesPath(fixture.clientB.id),
          cookie: fixture.adminCookie,
        }),
      );
      expect(other.items.some((item) => item.id === saved.id)).toBe(false);
      await privateError(
        await fromCall({ ...fromInput(saved), templateId: 'unknown-template' }),
        404,
      );
      await privateError(await fromCall({ ...fromInput(saved), templateRevision: 99 }), 409);
    });

    it('honors scoped agents and live grants before replay, denies read-only agent and human-only accounting', async () => {
      const value = template();
      const key = crypto.randomUUID();
      const created = await apiCall(fixture.deps, {
        method: 'POST',
        path: templatesPath(),
        apiKey: writer.apiKey,
        body: { expectedRevision: 0, template: value },
        idempotencyKey: key,
      });
      expect(created.status).toBe(201);
      const saved = await json<CalendarTemplateRecord>(created);
      const list = await apiCall(fixture.deps, {
        method: 'GET',
        path: templatesPath(),
        apiKey: writer.apiKey,
      });
      expect(list.status).toBe(200);
      await privateError(
        await apiCall(fixture.deps, {
          method: 'GET',
          path: templatesPath(),
          apiKey: reader.apiKey,
        }),
        403,
      );
      await privateError(
        await apiCall(fixture.deps, {
          method: 'GET',
          path: templatesPath(fixture.clientB.id),
          apiKey: writer.apiKey,
        }),
        404,
      );
      const resource = await json<CalendarPackageResource>(
        await fromCall(fromInput(saved), crypto.randomUUID(), { apiKey: writer.apiKey }),
      );
      await privateError(
        await apiCall(fixture.deps, {
          method: 'POST',
          path: packagesPath(resource.package.id, 'actions'),
          apiKey: writer.apiKey,
          idempotencyKey: crypto.randomUUID(),
          body: {
            expectedRevision: resource.package.revision,
            action: {
              type: 'record-payment',
              payment: {
                id: 'agent-paid',
                kind: 'collection',
                status: 'confirmed',
                amountMinor: 1000,
                currency: 'PEN',
                evidence: 'Agent cannot attest',
              },
            },
          },
        }),
        403,
      );
      const temporary = await createAgent(fixture.db, fixture.auth, {
        userId: fixture.users.admin.id,
        workspaceId: fixture.workspaceId,
        clientIds: [fixture.clientA.id],
        scopes: ['calendars:read', 'calendars:write'],
      });
      const temporaryKey = crypto.randomUUID();
      const body = { expectedRevision: 0, template: template() };
      expect(
        (
          await apiCall(fixture.deps, {
            method: 'POST',
            path: templatesPath(),
            apiKey: temporary.apiKey,
            body,
            idempotencyKey: temporaryKey,
          })
        ).status,
      ).toBe(201);
      await fixture.db.delete(agentGrant).where(eq(agentGrant.keyId, temporary.keyId));
      await privateError(
        await apiCall(fixture.deps, {
          method: 'POST',
          path: templatesPath(),
          apiKey: temporary.apiKey,
          body,
          idempotencyKey: temporaryKey,
        }),
        404,
      );
    });

    it('rejects missing exact version/key, malformed offers, source client mismatch and credential/source injection', async () => {
      const saved = await save();
      const input = fromInput(saved);
      await privateError(
        await apiCall(fixture.deps, {
          method: 'POST',
          path: templatesPath(),
          cookie: fixture.adminCookie,
          body: { expectedRevision: 0, template: template() },
        }),
        400,
      );
      for (const templateRevision of [undefined, 0, 1.5, -1]) {
        await privateError(
          await apiCall(fixture.deps, {
            method: 'POST',
            path: packagesPath('from-template'),
            cookie: fixture.adminCookie,
            idempotencyKey: crypto.randomUUID(),
            body: { ...input, templateRevision },
          }),
          400,
        );
      }
      for (const priceMinor of [-1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
        await privateError(
          await saveCall({ ...template(), terms: { ...saved.template.terms, priceMinor } }),
          400,
        );
      }
      await privateError(
        await fromCall({ ...input, input: { ...input.input, clientId: fixture.clientB.id } }),
        400,
      );
      await privateError(
        await fromCall({
          ...input,
          input: { ...input.input, studioClientId: fixture.clientB.studioClientId },
        }),
        400,
      );
      await privateError(
        await fromCall({
          ...input,
          input: {
            ...input.input,
            weeklyPlans: [
              {
                ...input.input.weeklyPlans[0]!,
                items: [{ id: 'foreign-item', title: 'Mismatched source' }],
              },
            ],
          },
        }),
        400,
      );
      await privateError(
        await apiCall(fixture.deps, {
          method: 'POST',
          path: templatesPath(),
          cookie: fixture.adminCookie,
          idempotencyKey: crypto.randomUUID(),
          body: {
            expectedRevision: 0,
            template: { ...template(), sources: ['/private/source'], credentials: 'secret' },
          },
        }),
        400,
      );
      await privateError(
        await apiCall(fixture.deps, {
          method: 'POST',
          path: packagesPath('from-template'),
          cookie: fixture.adminCookie,
          idempotencyKey: crypto.randomUUID(),
          body: {
            ...input,
            input: {
              ...input.input,
              context: { stuff: { url: 'https://user:password@example.com/private' } },
            },
          },
        }),
        400,
      );
    });

    it('records real external invoices/payments/costs, reports confirmed net and unknown margins without provider calls or editorial consent', async () => {
      let resource = await accept(await createFrom(await save()));
      const provider = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
        throw new Error('No external provider request may be made by accounting');
      });
      try {
        resource = await act(resource, {
          type: 'record-invoice',
          invoice: {
            id: 'invoice-one',
            status: 'issued',
            amountMinor: 30000,
            currency: 'PEN',
            url: 'https://accounting.example/invoices/one',
            evidence: 'Private operator invoice evidence',
          },
        });
        const pending = {
          id: 'payment-one',
          invoiceId: 'invoice-one',
          kind: 'collection' as const,
          status: 'pending' as const,
          amountMinor: 15000,
          currency: 'PEN',
          url: 'https://bank.example/receipts/one',
          evidence: 'Private bank reconciliation',
        };
        resource = await act(resource, { type: 'record-payment', payment: pending });
        expect((await report(resource)).confirmedCollectedNetMinor).toBe(0);
        resource = await act(resource, {
          type: 'record-payment',
          payment: { ...pending, status: 'confirmed' },
        });
        resource = await act(resource, {
          type: 'record-payment',
          payment: {
            id: 'refund-one',
            invoiceId: 'invoice-one',
            kind: 'refund',
            status: 'confirmed',
            amountMinor: 2000,
            currency: 'PEN',
            evidence: 'Private refund evidence',
          },
        });
        resource = await act(resource, {
          type: 'record-invoice',
          invoice: {
            id: 'invoice-one',
            status: 'paid',
            amountMinor: 30000,
            currency: 'PEN',
            url: 'https://accounting.example/invoices/one',
            evidence: 'Private external paid attestation',
          },
        });
        resource = await act(resource, {
          type: 'record-cost',
          cost: {
            id: 'labor-one',
            kind: 'labor',
            status: 'actual',
            amountMinor: 5000,
            currency: 'PEN',
            postId: 'post-one',
            evidence: 'Private labor evidence',
          },
        });
        let summary = await report(resource);
        expect(summary).toMatchObject({
          contractedPriceMinor: 30000,
          proposedPriceMinor: 30000,
          confirmedCollectedNetMinor: 13000,
          knownEstimatedCostMinor: 5000,
          knownActualCostMinor: 5000,
          estimatedCostMinor: null,
          actualCostMinor: null,
          projectedMarginMinor: null,
          realizedMarginMinor: null,
          unknownProviderPostIds: ['post-one'],
          approvedPosts: 0,
          deliveredPosts: 0,
        });
        resource = await act(resource, {
          type: 'record-cost',
          cost: {
            id: 'provider-one',
            kind: 'provider',
            status: 'unknown',
            amountMinor: null,
            currency: 'PEN',
            postId: 'post-one',
            evidence: 'Private provider unknown',
          },
        });
        summary = await report(resource);
        expect(summary.unknownCostIds).toEqual(['provider-one']);
        expect(summary.unknownProviderPostIds).toEqual([]);
        expect(summary.projectedMarginMinor).toBeNull();
        resource = await act(resource, {
          type: 'record-cost',
          cost: {
            id: 'provider-one',
            kind: 'provider',
            status: 'estimated',
            amountMinor: 1000,
            currency: 'PEN',
            postId: 'post-one',
            evidence: 'Private provider estimate',
          },
        });
        summary = await report(resource);
        expect(summary).toMatchObject({
          estimatedCostMinor: 6000,
          projectedMarginMinor: 24000,
          actualCostMinor: null,
          realizedMarginMinor: null,
          costsComplete: false,
        });
        resource = await act(resource, {
          type: 'record-cost',
          cost: {
            id: 'provider-one',
            kind: 'provider',
            status: 'actual',
            amountMinor: 1200,
            currency: 'PEN',
            postId: 'post-one',
            evidence: 'Private provider receipt',
          },
        });
        summary = await report(resource);
        expect(summary).toMatchObject({
          estimatedCostMinor: 6200,
          actualCostMinor: 6200,
          projectedMarginMinor: 23800,
          realizedMarginMinor: 6800,
          costsComplete: true,
          confirmedCollectedNetMinor: 13000,
          approvedPosts: 0,
          deliveredPosts: 0,
        });
        expect(resource.package.posts[0]!.stage).toBe('queued');
        expect(resource.package.posts[0]!.approval).toBeUndefined();
        expect(resource.package.posts[0]!.publication.authorization).toBeUndefined();
        expect(summary.timeline.filter((event) => event.type === 'record-payment')).toHaveLength(3);
        const memberResponse = await apiCall(fixture.deps, {
          method: 'GET',
          path: packagesPath(resource.package.id),
          cookie: fixture.memberACookie,
        });
        expect(memberResponse.headers.get('cache-control')).toBe('private, no-store');
        const memberText = await memberResponse.text();
        for (const privateField of [
          'operatorState',
          'costs',
          'Margin',
          'evidence',
          'actorId',
          'Private ',
          'objectKey',
        ])
          expect(memberText).not.toContain(privateField);
        const member = JSON.parse(memberText) as CalendarPackageResource;
        expect(member.package.invoices.at(-1)).toMatchObject({
          status: 'paid',
          amountMinor: 30000,
        });
        expect(
          member.package.payments.filter((entry) => entry.id === 'payment-one').at(-1),
        ).toMatchObject({ status: 'confirmed', amountMinor: 15000 });
        await privateError(
          await apiCall(fixture.deps, {
            method: 'GET',
            path: packagesPath(resource.package.id, 'report'),
            cookie: fixture.memberACookie,
          }),
          403,
        );
        await privateError(
          await actionCall(
            resource,
            { type: 'record-payment', payment: { ...pending, status: 'confirmed' } },
            fixture.memberACookie,
          ),
          403,
        );
        expect(provider).not.toHaveBeenCalled();
      } finally {
        provider.mockRestore();
      }
    });

    it('replays accounting exactly once, conflicts concurrent writes, retains accepted price/allowance while amendment is pending', async () => {
      let resource = await accept(await createFrom(await save()));
      const action = {
        type: 'record-payment',
        payment: {
          id: 'once',
          kind: 'collection',
          status: 'confirmed',
          amountMinor: 10000,
          currency: 'PEN',
          evidence: 'Human bank evidence',
        },
      };
      const key = crypto.randomUUID();
      const first = await actionCall(resource, action, fixture.adminCookie, key);
      expect(first.status).toBe(200);
      const committed = await json<CalendarPackageResource>(first);
      const replay = await actionCall(resource, action, fixture.adminCookie, key);
      expect(replay.headers.get('idempotency-replayed')).toBe('true');
      expect(await json<CalendarPackageResource>(replay)).toEqual(committed);
      expect((await report(committed)).confirmedCollectedNetMinor).toBe(10000);
      await privateError(
        await actionCall(
          resource,
          { ...action, payment: { ...action.payment, amountMinor: 20000 } },
          fixture.adminCookie,
          key,
        ),
        409,
      );
      resource = committed;
      const costs = [1000, 2000].map((amountMinor) => ({
        type: 'record-cost',
        cost: {
          id: `race-${amountMinor}`,
          kind: 'provider',
          status: 'actual',
          postId: 'post-one',
          amountMinor,
          currency: 'PEN',
          evidence: 'Human cost evidence',
        },
      }));
      const raced = await Promise.all(costs.map((value) => actionCall(resource, value)));
      expect(raced.map((response) => response.status).sort()).toEqual([200, 409]);
      resource = await json<CalendarPackageResource>(
        raced.find((response) => response.status === 200)!,
      );
      const original = resource.package.proposalRevisions[0]!.proposal;
      resource = await act(resource, {
        type: 'amend',
        proposal: {
          ...original,
          terms: { ...original.terms, priceMinor: 50000, customerRevisionRounds: 5 },
        },
        reason: 'Nueva oferta pendiente de aceptación',
      });
      expect(resource.package.scopeAccepted).toBe(false);
      expect(await report(resource)).toMatchObject({
        contractedPriceMinor: 30000,
        proposedPriceMinor: 50000,
        customerRevisionRoundsIncluded: 2,
        confirmedCollectedNetMinor: 10000,
      });
      expect(resource.package.proposalRevisions[0]!.proposal.terms).toEqual(original.terms);
      resource = await accept(resource);
      expect(await report(resource)).toMatchObject({
        contractedPriceMinor: 50000,
        proposedPriceMinor: 50000,
        customerRevisionRoundsIncluded: 5,
        confirmedCollectedNetMinor: 10000,
      });
      expect(resource.package.acceptances).toHaveLength(2);
      expect(resource.package.posts[0]!.approval).toBeUndefined();
    });

    it('rejects malformed external amounts/URLs/currencies with no accounting commits and denies customer invoice/cost attestations', async () => {
      const resource = await accept(await createFrom(await save()));
      const invoice = {
        id: 'malformed',
        status: 'issued',
        amountMinor: 30000,
        currency: 'PEN',
        url: 'https://accounting.example/invoice',
        evidence: 'Human evidence',
      };
      for (const amountMinor of [-1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
        await privateError(
          await actionCall(resource, {
            type: 'record-invoice',
            invoice: { ...invoice, amountMinor },
          }),
          400,
        );
        await privateError(
          await actionCall(resource, {
            type: 'record-payment',
            payment: {
              id: 'bad-payment',
              kind: 'collection',
              status: 'confirmed',
              amountMinor,
              currency: 'PEN',
              evidence: 'Human evidence',
            },
          }),
          400,
        );
      }
      for (const url of [
        'http://accounting.example/invoice',
        'https://user:password@accounting.example/invoice',
        'file:///tmp/invoice',
        'https://accounting.example/invoice?token=secret',
        'https://accounting.example/invoice#secret',
      ]) {
        await privateError(
          await actionCall(resource, { type: 'record-invoice', invoice: { ...invoice, url } }),
          400,
        );
        await privateError(
          await actionCall(resource, {
            type: 'record-payment',
            payment: {
              id: 'bad-url',
              kind: 'collection',
              status: 'confirmed',
              amountMinor: 1000,
              currency: 'PEN',
              evidence: 'Human evidence',
              url,
            },
          }),
          400,
        );
      }
      await privateError(
        await actionCall(resource, {
          type: 'record-invoice',
          invoice: { ...invoice, currency: 'USD' },
        }),
        409,
      );
      await privateError(
        await actionCall(resource, {
          type: 'record-cost',
          cost: {
            id: 'unknown-zero',
            kind: 'provider',
            status: 'unknown',
            amountMinor: 0,
            currency: 'PEN',
            evidence: 'Must remain null',
          },
        }),
        400,
      );
      await privateError(
        await actionCall(resource, { type: 'record-invoice', invoice }, fixture.memberACookie),
        403,
      );
      await privateError(
        await actionCall(
          resource,
          {
            type: 'record-cost',
            cost: {
              id: 'member-cost',
              kind: 'labor',
              status: 'actual',
              amountMinor: 1000,
              currency: 'PEN',
              evidence: 'Not a customer decision',
            },
          },
          fixture.memberACookie,
        ),
        403,
      );
      const unchanged = await json<CalendarPackageResource>(
        await apiCall(fixture.deps, {
          method: 'GET',
          path: packagesPath(resource.package.id),
          cookie: fixture.adminCookie,
        }),
      );
      expect(unchanged.package.revision).toBe(resource.package.revision);
      expect(unchanged.operatorState!.invoices).toEqual([]);
      expect(unchanged.operatorState!.payments).toEqual([]);
      expect(unchanged.operatorState!.costs).toEqual([]);
    });
  },
);
