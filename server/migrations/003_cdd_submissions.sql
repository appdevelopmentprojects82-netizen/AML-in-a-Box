-- The maker's comment at each submission. Kept in a business table (like reviewer comments in cdd_decisions),
-- not in the hash-chained system audit log, which stays free of free text.
CREATE TABLE cdd_submissions (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  customer_id TEXT NOT NULL REFERENCES cdd_customers(id),
  revision_id TEXT NOT NULL UNIQUE REFERENCES cdd_revisions(id),
  comment TEXT NOT NULL DEFAULT '',
  actor_id TEXT NOT NULL REFERENCES users(id),
  submitted_at TEXT NOT NULL
);
CREATE INDEX idx_cdd_submissions_customer ON cdd_submissions(customer_id);
CREATE TRIGGER submission_no_update BEFORE UPDATE ON cdd_submissions
BEGIN SELECT RAISE(ABORT, 'submissions are immutable'); END;
CREATE TRIGGER submission_no_delete BEFORE DELETE ON cdd_submissions
BEGIN SELECT RAISE(ABORT, 'submissions are immutable'); END;
