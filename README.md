# AML-in-a-Box — prototype (Master Configurer + M01 CDD + M10 Archive)

A runnable, local, web-based test version: vendor **Master Configurer** portal, organization setup,
users/roles, module entitlements, **Module 01 — Customer Due Diligence** with a configurable form builder
and maker–checker approval, and **Module 10 — Document Retention / Archive** (encrypted local test archive,
retention rules, legal holds; cloud storage NOT IMPLEMENTED). Modules M02–M09 and M11–M14 appear as clickable
tabs that say *Under development* and do nothing.

> **Synthetic data only.** This prototype is not legally reviewed and not production-ready. Do not enter real
> personal data or upload real identity documents. See `docs/KNOWN_LIMITATIONS.md`.

## Prerequisites

- Windows, macOS or Linux
- Node.js **24 or newer** (uses Node's built-in SQLite and TypeScript support; no database to install)

## Commands (run from this folder)

| Purpose | Command |
|---|---|
| Install dependencies (first time) | `npm run setup` |
| Build the web UI (first time, and after UI changes) | `npm run build` |
| Create the demo firm, templates and users | `npm run seed-demo` |
| **Start** | `npm start` then open <http://localhost:4000> |
| **Stop** | press `Ctrl+C` in the window running `npm start` |
| Run the automated tests | `npm test` |
| Type-check | `npm run typecheck` |
| Reset the demo (deletes everything in `data/`) | stop the app, then `npm run reset-demo -- --yes`, then `npm run seed-demo` |
| Create only the Master Configurer (no demo firm) | `npm run bootstrap-master` |

## Signing in

`npm run seed-demo` generates a random password for every demo account and writes them to
**`data/demo-credentials.txt`** (git-ignored, on this machine only). No password exists in the source code.

| Account | Role | What to try |
|---|---|---|
| `master@vendor.test` | Master Configurer (vendor) | Organizations, entitlements, form builder, approval route, users, configuration history |
| `admin@demo-realty.test` | Firm Admin | Manage the firm's users and roles |
| `maker@demo-realty.test` | CDD Maker | Create a CDD, attach documents, submit |
| `businesshead@demo-realty.test` | Business Head | First approval level for Restricted / Prohibited cases (when risk routing is on) |
| `checker@demo-realty.test` | CDD Checker | "My approval tasks": approve / return / reject |
| `officer@demo-realty.test` | Compliance Officer | Also an approver on the demo route; firm audit trail; M10 archive (migrate, open files, legal holds, integrity check) |
| `auditor@demo-realty.test` | Read-only Auditor | View records, history, the firm audit trail and the M10 archive list (cannot open files) |

Users created through the UI receive a one-time temporary password and must change it at first sign-in.
Use two browser profiles (or one normal and one private window) to be maker and checker at the same time.

## Demo walkthrough

1. **Master**: Organizations → *Demo Realty LLC (SYNTHETIC)* → *Open form builder* → add a field → *Publish new version*.
2. **Maker**: *+ New individual CDD* → fill the form → attach an *Identity document* and a *Proof of address* → *Submit for approval*
   (try submitting early to see validation).
3. **Checker**: *My approval tasks* → open the record → *View* a document → type a comment → *Return for amendment*.
4. **Maker**: open the record, correct it, *Submit for approval* (this creates revision 2; revision 1 stays intact).
5. **Checker**: *Approve*. Open *Audit history* and *Revisions* on the record.

### M10 archive walkthrough

1. **Master**: open the organization → *Module entitlements* → *Enable* M10. Under *M10 · Retention rules*, set years and
   start event per class and map each CDD document category to a class.
2. **Maker / Checker**: create and approve a CDD with documents (as above). Its documents are archived automatically.
3. **Compliance Officer**: *Document archive* → see the archived files, retain-until dates and the run report →
   *Archive approved documents now* (picks up records approved before M10 was enabled) → *Run integrity check* →
   place and release a *Legal hold* → *Download archive index (CSV)*.

## Temporary public link (optional)

Lets testers outside this laptop reach the app over HTTPS while it is running here. Synthetic data only; see
`docs/KNOWN_LIMITATIONS.md`.

1. Make sure `.env` contains `COOKIE_SECURE=1`, then start the app: `npm start`
2. In a second terminal: `cloudflared tunnel --url http://127.0.0.1:4000`
3. Share the `https://….trycloudflare.com` address it prints. The address changes on every restart.
4. Press Ctrl+C in that terminal to take the link offline.

## Where data lives

Everything is in the `data/` folder on the machine running the app (override with `AML_DATA_DIR`):
`data/aml.db` (SQLite database), `data/documents/` (attached files), `data/archive/` (M10 encrypted archive copies)
and `data/archive-key.bin` (the archive encryption key; set `ARCHIVE_KEY_FILE` to keep it on another disk).
Back up the key together with the archive: without it the archived files cannot be read. Nothing is sent to any cloud service.
To let other PCs on an office network use it, start with `HOST=0.0.0.0` — only on a trusted network, and note that
plain HTTP is unencrypted (see limitations).

## Documentation

`docs/DECISIONS.md` · `docs/ARCHITECTURE.md` · `docs/MODULE_CONTRACTS.md` · `docs/API.md` ·
`docs/KNOWN_LIMITATIONS.md` · `docs/TEST_REPORT.md` · `docs/RELEASE_NOTES.md` · `docs/NEXT_MODULE_QUESTIONS.md`
