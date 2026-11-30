import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CustomerAssetsClient, ApiClientError } from '@videomaker/customer-assets/client';
import { calendarDigest } from '@videomaker/customer-assets/calendar';
import type { CalendarProposal } from '@videomaker/customer-assets';
import { allSpecs } from '../all-specs';
import { runSpecs } from '../runtime';
import { verifyCalendarSources } from './portal';

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function fixture() {
  const draft = {
    id: 'week-one',
    title: 'Semana',
    week: '2026-10-12',
    ownership: {
      kind: 'client',
      clientId: 'client-one',
      studioClientId: 'studio-one',
      visibility: 'private',
    },
    items: [
      {
        id: 'item-one',
        title: 'Post',
        product: 'other',
        profile: 'client',
        platform: 'instagram',
        format: 'image',
        kind: 'organic',
        status: 'idea',
        plannedAt: null,
        assetRef: '',
        caption: '',
        notes: '',
      },
    ],
    attachments: [],
  };
  const source = {
    ...draft,
    schemaVersion: 1,
    revision: 1,
    digest: await calendarDigest(draft),
    preparedAt: '2026-10-13T15:00:00.000Z',
  };
  const proposal: CalendarProposal = {
    id: 'package-one',
    clientId: 'client-one',
    studioClientId: 'studio-one',
    title: 'Paquete',
    period: { start: '2026-10-12', end: '2026-10-18' },
    ownership: { owner: 'client', visibility: 'private' },
    weeklyPlans: [
      {
        id: source.id,
        week: source.week,
        revision: source.revision,
        digest: source.digest,
        items: [{ id: 'item-one', title: 'Post' }],
      },
    ],
    posts: [
      {
        id: 'post-one',
        calendarItemId: 'item-one',
        weeklyPlanId: 'week-one',
        sequence: 1,
        dependsOn: [],
        title: 'Post',
        brief: 'Exact brief',
        format: 'image',
        platforms: ['instagram'],
        dueAt: '2026-10-15T15:00:00.000Z',
      },
    ],
    terms: {
      currency: 'PEN',
      priceMinor: 30000,
      deliverables: [{ format: 'image', platforms: ['instagram'], count: 1 }],
      customerRevisionRounds: 1,
      revisionAllowanceScope: 'package',
      turnaroundDays: 2,
      exclusions: ['Ads'],
      addons: [],
      paymentGate: 'none',
      sequentialPolicy: 'predecessor-approved',
    },
  };
  return { source, proposal };
}

async function run(args: string[], cwd = '/') {
  const lines: string[] = [];
  const code = await runSpecs(allSpecs(), args, {
    cwd,
    out: (line) => {
      lines.push(line);
    },
  });
  return { code, lines };
}

