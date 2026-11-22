# Test report

## 0.7.0 — Risk before approval and risk-based routing (22 November 2026)

`npm test`: **87 tests: 87 passed, 0 failed.** Typecheck clean, build ok. The risk integration tests were reworked for the new flow (approval now walks
the route the rating chose) and new tests R01-R06 added: assessment exists while the case is pending; Low/Medium/High -> Compliance Officer only (checker and
Business Head refused); Restricted and Prohibited -> Business Head then Compliance Officer (task lists per level, officer cannot skip, Business Head cannot decide
level 2, Prohibited still approvable); Incomplete -> strictest route with the reason; return to the maker for an error, correction and resubmission giving a new
assessment, a shorter route and kept history, plus a return by the second-level approver; ROUTE_OUTDATED after a TRUE screening match while pending (return still
works, resubmission takes the Prohibited route); Master route editing with validation, audit, in-flight cases unaffected and firms unable to edit; submission refused
with a clear message when nobody holds the first-level role; M03 off = standard route and no assessment; Business Head can open but not create cases.
A real defect found by these tests and fixed: first-time rule seeding inside the submit transaction raised "cannot start a transaction within a transaction";
transactions now join an outer one.

Checked in the running app (database migrated by starting it; demo Business Head created through the Master API): a synthetic cash-buyer case showed route
Business head -> Compliance officer with its reason, rating Restricted while pending, the officer refused at level 1, Business Head approved, officer returned it;
the case page shows the route reason and decisions.

| Item | Status |
|---|---|
| Master "Approvals by risk rating" screen and the Business Head user screens in the browser | NOT RUN by hand (API-tested; page builds) |
| Risk card position for approvers on the case page (right column) | seen only on a returned case in the browser; pending-case view NOT RUN by hand |
| Legal / policy review of the routing | NOT RUN |

## 0.6.1 — Risk rating in reports (22 November 2026)

`npm test`: **81 tests: 81 passed.** New K10: the report rows, Excel (column and report-info note), PDF, detail report (screen text, Excel, PDF), search results
and a maker's own-case view carry the rating; "Not assessed" and "Incomplete (cannot be rated)" appear instead of a rating; switching M03 off shows
"Not available" in every row. The real demo report (10 customers) was generated and its PDF opened: the Risk rating column fits and shows Low / Medium /
Medium / Restricted for the four synthetic demo cases and "Not assessed" for the older cases.

## 0.6.0 — M03 Customer risk assessment (22 November 2026)

`npm test`: **80 tests: 80 passed, 0 failed.** Typecheck clean, build ok. New: 8 rule unit tests (one group per instruction: nationality incl. dual and
UAE residence exception, residence incl. all seven sanctioned countries, income type, each override, Section 3 incl. the High -> Medium rule,
incomplete assessments, companies, screening module off) and 9 integration tests K01-K09 (form risk roles validated; lists default to the seven
sanctioned countries + the 21 FATF countries and are Master-only; automatic assessment on approval; the owner rules end to end through real CDD
approvals; incomplete cases; reassessment dedupe and new versions after a list change; TRUE match -> Prohibited automatically, FALSE match changes
nothing; visibility and tenant isolation; immutability and switching the module off). Old test T17 was updated because M03 now exists.

Checked in the running app: forms republished as version 3, M03 enabled for the demo firm, four synthetic cases approved through the API: Salaried UK
resident in the UAE = Low; Self-employed resident of Kuwait = Section 1 High -> overall Medium; Russian national living in Dubai = Section 1 High -> Medium;
cash buyer = Restricted. As Compliance Officer the Risk page showed the counts, the list and an assessment's steps and Section 2 table; a CDD case
shows the Risk card; the Master organization page shows the two editable country lists (7 sanctioned, 21 high-risk, source texts).

FATF lists read from fatf-gafi.org through the in-app browser (the site refuses automated fetches), dated 30 October 2026.

| Item | Status |
|---|---|
| Legal / compliance review of the rating rules and country lists | NOT RUN |
| Editing the country lists, "Assess again now" and the form-builder risk-role dropdown in the browser | NOT RUN by hand (API-tested) |
| Risk assessment PDF | NOT IMPLEMENTED |
| Existing approved demo cases (old form versions) | show "cannot be rated yet" until amended |

## 0.5.1 — UAE list in M02 (22 November 2026)

`npm test`: **63 tests: 63 passed, 0 failed.** Typecheck clean, build ok. New: a UAE parser test (synthetic workbook in the real
Arabic layout, written as a legacy .xls with the same library: listed sheets read, removed-from-list sheet ignored, changed layout
and wrong file refused, birth-year parsing) and S10 (link discovery picks the Excel link not the PDF link and refuses a link on another
host; stored once per change; Latin and Arabic queries find the UAE entry at 100%; a removed person is not found; error pages and
truncated files are refused and keep the old list; results cover both lists).

