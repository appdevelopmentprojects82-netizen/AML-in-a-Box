-- M10 Document Retention / Archive. Owns only m10_* tables; reads M01 data through M01's contracts.

CREATE TABLE m10_retention_policies (
  org_id TEXT NOT NULL REFERENCES organizations(id),
  class_id TEXT NOT NULL,
  retention_years INTEGER NOT NULL CHECK (retention_years BETWEEN 1 AND 100),
  start_event TEXT NOT NULL CHECK (start_event IN ('CDD_APPROVAL','DOCUMENT_UPLOAD')),
  legally_reviewed INTEGER NOT NULL DEFAULT 0,
  updated_by TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (org_id, class_id)
);

-- Which retention class a CDD document category belongs to. Unmapped categories fall into OTHER.
CREATE TABLE m10_category_map (
  org_id TEXT NOT NULL REFERENCES organizations(id),
  category_id TEXT NOT NULL,
  class_id TEXT NOT NULL,
  PRIMARY KEY (org_id, category_id)
);

CREATE TABLE m10_archive_runs (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  trigger_type TEXT NOT NULL CHECK (trigger_type IN ('AUTO_ON_APPROVAL','MANUAL_MIGRATION')),
  started_by TEXT,
  started_at TEXT NOT NULL,
  finished_at TEXT NOT NULL,
  eligible INTEGER NOT NULL,
  archived INTEGER NOT NULL,
  already_archived INTEGER NOT NULL,
  failed INTEGER NOT NULL,
  failures TEXT NOT NULL DEFAULT '[]'   -- [{ documentId, reason }] : ids and reason codes only
);
CREATE INDEX idx_m10_runs_org ON m10_archive_runs(org_id, started_at);

CREATE TABLE m10_archive_items (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  source_module TEXT NOT NULL,
  source_document_id TEXT NOT NULL,
  customer_id TEXT NOT NULL,
  customer_number TEXT NOT NULL,
  revision_id TEXT NOT NULL,
  category_id TEXT NOT NULL,
  class_id TEXT NOT NULL,
  file_name TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  storage_mode TEXT NOT NULL,
  storage_key TEXT NOT NULL,
  enc_iv TEXT NOT NULL,
  enc_tag TEXT NOT NULL,
  run_id TEXT NOT NULL REFERENCES m10_archive_runs(id),
  archived_at TEXT NOT NULL,
  retention_start_event TEXT NOT NULL,
  retention_start_at TEXT NOT NULL,
  retention_years INTEGER NOT NULL,
  retain_until TEXT NOT NULL,
  UNIQUE (org_id, source_module, source_document_id)
);
CREATE INDEX idx_m10_items_org ON m10_archive_items(org_id, archived_at);
CREATE INDEX idx_m10_items_customer ON m10_archive_items(org_id, customer_id);

-- Archived items are never changed or deleted in this version (owner decision: no deletion).
CREATE TRIGGER m10_items_no_update BEFORE UPDATE ON m10_archive_items
BEGIN SELECT RAISE(ABORT, 'archive items are immutable'); END;
CREATE TRIGGER m10_items_no_delete BEFORE DELETE ON m10_archive_items
BEGIN SELECT RAISE(ABORT, 'archive items cannot be deleted'); END;

CREATE TABLE m10_legal_holds (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  customer_id TEXT NOT NULL,
  customer_number TEXT NOT NULL,
  reason TEXT NOT NULL,
  placed_by TEXT NOT NULL,
  placed_at TEXT NOT NULL,
  released_by TEXT,
  released_at TEXT,
  release_reason TEXT
);
CREATE INDEX idx_m10_holds_org ON m10_legal_holds(org_id, customer_id);
CREATE TRIGGER m10_holds_no_delete BEFORE DELETE ON m10_legal_holds
BEGIN SELECT RAISE(ABORT, 'legal holds cannot be deleted'); END;

CREATE TABLE m10_integrity_checks (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  run_by TEXT NOT NULL,
  run_at TEXT NOT NULL,
  checked INTEGER NOT NULL,
  ok INTEGER NOT NULL,
  failed INTEGER NOT NULL,
  failed_item_ids TEXT NOT NULL DEFAULT '[]'
);
