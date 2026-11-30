/** Persistence only: callers authorize clients and validate/sanitize domain JSON. */
export interface CalendarPackageRecord {
  id: string;
  clientId: string;
  workspaceId: string;
  revision: number;
  snapshotJson: string;
  createdMs: number;
  updatedMs: number;
}

export interface CalendarPackageHistoryRecord {
  packageId: string;
  clientId: string;
  revision: number;
  expectedRevision: number;
  idempotencyKey: string;
  snapshotJson: string;
  eventId: string;
  eventJson: string;
  createdMs: number;
}

export interface CalendarPackageWrite {
  id: string;
  clientId: string;
  workspaceId: string;
  idempotencyKey: string;
  snapshotJson: string;
  eventId: string;
  eventJson: string;
  atMs: number;
}

export interface CalendarPackageWriteResult {
  /** On replay, the original revision, not the potentially newer current state. */
  record: CalendarPackageRecord;
  replayed: boolean;
}

export class CalendarStoreError extends Error {
  constructor(
    public readonly status: 404 | 409,
    message: string,
  ) {
    super(message);
    this.name = 'CalendarStoreError';
  }
}

const currentColumns = `p.id, p.client_id AS clientId, p.workspace_id AS workspaceId,
  p.revision, r.snapshot_json AS snapshotJson, p.created_ms AS createdMs, p.updated_ms AS updatedMs`;
const historyColumns = `r.package_id AS packageId, r.client_id AS clientId,
  r.revision, r.expected_revision AS expectedRevision, r.idempotency_key AS idempotencyKey,
  r.snapshot_json AS snapshotJson, r.event_id AS eventId, r.event_json AS eventJson,
  r.created_ms AS createdMs`;

export async function readCalendarPackage(
  db: D1Database,
  clientId: string,
  id: string,
): Promise<CalendarPackageRecord | null> {
  return db
    .prepare(
      `SELECT ${currentColumns} FROM calendar_package p
    JOIN calendar_package_revision r ON r.package_id = p.id AND r.revision = p.revision
    WHERE p.client_id = ? AND p.id = ?`,
    )
    .bind(clientId, id)
    .first<CalendarPackageRecord>();
}

export async function listCalendarPackages(
  db: D1Database,
  clientId: string,
): Promise<CalendarPackageRecord[]> {
  const result = await db
    .prepare(
      `SELECT ${currentColumns} FROM calendar_package p
    JOIN calendar_package_revision r ON r.package_id = p.id AND r.revision = p.revision
    WHERE p.client_id = ? ORDER BY p.created_ms DESC, p.id`,
    )
    .bind(clientId)
    .all<CalendarPackageRecord>();
  return result.results;
}

/** Unknown and cross-client resources both produce null; an existing empty history never occurs. */
export async function listCalendarPackageHistory(
  db: D1Database,
  clientId: string,
  id: string,
): Promise<CalendarPackageHistoryRecord[] | null> {
  if (!(await readCalendarPackage(db, clientId, id))) return null;
  const result = await db
    .prepare(
      `SELECT ${historyColumns} FROM calendar_package_revision r
    WHERE r.client_id = ? AND r.package_id = ? ORDER BY r.revision`,
    )
    .bind(clientId, id)
    .all<CalendarPackageHistoryRecord>();
  return result.results;
}

function validateWrite(input: CalendarPackageWrite, expectedRevision: number): void {
  for (const value of [
    input.id,
    input.clientId,
    input.workspaceId,
    input.idempotencyKey,
    input.eventId,
  ]) {
    if (typeof value !== 'string' || !value.trim())
      throw new TypeError('Calendar identifiers must be non-empty');
  }
  if (
    !Number.isSafeInteger(expectedRevision) ||
    expectedRevision < 0 ||
    expectedRevision >= Number.MAX_SAFE_INTEGER ||
    !Number.isSafeInteger(input.atMs) ||
    input.atMs < 0
  )
    throw new TypeError('Invalid calendar revision or timestamp');
  for (const json of [input.snapshotJson, input.eventJson]) {
    const value: unknown = JSON.parse(json);
    if (!value || typeof value !== 'object' || Array.isArray(value))
      throw new TypeError('Calendar JSON must be an object');
  }
}

