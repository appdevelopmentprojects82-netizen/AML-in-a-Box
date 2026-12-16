# Release notes

## 0.8.0 — Premium home, Onboarding, Screening 2.0, AI reading, 360 Database, SAR/STR, Policies (owner request 16 Dec 2026)

- Home screen of module tiles (3 per row) replaces the left menu; new top bar; restyled throughout.
- CDD is now **Onboarding**: sector dropdown (Real estate, DPMS, Lawyers, Accountants) with sector questions, payment mode, currency, other source of income, mandatory Extra checks section; the old free-text checks question is gone; national IDs are digits only.
- Documents are uploaded by category and type (Identity, Incorporation, Financial, Client visit reports, Miscellaneous).
- **Fill from documents** (AI): reads passports, IDs, licences and ownership documents into the empty fields, with confidence, warnings, passport check-digit verification and an ownership organogram; everything stays editable.
- **Run Screening** and **Run Risk Assessment** buttons inside the onboarding page (risk last); separate **Screening** module with PDF report.
- Screening adds OFAC, EU and UK lists (downloaded hourly) and public-domain adverse media (AI web search).
- Risk v2: Low / Medium / High / Restricted only; nationality, residence, payment mode, income type, currency, sanctioned-country owner rules, sanctioned banks, sanctioned Ukrainian regions. Country-risk table with CSV upload / feed URL (no IBM data included).
- New modules: **Document Reader**, **360 Database**, **goAML SAR / STR** (Word export + customer-folder ZIP), **Policies & Procedures**.
- Approved and rejected onboarding records are archived automatically; retention is indefinite (stored as 100 years).
- Tests: 109 (all passing).

## 0.7.0 — Risk assessment before approval, and risk-based approval routing (owner request 22 Nov 2026)

- **The rating is made from the CDD as entered, before approval.** When the maker submits a case, its answers are assessed immediately (version
  recorded against that revision). Approvers see the rating and the reasons while deciding. A resubmitted revision is assessed again; earlier
  assessments are kept as history.
- **The rating decides the approvals.** Starting mapping (owner, editable per firm by the Master Configurer): Low, Medium and High go to the
  **Compliance Officer**; Restricted and Prohibited need the **Business Head first, then the Compliance Officer**; a case that cannot be rated yet
  (missing answers) takes the strictest route. Prohibited is flagged and routed, not blocked. The reason for the route is shown on the case.
- **New firm role: Business Head** (approver role; can view cases like the other reviewers, cannot create them).
- **Errors can be sent back.** An approver at any level can Return the case to the maker with a comment; the maker corrects the entry and resubmits,
  which re-assesses and re-routes it (a lower rating gets a shorter route, a higher one a longer route). Hint added next to the comment box.
- **Safeguard:** if the rating changes while a case is waiting (for example a TRUE sanctions match is recorded), the case cannot be approved until it
  is returned and resubmitted on the route the new rating needs (Return and Reject stay available). Changing the Master's route settings never strands
  cases already submitted.
- With the risk module off, the firm's standard approval route applies exactly as before.
- New Master screen "Approvals by risk rating" per firm. Demo firm: a Business Head account was added.

## 0.6.1 — Risk rating in reports (22 Nov 2026)

- The customer report (screen, Excel, PDF) has a **Risk rating** column and the customer detail report (screen, Excel, PDF) shows the rating with
  its two sections and assessment date. Values: Low, Medium, High, Restricted, Prohibited; **Not assessed** (no approved CDD assessment yet);
  **Incomplete (cannot be rated)** (required CDD answers missing); or "Not available" when the firm does not have M03. No rating is ever guessed.
- Access is unchanged: a maker's reports cover only their own cases.

## 0.6.0 — M03 Customer risk assessment (owner request 22 Nov 2026)

