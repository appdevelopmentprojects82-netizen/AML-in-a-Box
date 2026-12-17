-- migrate:no-fk
-- Version 0.9: internal watchlist, screening context note, Basel AML Index scores, per-organisation user allowance.

-- ---- organisations: how many users the firm's admin may create (NULL = no limit) ------------------------------------
ALTER TABLE organizations ADD COLUMN max_users INTEGER;

-- ---- screenings: free-text context the user gives about the name (helps the adverse-media search) ---------------------
ALTER TABLE m02_screenings ADD COLUMN context_note TEXT;

-- ---- internal watchlist (module M04) -------------------------------------------------------------------------------
-- A firm's own list of names it will not deal with (RESTRICTED) or must not deal with at all (PROHIBITED), with the reason.
-- Entries are removed softly (removed_at) so earlier screenings stay explainable. Dates are stored as yyyy-mm-dd.
CREATE TABLE m04_watchlist (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  name TEXT NOT NULL,
  passport_no TEXT,              -- also holds a company registration number
  national_id TEXT,
  date_of_birth TEXT,
  address TEXT,
  nationality TEXT,
  place_of_birth TEXT,
  restriction TEXT NOT NULL CHECK (restriction IN ('RESTRICTED','PROHIBITED')),
  reason TEXT NOT NULL,
  created_by TEXT,
  created_at TEXT NOT NULL,
  removed_by TEXT,
  removed_at TEXT,
  removal_reason TEXT
);
CREATE INDEX idx_m04_watchlist_org ON m04_watchlist(org_id, removed_at);

-- ---- hits can now come from the internal watchlist (no list entry) ---------------------------------------------------
CREATE TABLE m02_hits_new (
  id TEXT PRIMARY KEY,
  screening_id TEXT NOT NULL REFERENCES m02_screenings(id),
  org_id TEXT NOT NULL REFERENCES organizations(id),
  entry_id TEXT REFERENCES m02_list_entries(id),
  source TEXT NOT NULL,
  ref TEXT NOT NULL,
  matched_name TEXT NOT NULL,
  matched_kind TEXT NOT NULL,
  score INTEGER NOT NULL,
  band TEXT NOT NULL CHECK (band IN ('POTENTIAL','BELOW_THRESHOLD')),
  birth_year_match TEXT NOT NULL CHECK (birth_year_match IN ('MATCH','NO_MATCH','UNKNOWN')),
  watch_snapshot TEXT            -- JSON copy of the watchlist entry as it was when screened (INTERNAL hits only)
);
INSERT INTO m02_hits_new (id, screening_id, org_id, entry_id, source, ref, matched_name, matched_kind, score, band, birth_year_match)
  SELECT id, screening_id, org_id, entry_id, source, ref, matched_name, matched_kind, score, band, birth_year_match FROM m02_hits;
DROP TABLE m02_hits;
ALTER TABLE m02_hits_new RENAME TO m02_hits;
CREATE INDEX idx_m02_hits_screening ON m02_hits(screening_id);
CREATE TRIGGER m02_hits_no_update BEFORE UPDATE ON m02_hits BEGIN SELECT RAISE(ABORT, 'hits are immutable'); END;
CREATE TRIGGER m02_hits_no_delete BEFORE DELETE ON m02_hits BEGIN SELECT RAISE(ABORT, 'hits cannot be deleted'); END;

-- ---- country risk: keep the Basel AML Index score behind each rating ------------------------------------------------
ALTER TABLE m03_country_risk ADD COLUMN score REAL;
ALTER TABLE m03_country_risk ADD COLUMN rank INTEGER;
