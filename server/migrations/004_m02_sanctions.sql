-- M02 Sanctions Screening. Official lists are public reference data shared by all firms (no org_id);
-- everything a firm does with them (screenings, decisions, settings) carries org_id.

CREATE TABLE m02_list_versions (
  id TEXT PRIMARY KEY,
  source TEXT NOT NULL CHECK (source IN ('UN','UAE')),
  fetched_at TEXT NOT NULL,
  source_generated_at TEXT,
  checksum TEXT NOT NULL,
  entry_count INTEGER NOT NULL,
  origin TEXT NOT NULL CHECK (origin IN ('AUTO_DOWNLOAD','MANUAL_UPLOAD')),
  source_url TEXT NOT NULL
);
CREATE INDEX idx_m02_versions_source ON m02_list_versions(source, fetched_at);
CREATE TRIGGER m02_versions_no_update BEFORE UPDATE ON m02_list_versions BEGIN SELECT RAISE(ABORT, 'list versions are immutable'); END;

CREATE TABLE m02_list_entries (
  id TEXT PRIMARY KEY,
  version_id TEXT NOT NULL REFERENCES m02_list_versions(id),
  source TEXT NOT NULL,
  ref TEXT NOT NULL,
  entry_type TEXT NOT NULL CHECK (entry_type IN ('INDIVIDUAL','ENTITY')),
  primary_name TEXT NOT NULL,
  names TEXT NOT NULL,            -- JSON [{ name, kind }]
  birth_years TEXT NOT NULL,      -- JSON [number]
  birth_text TEXT NOT NULL,       -- JSON [string], as published
  nationalities TEXT NOT NULL,    -- JSON [string]
  committee TEXT,
  listed_on TEXT,
  comments TEXT,
  content_hash TEXT NOT NULL,
  UNIQUE (version_id, ref)
);
CREATE INDEX idx_m02_entries_version ON m02_list_entries(version_id);
CREATE TRIGGER m02_entries_no_update BEFORE UPDATE ON m02_list_entries BEGIN SELECT RAISE(ABORT, 'list entries are immutable'); END;

CREATE TABLE m02_refresh_log (
  id TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  started_at TEXT NOT NULL,
  finished_at TEXT NOT NULL,
  outcome TEXT NOT NULL CHECK (outcome IN ('CHANGED','UNCHANGED','FAILED')),
  version_id TEXT,
  message TEXT NOT NULL DEFAULT ''
);
CREATE INDEX idx_m02_refresh_log ON m02_refresh_log(source, started_at);

CREATE TABLE m02_job_state (
  job TEXT PRIMARY KEY,
  last_started_at TEXT,
  last_finished_at TEXT,
  last_outcome TEXT,
  message TEXT NOT NULL DEFAULT ''
);

CREATE TABLE m02_settings (
  org_id TEXT PRIMARY KEY REFERENCES organizations(id),
  threshold_pct INTEGER NOT NULL DEFAULT 85,
  floor_pct INTEGER NOT NULL DEFAULT 60,
  updated_by TEXT,
  updated_at TEXT NOT NULL
);

CREATE TABLE m02_screenings (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  subject_name TEXT NOT NULL,
  subject_type TEXT NOT NULL CHECK (subject_type IN ('INDIVIDUAL','ENTITY')),
  birth_year INTEGER,
  customer_id TEXT,
  customer_number TEXT,
  trigger_type TEXT NOT NULL CHECK (trigger_type IN ('MANUAL','CDD_CASE','DAILY_RESCREEN')),
  run_by TEXT,
  run_at TEXT NOT NULL,
  threshold_pct INTEGER NOT NULL,
  floor_pct INTEGER NOT NULL,
  lists_used TEXT NOT NULL,       -- JSON [{ source, versionId, fetchedAt, generatedAt }]
  lists_missing TEXT NOT NULL     -- JSON [source] of official lists that were NOT available for this screening
);
CREATE INDEX idx_m02_screenings_org ON m02_screenings(org_id, run_at);
CREATE INDEX idx_m02_screenings_customer ON m02_screenings(org_id, customer_id, run_at);
CREATE TRIGGER m02_screenings_no_update BEFORE UPDATE ON m02_screenings BEGIN SELECT RAISE(ABORT, 'screenings are immutable'); END;
CREATE TRIGGER m02_screenings_no_delete BEFORE DELETE ON m02_screenings BEGIN SELECT RAISE(ABORT, 'screenings cannot be deleted'); END;

CREATE TABLE m02_hits (
  id TEXT PRIMARY KEY,
  screening_id TEXT NOT NULL REFERENCES m02_screenings(id),
  org_id TEXT NOT NULL REFERENCES organizations(id),
  entry_id TEXT NOT NULL REFERENCES m02_list_entries(id),
  source TEXT NOT NULL,
  ref TEXT NOT NULL,
  matched_name TEXT NOT NULL,
  matched_kind TEXT NOT NULL,
  score INTEGER NOT NULL,
  band TEXT NOT NULL CHECK (band IN ('POTENTIAL','BELOW_THRESHOLD')),
  birth_year_match TEXT NOT NULL CHECK (birth_year_match IN ('MATCH','NO_MATCH','UNKNOWN'))
);
CREATE INDEX idx_m02_hits_screening ON m02_hits(screening_id);
CREATE TRIGGER m02_hits_no_update BEFORE UPDATE ON m02_hits BEGIN SELECT RAISE(ABORT, 'hits are immutable'); END;
CREATE TRIGGER m02_hits_no_delete BEFORE DELETE ON m02_hits BEGIN SELECT RAISE(ABORT, 'hits cannot be deleted'); END;

-- One reviewer decision per hit; never changed or removed. A decision may be carried forward from an earlier
-- screening of the same customer against an unchanged list entry (carried_from), and is then labelled as such.
CREATE TABLE m02_decisions (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  hit_id TEXT NOT NULL UNIQUE REFERENCES m02_hits(id),
  decision TEXT NOT NULL CHECK (decision IN ('TRUE_MATCH','FALSE_MATCH')),
  reason TEXT NOT NULL,
  actor_id TEXT,
  decided_at TEXT NOT NULL,
  carried_from TEXT
);
CREATE TRIGGER m02_decisions_no_update BEFORE UPDATE ON m02_decisions BEGIN SELECT RAISE(ABORT, 'decisions are immutable'); END;
CREATE TRIGGER m02_decisions_no_delete BEFORE DELETE ON m02_decisions BEGIN SELECT RAISE(ABORT, 'decisions cannot be deleted'); END;
