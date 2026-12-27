-- Internal watchlist: a listing category, delisting that SUSPENDS an entry instead of deleting it, and maker-checker requests to remove or amend an entry.
ALTER TABLE m04_watchlist ADD COLUMN category TEXT;
ALTER TABLE m04_watchlist ADD COLUMN suspended_at TEXT;
ALTER TABLE m04_watchlist ADD COLUMN suspended_by TEXT;
ALTER TABLE m04_watchlist ADD COLUMN suspension_reason TEXT;

CREATE TABLE m04_watchlist_requests (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  entry_id TEXT NOT NULL REFERENCES m04_watchlist(id),
  type TEXT NOT NULL CHECK (type IN ('REMOVAL','AMENDMENT')),
  payload TEXT NOT NULL DEFAULT '{}',          -- amendment: the new values of the entry
  reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','APPROVED','REJECTED')),
  requested_by TEXT NOT NULL,
  requested_at TEXT NOT NULL,
  decided_by TEXT,
  decided_at TEXT,
  decision_note TEXT
);
CREATE INDEX idx_m04_requests_org ON m04_watchlist_requests(org_id, status);
CREATE INDEX idx_m04_requests_entry ON m04_watchlist_requests(entry_id);

-- Supporting documents (optional) for an addition or a request.
CREATE TABLE m04_watchlist_files (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  entry_id TEXT NOT NULL REFERENCES m04_watchlist(id),
  request_id TEXT REFERENCES m04_watchlist_requests(id),
  file_name TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  storage_key TEXT NOT NULL,
  uploaded_by TEXT NOT NULL,
  uploaded_at TEXT NOT NULL
);
CREATE INDEX idx_m04_files_entry ON m04_watchlist_files(entry_id);
