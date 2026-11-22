-- AML-in-a-Box prototype schema. All tenant-owned tables carry org_id.

CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);

CREATE TABLE organizations (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  sector TEXT NOT NULL,
  jurisdiction TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','DISABLED')),
  is_synthetic INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE users (
  id TEXT PRIMARY KEY,
  org_id TEXT REFERENCES organizations(id),          -- NULL = vendor user
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  display_name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','DISABLED')),
  must_change_password INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE user_roles (
  user_id TEXT NOT NULL REFERENCES users(id),
  role TEXT NOT NULL,
  PRIMARY KEY (user_id, role)
);

CREATE TABLE sessions (
  id TEXT PRIMARY KEY,                               -- sha256 of the cookie token
  user_id TEXT NOT NULL REFERENCES users(id),
  csrf_token TEXT NOT NULL,
  created_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

CREATE TABLE modules (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('IMPLEMENTED','NOT_IMPLEMENTED')),
  version TEXT
);

CREATE TABLE entitlements (
  org_id TEXT NOT NULL REFERENCES organizations(id),
  module_id TEXT NOT NULL REFERENCES modules(id),
  enabled INTEGER NOT NULL,
  effective_from TEXT NOT NULL,
  expires_at TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (org_id, module_id)
);

CREATE TABLE approval_routes (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  version INTEGER NOT NULL,
  steps TEXT NOT NULL,                               -- JSON [{roles:[...]}]
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL,
  UNIQUE (org_id, version)
);

CREATE TABLE cdd_templates (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  customer_type TEXT NOT NULL CHECK (customer_type IN ('INDIVIDUAL','COMPANY')),
  name TEXT NOT NULL,
  draft_definition TEXT NOT NULL,
  draft_rev INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (org_id, customer_type)
);

CREATE TABLE cdd_template_versions (
  id TEXT PRIMARY KEY,
  template_id TEXT NOT NULL REFERENCES cdd_templates(id),
  org_id TEXT NOT NULL REFERENCES organizations(id),
  version INTEGER NOT NULL,
  definition TEXT NOT NULL,
  published_by TEXT NOT NULL REFERENCES users(id),
  published_at TEXT NOT NULL,
  UNIQUE (template_id, version)
);

CREATE TABLE org_counters (
  org_id TEXT NOT NULL REFERENCES organizations(id),
  year INTEGER NOT NULL,
  next_value INTEGER NOT NULL,
  PRIMARY KEY (org_id, year)
);

CREATE TABLE cdd_customers (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  customer_number TEXT NOT NULL,
  customer_type TEXT NOT NULL CHECK (customer_type IN ('INDIVIDUAL','COMPANY')),
  display_label TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK (status IN ('DRAFT','PENDING_APPROVAL','RETURNED_FOR_AMENDMENT','REJECTED','APPROVED','AMENDMENT_DRAFT')),
  current_revision_id TEXT,
  approved_revision_id TEXT,
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  row_version INTEGER NOT NULL DEFAULT 1,
  UNIQUE (org_id, customer_number)
);
CREATE INDEX idx_cdd_customers_org_status ON cdd_customers(org_id, status);

CREATE TABLE cdd_revisions (
  id TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL REFERENCES cdd_customers(id),
  org_id TEXT NOT NULL REFERENCES organizations(id),
  revision_no INTEGER NOT NULL,
  template_version_id TEXT NOT NULL REFERENCES cdd_template_versions(id),
  route_id TEXT REFERENCES approval_routes(id),
  answers TEXT NOT NULL,                             -- JSON keyed by stable section/field ids
  state TEXT NOT NULL CHECK (state IN ('DRAFT','PENDING','RETURNED','REJECTED','APPROVED')),
  maker_id TEXT NOT NULL REFERENCES users(id),
  current_level INTEGER,
  created_at TEXT NOT NULL,
  submitted_at TEXT,
  closed_at TEXT,
  UNIQUE (customer_id, revision_no)
);

CREATE TABLE cdd_documents (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  customer_id TEXT NOT NULL REFERENCES cdd_customers(id),
  category_id TEXT NOT NULL,
  party_ref TEXT,
  document_date TEXT,
  original_name TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  storage_mode TEXT NOT NULL,
  storage_key TEXT NOT NULL,
  uploaded_by TEXT NOT NULL REFERENCES users(id),
  uploaded_at TEXT NOT NULL
);

CREATE TABLE cdd_revision_documents (
  revision_id TEXT NOT NULL REFERENCES cdd_revisions(id),
  document_id TEXT NOT NULL REFERENCES cdd_documents(id),
  PRIMARY KEY (revision_id, document_id)
);

CREATE TABLE cdd_decisions (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  customer_id TEXT NOT NULL REFERENCES cdd_customers(id),
  revision_id TEXT NOT NULL REFERENCES cdd_revisions(id),
  level INTEGER NOT NULL,
  decision TEXT NOT NULL CHECK (decision IN ('APPROVE','RETURN','REJECT')),
  comment TEXT NOT NULL DEFAULT '',
  documents_total INTEGER NOT NULL,
  documents_opened INTEGER NOT NULL,
  actor_id TEXT NOT NULL REFERENCES users(id),
  decided_at TEXT NOT NULL
);

CREATE TABLE cdd_notes (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  customer_id TEXT NOT NULL REFERENCES cdd_customers(id),
  revision_id TEXT NOT NULL REFERENCES cdd_revisions(id),
  actor_id TEXT NOT NULL REFERENCES users(id),
  text TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE notifications (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  message TEXT NOT NULL,
  link TEXT,
  created_at TEXT NOT NULL,
  read_at TEXT
);
CREATE INDEX idx_notifications_user ON notifications(user_id, read_at);

CREATE TABLE audit_events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  at TEXT NOT NULL,
  org_id TEXT,
  actor_id TEXT,
  actor_label TEXT NOT NULL,
  category TEXT NOT NULL CHECK (category IN ('CONFIG','CDD','AUTH')),
  action TEXT NOT NULL,
  object_type TEXT NOT NULL,
  object_id TEXT,
  details TEXT NOT NULL,
  prev_hash TEXT NOT NULL,
  hash TEXT NOT NULL
);
CREATE INDEX idx_audit_org ON audit_events(org_id, category);
CREATE INDEX idx_audit_object ON audit_events(object_type, object_id);

-- Database-level invariants (defence in depth behind the application checks) --------------

CREATE TRIGGER audit_no_update BEFORE UPDATE ON audit_events
BEGIN SELECT RAISE(ABORT, 'audit_events is append-only'); END;
CREATE TRIGGER audit_no_delete BEFORE DELETE ON audit_events
BEGIN SELECT RAISE(ABORT, 'audit_events is append-only'); END;

CREATE TRIGGER template_version_no_update BEFORE UPDATE ON cdd_template_versions
BEGIN SELECT RAISE(ABORT, 'published template versions are immutable'); END;
CREATE TRIGGER template_version_no_delete BEFORE DELETE ON cdd_template_versions
BEGIN SELECT RAISE(ABORT, 'published template versions are immutable'); END;

CREATE TRIGGER decision_no_update BEFORE UPDATE ON cdd_decisions
BEGIN SELECT RAISE(ABORT, 'decisions are immutable'); END;
CREATE TRIGGER decision_no_delete BEFORE DELETE ON cdd_decisions
BEGIN SELECT RAISE(ABORT, 'decisions are immutable'); END;

CREATE TRIGGER revision_frozen BEFORE UPDATE OF answers, template_version_id, maker_id, revision_no ON cdd_revisions
WHEN OLD.state <> 'DRAFT'
BEGIN SELECT RAISE(ABORT, 'submitted revisions are frozen'); END;
CREATE TRIGGER revision_no_delete BEFORE DELETE ON cdd_revisions
BEGIN SELECT RAISE(ABORT, 'revisions cannot be deleted'); END;

CREATE TRIGGER revdoc_frozen_insert BEFORE INSERT ON cdd_revision_documents
WHEN (SELECT state FROM cdd_revisions WHERE id = NEW.revision_id) <> 'DRAFT'
BEGIN SELECT RAISE(ABORT, 'documents of a submitted revision are frozen'); END;
CREATE TRIGGER revdoc_frozen_delete BEFORE DELETE ON cdd_revision_documents
WHEN (SELECT state FROM cdd_revisions WHERE id = OLD.revision_id) <> 'DRAFT'
BEGIN SELECT RAISE(ABORT, 'documents of a submitted revision are frozen'); END;
