# Known limitations

This is a prototype for testing with synthetic data. None of the items below is a hidden defect; each is a stated boundary.

## Legal and regulatory — NOT VERIFIED

- No legal or regulatory review has taken place. Nothing here is a claim of compliance with UAE AML/CFT/CPF requirements.
- The two demo templates are synthetic. They are not a regulator-certified or legally reviewed CDD questionnaire.
- Sector and jurisdiction are labels only; no sector- or jurisdiction-specific rule exists in the system.
- M10 retention periods are configured values. The 10-year default is an editable starting point chosen by the owner,
  **not** a verified legal rule, and every class is shown as "not legally reviewed" until someone marks it.

## Not implemented

- Modules M02–M09 and M11–M14 (`NOT_IMPLEMENTED`). Their tabs are placeholders. No sanctions, PEP or adverse-media screening is
  performed, and no risk score, rating or SDD/EDD classification exists anywhere.
- E-mail, SMS and push notifications (in-app only).
- Multi-factor authentication, single sign-on, self-service password recovery (an administrator resets passwords).
- Conditional field logic (show/require a field depending on another answer).
- Organization approval of template changes before publishing (owner decision D-07: not required).
- Parallel approval steps; per-user (rather than per-role) approver assignment; SDD/EDD-specific routes.
- Discarding an amendment draft; re-opening a rejected record (rejection is final by decision D-06).
- Word export of CDD records, billing, desktop and mobile apps.
- **CDD PDF:** Latin text only. Arabic and other non-Latin characters are replaced by "?" (the PDF says so); the
  record in the system keeps the original text. Attached files are listed, not embedded. Internal reviewer notes
  are not included. The PDF is not signed and is not a regulatory filing format.
- Workflow comments are free text and are shown to everyone who can open the case; do not put information there
  that the maker should not see (use internal reviewer notes for that).

## Security limits of the prototype

- **No malware scanning** of uploads. Files are restricted by extension and leading file signature and capped at 10 MB only.
- **No encryption at rest**: the SQLite file and the documents folder are ordinary files. Protect the machine and its disk.
- **No HTTPS** built in. By default the app listens on `127.0.0.1` (this machine only). If exposed on a network with
  `HOST=0.0.0.0`, traffic is unencrypted unless a TLS reverse proxy is placed in front (then set `COOKIE_SECURE=1`).
- Sign-in throttling is in memory and resets on restart.
- The audit log is append-only and hash-chained inside the same database. Someone with file-level access to the
  database could still replace the whole file; it is not an independently tamper-evident archive.
- No penetration test has been performed.

## Temporary public link (Cloudflare quick tunnel)

- Owner decision of 16 November 2026: the prototype may be reached through a temporary public HTTPS link that
  forwards to the app on this laptop. Data and documents stay on the laptop, but all traffic passes through
  Cloudflare's network, and the link works only while the laptop, the app and the tunnel are running.
- The address is random and changes every time the tunnel is restarted. Quick tunnels have no uptime guarantee.
- Anyone who has the link reaches the sign-in page. Protection is the account password only: no MFA, no IP
  restriction, no penetration test. Synthetic data only.
- Owner decision of 16 November 2026: all six demo accounts, including the Master Configurer, were set to one
  shared, easily guessed password with `server/scripts/set-demo-password.ts` (bypasses the 12-character policy).
  While the public link is up, anyone who has the link and an account e-mail can sign in. Synthetic data only;
  re-run `npm run reset-demo -- --yes` and `npm run seed-demo` to return to random passwords.
- Sign-in through the public link itself was **NOT VERIFIED** during the build (only page load, refusal of
  unauthenticated API calls and refusal of a wrong login were checked through the link).

## M03 Customer risk assessment

- **The rules are the owner's instructions, not a validated or legally reviewed risk model.** No weights or scores exist; the rating is a
  rule-based classification. Section 1 High with no override becomes Medium by instruction, which lowers a High.
