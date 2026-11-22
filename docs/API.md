# API reference (v1)

Base path `/api/v1`. JSON in and out. Authentication is a session cookie set by login; every non-GET request must
send the `X-CSRF-Token` header returned by login / `GET /auth/me`. Errors: `{ "error": { "code", "message", "details?" } }`.

Common statuses: `400` invalid input · `401` not signed in · `403` not permitted / `MODULE_NOT_ENABLED` /
`PASSWORD_CHANGE_REQUIRED` / `SELF_APPROVAL_BLOCKED` · `404` not found or not visible to you · `409` state conflict
(`STALE_RECORD`, `STALE_REVISION`, `NOT_EDITABLE`, …) · `413` file too large · `415` file type refused · `422` validation errors with a `details` list.

## Session

| Method | Path | Notes |
|---|---|---|
| POST | `/auth/login` | `{ email, password }` → `{ user, csrfToken }` |
| GET | `/auth/me` | current user and CSRF token |
| POST | `/auth/logout` | |
| POST | `/auth/change-password` | `{ currentPassword, newPassword }` (min 12 characters) |
| GET | `/meta` | countries, field types, sectors, jurisdictions, roles, upload limits |
| GET | `/modules` | module registry with `enabled` for the caller's firm |

## Master Configurer (`PLATFORM_MASTER_CONFIGURER` only)

| Method | Path | Notes |
|---|---|---|
| GET, POST | `/master/organizations` | create: `{ name, sector, jurisdiction, enableCdd? }` |
| GET, PATCH | `/master/organizations/{orgId}` | detail = organization, modules, approval route, users (never CDD data) |
| PUT | `/master/organizations/{orgId}/entitlements/{moduleId}` | `{ enabled, expiresAt? }` |
| PUT | `/master/organizations/{orgId}/approval-route` | `{ steps: [{ roles: [...] }] }` → new route version |
| GET, POST | `/master/organizations/{orgId}/users` | create returns a one-time `temporaryPassword` |
| PATCH | `/master/organizations/{orgId}/users/{userId}` | `{ roles?, status?, displayName? }` |
| POST | `/master/organizations/{orgId}/users/{userId}/reset-password` | |
| GET, POST | `/master/organizations/{orgId}/cdd-templates` | create: `{ customerType, name }` |
| GET | `/master/organizations/{orgId}/cdd-templates/{id}` | draft definition and version list |
| PUT | `…/cdd-templates/{id}/draft` | `{ definition, name?, expectedDraftRev }` |
| POST | `…/cdd-templates/{id}/preview-validate` | `{ answers }` → validation errors; stores nothing |
| POST | `…/cdd-templates/{id}/publish` | `{ expectedDraftRev }` → new immutable version |
| GET | `…/cdd-templates/{id}/versions/{n}` | a published definition |
| GET | `/master/audit?orgId=&limit=` | configuration events only |

## Firm platform services

| Method | Path | Role |
|---|---|---|
| GET, POST | `/firm/admin/users` | FIRM_ADMIN |
| PATCH | `/firm/admin/users/{userId}` | FIRM_ADMIN (not own account) |
| POST | `/firm/admin/users/{userId}/reset-password` | FIRM_ADMIN |
| GET | `/firm/notifications` · POST `/firm/notifications/read-all` | any firm user |
| GET | `/firm/audit` | READ_ONLY_AUDITOR, COMPLIANCE_OFFICER |

## M01 CDD (firm users with a CDD role; requires the M01 entitlement)

| Method | Path | Notes |
|---|---|---|
| GET | `/firm/cdd/templates/active` | published templates a maker can start from |
| GET | `/firm/cdd/summary` | counts per status (scoped to what the caller may see) |
| GET | `/firm/cdd?status=&q=&page=&pageSize=` | list; `q` matches customer number or list name |
| GET | `/firm/cdd/tasks` | records awaiting the caller's decision |
| POST | `/firm/cdd` | `{ customerType }` (maker) → new draft |
| GET | `/firm/cdd/{id}?revisionId=` | record, chosen revision, documents, decisions, permissions |
| PATCH | `/firm/cdd/{id}/draft` | `{ answers, expectedRowVersion }` |
| POST | `/firm/cdd/{id}/documents` | multipart: `file`, `categoryId`, `partyRef?`, `documentDate?` |
| DELETE | `/firm/cdd/{id}/documents/{docId}` | unlink from the current draft; `409 DOCUMENT_LOCKED` if it was ever part of a submitted revision |
| GET | `/firm/cdd/{id}/documents/{docId}/content` | the file; access is audited |
| POST | `/firm/cdd/{id}/submit` | `{ expectedRowVersion, comment? }` |
| GET | `/firm/cdd/{id}/export.pdf?revisionId=` | the record as a PDF; `409 NOT_SUBMITTED` before the first submission |
| POST | `/firm/cdd/{id}/approve` · `/return` · `/reject` | `{ revisionId, comment }` (comment required for return/reject) |
| POST | `/firm/cdd/{id}/amend` | new draft revision of an approved record |
| POST | `/firm/cdd/{id}/notes` | `{ text }` internal reviewer note |
| GET | `/firm/cdd/{id}/history` | case audit trail: `[{ at, action, actor, revisionNo, comment }]`, workflow actions only |

## M03 Customer risk assessment

A submitted CDD is assessed inside the submission and the rating picks the approval route (`POST /firm/cdd/{id}/submit` returns the route in `approval.steps` and
the reason in `approval.routeReason`). `POST /firm/cdd/{id}/approve` answers `409 ROUTE_OUTDATED` when the rating changed after submission.
Vendor: `GET|PUT /master/organizations/{orgId}/risk-routes` (`{ routes: { LOW|MEDIUM|HIGH|RESTRICTED|PROHIBITED|INCOMPLETE: [{ roles: [...] }] } }`, 1-5 levels, approver roles
CDD_CHECKER, BUSINESS_HEAD, COMPLIANCE_OFFICER).

