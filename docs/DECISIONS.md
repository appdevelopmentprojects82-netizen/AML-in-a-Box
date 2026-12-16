# Decisions register

Source: owner answers given in the build session on 15 November 2026, against section 4 of the master specification.
Anything not listed as approved here remains `TBD / OWNER DECISION REQUIRED`.

## Approved

| ID | Question | Decision | Consequence |
|---|---|---|---|
| D-01 | Q1 document storage | **Option C**: a folder on the machine that runs the application | Maker and checker see the same files through the browser. Nothing goes to any cloud. The owner accepts that this machine is the "local drive". Durability is whatever that machine's disk and backups provide. |
| D-02 | Q1 CDD form data location | Stored in the application database on the same machine | Follows from the approved stack question, which stated this. |
| D-03 | Q2 stack and run location | Node.js 24 / TypeScript API, React web UI, SQLite, on the owner's Windows laptop; no pre-existing code | Zero extra installs. Modular monolith; database can move to PostgreSQL later. |
| D-04 | Q3/Q4 demo organization and template | Synthetic firm "Demo Realty LLC (SYNTHETIC)", UAE mainland, real estate; **synthetic demo templates** for individual and company, with repeatable related parties and demo document categories; one sector per organization | Templates are labelled synthetic and are **not** a legally reviewed questionnaire. |
| D-05 | Q5 approval route | **Single level**: any Checker or Compliance Officer | Route is still configurable per organization (1–5 sequential levels). No SDD/EDD routes exist. |
| D-06 | Q5 segregation and rejection | Maker can never decide on their own record. Return = amend and resubmit as a new revision. **Reject is final.** Comment mandatory for return and reject | Not switchable per organization. Rejecting an *amendment* of an already approved record leaves the approved snapshot in force (implementation detail; confirm). |
| D-07 | Q6 Master Configurer access | No access to firm CDD data or documents; each firm has a Firm Admin for its users; template changes publish immediately without firm approval | Enforced by the server: the vendor has no API route that returns CDD content. |
| D-08 | Q4 customer number | System-generated `CUS-<year>-<6 digits>`, unique within each organization | Two firms can hold the same number. |
| D-09 | Q7/Q8 prototype limits | Synthetic data only; attachments PDF, JPG, PNG, DOCX, XLSX up to 10 MB; no malware scanning; passwords and sessions without MFA | Recorded as limitations, not production controls. |
| D-10 | Q8 acceptance | Master creates firm and template; maker creates CDD with documents; checker returns; maker resubmits; checker approves; audit history visible | Demonstrated; see `TEST_REPORT.md`. |
| D-11 | Other modules | M02–M14 shown as clickable tabs for interface testing, each stating "Under development" | Tabs call no API and show no data; modules stay `NOT_IMPLEMENTED` and cannot be enabled. |
| D-12 | Temporary public link | App reachable through a Cloudflare quick tunnel from the laptop (16 Nov 2026) | Data stays on the laptop; traffic passes through Cloudflare. See `KNOWN_LIMITATIONS.md`. |
| D-13 | Demo passwords | All demo accounts set to one shared simple password (16 Nov 2026) | Synthetic data only; bypasses the 12-character policy for the demo accounts. |
| D-14 | Next module | **M10 Document Retention / Archive** chosen after M01 | |
| D-15 | M10 archive store | **Local encrypted test archive folder** on the app machine, labelled "not a cloud service" | Cloud connector NOT IMPLEMENTED: no provider, hosting country or key owner chosen. |
| D-16 | M10 retention rule | Configurable per document class by the Master Configurer; **10 years from CDD approval as an editable default**, labelled "not legally reviewed" | Start event can be CDD approval or document upload. Not a verified legal rule. |
| D-17 | M10 holds and deletion | Legal holds available; **no deletion in this version**: expired items are only flagged | The database refuses to change or delete archive items. |
| D-18 | M10 migration | **Automatic on CDD approval** once M10 is enabled; earlier approvals need a manual migration | Each copy is checksum-verified and listed in a run report. |
| D-19 | Workflow comments | Free-text comment at submission and at every decision, **visible in the case audit trail** (16 Nov 2026) | Changes the earlier rule that comments stay out of audit views. Comments live in immutable business tables; the hash-chained system log still carries no free text. |
| D-20 | Case audit trail content | Workflow actions only, in plain words; no operational events | Operational events are still recorded in the firm's system audit log. |
| D-21 | CDD PDF | Whole record downloadable as PDF after the first submission | Files themselves are not embedded. |
| D-22 | Document locking | No removal once submitted; after a return only additions | |
| D-23 | Archive access | Makers and checkers can view and download; access follows CDD access; no deletion by anyone | Supersedes the earlier unconfirmed choice that only the Compliance Officer could open archived files. |
| D-24 | Reports module slot | Built as **M13 "Compliance Dashboard / Reports"** (the catalog entry for cross-module reports); dashboard KPIs remain NOT IMPLEMENTED | Chosen by the implementer; say if it should be a separate module id. |
| D-25 | Screening in reports | Column shows "Not available (M02 not implemented)"; no true/false match is ever shown | M02 does not exist; the specification forbids simulated results. |
| D-26 | M02 schedule | Official lists refreshed **every hour** from the official source; customer names re-screened **once a day**, against the name only (owner, 21 Nov 2026) | Implemented as stored due-times checked every 5 minutes while the application runs. |
| D-27 | M02 UAE list | Loaded hourly from the EOCN site; read with SheetJS xlsx 0.20.3 installed from cdn.sheetjs.com **with the owner's explicit approval (22 Nov 2026)** | The package is pinned to that tarball URL in package.json (not the npm registry). Delisted sheets are never screened. |
| D-28 | M03 high-risk country list | Starts from the **FATF black and grey lists of 30 Oct 2026** (3 + 18 countries), editable by the Master; sanctioned list = Iran, Syria, South Sudan, North Korea, Cuba, Russia, Belarus (22 Nov 2026) | FATF lists are not updated automatically. |
| D-29 | M03 Section 1 medium | Salaried Low; self-employed Medium; self-employed linked to a high-risk country High; nationality or residence in a high-risk country High | |
| D-30 | M03 Section 3 rule | "Section 1 High and Section 2 Low or Medium becomes overall Medium", confirmed as written | It lowers a High; both sections High cannot occur with the Section 2 rules given (Section 2 only produces Low, Restricted or Prohibited). |
| D-31 | M03 inputs | Questions added to the CDD forms (risk roles on form fields), not a separate assessor form | Changes the demo forms (version 3); older approved cases need amending to be rated. |
| D-32 | Risk before approval | The risk rating is made from the CDD answers **as submitted**, before approval (22 Nov 2026) | Replaces the earlier rule that only approved CDD is assessed. |
| D-33 | Risk-based approval routes | Low, Medium, High -> Compliance Officer; Restricted and Prohibited -> **Business Head, then Compliance Officer**; Prohibited is only flagged, not blocked; configurable per firm | Starting mapping given by the owner. |
| D-34 | New role | **Business Head** added as a firm role and approver role | |
| D-35 | Errors | Approvers return a case to the maker to correct data entry; resubmission re-assesses and re-routes | Return already existed; routing now follows the new rating. |

