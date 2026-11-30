import { env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { setupPortalFixture, type PortalFixture } from './portal-fixture';
import {
  appendCalendarPackageRevision,
  createCalendarPackageRecord,
  listCalendarPackageHistory,
  listCalendarPackages,
  readCalendarPackage,
  type CalendarPackageWrite,
} from '../src/server/calendar-store';

let fixture: PortalFixture;
beforeAll(async () => {
  fixture = await setupPortalFixture();
});

function write(overrides: Partial<CalendarPackageWrite> = {}): CalendarPackageWrite {
  return {
    id: crypto.randomUUID(),
    clientId: fixture.clientA.id,
    workspaceId: fixture.workspaceId,
    idempotencyKey: crypto.randomUUID(),
    snapshotJson: '{"schemaVersion":1,"status":"proposed"}',
    eventId: crypto.randomUUID(),
    eventJson: '{"type":"created"}',
    atMs: 1_800_000_000_000,
    ...overrides,
  };
}

async function auditCount(id: string): Promise<number> {
  const row = await env.DB.prepare(
    'SELECT COUNT(*) AS count FROM calendar_package_event WHERE package_id = ?',
  )
    .bind(id)
    .first<{ count: number }>();
  return row!.count;
}

describe('calendar D1 persistence', () => {
  it('creates complete scoped JSON records and lists only the owning client', async () => {
    const input = write();
    const result = await createCalendarPackageRecord(env.DB, input);
    expect(result.replayed).toBe(false);
    expect(result.record).toMatchObject({
      id: input.id,
      clientId: input.clientId,
      revision: 1,
      snapshotJson: input.snapshotJson,
    });
    expect(await readCalendarPackage(env.DB, input.clientId, input.id)).toEqual(result.record);
    expect((await listCalendarPackages(env.DB, input.clientId)).map((item) => item.id)).toContain(
      input.id,
    );
    expect(await readCalendarPackage(env.DB, fixture.clientB.id, input.id)).toBeNull();
    expect(await listCalendarPackageHistory(env.DB, fixture.clientB.id, input.id)).toBeNull();
    expect(
      (await listCalendarPackages(env.DB, fixture.clientB.id)).map((item) => item.id),
    ).not.toContain(input.id);
    expect(await listCalendarPackageHistory(env.DB, input.clientId, input.id)).toEqual([
      {
        packageId: input.id,
        clientId: input.clientId,
        revision: 1,
        expectedRevision: 0,
        idempotencyKey: input.idempotencyKey,
        snapshotJson: input.snapshotJson,
        eventId: input.eventId,
        eventJson: input.eventJson,
        createdMs: input.atMs,
      },
    ]);
    expect(await auditCount(input.id)).toBe(1);
  });

  it('replays identical creates and rejects divergent keys or duplicate package IDs without history', async () => {
    const input = write();
    await createCalendarPackageRecord(env.DB, input);
    expect((await createCalendarPackageRecord(env.DB, input)).replayed).toBe(true);
    await expect(
      createCalendarPackageRecord(env.DB, { ...input, snapshotJson: '{"changed":true}' }),
    ).rejects.toMatchObject({ status: 409 });
    await expect(
      createCalendarPackageRecord(env.DB, write({ id: input.id })),
    ).rejects.toMatchObject({ status: 409 });
    const conflicting = write({ idempotencyKey: input.idempotencyKey });
    await expect(createCalendarPackageRecord(env.DB, conflicting)).rejects.toMatchObject({
      status: 409,
    });
    expect(await readCalendarPackage(env.DB, input.clientId, conflicting.id)).toBeNull();
    expect(await auditCount(input.id)).toBe(1);
  });

  it('appends expected revisions and returns original replay after subsequent advances', async () => {
    const initial = write();
    await createCalendarPackageRecord(env.DB, initial);
    const next = {
      ...write({ id: initial.id, snapshotJson: '{"status":"accepted"}' }),
      expectedRevision: 1,
    };
    const second = await appendCalendarPackageRevision(env.DB, next);
    expect(second.record.revision).toBe(2);
    await appendCalendarPackageRevision(env.DB, {
      ...write({ id: initial.id }),
      expectedRevision: 2,
    });
    expect(await appendCalendarPackageRevision(env.DB, next)).toEqual({
      record: second.record,
      replayed: true,
    });
    expect((await readCalendarPackage(env.DB, initial.clientId, initial.id))!.revision).toBe(3);
    expect(
      (await listCalendarPackageHistory(env.DB, initial.clientId, initial.id))!.map(
        (row) => row.revision,
      ),
    ).toEqual([1, 2, 3]);
    expect(await auditCount(initial.id)).toBe(3);
  });

  it('allows exactly one competing CAS and leaves no losing snapshot or audit', async () => {
    const initial = write();
    await createCalendarPackageRecord(env.DB, initial);
    const a = { ...write({ id: initial.id, snapshotJson: '{"winner":"a"}' }), expectedRevision: 1 };
    const b = { ...write({ id: initial.id, snapshotJson: '{"winner":"b"}' }), expectedRevision: 1 };
    const results = await Promise.allSettled([
      appendCalendarPackageRevision(env.DB, a),
      appendCalendarPackageRevision(env.DB, b),
    ]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find((result) => result.status === 'rejected');
    expect(rejected).toMatchObject({ status: 'rejected', reason: { status: 409 } });
    const history = (await listCalendarPackageHistory(env.DB, initial.clientId, initial.id))!;
    expect(history).toHaveLength(2);
    expect([a.snapshotJson, b.snapshotJson]).toContain(history[1]!.snapshotJson);
    expect(await auditCount(initial.id)).toBe(2);
    await expect(
      appendCalendarPackageRevision(env.DB, { ...write({ id: initial.id }), expectedRevision: 1 }),
    ).rejects.toMatchObject({ status: 409 });
    expect(await auditCount(initial.id)).toBe(2);
  });

  it('concurrent identical requests commit one revision and return one replay', async () => {
    const initial = write();
    const created = await Promise.all([
      createCalendarPackageRecord(env.DB, initial),
      createCalendarPackageRecord(env.DB, initial),
    ]);
    expect(created.map((result) => result.replayed).sort()).toEqual([false, true]);
    const next = { ...write({ id: initial.id }), expectedRevision: 1 };
    const results = await Promise.all([
      appendCalendarPackageRevision(env.DB, next),
      appendCalendarPackageRevision(env.DB, next),
    ]);
    expect(results.map((result) => result.replayed).sort()).toEqual([false, true]);
    expect(await auditCount(initial.id)).toBe(2);
  });

  it('rolls back a winning pointer when event uniqueness fails', async () => {
    const initial = write();
    await createCalendarPackageRecord(env.DB, initial);
    const next = { ...write({ id: initial.id, eventId: initial.eventId }), expectedRevision: 1 };
    await expect(appendCalendarPackageRevision(env.DB, next)).rejects.toMatchObject({
      status: 409,
    });
    expect((await readCalendarPackage(env.DB, initial.clientId, initial.id))!.revision).toBe(1);
    expect(await listCalendarPackageHistory(env.DB, initial.clientId, initial.id)).toHaveLength(1);
    expect(await auditCount(initial.id)).toBe(1);
    const other = write({ eventId: initial.eventId });
    await expect(createCalendarPackageRecord(env.DB, other)).rejects.toMatchObject({ status: 409 });
    expect(await readCalendarPackage(env.DB, other.clientId, other.id)).toBeNull();
    expect(await auditCount(other.id)).toBe(0);
  });

  it('rejects cross-client writes and mismatched workspace associations', async () => {
    const initial = write();
    await createCalendarPackageRecord(env.DB, initial);
    await expect(
      appendCalendarPackageRevision(env.DB, {
        ...write({ id: initial.id, clientId: fixture.clientB.id }),
        expectedRevision: 1,
      }),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      createCalendarPackageRecord(env.DB, write({ workspaceId: crypto.randomUUID() })),
    ).rejects.toMatchObject({ status: 404 });
    expect(await auditCount(initial.id)).toBe(1);
  });

  it('retains immutable accepted snapshots and audit rows even against direct SQL changes', async () => {
    const initial = write({
      snapshotJson: '{"status":"accepted","acceptance":{"digest":"exact"}}',
    });
    await createCalendarPackageRecord(env.DB, initial);
    for (const table of ['calendar_package_revision', 'calendar_package_event']) {
      await expect(
        env.DB.prepare(`UPDATE ${table} SET event_json = '{}' WHERE package_id = ?`)
          .bind(initial.id)
          .run(),
      ).rejects.toThrow(/immutable/);
      await expect(
        env.DB.prepare(`DELETE FROM ${table} WHERE package_id = ?`).bind(initial.id).run(),
      ).rejects.toThrow(/immutable/);
    }
    await expect(
      env.DB.prepare('DELETE FROM calendar_package WHERE id = ?').bind(initial.id).run(),
    ).rejects.toThrow(/retained/);
    await expect(
      env.DB.prepare('UPDATE calendar_package SET client_id = ? WHERE id = ?')
        .bind(fixture.clientB.id, initial.id)
        .run(),
    ).rejects.toThrow(/advance/);
    expect((await readCalendarPackage(env.DB, initial.clientId, initial.id))!.snapshotJson).toBe(
      initial.snapshotJson,
    );
    expect(await auditCount(initial.id)).toBe(1);
  });

  it('rejects invalid serialized payloads before creating any pointer', async () => {
    const input = write({ snapshotJson: 'not-json' });
    await expect(createCalendarPackageRecord(env.DB, input)).rejects.toThrow();
    expect(await readCalendarPackage(env.DB, input.clientId, input.id)).toBeNull();
    expect(await auditCount(input.id)).toBe(0);
    await expect(createCalendarPackageRecord(env.DB, write({ eventJson: '[]' }))).rejects.toThrow(
      /object/,
    );
    expect(() =>
      appendCalendarPackageRevision(env.DB, { ...write(), expectedRevision: 0 }),
    ).toThrow(/positive/);
  });
});
