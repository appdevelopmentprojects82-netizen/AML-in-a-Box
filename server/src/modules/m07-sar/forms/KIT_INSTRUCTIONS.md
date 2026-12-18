# Build six UAE DNFBP forms and Word export

Read this entire package before coding. Inspect the existing AML app, reuse its framework, permissions, database conventions, audit service and design system. Implement the working forms and export button, migrations and tests. Keep the existing case workflow intact. Do not send real case data to a model. Use synthetic fixtures only.

## Contract

- Use fields.json as the ordered UI definition. Each root key is a report code and maps to CODE.docx. Use section titles verbatim. An empty repeat string means fields live at the payload root. Otherwise store an array of objects under the repeat key. Support add, edit, reorder and remove. Preserve a stable internal row ID. For example, parties[0].name maps to {{parties.name}}. Keep identifiers as strings. References must resolve to the same case.
- Use date pickers, UAE local timestamps with offset, decimal strings without binary rounding, multiline text and searchable official indicator codes. Load current code lists from approved configuration. Distinguish unknown, unavailable with reason, and inapplicable. Never silently equate blanks with zero. Derive AED equivalents from original units and documented rates. Reconcile totals without double counting, including mixed payments. Keep user-entered and calculated figures separate.
- Save versioned drafts. Record report code, template version 1.0, rule version and source, case ID, author, reviewer and timestamps. Apply server-side entity isolation, role controls, encryption and audit. Separate attachment storage from the document index. Scan files, restrict downloads, keep PII out of logs and prevent customer-facing disclosure. Route potentially privileged work to authorised legal review before collecting protected content. Keep privileged notes out of these documents.
- Provide Export to Word on each saved report. Recheck access on the server, load the selected saved revision, and populate its ORIGINAL template. Return the DOCX bytes as an attachment with the correct MIME type and a sanitised filename using code, opaque case ID and version. Keep masters immutable. Do not reconstruct tables from HTML. Retain fonts, colours, margins, headers, footers, page breaks and section order. Let content paginate naturally. Export the internal record including the control section. This is not a regulator-ready attachment or an electronic submission. Never mark submitted on export. Record actual FIU acknowledgement separately.
- export.py is a working reference using python-docx. Call render(code, payload) for bytes or run python export.py STR case.json report.docx with a new output path. Run python test_export.py. Port to the existing stack if needed. Clone the complete two-column table for each repeated record in order. Each placeholder is one Word run. Preserve styling and escape XML. A dash represents missing display data only. The renderer does not validate compliance. For drafts set workflow to Draft before rendering. Show validation warnings separately.
- Test access denial, missing documents, repeated parties, multilingual names, long text, zero, exchange rates, boundary values, revisions and immutable masters. Compare populated files visually in Word. Fail on schema mismatch. Return code changes and test results.

## Rules to configure with the compliance owner

These are business prompts, not an exhaustive list of live portal fields. Allow incomplete drafts. For review, check entity, case, date, officer, party details where available, filing basis, document index and applicable blocks below. Escalate gaps immediately. Do not delay a legally required report or sanctions measure for an optional field, a reviewer queue or a missing document. Never automatically freeze, release, file or determine privilege. Verify current supervisor circulars, portal validation and deadline rules before deployment.

| Code | Conditional validation and routing |
| --- | --- |
| SAR | Capture suspicious conduct and chronology, including attempted activity. If specific reportable transactions exist, prompt for STR review. |
| STR | Require a transaction record for identified movements, including status, parties, dates, values and available fund flows. Describe the grounds for suspicion separately from factual observations. |
| CNMR | For a confirmed applicable designation capture list entry, substantiated identifiers, full matched name, ID evidence, action and timestamp. For assets require value and proof. If service rejected describe it. Record no current holdings explicitly when relevant. Review five years of historical dealings including closed relationships. |
| PNMR | For unresolved potential matches require comparison, unresolved reasons, full name, available identity evidence, suspension details and value with proof where applicable. Document rejected services and historical dealings. Escalate for EOCN direction. Keep any later CNMR linked. |
| DPMSR | FIU guide p. 6 identifies individual resident and non-resident cash transactions from AED 55,000 equivalent and company or entity cash or wire transactions from AED 55,000. Review linked dealings. Distinguish the statutory cash scope test from the sector filing instructions. Verify current sector circulars before enabling automatic triggers. |
| REAR | Verify reporter scope and freehold purchase or sale. Independently test cash totalling AED 55,000 or more across single or multiple payments, any direct virtual asset consideration, and any portion converted from OR to virtual assets. Use the conversion field for both directions and document the direction. Do not apply the cash threshold to virtual assets. |

For all sectors, assess suspicion independently of threshold reports. Never impose a minimum amount on suspicion. Route legal work under the correct regulator. Article 18(2) is fact-specific. Apply the MOET layout to other supervisors only as an internal format unless separately required. For DPMS capture merchandise and invoice evidence. For property capture title, agreement and payment chain. For lawyers capture only disclosable instructions and services. For auditors and corporate providers capture supporting accounting entries, ownership and control as relevant.

## Regulatory sources

- [MOET DNFBP Guidelines, March 2026, §10.9.1](https://www.moet.gov.ae/documents/20121/465917/DNFBP%2BGuidelines%2B-%2BMarch%2B2026.pdf#page=64)
- [Cabinet Resolution 134/2025, Article 18](https://rulebook.centralbank.ae/en/rulebook/article-18-16)
- [Ministry of Justice guide for legal practices, reporting and confidentiality](https://www.moj.gov.ae/assets/2f9be1b3/guideline-for-law-firms-and-legal-consultancy-offices-on-combating-money-laundering-639069438392780227.aspx#page=43)
- [EOCN targeted financial sanctions guidance, paragraphs 45–48 and 53–54](https://www.sca.gov.ae/assets/90168059/tfs-guideline-en.aspx)
- [UAE FIU report types, page 6](https://uaefiu.gov.ae/media/adperv4o/different-types-of-reports-on-goaml-v1-2-29-apr-2024.pdf#page=6)
- [UAE FIU real estate guide](https://www.uaefiu.gov.ae/media/sr2lwuo2/7-goaml-web-real-estate-activity-report-v1-1-20-07-2022.pdf#page=4)