## Choices made during implementation that the owner has not explicitly confirmed

These were needed to make the approved decisions work. Each is easy to change; please confirm or amend.

Reports (M13):
- Report access follows CDD visibility (a maker sees only own cases); all four CDD roles may run reports; Firm Admin and the vendor cannot.
- "CDD created" is shown as three dates: case created (date and time), first submitted for approval, and CDD approved (latest final approval).
- Customer name comes from the template's "show in list" field; phone is any text field whose id contains phone, mobile or tel; e-mail is any e-mail-type field (non-repeatable sections only). The demo company template has no phone field.
- Dates in reports and filters are UTC.
- Every export is recorded in the audit log (type, format, filters, count; no names or contact details).

M02 (the four questions I asked were not answered before the owner gave the schedule, so these are the defaults I proposed):
- All CDD roles except the Read-only Auditor can run a screening; the Auditor and every other CDD role can read results; **only the Compliance Officer records the final decision**.
- Potential match threshold 85%, lowest score shown 60%, both configurable per firm by the Master. These are starting values and have not been validated for accuracy.
- "Screen this customer" on a CDD case is optional and does not block approval; the case and reports show the honest status (not screened / pending review / final result).
- A false match is carried forward only for the same customer, the same unchanged list entry and the same matched name; a true match is never carried forward.
- Matching is by name; the optional year of birth is only shown as "matches / differs / not comparable" and does not change the score.
- Searches and decisions are in the firm's audit log with ids and counts only (no names, no reasons).

M03 (details the instructions did not settle):
- "Self-employed from a high-risk country" is read as: nationality or country of residence is on the high-risk or sanctioned list.
- Sanctioned countries that are also on the FATF list (Iran, North Korea, South Sudan, Syria) are treated as sanctioned; a country on both lists counts as sanctioned.
- "Resident in a high-risk country" = the country of residence is on the high-risk list; "resident in the UAE" = country of residence is the UAE.
- The CDD revision awaiting approval is assessed when submitted (and the approved one later, if nothing changed no new version is stored). A missing or unanswered input makes the assessment INCOMPLETE with no overall rating (an already-triggered Restricted/Prohibited is shown as a floor); nothing is assumed.
- For companies the salaried/self-employed factor does not apply; "nationality" is the country of incorporation and "residence" the country the company mainly operates from.
- The true-match override uses the latest M02 result, except that an earlier TRUE match still counts while the latest screening is only pending review. If M02 is not enabled, that override is shown as "not evaluated".
- Checkers and Compliance Officers may re-assess; all CDD roles can read ratings they may see in CDD (a maker: own customers); the Master has no access to assessments.
- The system applies no consequence to Restricted or Prohibited (it does not block approval or onboarding) and produces no risk-assessment PDF yet.

