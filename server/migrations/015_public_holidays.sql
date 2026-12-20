-- Public holidays of the country of the firm's head office, kept by the firm administrator. They are left out of the
-- turnaround-time (TAT) clock in My Queue, together with Saturdays and Sundays.
CREATE TABLE firm_holidays (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  holiday_date TEXT NOT NULL,
  name TEXT NOT NULL,
  created_by TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (org_id, holiday_date)
);