- **High-risk countries** start from the FATF lists of 30 October 2026 and are never updated automatically; the Master must refresh them.
  "High-risk" is not an official UAE list. The seven sanctioned countries were given by the owner.
- **Submitted or approved CDD is assessed (never a draft).** Cases on forms without the risk fields are "Incomplete" (strictest route) until corrected and resubmitted; no
  default or guess is used. The answers (PEP, adverse news, cash, flows) are the maker's own statements: no PEP or adverse-media screening exists.
- **Routing only.** Restricted and Prohibited cases need the Business Head and then the Compliance Officer, but nothing is blocked: Prohibited can still be approved if both approve. The routes are the owner's starting mapping, not a reviewed policy. There is no override, no risk-assessment PDF,
  no periodic recalculation (only on approval, on a TRUE match, and on request), and no automatic reassessment when a country list is edited (the
  next assessment uses it; earlier ones keep the lists they used).
- The risk rating appears in reports as the latest stored assessment; a report is a snapshot and does not trigger an assessment.
- Related parties (directors, owners) are not rated; only the customer's own answers count. Companies use country of incorporation and country of operation.
- The risk roles must be set on the form fields by the Master Configurer; a form without them leaves assessments incomplete.

## M02 Sanctions screening

- **Two lists are screened**: the UN Security Council Consolidated List and the UAE Local Terrorist List. Every result names the
  lists it covered; if one could not be loaded, the result says so and "no match" does not cover it. No other list is screened.
- **UAE list source.** The EOCN publishes the list as a legacy Excel (.xls) file with Arabic headers; the application finds the
  current download link on the EOCN page and reads the sheets of listed individuals, organizations and entities by their Arabic
  titles and headers. The EOCN has not documented this file as a feed, its terms of use for automated access were NOT FOUND,
  and it announces updates by e-mail alert (not a feed). If the layout or page changes, the hourly check fails visibly and the
  last good version stays in use. Entry references (IND-n, ORG-n, ENT-n) come from the file's row numbers; if the EOCN renumbers
  rows, earlier false-match decisions are not carried forward and are asked again (safe, but noisy).
- The UAE file gives a date of birth as text such as "1/1/65"; only the year is used, with two-digit years read as 19xx unless
  that would be in the future.
- **UN list source.** From the address the UN publishes for its consolidated XML. The UN has moved that
  file behind a redirect to a short-lived location and names the target "legacy"; the UN may change or retire this
  format, in which case the hourly check fails visibly and the last good version stays in use.
- **Matching is a name-similarity heuristic, not validated.** The percentage is not a probability. The algorithm folds
  case, accents, punctuation, articles (al-, el-) and a small table of common Arabic-name spellings, then compares word
  by word (Jaro-Winkler). It does **not** transliterate between Arabic and Latin script, does not use phonetic
  dictionaries, and will miss unusual spellings and surface unrelated common names (for example "Abdul Rahman").
  A firm must test thresholds on its own examples before relying on them.
- Hourly refresh and daily re-screening run only while the application is running. After a stop or sleep, the next pass
  (within 5 minutes of starting) catches up. There is no alert when the application has not been running.
- The SheetJS library is installed from SheetJS's own download site and pinned to one version; it is not covered by the npm registry's
  audit. It parses an untrusted file from the internet: the download is size-capped (40 MB) and rows are capped, but no malware or
  fuzz testing was done.
- Re-screening covers customer names only (individuals and companies as entered); it does not use dates of birth,
  related parties, directors or beneficial owners.
- A matched person is not the end of the process: freezing, reporting and notification duties are outside this system.
- No PEP or adverse-media screening exists (that is M04).
- A screening result is only as current as the stored list version shown on it.

## M13 Reports