- **Rating Low / Medium / High / Restricted / Prohibited** for each customer, from the APPROVED CDD answers, the firm's country lists and
  the M02 sanctions result, using exactly the rules you gave (see "Rules as built" below). Every assessment shows each factor, why it got its
  rating, and the three steps that produced the overall rating. Assessments are permanent versioned records.
- **Automatic**: a customer is assessed when its CDD case is approved, and again when a Compliance Officer records a sanctions TRUE match.
  Checkers and Compliance Officers can press "Assess again now" (nothing is stored if nothing changed). Compliance Officers are notified when a
  customer becomes Restricted or Prohibited.
- **Inputs come from the CDD forms** (your choice): the Master Configurer tags form fields with a risk role (nationality, second nationality,
  country of residence, salaried/self-employed, money to/from a sanctioned country, PEP, adverse news, cash). The demo individual and company
  forms were republished as version 3 with these fields. Cases approved on older form versions have no such answers and show "cannot be rated yet",
  naming what is missing, until they are amended and re-approved.
- **Country lists per firm**: sanctioned (your seven: Iran, Syria, South Sudan, North Korea, Cuba, Russia, Belarus) and high-risk (starting from
  the FATF black and grey lists published 30 Oct 2026: 21 countries), editable by the Master Configurer, versioned and audited.
- **Screens**: Risk assessment page (counts by rating, list, filters), assessment detail with reasons, a Risk card on each CDD case.

### Rules as built
- Section 1 = the highest of three factors. Nationality (dual: highest-risk one): sanctioned = Restricted, but High if the customer lives in the UAE;
  high-risk country = High; otherwise Low. Residence: sanctioned = Prohibited; high-risk = High; otherwise Low. Source of income (individuals):
  salaried = Low; self-employed = Medium; self-employed linked (nationality or residence) to a high-risk or sanctioned country = High.
- Section 2 overrides (highest wins, none = Low): money to/from a sanctioned country, PEP, adverse news, cash = Restricted; living in a sanctioned
  country, true match in sanctions screening = Prohibited.
- Section 3: if either section is Restricted or Prohibited, the higher of the two; else Section 1 High with Section 2 Low or Medium = **Medium**
  (as instructed and confirmed: this lowers a High); else the higher of the two.

## 0.5.1 — UAE Local Terrorist List added to M02 (22 Nov 2026)

- The **UAE Local Terrorist List** is now downloaded every hour from the EOCN website together with the UN list, read
  with the SheetJS library (installed with the owner's approval from SheetJS's own download site), and screened. 311 listed
  entries at the time of writing (171 individuals, 75 organizations, 65 entities); names are matched in Latin and Arabic script.
- Persons and entities **removed** from the list (separate sheets in the file) are never screened.
- The current download link is found on the EOCN page each hour (only links on the EOCN's own site are followed); the last
  known link is the fallback. A file with a changed layout or too few entries is refused and the last good version stays in use.

## 0.5.0 — M02 Sanctions screening (owner request 21 Nov 2026)

- **UN Security Council Consolidated List** is downloaded from the UN site **every hour** while the application runs.
  A new version is stored only when the content changed; a failed or implausible download keeps the last good list
  and is shown as a warning. Every version records when it was downloaded, when the UN generated it and its checksum.
- **Screening tab**: search an individual or company name (optional year of birth). Results show similarity %,
  the matched name or alias, the list entry (aliases, birth, nationality, notes), the list versions used, and which
  lists were NOT available. Scores at or above the firm threshold are potential matches; scores between the lowest
  score shown and the threshold are listed as below threshold, never hidden.
- **Reviewer decision**: the Compliance Officer records TRUE MATCH or FALSE MATCH for each result with a reason; one
  permanent decision per result. Screening status: No match / Pending review / True match / False match.
- **Daily re-screening**: once a day (and after a stop or sleep, on the next pass) the name of every approved
  customer is re-screened against the newest lists. A false match decided earlier for the same customer and an
  unchanged list entry is carried forward, labelled as such; a changed list entry or a true match needs a fresh
  decision. Compliance Officers get a notification when a customer newly shows a potential match.
- **CDD link**: "Screen this customer" on each case (uses the name stored in the case); the status is shown on the case,
  in reports (screening column) and in the report downloads. Approval of a case is not blocked.
- **Master Configurer**: sanctions-list status and "check now"; match threshold and lowest score per firm (defaults 85% and 60%).
- (0.5.0 shipped with the UN list only; the UAE list was added in 0.5.1 above.)

## 0.4.0 — Reports module (M13), owner request 19 Nov 2026

- **Customer report by date range**: every case with customer number, name, case created date and time, first
  submission, CDD approved date and time and approver, phone, e-mail, revisions, status and the screening column.
  Range on case created date or CDD approved date; optional status and customer-type filters.
  Export to **Excel** (real date cells, filter row, report-info sheet) and **PDF**.
- **Customer detail report**: one customer's complete record (all answers, documents, revisions, case audit trail with
  comments, and archive items when M10 is on), as a screen, **Excel** (5-6 sheets) and **PDF**.
