# Architecture

A modular monolith: one Node.js process serving a JSON API and the built React UI, one SQLite file, one document folder.

```text
web/                      React UI (Vite). Talks only to /api/v1.
server/src/app.ts         Wires platform + modules; security headers; error handling.
server/src/platform/      Shared platform services (not billable modules)
  db.ts                     SQLite access, migrations, transactions
  auth.ts                   password hashing (scrypt), sessions, CSRF, role checks
  audit.ts                  append-only, hash-chained audit events
  modules.ts                module registry M01..M14 + entitlement gate
  master.routes.ts          organizations, entitlements, approval routes, config history
  users.routes.ts           user administration shared by Master and Firm Admin
  firm.routes.ts            firm user admin, notifications, firm audit view
server/src/modules/m01-cdd/ Module M01 (the only module)
  template.ts               form-definition and answer validation (pure functions)
  template.routes.ts        Master-side form builder API
  cdd.routes.ts             Firm-side CDD records, documents, workflow
  documents.ts              DocumentStore interface + LocalFolderStore (storage mode C)
  contracts.ts              CddProfile.v1 (outbound) and the unimplemented risk port
server/migrations/        SQL schema
server/scripts/           bootstrap-master, seed-demo, reset-demo
server/test/              acceptance tests T01-T20
```

## Boundaries

- M01 uses platform services through their exported functions; the platform never imports M01 business logic
  (only `app.ts` wires routes together).
- A future module reads CDD data through `getCddProfileV1` only (see `MODULE_CONTRACTS.md`), never M01's tables.
- Every `/firm/cdd/*` request passes `requireModule('M01')`: no entitlement, no API.

## Tenancy and authorization

- The organization id is read from the server-side session on every request. Organization ids in a URL, query
  string, header or body are ignored on the firm side.
- Records outside the caller's tenant or visibility return `404`, not `403`, so their existence is not revealed.
- The Master Configurer has no route that returns CDD records, answers, documents or CDD audit events.
- Sessions: random token in an `HttpOnly; SameSite=Strict` cookie, stored hashed; CSRF token required on every
  state-changing call; passwords hashed with scrypt and a per-user salt.

## CDD state machine

```text
DRAFT --submit(valid)--> PENDING_APPROVAL (level 1..n)
PENDING_APPROVAL --approve (not last level)--> PENDING_APPROVAL (next level)
PENDING_APPROVAL --approve (last level)------> APPROVED
PENDING_APPROVAL --return (reason)-----------> RETURNED_FOR_AMENDMENT --maker edits--> DRAFT (new revision)
PENDING_APPROVAL --reject (reason)-----------> REJECTED (final)
APPROVED --start amendment--> AMENDMENT_DRAFT (new revision) --submit--> PENDING_APPROVAL
   amendment rejected --> back to APPROVED on the earlier approved snapshot
```

Invariants (enforced in code, and several again by database triggers):

- A submitted revision's answers, template version and document links cannot change (`revision_frozen`, `revdoc_frozen_*` triggers).
- Published template versions, decisions and audit events cannot be updated or deleted.
- A decision must name the exact revision id being decided; a stale id is refused.
- The decider must hold a role of the current level and must not be the revision's maker.
- Submission is refused unless every attached file is present in storage, so a checker is never sent evidence they cannot open.
- A decision records how many of the revision's documents that reviewer actually opened; nothing claims documents were "reviewed".

## Data model

`organizations`, `users`, `user_roles`, `sessions`, `modules`, `entitlements`, `approval_routes` (versioned),
`cdd_templates` (draft) / `cdd_template_versions` (immutable), `org_counters`, `cdd_customers`, `cdd_revisions`
(answers as JSON keyed by stable section/field ids), `cdd_documents`, `cdd_revision_documents`, `cdd_decisions`,
`cdd_notes`, `notifications`, `audit_events`. Related parties are entries of repeatable template sections inside a
revision's answers; a document may reference one by `sectionId:entryId`. Document categories are part of the
versioned template definition.

## Documents (storage mode C)

Files are written to `data/documents/<organization id>/<random id>`: no customer names, ID numbers or original file
names on disk. The database keeps file name, type, size, SHA-256, category, party link, uploader and time. Files are
accepted only if both extension and leading file signature match the allow-list. Files are served only through an
authorized API call, which writes a `CDD_DOCUMENT_VIEWED` audit event.

## M10 archive (`server/src/modules/m10-archive`)

`archive-store.ts` (storage port + local AES-256-GCM implementation), `archive.ts` (retention classes and rules,
the archive run), `archive.routes.ts` (firm API, vendor retention configuration, event subscription). Tables are
prefixed `m10_` (migration `002_m10_archive.sql`); archive items cannot be updated or deleted.

Flow: M01 commits a final approval → emits `cdd.approved.v1` on the platform event bus (`platform/events.ts`) →
M10, if entitled for that firm, lists that revision's documents through M01's `CddEvidence.v1` contract → for each:
read content through the contract, compare SHA-256 with M01's record, encrypt and write, read back and compare
again, then record the item with its retention class, start date and retain-until date. A failure is recorded in
the run and notified; it never affects the approval. M01 has no import from M10 and works with M10 disabled.

## Audit

Each event stores actor, organization, action, object and details, plus the SHA-256 of the previous event (a hash
chain). Details carry ids and field keys only: never answers, file names, comments or credentials. Timestamps are the
server clock in UTC. This is logical append-only with tamper *evidence* inside one database; it is not an independent
tamper-proof archive.
