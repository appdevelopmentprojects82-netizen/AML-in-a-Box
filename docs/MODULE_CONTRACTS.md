# Module contracts

## Module registry

`modules` table, seeded from `server/src/platform/modules.ts`. `M01` is `IMPLEMENTED`; `M02`–`M14` are
`NOT_IMPLEMENTED`. The server refuses to enable an entitlement for a `NOT_IMPLEMENTED` module
(`409 MODULE_NOT_IMPLEMENTED`). Their UI tabs are static placeholders.

## Entitlement check (platform → every module)

```ts
isEntitled(db, orgId, moduleId): boolean            // implemented + enabled + within effective dates
requireModule(db, moduleId)                         // Express middleware; 403 MODULE_NOT_ENABLED
```

Switching a module off blocks its API and navigation; its historic data is kept.

## Outbound from M01: `CddProfile.v1`

`server/src/modules/m01-cdd/contracts.ts`

```ts
getCddProfileV1(db, orgId, customerNumber): CddProfileV1 | null
```

- `orgId` must come from the caller's authenticated server-side context.
- Returns `null` if M01 is not enabled for the organization or the customer does not exist in it.
- Exposes only the **approved** snapshot: revision number, approval time, template version, answers keyed by
  stable section/field ids, and document references (id, category, party link, SHA-256). Drafts and pending
  revisions are not exposed.
- Covered by a contract test in `server/test/m01.acceptance.test.ts`.

Intended consumers: M03 (risk), M07 (SAR), M05 (review). None exist.

## Inbound to M01: risk display port — NOT IMPLEMENTED

```ts
interface RiskAssessmentPort {
  getLatestRiskAssessment(orgId, customerNumber): RiskAssessmentResult.v1 | null
}
```

Declared as a type only. No implementation and no test double is wired into the application, so no rating, score
or SDD/EDD classification can appear in CDD. When M03 is built it supplies this port and M01 displays the result
only when M03 is entitled.

## Document storage port

```ts
interface DocumentStore { mode; describe(); put(orgId, content); isAvailable(key, size); read(key); remove(key) }
```

`LocalFolderStore` (mode `LOCAL_APP_FOLDER`) is the only implementation and remains M01's working store. M10 does
not replace it; M10 keeps its own archive copies behind its own port (below).

## Outbound from M01: `CddEvidence.v1` (used by M10)

```ts
listCddEvidenceV1(db, orgId, { revisionId? }): CddEvidenceV1[]
readCddEvidenceContentV1(db, store, orgId, documentId): Buffer | null
listCddDocumentCategoriesV1(db, orgId): { id, label }[]
```

Only documents attached to **approved** revisions are exposed (document id, customer id and number, revision,
approval time, category, file name, type, size, SHA-256, upload time). Draft, pending, returned and rejected
revisions are never listed. No storage path leaves M01. Returns nothing if M01 is not entitled.

## Outbound from M01: `CddReport.v1` and `CddCaseDetail.v1` (used by M13)

`listCddReportRowsV1(db, orgId)` returns one row per case (number, type, status, name, e-mails, phones, created,
first submitted, approved, approver, revision count). `getCddCaseDetailV1(db, orgId, customerId)` returns one case with
answers already formatted for people, documents, revisions, decisions and the case trail. They contain personal data:
callers must filter with `visibleCddCustomersV1` before showing anything. Returns nothing if M01 is not entitled.
M10 offers `archivedItemsForCustomerV1` (file name, class, dates, status, checksum; no storage keys).

## Outbound from M01: `CddRiskInputs.v1` (used by M03)

`getCddRiskInputsV1(db, orgId, customerId, revisionId?)` returns, for the given revision, else the one awaiting approval, else the approved one (never a draft), the answers of the fields the Master tagged with a risk role
(present in the form? answered? value). M03 reads nothing else from CDD.

## Approval-routing port (platform, `platform/routing.ts`)

M01 asks the port at submission (`resolve`, inside the submit transaction) which approval levels the case needs and before an approval (`verify`) whether that decision
still holds; with no provider, or a provider that returns null, the firm's standard route applies. M03 is the only provider. Routes created for a rating are
snapshot rows in `approval_routes` with `purpose = 'RISK'`, so a revision always points at exactly the route it was submitted on. M01 does not import M03.

## Outbound from M03: `RiskRating.v1`

`latestRiskRatingsV1(db, orgId)`: latest overall rating, status and date per customer; empty when M03 is not entitled. M03 reads M02 through
`trueMatchFor` (`ScreeningTrueHit.v1`) and listens to the events `cdd.approved.v1` and `screening.decided.v1`. M01 and M02 do not import M03;
CDD screens show the rating by calling M03's own API.

## Outbound from M02: `ScreeningStatus.v1` (used by M13)

`latestScreeningStatusV1(db, orgId)` returns, per customer, the latest screening: status (NO_MATCH, PENDING_REVIEW,
TRUE_MATCH, FALSE_MATCH), date and the list sources that were not covered. Empty when M02 is not entitled for the firm.
M02 reads CDD only through `listCddReportRowsV1` and `visibleCddCustomersV1`; M01 does not import M02. CDD screens call
M02's own API (`/firm/sanctions/...`) for the case card.

## M02 internals worth knowing

Official lists (UN, UAE) are shared reference data (no org_id); screenings, hits, decisions and thresholds carry org_id. List
versions, entries, screenings, hits and decisions are immutable (database triggers). Scheduler: `runDueJobs` (hourly
list check, daily re-screening) using due-times stored in `m02_job_state`.

## Domain events (`server/src/platform/events.ts`)

In-process, synchronous, versioned. Emitted after the publisher's transaction commits; a failing subscriber
cannot affect the publisher.

| Event | Payload | Publisher | Subscribers |
|---|---|---|---|
| `cdd.approved.v1` | `{ orgId, customerId, revisionId }` | M01, on final approval | M10 (archives that revision's documents if M10 is entitled) |

M01 does not import anything from M10. M10 imports only M01's `contracts.ts` (plus the shared file-type helper).

## M10 archive storage port

```ts
interface ArchiveStore { mode; describe(); put(orgId, classId, at, content, aad): { key, iv, tag }; get(obj, aad): Buffer }
```

`LocalEncryptedArchiveStore` (mode `LOCAL_TEST_ARCHIVE`, AES-256-GCM, key file on the app machine) is the only
implementation. Object keys are `{tenant}/{year}/{date}/{class}/{random id}.bin`: no names or ID numbers.
A cloud object-store adapter is **NOT IMPLEMENTED**.

## Audit actions

M01 (category `CDD`): `CDD_CREATED`, `CDD_DRAFT_SAVED`, `CDD_REVISION_CREATED`,
`CDD_DOCUMENT_ATTACHED`, `CDD_DOCUMENT_UNLINKED`, `CDD_DOCUMENT_VIEWED`, `CDD_SUBMITTED`, `CDD_APPROVED`,
`CDD_RETURNED`, `CDD_REJECTED`, `CDD_NOTE_ADDED`.

M10 (firm-only, category `CDD`): `ARCHIVE_ITEM_STORED`, `ARCHIVE_RUN_COMPLETED`, `ARCHIVE_ITEM_VIEWED`,
`LEGAL_HOLD_PLACED`, `LEGAL_HOLD_RELEASED`, `ARCHIVE_INTEGRITY_CHECKED`, `ARCHIVE_MANIFEST_EXPORTED`.
M10 (vendor-visible, category `CONFIG`): `RETENTION_POLICY_CHANGED`, `RETENTION_CLASS_MAPPING_CHANGED`.