- **Search** by customer name, customer number, e-mail address or phone number (phone digits match regardless of
  spaces, dashes, "+971" or a leading 0).
- Access follows CDD: a maker's reports cover only their own cases; checker, compliance officer and auditor see the
  whole firm. Enabled per firm by the Master (module M13, "Compliance Dashboard / Reports").
- **Screening result is NOT AVAILABLE**: it needs the Sanctions Screening module (M02), which does not exist. Reports
  say so in every row and never show a true/false match until M02 supplies real results.

## 0.3.0 — CDD workflow and archive access (owner feedback, 16 Nov 2026)

- **Comment on submission.** The maker can add a free-text comment when submitting; reviewers could already comment
  when approving, returning or rejecting. All comments appear in the case audit trail.
- **Case audit trail in plain words**, always visible on the record: Case Created, Submitted / Resubmitted for
  Approval by Maker, Returned by Approver, Rejected by Approver, Approved by Checker (with the level on multi-level
  routes), Amendment Started by Maker — each with date, person, revision and comment. Operational events (draft
  saved, document attached or opened) are no longer listed there; they remain in the firm's system audit log.
- **Download as PDF.** Once a case has been submitted for the first time, anyone who can open it can download the
  shown revision as a PDF: record details, all answers, the document list and the case audit trail.
- **Submit for approval moved** to the bottom of the record, under the comment box.
- **Documents lock on submission.** A document that was part of a submitted revision can never be removed. After a
  return the maker can attach more; new ones can be removed only until they are submitted.
- **Archive opened to makers and checkers.** View and Download for everyone with CDD access, following CDD
  visibility (a maker sees the archived documents of records they created or revised; checker, compliance officer
  and auditor see the whole firm). Administration stays with the Compliance Officer. Nobody can delete.
- Dependency added: `pdfkit` (PDF generation).
- **Firm audit page** no longer lists routine operational events (draft saves, document uploads and views, PDF
  exports, archive item copies and views). They are still recorded in the append-only log.

## 0.2.1 — CDD form usability (owner feedback, 16 Nov 2026)

- **Dates** are chosen from Day / Month / Year lists (years back to 1900) instead of the browser calendar. A date field
  can be marked "Past dates only" in the form builder; the lists then stop at today and the server refuses future dates.
  Set on date of birth and date of incorporation in the demo templates. The server now also refuses impossible dates.
- **Money amounts**: a number field can be marked "Money amount"; commas appear while typing and two decimals are
  filled in on leaving the field (1,234,567.50). Stored as a plain number. Set on the expected yearly value field.
- **Plainer wording** in the demo templates (published as version 2): the business-relationship section and its
  purpose question, the enhanced due diligence section, ownership notes and additional enquiries, each with an example.
- Records started on template version 1 keep the version-1 wording and rules; new records use version 2.