Checked against the REAL EOCN file (downloaded 22 Nov 2026, 183 KB): 311 listed entries parsed (171 individuals, 75 organizations,
65 entities), the three removed names from the delisting sheets absent, an Arabic query and its Latin counterpart both returned 100%.
In the running app the application downloaded and stored both real lists by itself within seconds of starting (UN 1,007 entries, UAE 311),
the job status shows both, and screening "Al-Karama Organisation" and its Arabic name found the same UAE entity with both lists covered.

| Item | Status |
|---|---|
| Whether the page link discovery or the fallback link was used in the live download | NOT VERIFIED (both give the same address today) |
| EOCN update behaviour (new file id, renumbered rows, layout change) | NOT RUN (only simulated in tests) |
| Matching accuracy for Arabic-script names | NOT RUN (exact and near-exact Arabic matches only) |

## 0.5.0 — M02 Sanctions screening (21 November 2026)

`npm test`: **61 tests: 61 passed, 0 failed.** Typecheck clean, build ok. New: 3 unit tests (matching, parser) and S01-S09
(real HTTP API; the "official list" is a synthetic file in the UN layout served by an injected fetcher, never the network
or real listed persons): list stored once per change, bad downloads keep the old list; exact, alias, entity, partial and
unrelated names; per-firm thresholds with below-threshold results still listed; officer-only decisions, permanent;
visibility and tenant isolation; screening a CDD case by id with the name taken from the case; daily re-screening with
carried-forward false match, fresh decision after a list change, true match never carried, one alert per new match;
scheduler due-ness (hourly, daily, catch-up); reports showing the real screening column; module off keeps CDD working.

Matching checked against the REAL UN list (1,007 entries, generated 2026-11-21, downloaded from the UN site, read in a
scratch script): every one of the first 300 primary names finds itself at 100%; reversed word order and case variants
score 100%; common transliteration pairs (Usama/Osama, Mohammed/Muhammad) match; twelve ordinary Western, Arabic and
Asian names produced on average 0.9 results at 60% or more and none at 85% or more. This is a smoke test, **not** an
accuracy validation.

Checked in the running app: the application downloaded the real UN list by itself within seconds of starting (1,007
entries) and the hourly/daily job states are shown; M02 enabled for the demo firm; as Compliance Officer the Sanctions
page shows list status (UN loaded, UAE NOT LOADED), "Usama bin Ladin" returned a pending-review result with its
alias-based match, the not-covered warning and decision buttons; the CDD case card changed from "Not screened" to
"No match ... Lists not covered: UAE" after "Screen this customer".

| Item | Status |
|---|---|
| Hourly refresh over a full hour of real running time; behaviour across a laptop sleep | NOT RUN (due-time logic is tested with simulated clocks) |
| Recording a decision through the browser buttons; Master thresholds screen; reports screening column in the UI | NOT RUN by hand (API-tested) |
| Matching accuracy validation, Arabic-script names | NOT RUN |

## 0.4.0 — Reports module M13 (19 November 2026)

`npm test`: **49 tests: 49 passed, 0 failed.** Typecheck clean, build ok. New tests R01-R09 (real API, temporary data):
off by default; report columns and values; date range, date basis, status/type filters and invalid input refusal;
Excel workbook opened and read back (columns, real date cells, text-only cells, report-info sheet) and PDF magic;
export audited without names or contact details; search by name, number, e-mail and phone (several formats);
detail report content, 5-6 sheet workbook and PDF; archive section when M10 is on; access by role, own-cases-only for
makers, other firm and vendor refused, forged tenant id ignored; module switched off stops reports only.

Checked in the running app: M13 enabled for the demo firm; sample Excel and PDF files generated and read (the 6-row
PDF was opened and inspected); Reports page as Compliance Officer: range report lists 6 customers, search by a phone
number typed in local format found the right customer, the detail report opened with its sections, trail, screening
notice and Excel/PDF links.

| Item | Status |
|---|---|
| Clicking the Excel / PDF download buttons in a normal browser | NOT RUN (same endpoints fetched by script) |
| Opening the .xlsx in Microsoft Excel itself | NOT RUN (read back with the ExcelJS library only) |
| Date-range picker interaction (Day/Month/Year lists) on the Reports page | NOT RUN by hand |
| Reports as maker / checker / auditor in the UI | NOT RUN in the UI (API-tested) |
| Large data volumes, Arabic names in PDF | NOT RUN |

## 0.3.0 — CDD workflow and archive access (16 November 2026)