describe('calendar SDK transport', () => {
  test('all methods use encoded same-origin paths and POST idempotency without retries', async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    const sdk = new CustomerAssetsClient({
      baseUrl: 'https://portal.example',
      apiKey: 'secret',
      fetchImpl: (async (url, init) => {
        calls.push({ url: String(url), init });
        return Response.json({});
      }) as typeof fetch,
    });
    const { proposal } = await fixture();
    await sdk.listCalendarPackages('client/one');
    await sdk.createCalendarPackage('client/one', { proposal }, 'create-key');
    await sdk.getCalendarPackage('client/one', 'package/one');
    await sdk.applyCalendarPackageAction(
      'client/one',
      'package/one',
      { expectedRevision: 2, action: { type: 'accept', proposalDigest: 'a'.repeat(64) } },
      'action-key',
    );
    await sdk.getCalendarPackageHistory('client/one', 'package/one');
    await sdk.getCalendarPackageReport('client/one', 'package/one');
    expect(calls).toHaveLength(6);
    expect(calls[0]!.url).toBe(
      'https://portal.example/api/v1/clients/client%2Fone/calendar-packages',
    );
    expect(calls[3]!.url).toEndWith('/package%2Fone/actions');
    expect(JSON.parse(calls[3]!.init!.body as string).expectedRevision).toBe(2);
    expect(new Headers(calls[3]!.init!.headers).get('idempotency-key')).toBe('action-key');
    for (const call of calls) {
      expect(call.init!.redirect).toBe('error');
      expect(new Headers(call.init!.headers).get('x-api-key')).toBe('secret');
    }
  });
  test('conflicts preserve typed status/code/requestId and never retry POST', async () => {
    let count = 0;
    const sdk = new CustomerAssetsClient({
      baseUrl: 'https://portal.example',
      fetchImpl: Object.assign(
        async () => {
          count++;
          return Response.json(
            { error: { code: 'conflict', message: 'stale', requestId: 'request-one' } },
            { status: 409 },
          );
        },
        { preconnect: () => {} },
      ),
    });
    try {
      await sdk.applyCalendarPackageAction(
        'c',
        'p',
        { expectedRevision: 1, action: { type: 'accept', proposalDigest: 'a'.repeat(64) } },
        'key',
      );
      throw new Error('expected conflict');
    } catch (error) {
      expect(error).toBeInstanceOf(ApiClientError);
      expect((error as ApiClientError).status).toBe(409);
      expect((error as ApiClientError).requestId).toBe('request-one');
    }
    expect(count).toBe(1);
  });
  test('unsafe origins and dot segments fail before credential resolution', async () => {
    let credentials = 0;
    const sdk = new CustomerAssetsClient({
      baseUrl: 'https://portal.example',
      apiKey: () => {
        credentials++;
        return 'secret';
      },
      fetchImpl: Object.assign(async () => Response.json({}), { preconnect: () => {} }),
    });
    expect(() => new CustomerAssetsClient({ baseUrl: 'https://user:pass@evil.example' })).toThrow();
    expect(() => new CustomerAssetsClient({ baseUrl: 'file:///tmp' })).toThrow();
    await expect(sdk.getCalendarPackage('..', 'p')).rejects.toThrow();
    await expect(sdk.getCalendarPackage('c', '.')).rejects.toThrow();
    await expect(
      sdk.createCalendarPackage('c', { proposal: (await fixture()).proposal }, ''),
    ).rejects.toThrow();
    expect(credentials).toBe(0);
  });
});

