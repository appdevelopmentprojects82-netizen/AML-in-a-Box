-- M03 Customer Risk Assessment. Every table is tenant-owned (org_id). Assessments are immutable history.

CREATE TABLE m03_rules_meta (
  org_id TEXT PRIMARY KEY REFERENCES organizations(id),
  version INTEGER NOT NULL,
  high_risk_source TEXT NOT NULL,
  sanctioned_source TEXT NOT NULL,
  updated_by TEXT,
  updated_at TEXT NOT NULL
);

CREATE TABLE m03_country_rules (
  org_id TEXT NOT NULL REFERENCES organizations(id),
  country_code TEXT NOT NULL,
  category TEXT NOT NULL CHECK (category IN ('SANCTIONED','HIGH_RISK')),
  PRIMARY KEY (org_id, country_code, category)
);

CREATE TABLE m03_assessments (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  customer_id TEXT NOT NULL,
  customer_number TEXT NOT NULL,
  version_no INTEGER NOT NULL,
  revision_id TEXT NOT NULL,
  revision_no INTEGER NOT NULL,
  trigger_type TEXT NOT NULL CHECK (trigger_type IN ('AUTO_ON_APPROVAL','AUTO_SCREENING_DECISION','MANUAL')),
  run_by TEXT,
  run_at TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('COMPLETE','INCOMPLETE')),
  overall TEXT CHECK (overall IN ('LOW','MEDIUM','HIGH','RESTRICTED','PROHIBITED')),
  section1 TEXT CHECK (section1 IN ('LOW','MEDIUM','HIGH','RESTRICTED','PROHIBITED')),
  section2 TEXT CHECK (section2 IN ('LOW','MEDIUM','HIGH','RESTRICTED','PROHIBITED')),
  provisional_floor TEXT,
  detail TEXT NOT NULL,        -- JSON: inputs, factors, overrides, missing, steps, rules in force, screening used
  signature TEXT NOT NULL,
  UNIQUE (org_id, customer_id, version_no)
);
CREATE INDEX idx_m03_assessments_customer ON m03_assessments(org_id, customer_id, version_no);
CREATE INDEX idx_m03_assessments_org ON m03_assessments(org_id, run_at);
CREATE TRIGGER m03_assessments_no_update BEFORE UPDATE ON m03_assessments BEGIN SELECT RAISE(ABORT, 'assessments are immutable'); END;
CREATE TRIGGER m03_assessments_no_delete BEFORE DELETE ON m03_assessments BEGIN SELECT RAISE(ABORT, 'assessments cannot be deleted'); END;