`npm test`: **40 tests: 40 passed, 0 failed, 0 skipped.** `npm run typecheck`: no errors. `npm run build`: built.

New or changed automated checks:
- Submission and decision comments appear in the case audit trail in order, with plain action names; the trail
  holds no operational events; comments never enter the hash-chained system log; submissions are immutable.
- A document that was submitted cannot be removed (409); after a return a new document can be added and can be
  removed until it is submitted.
- PDF export is refused before the first submission, returns a PDF afterwards (current and earlier revision),
  is refused to another firm and is recorded in the system log.
- Archive: maker sees only own records' documents, another maker sees none and gets 404 on the file; maker,
  checker and auditor can view and download; none of them can migrate, see runs/holds or delete.
- T15 now checks the system log directly and the case trail separately; M10 A03/A05 updated for the new access.

Checked in the running app (automated browser session plus scripts against the local API): a case was submitted
with a comment, returned, a locked document refused removal, a document added, resubmitted and approved; the
generated PDF was opened and read (2 pages: record, answers, 4 documents, 5 trail entries with comments); the CDD
screen shows the comment box and "Submit for approval" at the bottom, "Download as PDF" on a submitted case, no
"Remove" on submitted documents, and the 5-line case audit trail; the maker's archive page lists 11 documents with
View and Download and no administration controls.

| Item | Status |
|---|---|
| Typing a comment and pressing Submit / Approve by hand in the UI | NOT RUN by hand (flow driven through the API; screens inspected) |
| Clicking "Download as PDF", "View" and "Download" in a normal browser | NOT RUN (links inspected; same endpoints fetched by script) |
| PDF with Arabic or other non-Latin text | NOT RUN (such characters are replaced by "?", see limitations) |
| PDF for very long records (many pages) | NOT RUN |

## M10 Document Retention / Archive (0.2.0)

Run on 16 November 2026, Windows 11, Node.js v24.19.0. All data synthetic.

| Command | Result |
|---|---|
| `npm run typecheck` | no errors |
| `npm run build` | built |
| `npm test` | **37 tests: 37 passed, 0 failed, 0 skipped** (24 M01 + 13 M10) |

| Test | Status | What it checks (real HTTP API, temporary database and folders) |
|---|---|---|
| A01 Off by default | PASSED | API refused; an approval copies nothing while M10 is disabled |
| A02 Retention configuration | PASSED | 7 classes default to 10 years, not legally reviewed; invalid values refused; changes audited with previous/new values; firm users refused; no firm content in the vendor view |
| A03 Explicit migration | PASSED | enabling copies nothing; migration archives earlier approvals; second run reports "already archived"; maker, checker, Firm Admin and vendor refused; auditor cannot migrate |
| A04 Automatic on approval | PASSED | class from mapping; retention start and retain-until per rule; run recorded as system |
| A05 Encryption at rest | PASSED | no plaintext on disk; object keys contain no personal data; download byte-for-byte; access audited; auditor cannot open files |
| A06 Tenant isolation | PASSED | other firm cannot list, open or hold; browser-supplied tenant id ignored |
| A07 Legal holds | PASSED | reason required; one active hold per customer; release recorded; no free text in audit; holds cannot be deleted |
| A08 Integrity | PASSED | altered file detected and not served; restored file passes |
| A09 No deletion | PASSED | no delete API; database refuses update and delete; expired item only flagged |
| A10 Index export | PASSED | CSV lists every item; audited; officer only |
| A11 Failure handling | PASSED | simulated storage failure does not block CDD approval; officer notified; retry succeeds |
| A12 Entitlement off/on | PASSED | API and auto-archiving stop; archived data kept and returns |
| A13 Second firm | PASSED | archives into its own tenant only; audit chain intact |

M01 test T20 was updated: it now expects M10 to exist as an implemented module that is switched off.

**UI walkthrough (automated browser session on `http://localhost:4000`):** Master enabled M10, saw the retention
rules and saved a category mapping → one synthetic CDD with three documents was created and approved **by a script
calling the local API** (not through the CDD screens) → Compliance Officer opened *Document archive*: 3 documents
archived automatically with the mapped classes and a retain-until date 10 years after approval → *Archive approved
documents now* reported 7 checked, 4 archived, 3 already archived, 0 failed → integrity check 7 of 7 intact →
legal hold placed and shown as "On legal hold" → an archived file fetched from the page returned the PDF.

| Item | Status |
|---|---|
| Releasing a legal hold, the CSV download link, list filters and paging in the UI | NOT RUN in the UI (API-tested) |
| Auditor view of the archive; "not enabled" and "no access" states in the UI | NOT RUN in the UI (API-tested) |
| Editing retention years / start event in the Master UI | NOT RUN in the UI (API-tested); only the category mapping was saved through the UI |
| Layout on a wide screen | NOT VERIFIED (checked in a narrow pane only, where the tables scroll sideways) |
| Large files, many thousands of items, disk-full behaviour | NOT RUN |
| Recovery with a lost or replaced key file | NOT RUN |