describe('calendar CLI strict import', () => {
  test('six commands are present in the real registry', () => {
    const specs = allSpecs();
    for (const suffix of ['list', 'create', 'show', 'action', 'history', 'report'])
      expect(specs.some((spec) => spec.verb === `portal-calendar-${suffix}`)).toBe(true);
  });
  test('valid snapshots and explicitly bound legacy sources import', async () => {
    const { source, proposal } = await fixture();
    await verifyCalendarSources(proposal, [source]);
    const { ownership: _ownership, ...legacy } = source;
    const {
      schemaVersion: _version,
      revision: _revision,
      digest: _digest,
      preparedAt: _at,
      ...draft
    } = legacy;
    legacy.digest = await calendarDigest(draft);
    proposal.weeklyPlans[0]!.digest = legacy.digest;
    await expect(verifyCalendarSources(proposal, [legacy])).rejects.toThrow();
    await verifyCalendarSources(proposal, [legacy], {
      clientId: proposal.clientId,
      studioClientId: proposal.studioClientId,
    });
  });
  test('corruption, incorrect pins, mismatched ownership, duplicates and wrong titles reject', async () => {
    const { source, proposal } = await fixture();
    await expect(
      verifyCalendarSources(proposal, [{ ...source, title: 'tampered' }]),
    ).rejects.toThrow('Digest');
    for (const field of ['id', 'week', 'revision', 'digest'] as const) {
      const changed = structuredClone(proposal);
      Object.assign(changed.weeklyPlans[0]!, { [field]: field === 'revision' ? 2 : 'wrong' });
      await expect(verifyCalendarSources(changed, [source])).rejects.toThrow();
    }
    const changed = structuredClone(proposal);
    changed.weeklyPlans[0]!.items[0]!.title = 'Other';
    await expect(verifyCalendarSources(changed, [source])).rejects.toThrow();
    const wrongOwner = { ...source, ownership: { ...source.ownership, clientId: 'other' } };
    const { schemaVersion: _v, revision: _r, preparedAt: _at, digest: _d, ...draft } = wrongOwner;
    wrongOwner.digest = await calendarDigest(draft);
    await expect(verifyCalendarSources(proposal, [wrongOwner])).rejects.toThrow('propiedad');
    await expect(verifyCalendarSources(proposal, [source, source])).rejects.toThrow();
  });
  test('plan and non-execute modes need no files, network or credentials', async () => {
    const old = process.env.CUSTOMER_ASSETS_API_KEY;
    delete process.env.CUSTOMER_ASSETS_API_KEY;
    const fetch = globalThis.fetch;
    let calls = 0;
    globalThis.fetch = Object.assign(
      async () => {
        calls++;
        throw new Error('network forbidden');
      },
      { preconnect: () => {} },
    );
    try {
      const flags = [
        'portal-calendar-create',
        '--origin',
        'https://portal.example',
        '--client',
        'client-one',
        '--proposal',
        '/missing/proposal.json',
        '--calendar',
        '/missing/calendar.json',
        '--idempotency-key',
        'key',
      ];
      expect((await run([...flags, '--plan'])).code).toBe(0);
      expect((await run([...flags, '--json'])).code).toBe(0);
      expect(calls).toBe(0);
    } finally {
      globalThis.fetch = fetch;
      if (old !== undefined) process.env.CUSTOMER_ASSETS_API_KEY = old;
    }
  });
  test('execute reads corrupted files before credentials or SDK and leaves files untouched', async () => {
    const root = await mkdtemp(join(tmpdir(), 'calendar-cli-'));
    roots.push(root);
    const { source, proposal } = await fixture();
    const proposalPath = join(root, 'proposal.json');
    const sourcePath = join(root, 'calendar.json');
    const text = JSON.stringify({ ...source, title: 'corrupt' });
    await writeFile(proposalPath, JSON.stringify(proposal));
    await writeFile(sourcePath, text);
    const result = await run(
      [
        'portal-calendar-create',
        '--origin',
        'https://portal.example',
        '--client',
        'client-one',
        '--proposal',
        proposalPath,
        '--calendar',
        sourcePath,
        '--idempotency-key',
        'key',
        '--execute',
        '--json',
      ],
      root,
    );
    expect(result.code).toBe(2);
    expect(result.lines.join('')).toContain('Digest');
    expect(await readFile(sourcePath, 'utf8')).toBe(text);
  });
  test('real CLI create/action/read commands reuse SDK transport and conflict envelopes', async () => {
    const root = await mkdtemp(join(tmpdir(), 'calendar-cli-'));
    roots.push(root);
    const { source, proposal } = await fixture();
    await writeFile(join(root, 'proposal.json'), JSON.stringify(proposal));
    await writeFile(join(root, 'calendar.json'), JSON.stringify(source));
    await writeFile(
      join(root, 'action.json'),
      JSON.stringify({ type: 'accept', proposalDigest: 'a'.repeat(64) }),
    );
    const oldKey = process.env.CUSTOMER_ASSETS_API_KEY;
    process.env.CUSTOMER_ASSETS_API_KEY = 'fake-test-key';
    const oldFetch = globalThis.fetch;
    const calls: { url: string; init?: RequestInit }[] = [];
    globalThis.fetch = (async (url, init) => {
      calls.push({ url: String(url), init });
      if (String(url).endsWith('/actions'))
        return Response.json(
          { error: { code: 'conflict', message: 'stale revision', requestId: 'req-cli' } },
          { status: 409 },
        );
      return Response.json({ package: {}, media: [] });
    }) as typeof globalThis.fetch;
    try {
      const common = ['--origin', 'https://portal.example', '--client', 'client-one', '--json'];
      expect(
        (
          await run(
            [
              'portal-calendar-create',
              ...common,
              '--proposal',
              'proposal.json',
              '--calendar',
              'calendar.json',
              '--idempotency-key',
              'create',
              '--execute',
            ],
            root,
          )
        ).code,
      ).toBe(0);
      const conflict = await run(
        [
          'portal-calendar-action',
          ...common,
          '--package',
          'package-one',
          '--action',
          'action.json',
          '--expected-revision',
          '1',
          '--idempotency-key',
          'action',
          '--execute',
        ],
        root,
      );
      expect(conflict.code).not.toBe(0);
      expect(conflict.lines.join('')).toContain('req-cli');
      for (const operation of ['list', 'show', 'history', 'report']) {
        expect(
          (
            await run(
              [
                `portal-calendar-${operation}`,
                ...common,
                ...(operation === 'list' ? [] : ['--package', 'package-one']),
              ],
              root,
            )
          ).code,
        ).toBe(0);
      }
      expect(calls).toHaveLength(6);
      expect(new Headers(calls[0]!.init!.headers).get('idempotency-key')).toBe('create');
      expect(JSON.parse(calls[0]!.init!.body as string).proposal).toEqual(proposal);
      expect(JSON.parse(calls[1]!.init!.body as string).expectedRevision).toBe(1);
    } finally {
      globalThis.fetch = oldFetch;
      if (oldKey === undefined) delete process.env.CUSTOMER_ASSETS_API_KEY;
      else process.env.CUSTOMER_ASSETS_API_KEY = oldKey;
    }
  });
});

