-- Forward-only calendar persistence. Apply through the existing migration process only.
-- Serialized payloads are validated/sanitized by the authenticated domain service.
CREATE TABLE calendar_package (
  id TEXT PRIMARY KEY NOT NULL,
  client_id TEXT NOT NULL REFERENCES portal_client(id),
  workspace_id TEXT NOT NULL REFERENCES portal_workspace(id),
  revision INTEGER NOT NULL CHECK (revision >= 1),
  write_token TEXT NOT NULL,
  created_ms INTEGER NOT NULL,
  updated_ms INTEGER NOT NULL,
  UNIQUE (id, client_id)
);
CREATE INDEX calendar_package_client_idx ON calendar_package(client_id, created_ms, id);

CREATE TABLE calendar_package_revision (
  package_id TEXT NOT NULL,
  client_id TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK (revision >= 1),
  expected_revision INTEGER NOT NULL CHECK (expected_revision >= 0),
  idempotency_key TEXT NOT NULL,
  snapshot_json TEXT NOT NULL CHECK (json_valid(snapshot_json)),
  event_id TEXT NOT NULL,
  event_json TEXT NOT NULL CHECK (json_valid(event_json)),
  created_ms INTEGER NOT NULL,
  PRIMARY KEY (package_id, revision),
  UNIQUE (client_id, idempotency_key),
  UNIQUE (client_id, event_id),
  FOREIGN KEY (package_id, client_id) REFERENCES calendar_package(id, client_id)
);
CREATE TABLE calendar_package_event (
  package_id TEXT NOT NULL,
  client_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  event_id TEXT NOT NULL,
  event_json TEXT NOT NULL CHECK (json_valid(event_json)),
  created_ms INTEGER NOT NULL,
  PRIMARY KEY (package_id, revision),
  UNIQUE (client_id, event_id),
  FOREIGN KEY (package_id, revision) REFERENCES calendar_package_revision(package_id, revision),
  FOREIGN KEY (package_id, client_id) REFERENCES calendar_package(id, client_id)
);

CREATE TRIGGER calendar_package_scope_insert BEFORE INSERT ON calendar_package
WHEN NOT EXISTS (SELECT 1 FROM portal_client WHERE id = NEW.client_id AND workspace_id = NEW.workspace_id)
BEGIN SELECT RAISE(ABORT, 'calendar client workspace mismatch'); END;
CREATE TRIGGER calendar_package_scope_update BEFORE UPDATE ON calendar_package
WHEN NEW.id != OLD.id OR NEW.client_id != OLD.client_id OR NEW.workspace_id != OLD.workspace_id
  OR NEW.created_ms != OLD.created_ms OR NEW.revision != OLD.revision + 1
BEGIN SELECT RAISE(ABORT, 'calendar pointer must advance exactly one revision'); END;
CREATE TRIGGER calendar_package_no_delete BEFORE DELETE ON calendar_package
BEGIN SELECT RAISE(ABORT, 'calendar packages are retained'); END;
CREATE TRIGGER calendar_revision_no_update BEFORE UPDATE ON calendar_package_revision
BEGIN SELECT RAISE(ABORT, 'calendar revisions are immutable'); END;
CREATE TRIGGER calendar_revision_no_delete BEFORE DELETE ON calendar_package_revision
BEGIN SELECT RAISE(ABORT, 'calendar revisions are immutable'); END;
CREATE TRIGGER calendar_event_no_update BEFORE UPDATE ON calendar_package_event
BEGIN SELECT RAISE(ABORT, 'calendar events are immutable'); END;
CREATE TRIGGER calendar_event_no_delete BEFORE DELETE ON calendar_package_event
BEGIN SELECT RAISE(ABORT, 'calendar events are immutable'); END;
