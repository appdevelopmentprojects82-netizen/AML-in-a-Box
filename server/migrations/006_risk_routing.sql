-- Risk-based approval routing (M03 -> M01 approval route) and assessment of the SUBMITTED CDD.

-- Routes created for a risk rating are snapshots kept in the same table as the firm's standard route, marked by purpose,
-- so a revision always points at exactly the route it was submitted on. The standard route is the newest 'DEFAULT' one.
ALTER TABLE approval_routes ADD COLUMN purpose TEXT NOT NULL DEFAULT 'DEFAULT';
ALTER TABLE cdd_revisions ADD COLUMN route_reason TEXT;

-- Which approval levels each risk rating needs, per firm (editable by the Master Configurer).
CREATE TABLE m03_route_rules (
  org_id TEXT NOT NULL REFERENCES organizations(id),
  rating TEXT NOT NULL CHECK (rating IN ('LOW','MEDIUM','HIGH','RESTRICTED','PROHIBITED','INCOMPLETE')),
  steps TEXT NOT NULL,            -- JSON [{ roles: [...] }]
  updated_by TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (org_id, rating)
);

-- Assessments can now be made on the submitted (pending) revision, before approval: widen the trigger values and
-- record the state of the assessed revision. SQLite cannot alter a CHECK, so the (immutable) table is rebuilt.
CREATE TABLE m03_assessments_new (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  customer_id TEXT NOT NULL,
  customer_number TEXT NOT NULL,
  version_no INTEGER NOT NULL,
  revision_id TEXT NOT NULL,
  revision_no INTEGER NOT NULL,
  revision_state TEXT NOT NULL DEFAULT 'APPROVED',
  trigger_type TEXT NOT NULL CHECK (trigger_type IN ('AUTO_ON_SUBMISSION','AUTO_ON_APPROVAL','AUTO_SCREENING_DECISION','MANUAL')),
  run_by TEXT,
  run_at TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('COMPLETE','INCOMPLETE')),
  overall TEXT CHECK (overall IN ('LOW','MEDIUM','HIGH','RESTRICTED','PROHIBITED')),
  section1 TEXT CHECK (section1 IN ('LOW','MEDIUM','HIGH','RESTRICTED','PROHIBITED')),
  section2 TEXT CHECK (section2 IN ('LOW','MEDIUM','HIGH','RESTRICTED','PROHIBITED')),
  provisional_floor TEXT,
  detail TEXT NOT NULL,
  signature TEXT NOT NULL,
  UNIQUE (org_id, customer_id, version_no)
);
INSERT INTO m03_assessments_new (id, org_id, customer_id, customer_number, version_no, revision_id, revision_no, revision_state, trigger_type, run_by, run_at, status, overall, section1, section2, provisional_floor, detail, signature)
  SELECT id, org_id, customer_id, customer_number, version_no, revision_id, revision_no, 'APPROVED', trigger_type, run_by, run_at, status, overall, section1, section2, provisional_floor, detail, signature FROM m03_assessments;
DROP TABLE m03_assessments;
ALTER TABLE m03_assessments_new RENAME TO m03_assessments;
CREATE INDEX idx_m03_assessments_customer ON m03_assessments(org_id, customer_id, version_no);
CREATE INDEX idx_m03_assessments_org ON m03_assessments(org_id, run_at);
CREATE INDEX idx_m03_assessments_revision ON m03_assessments(org_id, revision_id, version_no);
CREATE TRIGGER m03_assessments_no_update BEFORE UPDATE ON m03_assessments BEGIN SELECT RAISE(ABORT, 'assessments are immutable'); END;
CREATE TRIGGER m03_assessments_no_delete BEFORE DELETE ON m03_assessments BEGIN SELECT RAISE(ABORT, 'assessments cannot be deleted'); END;