Requires the M03 entitlement. Read = any CDD role, limited to what the caller may see in CDD. Assess = Checker or Compliance Officer.

| Method | Path | Notes |
|---|---|---|
| GET | `/firm/risk/summary` | counts per rating (incl. INCOMPLETE), approved-not-assessed count, country lists in force |
| GET | `/firm/risk/assessments?rating=&q=&page=` | latest assessment per customer |
| GET | `/firm/risk/assessments/{id}` | full result: factors, overrides, steps, inputs, lists used, screening used |
| GET | `/firm/risk/customers/{customerId}` | latest and history |
| POST | `/firm/risk/customers/{customerId}/assess` | new version only if something changed (`created` false otherwise); 409 `NOT_SUBMITTED` for a draft |

Vendor: `GET|PUT /master/organizations/{orgId}/risk-rules` (`{ sanctioned: [ISO codes], highRisk: [ISO codes] }`), `POST .../risk-rules/reset`.
Form templates accept `riskRole` on a field: NATIONALITY, SECOND_NATIONALITY, RESIDENCE_COUNTRY (country fields), INCOME_TYPE (select with values `salaried` / `self_employed`), SANCTIONED_FLOWS, PEP, ADVERSE_NEWS, CASH_USE (yes/no fields); one field per role.

## M02 Sanctions screening

Requires the M02 entitlement. Everything is scoped to the caller's firm. "Screen" = maker, checker or compliance officer; "read" adds the auditor; makers see only screenings they ran or of their own cases.

| Method | Path | Role | Notes |
|---|---|---|---|
| GET | `/firm/sanctions/status` | read | list status (UN loaded? UAE NOT loaded), job state, firm thresholds, pending count |
| POST | `/firm/sanctions/screen` | screen | `{ name, subjectType?, birthYear? }` → result with hits, list versions used and lists missing |
| POST | `/firm/sanctions/screen-customer` | screen | `{ customerId }`; the name is read from the CDD case |
| GET | `/firm/sanctions/screenings?status=&q=&page=` | read | history |
| GET | `/firm/sanctions/screenings/{id}` | read | full result |
| GET | `/firm/sanctions/customers/{customerId}` | read | latest result and history for one customer |
| POST | `/firm/sanctions/hits/{id}/decision` | officer | `{ decision: TRUE_MATCH|FALSE_MATCH, reason }`; one permanent decision per hit |

Vendor: `GET /master/screening/lists`, `POST /master/screening/lists/refresh` (check the UN and UAE lists now),
`GET|PUT /master/organizations/{orgId}/screening-settings` (`{ thresholdPct 50-100, floorPct 30-100 }`).

## M13 Reports

Requires the M13 entitlement and a CDD role; results are limited to the cases the caller may see in CDD.
Filters: `from`, `to` (YYYY-MM-DD, UTC), `basis` (`created` default | `approved`), `status`, `type`.

| Method | Path | Notes |
|---|---|---|
| GET | `/firm/reports/customers` | JSON rows (each with `screening` and `risk` text) + `screening` / `risk` notes |
| GET | `/firm/reports/customers.xlsx` · `.pdf` | the same report as a file; export is audited |
| GET | `/firm/reports/search?q=` | name, customer number, e-mail or phone (min. 2 characters, 100 results max) |
| GET | `/firm/reports/customers/{id}` | full detail report (answers, documents, revisions, trail, archive when M10 is on) |
| GET | `/firm/reports/customers/{id}/detail.xlsx` · `detail.pdf` | detail report as a file; export is audited |

## M10 Document Retention / Archive

Firm side: requires the M10 entitlement. "Officer" = `COMPLIANCE_OFFICER`; "read" = officer or `READ_ONLY_AUDITOR`;
"view" = read plus `CDD_MAKER` and `CDD_CHECKER`, limited to what the user may see in CDD (a maker: own records).

| Method | Path | Role | Notes |
|---|---|---|---|
| GET | `/firm/archive/summary` | view | counts, storage description, retention rules |
| GET | `/firm/archive/items?q=&classId=&page=&pageSize=` | view | archived documents; `q` matches customer number |
| GET | `/firm/archive/items/{id}/content?download=1` | view | decrypted file (inline, or as attachment with `download=1`); integrity-checked; access audited; `410` if missing or altered |
| POST | `/firm/archive/migrate` | officer | archives approved documents not yet archived → run report |
| GET | `/firm/archive/runs` | read | automatic and manual runs with reconciliation counts |
| GET, POST | `/firm/archive/holds` | read / officer | place: `{ customerNumber, reason }` |
| POST | `/firm/archive/holds/{id}/release` | officer | `{ reason }` |
| POST | `/firm/archive/integrity-check` | officer | re-verifies every archived file |
| GET | `/firm/archive/integrity-checks` | read | |
| GET | `/firm/archive/manifest.csv` | officer | index of all archived items |

There is no delete endpoint. Vendor side (`PLATFORM_MASTER_CONFIGURER`), configuration only:

| Method | Path | Notes |
|---|---|---|
| GET | `/master/organizations/{orgId}/retention` | classes, rules, CDD document categories and their class |
| PUT | `/master/organizations/{orgId}/retention/policies` | `{ policies: [{ classId, retentionYears (1-100), startEvent, legallyReviewed }] }` |
| PUT | `/master/organizations/{orgId}/retention/category-map` | `{ map: { categoryId: classId } }` |

Repeating a submit or decision is safe: the second call fails with `409` because the state has already moved on.
