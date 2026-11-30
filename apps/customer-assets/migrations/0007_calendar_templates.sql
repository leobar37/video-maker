-- Client-scoped reusable offers; migration file only, applied by the normal release process.
CREATE TABLE calendar_template (
  id TEXT PRIMARY KEY NOT NULL,
  client_id TEXT NOT NULL REFERENCES portal_client(id),
  workspace_id TEXT NOT NULL REFERENCES portal_workspace(id),
  revision INTEGER NOT NULL CHECK (revision >= 1),
  write_token TEXT NOT NULL,
  created_ms INTEGER NOT NULL,
  updated_ms INTEGER NOT NULL,
  UNIQUE (id, client_id)
);
CREATE INDEX calendar_template_client_idx ON calendar_template(client_id, created_ms, id);
CREATE TABLE calendar_template_revision (
  template_id TEXT NOT NULL,
  client_id TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK (revision >= 1),
  expected_revision INTEGER NOT NULL CHECK (expected_revision >= 0),
  digest TEXT NOT NULL CHECK (length(digest) = 64),
  template_json TEXT NOT NULL CHECK (json_valid(template_json)),
  idempotency_key TEXT NOT NULL,
  payload_fingerprint TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  actor_role TEXT NOT NULL CHECK (actor_role IN ('operator', 'agent')),
  created_ms INTEGER NOT NULL,
  PRIMARY KEY (template_id, revision),
  UNIQUE (client_id, idempotency_key),
  FOREIGN KEY (template_id, client_id) REFERENCES calendar_template(id, client_id)
);
CREATE TRIGGER calendar_template_scope_insert BEFORE INSERT ON calendar_template
WHEN NOT EXISTS (SELECT 1 FROM portal_client WHERE id = NEW.client_id AND workspace_id = NEW.workspace_id)
BEGIN SELECT RAISE(ABORT, 'calendar template client workspace mismatch'); END;
CREATE TRIGGER calendar_template_scope_update BEFORE UPDATE ON calendar_template
WHEN NEW.id != OLD.id OR NEW.client_id != OLD.client_id OR NEW.workspace_id != OLD.workspace_id
  OR NEW.created_ms != OLD.created_ms OR NEW.revision != OLD.revision + 1
BEGIN SELECT RAISE(ABORT, 'calendar template pointer must advance exactly one revision'); END;
CREATE TRIGGER calendar_template_no_delete BEFORE DELETE ON calendar_template
BEGIN SELECT RAISE(ABORT, 'calendar templates are retained'); END;
CREATE TRIGGER calendar_template_revision_no_update BEFORE UPDATE ON calendar_template_revision
BEGIN SELECT RAISE(ABORT, 'calendar template revisions are immutable'); END;
CREATE TRIGGER calendar_template_revision_no_delete BEFORE DELETE ON calendar_template_revision
BEGIN SELECT RAISE(ABORT, 'calendar template revisions are immutable'); END;