# M01 first release

Run on 16 November 2026, Windows 11, Node.js v24.19.0. All data synthetic.

## Commands executed and results

| Command | Result |
|---|---|
| `npm run typecheck` (server + web TypeScript) | no errors |
| `npm run build` (web UI) | built |
| `npm test` (`node --test "server/test/**/*.test.ts"`) | **24 tests: 24 passed, 0 failed, 0 skipped** |
| `npm run seed-demo` | demo firm, 2 templates, 5 users created |
| `npm start` + manual-style walkthrough driven through the browser at `http://localhost:4000` | passed (details below) |

The automated tests call the real HTTP API of a real server instance backed by a temporary SQLite database and
document folder. No mocks of the application are used.

## Acceptance scenarios (specification 9.2)

| Test | Status | How it was verified |
|---|---|---|
| T01 Master sign-in | PASSED | API test; UI walkthrough |
| T02 Create organization | PASSED | API test; created "Walkthrough Gold Traders (SYNTHETIC)" in the UI |
| T03 Tenant isolation | PASSED | API test: read, history, search, list, tasks, edit, upload, approve and download across firms all refused; maker-to-maker isolation inside one firm |
| T04 Create template | PASSED | API test; UI: added a field and published v2 |
| T05 Template history | PASSED | API test: existing revision keeps v1 definition and the answer to a deleted field; type change of a published field refused; DB trigger blocks edits |
| T06 Maker draft | PASSED | API test; UI |
| T07 Validation | PASSED | API test; UI showed the list of missing fields and documents |
| T08 Attach documents | PASSED | API test (incl. disguised executable, wrong extension, oversize, unknown category refused); UI attached two files |
| T09 Submit | PASSED | API test (frozen at API and DB level; task and notification created); UI |
| T10 Checker access | PASSED | API test; UI: checker opened a file and the content matched |
| T11 Segregation | PASSED | API test, including a user holding both maker and checker roles |
| T12 Return/resubmit | PASSED | API test; UI: revision 2 created, revision 1 preserved |
| T13 Approve | PASSED | API test (stale revision and repeat approval refused; approved record read-only); UI |
| T14 Reject | PASSED | API test only (not exercised in the UI walkthrough) |
| T15 Audit | PASSED | API test (actors, server timestamps, no answers/file names/comments in events, chain verifies, update/delete blocked); UI showed 12 events for the walkthrough record |
| T16 Feature off | PASSED | API test |
| T17 Risk disabled | PASSED | API test: no risk/score/rating/SDD/EDD in CDD responses; M03 cannot be enabled |
| T18 Direct API attack | PASSED | API test: forged tenant ids/roles ignored; vendor blocked from firm CDD; privilege escalation and missing CSRF refused |
| T19 Restart and persistence | PASSED | API test: server stopped and restarted on the same data folder |
| T20 Independent launch | PASSED | Whole suite runs with only M01 in the code base |

Additional automated checks: temporary-password enforcement, amendment of an approved record, two-level approval
route, `CddProfile.v1` contract.

## UI walkthrough performed

Master sign-in → create organization → open form builder for the demo firm → add field → publish v2 → placeholder
tab (M07) shows "Under development" → maker sign-in → new individual CDD → early submit shows validation errors →
complete form → attach identity document and proof of address → submit → checker sign-in → task listed with counter →
open document → return with reason → maker corrects and resubmits (revision 2) → checker approves → audit history and
revisions displayed.

How it was driven: by an automated browser session. Clicks and typing were real UI interactions; to save time, most
form fields and the file picker were filled by script-dispatched input events on the real page, and confirmation
dialogs were auto-accepted. The owner should repeat the walkthrough by hand (README, "Demo walkthrough").

## NOT RUN / NOT VERIFIED

| Item | Status |
|---|---|
| Automated browser end-to-end test suite (e.g. Playwright) | NOT RUN — not written; UI covered by the walkthrough above only |
| Inline PDF display in the browser's own viewer | NOT VERIFIED (test browser has no PDF viewer; file serving verified) |
| Firm Admin, Auditor, Compliance Officer screens in the UI | NOT RUN in the UI (their APIs are covered by tests) |
| Reject and amendment flows in the UI | NOT RUN in the UI (API-tested) |
| Browsers other than Chromium; macOS/Linux | NOT RUN |
| Office-LAN access from a second machine | NOT RUN |
| Load, penetration and malicious-file (malware) testing | NOT RUN |
| Screen recording | NOT PRODUCED |