## 0.2.0 — M10 Document Retention / Archive added

**Firm (Compliance Officer; Read-only Auditor can view lists)**
- Approved CDD evidence is copied automatically into an encrypted local test archive when a record is approved.
- "Archive approved documents now" migrates records approved earlier; every run shows checked / archived /
  already archived / failed. Each copy is verified against the checksum recorded by CDD before it counts.
- Archive list with retention class, retain-until date and status (retained, on legal hold, retention period ended).
- Open an archived file (decrypted, integrity-checked, access audited).
- Legal holds per customer, with reasons, and release.
- Integrity check of the whole archive; archive index download (CSV).

**Master Configurer**
- M10 can be enabled per organization.
- Retention years and start event per document class (default 10 years from CDD approval, "not legally reviewed").
- Mapping of CDD document categories to retention classes. The vendor never sees archived items.

**Platform**
- Versioned domain event `cdd.approved.v1`; contract `CddEvidence.v1`. M01 runs unchanged with M10 off.

**NOT IMPLEMENTED in M10:** cloud storage, deletion, bundle export, key rotation, object versioning, archiving of the
CDD form itself. See `KNOWN_LIMITATIONS.md`.

# 0.1.0 (first test version, M01 only)

## Implemented

**Vendor / Master Configurer**
- Secure sign-in; master account created by a bootstrap script with a generated password (none in source).
- Organizations: create, edit, disable; sector and jurisdiction labels.
- Module entitlements per organization, enforced by the API. Only M01 can be enabled.
- CDD form builder: sections, repeatable sections with min/max entries, fields (text, long text, number, date,
  select, multi-select, yes/no, e-mail, country, document reference), required flags, help text, limits, ordering,
  deprecated fields, document categories; preview with test-data validation; **publish new immutable version**.
- Approval route editor (1–5 sequential levels by role), versioned.
- User onboarding with one-time temporary passwords; role assignment; disable; password reset.
- Configuration history with actor, time and previous/new values.

**Firm**
- Sign-in, forced change of temporary passwords, change password.
- CDD dashboard with status counts, search and paging; maker sees own records.
- New CDD from the active template (individual / company); customer number `CUS-<year>-<nnnnnn>` per firm.
- Draft editing with save, server validation, repeatable related parties, privacy notice.
- Attachments (PDF, JPG, PNG, DOCX, XLSX ≤ 10 MB) with category, optional related party and document date;
  storage location shown; SHA-256 recorded; access audited.
- Submit (validated, frozen revision) → approval tasks and in-app notifications.
- Checker / Compliance Officer: approve, return with reason, reject with reason; internal notes.
- Returned records revised as a new revision; approved records read-only; amendments via new revision.
- Revision history, decision timeline, per-record audit history; firm audit trail for auditor / compliance officer.
- Delegated user administration for the Firm Admin.

**Platform**
- Tenant isolation on every request; role checks on the server; CSRF protection; scrypt password hashing.
- Append-only, hash-chained audit log; database triggers protecting frozen revisions, published templates,
  decisions and audit events.
- Versioned outbound contract `CddProfile.v1`.

## Visible but NOT IMPLEMENTED

Tabs for M02 Sanctions Screening, M03 Customer Risk Assessment, M04 PEP / Adverse Media, M05 Periodic Review,
M06 Alerts & Investigations, M07 SAR / STR Preparation, M08 Regulatory Reporting, M09 Policies & Procedures,
M10 Document Retention / Cloud Archive, M11 Training Register, M12 Enterprise-Wide Risk Assessment,
M13 Compliance Dashboard, M14 Compliance Governance. Each shows "Under development"; none has any function or data.

## Not implemented / out of scope

See `KNOWN_LIMITATIONS.md`. In short: no screening, no risk scoring, no reporting, no cloud storage, no billing,
no MFA, no e-mail, no malware scanning, no encryption at rest, no legal review, no production readiness.