describe('reusable calendar templates', () => {
  test('template commands are in allSpecs real registry', () => {
    for (const suffix of ['list', 'save', 'from-template'])
      expect(allSpecs().some((spec) => spec.verb === `portal-calendar-template-${suffix}`)).toBe(
        true,
      );
  });

  test('SDK encodes paths, preserves immutable version/input, requires keys and never retries conflicts', async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    let credentials = 0;
    const sdk = new CustomerAssetsClient({
      baseUrl: 'https://portal.example',
      apiKey: () => {
        credentials++;
        return 'test-key';
      },
      fetchImpl: (async (url, init) => {
        calls.push({ url: String(url), init });
        return Response.json({});
      }) as typeof fetch,
    });
    const { proposal } = await fixture();
    const template = {
      id: 'offer',
      name: 'Oferta',
      description: 'Explícita',
      periodDays: 7,
      terms: proposal.terms,
    };
    const { terms: _terms, ...input } = proposal;
    const request = { templateId: 'offer', templateRevision: 3, input };
    const original = JSON.stringify(request);
    await sdk.listCalendarTemplates('client/one');
    await sdk.saveCalendarTemplate('client/one', { expectedRevision: 2, template }, 'save');
    await sdk.createCalendarPackageFromTemplate('client/one', request, 'create');
    expect(calls.map((call) => call.url)).toEqual([
      'https://portal.example/api/v1/clients/client%2Fone/calendar-templates',
      'https://portal.example/api/v1/clients/client%2Fone/calendar-templates',
      'https://portal.example/api/v1/clients/client%2Fone/calendar-packages/from-template',
    ]);
    expect(JSON.parse(calls[2]!.init!.body as string)).toEqual(request);
    expect(JSON.stringify(request)).toBe(original);
    for (const call of calls) {
      expect(call.init!.redirect).toBe('error');
      expect(new Headers(call.init!.headers).get('x-api-key')).toBe('test-key');
    }
    expect(new Headers(calls[1]!.init!.headers).get('idempotency-key')).toBe('save');
    expect(new Headers(calls[2]!.init!.headers).get('idempotency-key')).toBe('create');
    const resolved = credentials;
    await expect(
      sdk.saveCalendarTemplate('c', { expectedRevision: 0, template }, ' '),
    ).rejects.toThrow('Idempotency');
    await expect(sdk.createCalendarPackageFromTemplate('..', request, 'key')).rejects.toThrow(
      'segment',
    );
    expect(credentials).toBe(resolved);
    let failures = 0;
    const conflict = new CustomerAssetsClient({
      baseUrl: 'https://portal.example',
      fetchImpl: Object.assign(
        async () => {
          failures++;
          return Response.json(
            { error: { code: 'conflict', message: 'stale', requestId: 'template-conflict' } },
            { status: 409 },
          );
        },
        { preconnect: () => {} },
      ),
    });
    await expect(
      conflict.saveCalendarTemplate('c', { expectedRevision: 2, template }, 'save'),
    ).rejects.toBeInstanceOf(ApiClientError);
    await expect(
      conflict.createCalendarPackageFromTemplate('c', request, 'create'),
    ).rejects.toBeInstanceOf(ApiClientError);
    expect(failures).toBe(2);
  });

  test('CLI plan is pure; execute validates local hashes/pins and sends exact reusable offer requests', async () => {
    const root = await mkdtemp(join(tmpdir(), 'calendar-template-cli-'));
    roots.push(root);
    const { source, proposal } = await fixture();
    const template = {
      id: 'offer',
      name: 'Oferta',
      description: 'Explícita',
      periodDays: 7,
      terms: proposal.terms,
    };
    const record = {
      id: 'offer',
      clientId: proposal.clientId,
      revision: 3,
      digest: await calendarDigest(template),
      template,
      createdAt: '2026-10-13T15:00:00.000Z',
    };
    const { terms: _terms, ...input } = proposal;
    await writeFile(join(root, 'template.json'), JSON.stringify(template));
    await writeFile(join(root, 'record.json'), JSON.stringify(record));
    await writeFile(join(root, 'input.json'), JSON.stringify(input));
    await writeFile(join(root, 'calendar.json'), JSON.stringify(source));
    const oldKey = process.env.CUSTOMER_ASSETS_API_KEY;
    delete process.env.CUSTOMER_ASSETS_API_KEY;
    const oldFetch = globalThis.fetch;
    const calls: { url: string; init?: RequestInit }[] = [];
    globalThis.fetch = (async (url, init) => {
      calls.push({ url: String(url), init });
      return Response.json({});
    }) as typeof fetch;
    const common = ['--origin', 'https://portal.example', '--client', 'client-one', '--json'];
    const save = [
      'portal-calendar-template-save',
      ...common,
      '--template',
      'template.json',
      '--expected-revision',
      '0',
      '--idempotency-key',
      'save',
    ];
    const create = [
      'portal-calendar-template-from-template',
      ...common,
      '--template',
      'record.json',
      '--template-id',
      'offer',
      '--template-revision',
      '3',
      '--input',
      'input.json',
      '--calendar',
      'calendar.json',
      '--idempotency-key',
      'create',
    ];
    try {
      for (const flags of [save, create]) {
        expect((await run([...flags, '--plan'], '/missing')).code).toBe(0);
        expect((await run(flags, '/missing')).code).toBe(0);
      }
      expect((await run(['portal-calendar-template-list', ...common, '--plan'])).code).toBe(0);
      expect(calls).toHaveLength(0);
      process.env.CUSTOMER_ASSETS_API_KEY = 'test-key';
      expect((await run([...save, '--execute'], root)).code).toBe(0);
      expect((await run([...create, '--execute'], root)).code).toBe(0);
      expect((await run(['portal-calendar-template-list', ...common], root)).code).toBe(0);
      expect(JSON.parse(calls[0]!.init!.body as string)).toEqual({ expectedRevision: 0, template });
      expect(JSON.parse(calls[1]!.init!.body as string)).toEqual({
        templateId: 'offer',
        templateRevision: 3,
        input,
      });
      const sent = calls.length;
      for (const changed of [
        { ...record, revision: 4 },
        { ...record, clientId: 'other' },
        { ...record, digest: 'a'.repeat(64) },
      ]) {
        await writeFile(join(root, 'record.json'), JSON.stringify(changed));
        expect((await run([...create, '--execute'], root)).code).toBe(2);
      }
      await writeFile(join(root, 'record.json'), JSON.stringify(record));
      for (const changed of [
        { ...source, title: 'corrupt' },
        { ...source, revision: 2 },
      ]) {
        const text = JSON.stringify(changed);
        await writeFile(join(root, 'calendar.json'), text);
        expect((await run([...create, '--execute'], root)).code).toBe(2);
        expect(await readFile(join(root, 'calendar.json'), 'utf8')).toBe(text);
      }
      expect(calls).toHaveLength(sent);
      expect(await readFile(join(root, 'input.json'), 'utf8')).toBe(JSON.stringify(input));
    } finally {
      globalThis.fetch = oldFetch;
      if (oldKey === undefined) delete process.env.CUSTOMER_ASSETS_API_KEY;
      else process.env.CUSTOMER_ASSETS_API_KEY = oldKey;
    }
  });
});
