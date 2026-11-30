import {
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
  foreignKey,
} from 'drizzle-orm/sqlite-core';
import { portalClient, portalWorkspace } from './schema';

/** Migration 0006 owns SQL checks and immutable-history triggers. */
export const calendarPackage = sqliteTable(
  'calendar_package',
  {
    id: text('id').primaryKey(),
    clientId: text('client_id')
      .notNull()
      .references(() => portalClient.id),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => portalWorkspace.id),
    revision: integer('revision').notNull(),
    writeToken: text('write_token').notNull(),
    createdMs: integer('created_ms').notNull(),
    updatedMs: integer('updated_ms').notNull(),
  },
  (t) => [
    uniqueIndex('calendar_package_scope_unique').on(t.id, t.clientId),
    index('calendar_package_client_idx').on(t.clientId, t.createdMs, t.id),
  ],
);

export const calendarPackageRevision = sqliteTable(
  'calendar_package_revision',
  {
    packageId: text('package_id').notNull(),
    clientId: text('client_id').notNull(),
    revision: integer('revision').notNull(),
    expectedRevision: integer('expected_revision').notNull(),
    idempotencyKey: text('idempotency_key').notNull(),
    snapshotJson: text('snapshot_json').notNull(),
    eventId: text('event_id').notNull(),
    eventJson: text('event_json').notNull(),
    createdMs: integer('created_ms').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.packageId, t.revision] }),
    uniqueIndex('calendar_revision_key_unique').on(t.clientId, t.idempotencyKey),
    uniqueIndex('calendar_revision_event_unique').on(t.clientId, t.eventId),
    foreignKey({
      columns: [t.packageId, t.clientId],
      foreignColumns: [calendarPackage.id, calendarPackage.clientId],
    }),
  ],
);

export const calendarPackageEvent = sqliteTable(
  'calendar_package_event',
  {
    packageId: text('package_id').notNull(),
    clientId: text('client_id').notNull(),
    revision: integer('revision').notNull(),
    eventId: text('event_id').notNull(),
    eventJson: text('event_json').notNull(),
    createdMs: integer('created_ms').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.packageId, t.revision] }),
    uniqueIndex('calendar_event_id_unique').on(t.clientId, t.eventId),
    foreignKey({
      columns: [t.packageId, t.revision],
      foreignColumns: [calendarPackageRevision.packageId, calendarPackageRevision.revision],
    }),
    foreignKey({
      columns: [t.packageId, t.clientId],
      foreignColumns: [calendarPackage.id, calendarPackage.clientId],
    }),
  ],
);
