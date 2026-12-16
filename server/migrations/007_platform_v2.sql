-- migrate:no-fk
-- Version 0.8: more sanctions lists, adverse media, country-risk ratings, sector, document types, policies, SAR/STR.
-- Run with foreign keys off (see db.ts) because two tables are rebuilt to widen a CHECK constraint.

-- ---- sanctions lists: OFAC, EU and UK join UN and UAE ----------------------------------------------------------
CREATE TABLE m02_list_versions_new (
  id TEXT PRIMARY KEY,
  source TEXT NOT NULL CHECK (source IN ('UN','UAE','OFAC','EU','UK')),
  fetched_at TEXT NOT NULL,
  source_generated_at TEXT,
  checksum TEXT NOT NULL,
  entry_count INTEGER NOT NULL,
  origin TEXT NOT NULL CHECK (origin IN ('AUTO_DOWNLOAD','MANUAL_UPLOAD')),
  source_url TEXT NOT NULL
);
INSERT INTO m02_list_versions_new SELECT * FROM m02_list_versions;
DROP TABLE m02_list_versions;
ALTER TABLE m02_list_versions_new RENAME TO m02_list_versions;
CREATE INDEX idx_m02_versions_source ON m02_list_versions(source, fetched_at);
CREATE TRIGGER m02_versions_no_update BEFORE UPDATE ON m02_list_versions BEGIN SELECT RAISE(ABORT, 'list versions are immutable'); END;

-- ---- archive runs can also be triggered by a rejection ----------------------------------------------------------
CREATE TABLE m10_archive_runs_new (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  trigger_type TEXT NOT NULL CHECK (trigger_type IN ('AUTO_ON_APPROVAL','AUTO_ON_REJECTION','MANUAL_MIGRATION')),
  started_by TEXT,
  started_at TEXT NOT NULL,
  finished_at TEXT NOT NULL,
  eligible INTEGER NOT NULL,
  archived INTEGER NOT NULL,
  already_archived INTEGER NOT NULL,
  failed INTEGER NOT NULL,
  failures TEXT NOT NULL DEFAULT '[]'
);
INSERT INTO m10_archive_runs_new SELECT * FROM m10_archive_runs;
DROP TABLE m10_archive_runs;
ALTER TABLE m10_archive_runs_new RENAME TO m10_archive_runs;
CREATE INDEX idx_m10_runs_org ON m10_archive_runs(org_id, started_at);
-- Approved and rejected onboarding records are kept indefinitely: 100 years is the longest retention the archive supports.
UPDATE m10_retention_policies SET retention_years = 100;

-- ---- adverse media (public-domain search for financial crime and sanctions) -------------------------------------
CREATE TABLE m02_adverse_media (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  screening_id TEXT NOT NULL UNIQUE,
  subject_name TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('NOT_CONFIGURED','CLEAR','POTENTIAL_ADVERSE','FAILED')),
  summary TEXT NOT NULL DEFAULT '',
  findings TEXT NOT NULL DEFAULT '[]',   -- JSON [{ headline, source, url, date, topic, excerpt }]
  provider TEXT NOT NULL,
  model TEXT,
  run_by TEXT,
  run_at TEXT NOT NULL
);
CREATE TRIGGER m02_adverse_no_update BEFORE UPDATE ON m02_adverse_media BEGIN SELECT RAISE(ABORT, 'adverse media results are immutable'); END;
CREATE TRIGGER m02_adverse_no_delete BEFORE DELETE ON m02_adverse_media BEGIN SELECT RAISE(ABORT, 'adverse media results cannot be deleted'); END;
CREATE TABLE m02_adverse_decisions (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  media_id TEXT NOT NULL UNIQUE REFERENCES m02_adverse_media(id),
  decision TEXT NOT NULL CHECK (decision IN ('TRUE_MATCH','FALSE_MATCH')),
  reason TEXT NOT NULL,
  actor_id TEXT,
  decided_at TEXT NOT NULL
);
CREATE TRIGGER m02_adverse_dec_no_update BEFORE UPDATE ON m02_adverse_decisions BEGIN SELECT RAISE(ABORT, 'decisions are immutable'); END;
CREATE TRIGGER m02_adverse_dec_no_delete BEFORE DELETE ON m02_adverse_decisions BEGIN SELECT RAISE(ABORT, 'decisions cannot be deleted'); END;

-- ---- CDD: business sector and document type ------------------------------------------------------------------------
ALTER TABLE cdd_documents ADD COLUMN doc_type TEXT;

