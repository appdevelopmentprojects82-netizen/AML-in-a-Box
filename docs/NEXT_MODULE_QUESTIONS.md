# Questions and dependencies before the next module

No further module has been started. Choose the next module first; then the matching questions below need answers.

## Whichever module comes next

1. Confirm or amend the unconfirmed implementation choices listed in `DECISIONS.md`.
2. An in-process event mechanism now exists (`cdd.approved.v1`). Which further CDD events should be published
   (submitted, amended, rejected)?
3. Does the prototype stay on one laptop, or move to an office server / hosted test server? (Affects HTTPS, backups, MFA.)
4. Real CDD field lists and mandatory documents per customer type and sector, to replace the synthetic templates.

## If M03 Customer Risk Assessment

- Approved risk factors, weights, thresholds and rating bands; who signs them off.
- Whether reviewers may override a rating, with what authority and justification.
- Which rating maps to which approval route (SDD / standard / EDD), kept separate from the numeric score.
- When a rating is recalculated (on approval, on amendment, on a schedule) and whether old ratings are kept.
- Content and layout of the risk assessment PDF.

## Open items left in M02

- **UAE Local Terrorist List:** done in 0.5.1 (hourly download from the EOCN site). Still open: written confirmation from the EOCN
  that hourly automated downloads of the file are permitted and whether a machine-readable update feed exists.
- Confirmation of the defaults in DECISIONS.md (roles, 85% / 60%, optional CDD link).
- Whether the EOCN's terms allow hourly automated downloads, and whether a notification feed exists.
- Validation of the matching on the firm's own sample names (including Arabic names) before use.

## Original M02 questions (for reference)


- Authoritative sources and permitted access method for the UN Consolidated List and the UAE Local Terrorist List; update frequency.
- Matching approach, threshold policy, and how results below a threshold are still surfaced.
- Handling of Arabic and transliterated names; what evidence of a screening must be stored.
- Whether screening is manual (search tab) only, or also triggered from CDD submission.

## Open items left in M10 (built as a local test archive)

- Cloud provider, hosting country, encryption and key ownership, before any cloud connector is written.
- Whether and how deletion after expiry should work, and who approves it.
- Legally reviewed retention periods and start triggers per document class.
- Confirm the unconfirmed M10 choices in `DECISIONS.md` (who may act, originals kept, hold scope).

## If M07 SAR / STR Preparation

- Approved Word template and field mapping; who may see a draft; approval steps.
- Confirmation of the current goAML process and accepted formats (must come from the authority's own documentation).

## If M09, M11, M12, M13 or M14

- The firm's own approval chains, schedules and report content for each; none is defined yet.
