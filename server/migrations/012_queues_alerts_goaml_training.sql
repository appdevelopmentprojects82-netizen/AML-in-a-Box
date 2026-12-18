-- Platform 0.9: profile switching, watchlist approval, alerts and investigations, GoAML reporting forms, training records.

-- Firm name no longer carries a "(SYNTHETIC)" suffix.
UPDATE organizations SET name = TRIM(REPLACE(name, ' (SYNTHETIC)', '')) WHERE name LIKE '% (SYNTHETIC)%';

-- A person who holds both the maker and checker roles works in one profile at a time.
ALTER TABLE sessions ADD COLUMN active_role TEXT;

-- A draft that was never submitted can be deleted permanently by its maker. Anything that was ever submitted stays frozen.
DROP TRIGGER revision_no_delete;
CREATE TRIGGER revision_no_delete BEFORE DELETE ON cdd_revisions
WHEN OLD.state <> 'DRAFT' OR OLD.revision_no <> 1
BEGIN SELECT RAISE(ABORT, 'revisions cannot be deleted'); END;

-- Internal watchlist entries go to a checker before they take effect.
ALTER TABLE m04_watchlist ADD COLUMN status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('PENDING_APPROVAL','ACTIVE','REJECTED'));
ALTER TABLE m04_watchlist ADD COLUMN decided_by TEXT;
ALTER TABLE m04_watchlist ADD COLUMN decided_at TEXT;
ALTER TABLE m04_watchlist ADD COLUMN decision_note TEXT;
ALTER TABLE m04_watchlist ADD COLUMN source_alert_id TEXT;

-- ---- alerts and investigations (M06) ---------------------------------------------------------------------------------
-- The overnight re-screening raises an alert when a customer newly shows a potential match. A maker investigates and proposes
-- a closure; a checker approves it or returns it. `signature` identifies the set of undecided hits so the same match is not
-- raised again every night.
CREATE TABLE m06_alerts (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  number INTEGER NOT NULL,
  customer_id TEXT,
  customer_number TEXT,
  subject_name TEXT NOT NULL,
  screening_id TEXT NOT NULL,
  signature TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('OPEN','PENDING_APPROVAL','CLOSED')),
  assigned_to TEXT,
  created_at TEXT NOT NULL,
  disposition TEXT CHECK (disposition IN ('FALSE_MATCH','TRUE_MATCH','CLOSED_SATISFACTORY','CLOSED_UNSATISFACTORY')),
  actions TEXT NOT NULL DEFAULT '[]',        -- JSON: ADD_TO_WATCHLIST, SAR_FILING
  findings TEXT,
  proposed_by TEXT,
  submitted_at TEXT,
  decided_by TEXT,
  decided_at TEXT,
  decision_note TEXT,
  closed_at TEXT,
  UNIQUE (org_id, number)
);
CREATE INDEX idx_m06_alerts_org ON m06_alerts(org_id, status);
CREATE INDEX idx_m06_alerts_customer ON m06_alerts(org_id, customer_id);

CREATE TABLE m06_alert_events (
  id TEXT PRIMARY KEY,
  alert_id TEXT NOT NULL REFERENCES m06_alerts(id),
  org_id TEXT NOT NULL,
  at TEXT NOT NULL,
  actor_id TEXT,
  action TEXT NOT NULL,
  note TEXT
);
CREATE INDEX idx_m06_events_alert ON m06_alert_events(alert_id, at);
CREATE TRIGGER m06_events_no_update BEFORE UPDATE ON m06_alert_events BEGIN SELECT RAISE(ABORT, 'alert history is append-only'); END;
CREATE TRIGGER m06_events_no_delete BEFORE DELETE ON m06_alert_events BEGIN SELECT RAISE(ABORT, 'alert history is append-only'); END;

CREATE TABLE m06_alert_documents (
  id TEXT PRIMARY KEY,
  alert_id TEXT NOT NULL REFERENCES m06_alerts(id),
  org_id TEXT NOT NULL,
  original_name TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  storage_key TEXT NOT NULL,
  uploaded_by TEXT NOT NULL,
  uploaded_at TEXT NOT NULL
);
CREATE INDEX idx_m06_docs_alert ON m06_alert_documents(alert_id);

-- ---- GoAML reporting (M07): six form types, versioned drafts, maker-checker -----------------------------------------------
CREATE TABLE m07_reports (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  reference TEXT NOT NULL,
  report_code TEXT NOT NULL CHECK (report_code IN ('SAR','STR','CNMR','PNMR','DPMSR','REAR')),
  customer_id TEXT,
  customer_number TEXT,
  status TEXT NOT NULL CHECK (status IN ('DRAFT','PENDING_APPROVAL','RETURNED','APPROVED')),
  template_version TEXT NOT NULL DEFAULT '1.0',
  rule_version TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  submitted_at TEXT,
  decided_by TEXT,
  decided_at TEXT,
  decision_note TEXT,
  source_alert_id TEXT,
  UNIQUE (org_id, reference)
);
CREATE INDEX idx_m07_reports_org ON m07_reports(org_id, status);

CREATE TABLE m07_report_revisions (
  id TEXT PRIMARY KEY,
  report_id TEXT NOT NULL REFERENCES m07_reports(id),
  org_id TEXT NOT NULL,
  revision_no INTEGER NOT NULL,
  payload TEXT NOT NULL,
  saved_by TEXT NOT NULL,
  saved_at TEXT NOT NULL,
  UNIQUE (report_id, revision_no)
);
CREATE TRIGGER m07_revisions_no_update BEFORE UPDATE ON m07_report_revisions BEGIN SELECT RAISE(ABORT, 'saved report versions are immutable'); END;
CREATE TRIGGER m07_revisions_no_delete BEFORE DELETE ON m07_report_revisions BEGIN SELECT RAISE(ABORT, 'saved report versions are immutable'); END;

-- ---- training records (M11) -------------------------------------------------------------------------------------------
CREATE TABLE m11_training (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  staff_no TEXT NOT NULL,
  staff_name TEXT NOT NULL,
  line_manager TEXT NOT NULL,
  training_name TEXT NOT NULL,
  training_date TEXT NOT NULL,          -- yyyy-mm-dd
  source TEXT NOT NULL CHECK (source IN ('MANUAL','UPLOAD')),
  batch_id TEXT,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_m11_training_org ON m11_training(org_id, training_date);
CREATE TRIGGER m11_training_no_update BEFORE UPDATE ON m11_training BEGIN SELECT RAISE(ABORT, 'training records cannot be edited'); END;
CREATE TRIGGER m11_training_no_delete BEFORE DELETE ON m11_training BEGIN SELECT RAISE(ABORT, 'training records cannot be deleted'); END;
