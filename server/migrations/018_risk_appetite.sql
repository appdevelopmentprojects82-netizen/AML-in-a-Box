-- The firm's own risk appetite: nationalities it will only deal with under restriction, or not at all. Set by the firm's Admin.
CREATE TABLE firm_risk_appetite (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  country_code TEXT NOT NULL,
  level TEXT NOT NULL CHECK (level IN ('RESTRICTED','PROHIBITED')),
  comment TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (org_id, country_code)
);

-- Which of these a screened person's nationalities touched, kept with the screening.
ALTER TABLE m02_screenings ADD COLUMN appetite TEXT;