- The screening column shows the latest M02 result for firms that have M02 enabled ("Not available" otherwise, "Not screened" if never screened). It covers the UN and UAE lists, as named on each result; see the M02 limitations.
- No dashboard charts or KPIs (the rest of M13), no scheduled or e-mailed reports, no saved report definitions.
- Name, phone and e-mail come from the case's answers by field type / field id (see DECISIONS); a template without
  such fields produces blank cells and cannot be searched on them. Related parties' names and contacts are not searched.
- Reports are computed on request over the firm's cases in memory: fine for a demo or small pilot, not tested with
  tens of thousands of cases. Search is a simple "contains" match (no fuzzy or Arabic transliteration matching).
- The PDF shows Latin text only (other characters become "?"); the Excel export keeps the original text.
- Report files are generated on demand and not stored; each download is a fresh snapshot.

## M10 Document Retention / Archive

- **Not a cloud archive.** The only store is an encrypted folder on the machine running the app (`data/archive`).
  A cloud connector is NOT IMPLEMENTED; provider, hosting country and key ownership are undecided.
- **Not a durable 10-year archive.** It lives on one laptop disk with no backup, replication or write-once storage.
- **Encryption key on the same machine.** By default the key file sits beside the data folder, so encryption protects
  against someone who obtains only the archive folder, not someone who has the whole machine. `ARCHIVE_KEY_FILE` can
  move the key to another disk. Losing the key makes the archive unreadable. No key rotation.
- **No deletion** (owner decision): items past their retention date are only flagged. Because nothing can be deleted,
  a legal hold is a recorded flag and does not yet block anything. Verified deletion: NOT IMPLEMENTED.
- **Only CDD evidence documents are archived.** The CDD form itself is not exported into the archive, and there are no
  risk-assessment PDFs (M03 does not exist), so the "CDD forms" and "Risk assessment" classes stay empty.
- Retention can start only from CDD approval or document upload. Other triggers (for example end of the business
  relationship) are NOT IMPLEMENTED because no module records them.
- A retention-rule change does not recalculate documents already archived.
- End-of-contract export provides an index (CSV) only; exporting the files as a bundle is NOT IMPLEMENTED.
- Object versioning is NOT IMPLEMENTED: each document is archived once and never replaced.
- Originals remain in `data/documents`; archiving adds a second copy on the same machine.
- Files are held in memory while being encrypted (acceptable at the 10 MB upload limit).

## Storage (mode C)

- Documents and data exist only on the machine running the app. There is **no backup** unless you back up the
  `data/` folder yourself (stop the app first, copy the whole folder). This is not a managed long-term archive.
- Users on other machines reach documents only through this application while it is running and reachable.
- Removing a document from a draft unlinks it; the file itself is kept on disk (soft removal).

## Other

- A returned record can be revised only by the maker who submitted it; there is no reassignment.
- One template per customer type per organization.
- Search covers the customer number and fields the configurer marked "show in list" only.
- Viewing a PDF inside the browser tab was **NOT VERIFIED** (the test browser used during the build has no PDF
  viewer and downloaded the file instead). Serving the file byte-for-byte and inline image display were verified.
- Single server process; SQLite. Suitable for a demo and a small pilot, not sized or tested for load.
- Tested on Windows 11 with Node.js 24.19 and a Chromium-based browser. Other operating systems and browsers: NOT RUN.


## Added in 0.8.0

- AI features (document reading, auto-fill, adverse media) are NOT usable until ANTHROPIC_API_KEY is set; they have not been run against real documents in this build, only against a mocked client in tests. Accuracy must be validated on the firm's own documents before reliance.
- Adverse-media results are leads from a web search, not proof, and may miss or mis-attribute articles.
- No IBM country-risk data is included; Amazon Bedrock is not implemented.
- The sanctioned-bank list and the Sudan/Cuba currency rows are starter policy, not verified law.
- The free quick tunnel address changes every restart; the app is prototype-grade and not hardened for public internet use.
- The SAR/STR Word file is a working draft in goAML layout, not the goAML XML, and nothing is sent to the FIU.