async function replay(
  db: D1Database,
  input: CalendarPackageWrite,
  expectedRevision: number,
): Promise<CalendarPackageWriteResult | null> {
  const row = await db
    .prepare(
      `SELECT ${historyColumns}, p.workspace_id AS workspaceId,
    p.created_ms AS packageCreatedMs FROM calendar_package_revision r
    JOIN calendar_package p ON p.id = r.package_id
    WHERE r.client_id = ? AND r.idempotency_key = ?`,
    )
    .bind(input.clientId, input.idempotencyKey)
    .first<CalendarPackageHistoryRecord & { workspaceId: string; packageCreatedMs: number }>();
  if (!row) return null;
  if (
    row.packageId !== input.id ||
    row.workspaceId !== input.workspaceId ||
    row.expectedRevision !== expectedRevision ||
    row.snapshotJson !== input.snapshotJson ||
    row.eventId !== input.eventId ||
    row.eventJson !== input.eventJson ||
    row.createdMs !== input.atMs
  )
    throw new CalendarStoreError(409, 'Idempotency key already used with different data');
  return {
    replayed: true,
    record: {
      id: row.packageId,
      clientId: row.clientId,
      workspaceId: row.workspaceId,
      revision: row.revision,
      snapshotJson: row.snapshotJson,
      createdMs: row.packageCreatedMs,
      updatedMs: row.createdMs,
    },
  };
}

async function persist(
  db: D1Database,
  input: CalendarPackageWrite,
  expectedRevision: number,
): Promise<CalendarPackageWriteResult> {
  validateWrite(input, expectedRevision);
  const previous = await replay(db, input, expectedRevision);
  if (previous) return previous;
  const client = await db
    .prepare('SELECT workspace_id AS workspaceId FROM portal_client WHERE id = ?')
    .bind(input.clientId)
    .first<{ workspaceId: string }>();
  if (!client || client.workspaceId !== input.workspaceId)
    throw new CalendarStoreError(404, 'Calendar client not found');
  if (expectedRevision > 0 && !(await readCalendarPackage(db, input.clientId, input.id))) {
    throw new CalendarStoreError(404, 'Calendar package not found');
  }
  const token = crypto.randomUUID();
  const revision = expectedRevision + 1;
  const pointer =
    expectedRevision === 0
      ? db
          .prepare(
            `INSERT INTO calendar_package (id, client_id, workspace_id, revision, write_token, created_ms, updated_ms)
        VALUES (?, ?, ?, 1, ?, ?, ?) ON CONFLICT(id) DO NOTHING`,
          )
          .bind(input.id, input.clientId, input.workspaceId, token, input.atMs, input.atMs)
      : db
          .prepare(
            `UPDATE calendar_package SET revision = ?, write_token = ?, updated_ms = ?
        WHERE id = ? AND client_id = ? AND workspace_id = ? AND revision = ?`,
          )
          .bind(
            revision,
            token,
            input.atMs,
            input.id,
            input.clientId,
            input.workspaceId,
            expectedRevision,
          );
  // A unique invocation token is proof this batch won CAS. Never use revision alone:
  // a losing writer could otherwise append an event to another writer's revision.
  const snapshot = db
    .prepare(
      `INSERT INTO calendar_package_revision
    (package_id, client_id, revision, expected_revision, idempotency_key, snapshot_json, event_id, event_json, created_ms)
    SELECT id, client_id, revision, ?, ?, ?, ?, ?, ? FROM calendar_package
    WHERE id = ? AND client_id = ? AND write_token = ?`,
    )
    .bind(
      expectedRevision,
      input.idempotencyKey,
      input.snapshotJson,
      input.eventId,
      input.eventJson,
      input.atMs,
      input.id,
      input.clientId,
      token,
    );
  const event = db
    .prepare(
      `INSERT INTO calendar_package_event (package_id, client_id, revision, event_id, event_json, created_ms)
    SELECT id, client_id, revision, ?, ?, ? FROM calendar_package
    WHERE id = ? AND client_id = ? AND write_token = ?`,
    )
    .bind(input.eventId, input.eventJson, input.atMs, input.id, input.clientId, token);
  try {
    const results = await db.batch([pointer, snapshot, event]);
    if (results[0]!.meta.changes === 0) {
      const duplicate = await replay(db, input, expectedRevision);
      if (duplicate) return duplicate;
      throw new CalendarStoreError(409, 'Calendar revision conflict');
    }
  } catch (error) {
    if (error instanceof CalendarStoreError) throw error;
    // D1 rolls back the complete batch on any constraint failure, including CAS.
    if (
      error instanceof Error &&
      /constraint|calendar client workspace mismatch/i.test(error.message)
    ) {
      const duplicate = await replay(db, input, expectedRevision);
      if (duplicate) return duplicate;
      throw new CalendarStoreError(409, 'Calendar write conflicts with existing history');
    }
    throw error;
  }
  // Return exactly this committed revision even if another request advances it.
  const committed = await replay(db, input, expectedRevision);
  if (!committed) throw new Error('Committed calendar revision missing');
  return { ...committed, replayed: false };
}

export function createCalendarPackageRecord(
  db: D1Database,
  input: CalendarPackageWrite,
): Promise<CalendarPackageWriteResult> {
  return persist(db, input, 0);
}

export function appendCalendarPackageRevision(
  db: D1Database,
  input: CalendarPackageWrite & { expectedRevision: number },
): Promise<CalendarPackageWriteResult> {
  if (!Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 1)
    throw new TypeError('Expected revision must be positive');
  return persist(db, input, input.expectedRevision);
}
