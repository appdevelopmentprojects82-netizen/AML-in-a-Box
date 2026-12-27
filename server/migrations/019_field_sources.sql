-- Which uploaded document each form value was read from (Upload 1, Upload 2 ...), kept with the case so it survives a reload.
CREATE TABLE cdd_field_sources (
  customer_id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  data TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