-- ---- M03: country risk ratings, currency rules, sanctioned banks --------------------------------------------------
-- Global reference data (like the sanctions lists): one rating per country, from the newest import or feed.
CREATE TABLE m03_country_risk (
  country_code TEXT PRIMARY KEY,
  rating TEXT NOT NULL CHECK (rating IN ('LOW','MEDIUM','HIGH')),
  source TEXT NOT NULL,
  as_of TEXT,
  updated_at TEXT NOT NULL
);
CREATE TABLE m03_country_risk_log (
  id TEXT PRIMARY KEY,
  at TEXT NOT NULL,
  source TEXT NOT NULL,
  origin TEXT NOT NULL,           -- FEED | UPLOAD | BUILT_IN
  outcome TEXT NOT NULL,          -- CHANGED | UNCHANGED | FAILED
  entries INTEGER NOT NULL DEFAULT 0,
  message TEXT NOT NULL DEFAULT '',
  actor_id TEXT
);
-- (country, currency) pairs that raise the rating. Owner policy of 16 Dec 2026; not a verified legal rule.
CREATE TABLE m03_currency_rules (
  country_code TEXT NOT NULL,
  currency TEXT NOT NULL,
  rating TEXT NOT NULL CHECK (rating IN ('HIGH','RESTRICTED')),
  note TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (country_code, currency)
);
INSERT INTO m03_currency_rules (country_code, currency, rating, note) VALUES
  ('SD', 'USD', 'RESTRICTED', 'Owner policy: US dollar dealings linked to Sudan are not accepted'),
  ('CU', 'USD', 'RESTRICTED', 'Owner policy: US dollar dealings linked to Cuba are not accepted');
-- Banks whose money is not accepted (Russia and Belarus). Starter list for the owner to review against the official lists.
CREATE TABLE m03_sanctioned_banks (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  country_code TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  active INTEGER NOT NULL DEFAULT 1
);
INSERT INTO m03_sanctioned_banks (id, name, country_code, note) VALUES
  ('bank-sberbank', 'Sberbank', 'RU', 'Starter entry: verify against the OFAC / EU / UK lists'),
  ('bank-vtb', 'VTB Bank', 'RU', 'Starter entry: verify against the OFAC / EU / UK lists'),
  ('bank-alfa', 'Alfa-Bank', 'RU', 'Starter entry: verify against the OFAC / EU / UK lists'),
  ('bank-gazprombank', 'Gazprombank', 'RU', 'Starter entry: verify against the OFAC / EU / UK lists'),
  ('bank-rossiya', 'Bank Rossiya', 'RU', 'Starter entry: verify against the OFAC / EU / UK lists'),
  ('bank-psb', 'Promsvyazbank', 'RU', 'Starter entry: verify against the OFAC / EU / UK lists'),
  ('bank-otkritie', 'Otkritie', 'RU', 'Starter entry: verify against the OFAC / EU / UK lists'),
  ('bank-sovcom', 'Sovcombank', 'RU', 'Starter entry: verify against the OFAC / EU / UK lists'),
  ('bank-belarusbank', 'Belarusbank', 'BY', 'Starter entry: verify against the OFAC / EU / UK lists'),
  ('bank-belagroprom', 'Belagroprombank', 'BY', 'Starter entry: verify against the OFAC / EU / UK lists'),
  ('bank-belinvest', 'Belinvestbank', 'BY', 'Starter entry: verify against the OFAC / EU / UK lists');

-- Sanctioned countries per the owner instruction of 16 Dec 2026: Iran, Syria, North Korea, Cuba, Sudan, Russia, Belarus.
DELETE FROM m03_country_rules WHERE category = 'SANCTIONED';
INSERT INTO m03_country_rules (org_id, country_code, category)
  SELECT m.org_id, c.code, 'SANCTIONED' FROM m03_rules_meta m
  CROSS JOIN (SELECT 'IR' AS code UNION SELECT 'SY' UNION SELECT 'KP' UNION SELECT 'CU' UNION SELECT 'SD' UNION SELECT 'RU' UNION SELECT 'BY') c;
UPDATE m03_rules_meta SET version = version + 1, sanctioned_source = 'Owner instruction of 16 December 2026 (Iran, Syria, North Korea, Cuba, Sudan, Russia, Belarus)', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now');

-- ---- Policies and procedures ----------------------------------------------------------------------------------------
CREATE TABLE policy_categories (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  name TEXT NOT NULL,
  created_by TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (org_id, name)
);
CREATE TABLE policy_documents (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  category_id TEXT NOT NULL REFERENCES policy_categories(id),
  title TEXT NOT NULL,
  file_name TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  storage_key TEXT NOT NULL,
  uploaded_by TEXT NOT NULL,
  uploaded_at TEXT NOT NULL,
  deleted_at TEXT,
  deleted_by TEXT
);
CREATE INDEX idx_policy_docs ON policy_documents(org_id, category_id, uploaded_at);

-- ---- SAR / STR drafts (goAML-style) ---------------------------------------------------------------------------------
CREATE TABLE sar_reports (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  reference TEXT NOT NULL,
  report_type TEXT NOT NULL CHECK (report_type IN ('STR','SAR')),
  customer_id TEXT,
  customer_number TEXT,
  status TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','EXPORTED')),
  data TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  exported_at TEXT,
  UNIQUE (org_id, reference)
);
CREATE INDEX idx_sar_org ON sar_reports(org_id, updated_at);
