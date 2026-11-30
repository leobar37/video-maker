import {
  CalendarPackageTemplateSchema,
  calendarDigest,
  instantiateCalendarPackageProposal,
} from '@videomaker/customer-assets/calendar';
import type {
  Page,
  CalendarTemplateRecord,
  CalendarTemplateWriteRequest,
  CalendarTemplatePackageRequest,
} from '@videomaker/customer-assets';
import {
  badRequest,
  conflict,
  fingerprintOf,
  notFound,
  principalId,
  type Principal,
  type RequestDeps,
} from './access';
import { authorizeCalendar, createCalendarPackageForClient } from './calendar-service';

interface TemplateRow {
  id: string;
  clientId: string;
  revision: number;
  digest: string;
  templateJson: string;
  createdMs: number;
  payloadFingerprint?: string;
}
const columns = `r.template_id AS id, r.client_id AS clientId, r.revision, r.digest,
  r.template_json AS templateJson, r.created_ms AS createdMs, r.payload_fingerprint AS payloadFingerprint`;

function record(row: TemplateRow): CalendarTemplateRecord {
  return {
    id: row.id,
    clientId: row.clientId,
    revision: row.revision,
    digest: row.digest,
    template: CalendarPackageTemplateSchema.parse(JSON.parse(row.templateJson)),
    createdAt: new Date(row.createdMs).toISOString(),
  };
}

/** Reusable offers are operator resources, not a customer catalog. Live grants are checked on replay too. */
export async function listCalendarTemplatesForClient(
  deps: RequestDeps,
  principal: Principal,
  clientId: string,
): Promise<Page<CalendarTemplateRecord>> {
  await authorizeCalendar(deps, principal, clientId, 'report');
  const result = await deps.env.DB.prepare(
    `SELECT ${columns} FROM calendar_template p JOIN calendar_template_revision r
     ON r.template_id = p.id AND r.client_id = p.client_id AND r.revision = p.revision
     WHERE p.client_id = ? ORDER BY p.created_ms DESC, p.id DESC`,
  )
    .bind(clientId)
    .all<TemplateRow>();
  return { items: result.results.map(record), nextCursor: null };
}

export async function saveCalendarTemplateForClient(
  deps: RequestDeps,
  principal: Principal,
  clientId: string,
  input: CalendarTemplateWriteRequest,
  key: string,
): Promise<CalendarTemplateRecord> {
  const client = await authorizeCalendar(deps, principal, clientId, 'create');
  const template = CalendarPackageTemplateSchema.parse(input.template);
  const payloadFingerprint = fingerprintOf({ expectedRevision: input.expectedRevision, template });
  const scopedKey = fingerprintOf({
    actor: principalId(principal),
    clientId,
    operation: 'calendar-templates.save',
    key,
  });
  const db = deps.env.DB;
  const replay = async () => {
    const row = await db
      .prepare(
        `SELECT ${columns} FROM calendar_template_revision r WHERE r.client_id = ? AND r.idempotency_key = ?`,
      )
      .bind(clientId, scopedKey)
      .first<TemplateRow>();
    if (!row) return null;
    if (row.payloadFingerprint !== payloadFingerprint)
      throw conflict('Idempotency key conflicts with an existing template write.');
    return record(row);
  };
  const previous = await replay();
  if (previous) return previous;
  const current = await db
    .prepare('SELECT client_id AS clientId, revision FROM calendar_template WHERE id = ?')
    .bind(template.id)
    .first<{ clientId: string; revision: number }>();
  if (current && current.clientId !== clientId) throw notFound();
  if (!current && input.expectedRevision > 0) throw notFound();
  if (current && current.revision !== input.expectedRevision)
    throw conflict('Template revision conflicts with the current offer.');
  const token = crypto.randomUUID();
  const atMs = Date.now();
  const revision = input.expectedRevision + 1;
  const digest = await calendarDigest(template);
  const pointer =
    input.expectedRevision === 0
      ? db
          .prepare(
            `INSERT INTO calendar_template
        (id, client_id, workspace_id, revision, write_token, created_ms, updated_ms)
        VALUES (?, ?, ?, 1, ?, ?, ?) ON CONFLICT(id) DO NOTHING`,
          )
          .bind(template.id, clientId, client.workspaceId, token, atMs, atMs)
      : db
          .prepare(
            `UPDATE calendar_template SET revision = ?, write_token = ?, updated_ms = ?
        WHERE id = ? AND client_id = ? AND workspace_id = ? AND revision = ?`,
          )
          .bind(
            revision,
            token,
            atMs,
            template.id,
            clientId,
            client.workspaceId,
            input.expectedRevision,
          );
  // A per-invocation token, not the revision alone, prevents a losing CAS writer appending history.
  const snapshot = db
    .prepare(
      `INSERT INTO calendar_template_revision
      (template_id, client_id, revision, expected_revision, digest, template_json,
       idempotency_key, payload_fingerprint, actor_id, actor_role, created_ms)
      SELECT id, client_id, revision, ?, ?, ?, ?, ?, ?, ?, ? FROM calendar_template
      WHERE id = ? AND client_id = ? AND write_token = ?`,
    )
    .bind(
      input.expectedRevision,
      digest,
      JSON.stringify(template),
      scopedKey,
      payloadFingerprint,
      principalId(principal),
      principal.kind === 'admin' ? 'operator' : 'agent',
      atMs,
      template.id,
      clientId,
      token,
    );
  try {
    const results = await db.batch([pointer, snapshot]);
    if (results[0]!.meta.changes === 0) {
      const duplicate = await replay();
      if (duplicate) return duplicate;
      const owner = await db
        .prepare('SELECT client_id AS clientId FROM calendar_template WHERE id = ?')
        .bind(template.id)
        .first<{ clientId: string }>();
      if (owner && owner.clientId !== clientId) throw notFound();
      throw conflict('Template revision conflicts with the current offer.');
    }
  } catch (error) {
    if (error instanceof Error && /constraint|calendar template/i.test(error.message)) {
      const duplicate = await replay();
      if (duplicate) return duplicate;
      throw conflict('Template write conflicts with immutable history.');
    }
    throw error;
  }
  const committed = await replay();
  if (!committed) throw new Error('Committed template revision missing');
  return committed;
}

export async function createCalendarPackageFromTemplateForClient(
  deps: RequestDeps,
  principal: Principal,
  clientId: string,
  request: CalendarTemplatePackageRequest,
  key: string,
) {
  const client = await authorizeCalendar(deps, principal, clientId, 'create');
  const current = await deps.env.DB.prepare(
    'SELECT revision FROM calendar_template WHERE id = ? AND client_id = ?',
  )
    .bind(request.templateId, clientId)
    .first<{ revision: number }>();
  if (!current) throw notFound();
  // Historical revisions remain valid exact pins; never silently adopt the newest terms.
  const row = await deps.env.DB.prepare(
    `SELECT ${columns} FROM calendar_template_revision r
      WHERE r.template_id = ? AND r.client_id = ? AND r.revision = ?`,
  )
    .bind(request.templateId, clientId, request.templateRevision)
    .first<TemplateRow>();
  if (!row) throw conflict('The exact template version is unavailable.');
  if (
    request.input.clientId !== client.id ||
    request.input.studioClientId !== client.studioClientId
  )
    throw badRequest('Proposal ownership must match the authorized client.');
  const proposal = instantiateCalendarPackageProposal(record(row).template, request.input);
  return createCalendarPackageForClient(deps, principal, clientId, proposal, key);
}
