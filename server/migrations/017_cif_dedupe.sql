-- A case that belongs to a customer the firm already holds is merged under that customer's number (the CIF).
ALTER TABLE cdd_customers ADD COLUMN cif_number TEXT;

CREATE TABLE cdd_dedupe_runs (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  customer_id TEXT NOT NULL,
  run_by TEXT NOT NULL,
  run_at TEXT NOT NULL,
  result TEXT NOT NULL
);
CREATE INDEX idx_cdd_dedupe_customer ON cdd_dedupe_runs(customer_id, run_at);