Risk routing (details the instruction did not settle):
- A case that cannot be rated (missing answers) takes the strictest route (same as Restricted) and the route reason says so; the mapping for "Incomplete" is editable.
- The Business Head can open and decide cases routed to them, read ratings, reports and sanctions results, and use "Assess again now"; cannot create cases or run screenings.
- If M03 is switched off, or the firm never enabled it, the standard approval route applies.
- A case whose rating changed after submission is refused approval (ROUTE_OUTDATED) until returned and resubmitted; rejecting and returning stay possible. Changing the route settings does not affect cases already submitted, only a changed rating does.
- If nobody holds the first-level role (for example no Business Head user), the submission is refused with a message naming the role.
- The same user may hold both levels of a two-level route only if they hold both roles; the existing rule that a maker never decides their own case still applies.

M10:
- Only the Compliance Officer can run a migration, place/release holds, run integrity checks and export the index; the Read-only Auditor can read those reports. Viewing and downloading archived files: see D-23 (the auditor is included, as in CDD). Firm Admin and the vendor have no archive access.
- Owner decision (17 Nov 2026): the firm "Audit trail" page also hides routine operational events (draft saved, revision opened, document attached / removed / opened, internal note added, PDF exported, archive item stored / viewed / downloaded). They are **still recorded** in the append-only log; only the page leaves them out. Unconfirmed: whether sign-ins should stay listed (they do).
- The submission comment is optional; the approval comment is optional; return and reject comments stay mandatory.
- The PDF can be downloaded by anyone who can open the case, for any of its revisions; internal reviewer notes are not included.
- Originals stay in the CDD document folder after archiving (the archive holds a second, encrypted copy).
- A legal hold covers all archived documents of one customer; one active hold per customer.
- A retention-rule change applies to documents archived afterwards; documents already archived keep their calculated date.
- Unmapped document categories are archived under "Other documents".
- If archiving fails, the CDD approval still succeeds; Compliance Officers are notified and can retry.
- The encryption key is generated on the app machine and stored beside the data folder unless `ARCHIVE_KEY_FILE` points elsewhere.
- Archive events are stored in the firm-only audit category (the vendor cannot see them); retention-rule changes are vendor-visible configuration events.

M01:

- Makers see only records they created or revised; checkers, compliance officers and auditors see all of their firm's records; a Firm Admin with no CDD role sees none.
- Only the maker of a returned record can revise it.
- An amendment of an approved record moves to the latest published template version; a returned record stays on the version it was submitted with.
- Internal reviewer notes are hidden from makers.
- One template per customer type per organization.
- Sector and jurisdiction are recorded labels only; no rule is attached to any value.
- Session lifetime 8 hours, idle timeout 60 minutes, minimum password length 12, lock-out after 5 failed sign-ins.
- The risk module's neutral "not enabled" state is **not** shown inside CDD (the specification requires owner approval to show it).

## Still TBD (not needed for M01)

Everything in specification section 12 not listed above, including: real CDD field lists and mandatory documents, SDD/EDD
distinction, retention periods and triggers, hosting country, MFA, malware scanning, production security requirements,
legal sign-off, and all decisions belonging to M02–M14.


## 0.8.0 decisions (16 Dec 2026) — all are assumptions to confirm

- **D-36 Four ratings.** Low, Medium, High, Restricted. The old Prohibited is shown as Restricted.
- **D-37 Sanctioned-country uplift.** Iran, Syria and North Korea raise the rating one level because the owner called them the highest-risk. An Iranian resident in the UAE therefore rates High, not Medium.
- **D-38 Sudan and Cuba in USD.** Could not be verified as law; implemented as a configurable owner policy (Restricted), labelled as such in the Master screen.
- **D-39 Russia / Belarus banks.** An 11-entry starter list marked verify – money from a listed bank is Restricted. Must be checked against current OFAC/EU/UK designations.
- **D-40 Payment mode.** Cash = Restricted (earlier owner rule); virtual asset = High (my assumption).
- **D-41 Country risk source.** No public IBM feed exists; the table is configurable (feed URL or CSV). The starter table is FATF-based. No IBM data is shipped.
- **D-42 AI.** Optional, via ANTHROPIC_API_KEY. Without a key AI features report NOT CONFIGURED. Amazon Bedrock is not implemented. AI output is always a suggestion a person checks.
- **D-43 Indefinite retention** is stored as 100 years.
- **D-44 Draft risk assessments** are previews for the maker and are not ratings in reports or the 360 view.
- **D-45 Customer folder.** A browser cannot create a folder on disk, so SAR export of the customer folder is a ZIP that unpacks to one.
