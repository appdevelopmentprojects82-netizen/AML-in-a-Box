import { toCountryCode } from '../m16-docreader/extract.ts';
import { Router } from 'express';
import type { Request, Response } from 'express';
import { all, now, one, run, tx } from '../../platform/db.ts';
import { audit } from '../../platform/audit.ts';
import { requireRole } from '../../platform/auth.ts';
import { bad, currentUser, int, notFound, oneOf, str, tenantOf } from '../../platform/http.ts';
import type { Deps } from '../../platform/http.ts';
import { getCddIdentityV1, getCddRiskInputsV1, listCddReportRowsV1, visibleCddCustomersV1 } from '../m01-cdd/contracts.ts';
import { countryName } from '../m03-risk/rules.ts';
import { jobStates } from './jobs.ts';
import { adverseMediaOf, allAdverseOutcomes, runAdverseMedia } from './adverse-media.ts';
import { buildScreeningPdf } from './screening-pdf.ts';
import { aiStatus } from '../../platform/ai.ts';
import { listStatus, recentRefreshLog, refreshAllLists } from './lists.ts';
import { DEFAULT_FLOOR, DEFAULT_THRESHOLD, decideHit, runScreening, settingsFor, statusOf } from './screening.ts';
import type { ScreeningStatus } from './screening.ts';

const STATUSES: ScreeningStatus[] = ['NO_MATCH', 'PENDING_REVIEW', 'TRUE_MATCH', 'FALSE_MATCH'];

/** Firm-side M02 API. Everything is scoped by the tenant taken from the session. */
export function sanctionsRoutes(deps: Deps): Router {
  const { db } = deps;
  const r = Router();
  const anyRole = requireRole('CDD_MAKER', 'CDD_CHECKER', 'BUSINESS_HEAD', 'COMPLIANCE_OFFICER', 'READ_ONLY_AUDITOR');
  const screenRoles = requireRole('CDD_MAKER', 'CDD_CHECKER', 'COMPLIANCE_OFFICER');
  // The people who run screenings also record the true / false match decision for each result (their name and the reason are kept).
  const officer = screenRoles;
  r.use(anyRole);

  const names = (orgId: string) => new Map<string, string>(all(db, 'SELECT id, display_name FROM users WHERE org_id = ?', orgId).map((u) => [u.id, u.display_name]));
  const canSee = (res: Response, s: any): boolean => {
    const user = currentUser(res);
    const vis = visibleCddCustomersV1(db, s.org_id, user);
    if (vis === 'ALL') return true;
    return s.run_by === user.id || (!!s.customer_id && vis.has(s.customer_id));
  };
  /** May the caller CHANGE a decision on this screening? The maker of the case, while it is a draft or was referred back; for a stand-alone screening, the person who ran it. */
  const amendable = (res: Response, s: any): boolean => {
    const user = currentUser(res);
    if (!s.customer_id) return s.run_by === user.id;
    const ident = getCddIdentityV1(db, s.org_id, s.customer_id);
    return !!ident && user.roles.includes('CDD_MAKER') && ['DRAFT', 'AMENDMENT_DRAFT', 'RETURNED_FOR_AMENDMENT'].includes(ident.status);
  };
  const summary = (s: any, nm: Map<string, string>) => ({
    id: s.id, subjectName: s.subject_name, subjectType: s.subject_type, customerNumber: s.customer_number, customerId: s.customer_id ?? null, trigger: s.trigger_type,
    runBy: s.run_by ? nm.get(s.run_by) ?? 'user' : 'system (daily re-screening)', runAt: s.run_at, status: statusOf(db, s.id),
    potential: one(db, "SELECT COUNT(*) AS n FROM m02_hits WHERE screening_id = ? AND band = 'POTENTIAL'", s.id).n as number,
    belowThreshold: one(db, "SELECT COUNT(*) AS n FROM m02_hits WHERE screening_id = ? AND band = 'BELOW_THRESHOLD'", s.id).n as number,
    listsMissing: JSON.parse(s.lists_missing) as string[],
  });
  /** Only matches of 80% or more are ever shown or exported. */
  const DISPLAY_MIN_SCORE = 80;
  /** Country codes from a nationality typed as text ("Pakistan", "India / United Kingdom"). */
  const codesOf = (v: unknown): string[] => (typeof v === 'string' ? v.split(/[\/,;]| and /i).map((x) => toCountryCode(x.trim())).filter((x): x is string => !!x) : []);
  const detail = (s: any, canAmend = false) => {
    const nm = names(s.org_id);
    const hits = all(db, `SELECT h.*, e.entry_type, e.primary_name, e.names, e.birth_text, e.nationalities, e.committee, e.listed_on, e.comments,
                                 d.decision, d.reason, d.actor_id, d.decided_at, d.carried_from
                            FROM m02_hits h LEFT JOIN m02_list_entries e ON e.id = h.entry_id LEFT JOIN m02_current_decisions d ON d.hit_id = h.id
                           WHERE h.screening_id = ? AND h.score >= ? ORDER BY h.score DESC, h.rowid`, s.id, DISPLAY_MIN_SCORE).map((h) => {
      const w = h.watch_snapshot ? JSON.parse(h.watch_snapshot) : null;
      return {
      id: h.id, source: h.source, ref: h.ref, matchedName: h.matched_name, matchedKind: h.matched_kind, score: h.score, band: h.band, birthYearMatch: h.birth_year_match,
      entry: w
        ? { entryType: 'INDIVIDUAL', primaryName: w.name, allNames: [w.name], birthText: w.dateOfBirth ? [w.dateOfBirth] : [], nationalities: w.nationality ? [w.nationality] : [], committee: null, listedOn: String(w.createdAt ?? '').slice(0, 10) || null,
            comments: `${w.restriction === 'PROHIBITED' ? 'PROHIBITED' : 'RESTRICTED'} on the firm's internal watchlist. Reason: ${w.reason}`, watch: w }
        : { entryType: h.entry_type, primaryName: h.primary_name, allNames: (JSON.parse(h.names) as any[]).map((n) => n.name), birthText: JSON.parse(h.birth_text),
        nationalities: JSON.parse(h.nationalities), committee: h.committee, listedOn: h.listed_on, comments: h.comments },
      decision: h.decision ? { decision: h.decision, reason: h.reason, by: h.actor_id ? nm.get(h.actor_id) ?? 'user' : null, at: h.decided_at, carriedForward: !!h.carried_from } : null,
      history: all(db, 'SELECT decision, reason, actor_id, decided_at FROM m02_decisions WHERE hit_id = ? ORDER BY rowid', h.id).slice(0, -1).map((x) => ({ decision: x.decision, reason: x.reason, by: x.actor_id ? nm.get(x.actor_id) ?? 'user' : null, at: x.decided_at })),
    }; });
    return { ...summary(s, nm), appetite: s.appetite ? JSON.parse(s.appetite) : [], birthYear: s.birth_year, contextNote: s.context_note ?? null, thresholdPct: s.threshold_pct, floorPct: s.floor_pct, listsUsed: JSON.parse(s.lists_used), hits, adverseMedia: adverseMediaOf(db, s.id), canAmend };
  };
  const load = (req: Request, res: Response) => {
    const s = one(db, 'SELECT * FROM m02_screenings WHERE id = ? AND org_id = ?', String(req.params.id), tenantOf(res));
    if (!s || !canSee(res, s)) throw notFound();
    return s;
  };

  r.get('/status', (_req, res) => {
    const orgId = tenantOf(res);
    const roles = currentUser(res).roles;
    res.json({
      ai: aiStatus(), lists: listStatus(db), refreshLog: recentRefreshLog(db, 10), jobs: jobStates(db), settings: settingsFor(db, orgId),
      canScreen: roles.some((x) => ['CDD_MAKER', 'CDD_CHECKER', 'COMPLIANCE_OFFICER'].includes(x)), canDecide: roles.some((x) => ['CDD_MAKER', 'CDD_CHECKER', 'COMPLIANCE_OFFICER'].includes(x)),
      pendingReview: all(db, 'SELECT id FROM m02_screenings WHERE org_id = ?', orgId).filter((s) => canSee(res, { ...one(db, 'SELECT * FROM m02_screenings WHERE id = ?', s.id) }) && statusOf(db, s.id) === 'PENDING_REVIEW').length,
    });
  });

  r.post('/screen', screenRoles, async (req, res) => {
    const name = str(req.body?.name, 'name', { min: 2, max: 200 });
    const subjectType = oneOf(req.body?.subjectType ?? 'INDIVIDUAL', ['INDIVIDUAL', 'ENTITY'] as const, 'subjectType');
    const birthYear = req.body?.birthYear === undefined || req.body.birthYear === null || req.body.birthYear === '' ? null : int(req.body.birthYear, 'birthYear', 1900, new Date().getUTCFullYear());
    const contextNote = typeof req.body?.additionalInfo === 'string' ? req.body.additionalInfo.trim().slice(0, 1000) || null : null;
    const idList = (v: unknown) => (Array.isArray(v) ? v : []).filter((x): x is string => typeof x === 'string').map((x) => x.trim().slice(0, 40)).filter(Boolean).slice(0, 8);
    const id = runScreening(db, { orgId: tenantOf(res), name, subjectType, birthYear, customerId: null, customerNumber: null, trigger: 'MANUAL', actor: currentUser(res), contextNote,
      passportNos: idList(req.body?.passportNos), nationalIds: idList(req.body?.nationalIds), nationalityCodes: codesOf(req.body?.nationality) });
    const nationality = typeof req.body?.nationality === 'string' ? req.body.nationality.trim().slice(0, 100) || null : null;
    await runAdverseMedia(db, { orgId: tenantOf(res), screeningId: id, name, subjectType, birthYear, nationality, contextNote, actor: currentUser(res) });
    res.status(201).json(detail(one(db, 'SELECT * FROM m02_screenings WHERE id = ?', id), amendable(res, one(db, 'SELECT * FROM m02_screenings WHERE id = ?', id))));
  });

  /** Screens a CDD customer by id. The name comes from the case itself, never from the browser. */
  r.post('/screen-customer', screenRoles, async (req, res) => {
    const orgId = tenantOf(res);
    const customerId = str(req.body?.customerId, 'customerId', { max: 60 });
    const vis = visibleCddCustomersV1(db, orgId, currentUser(res));
    const row = (vis === 'ALL' || vis.has(customerId)) ? listCddReportRowsV1(db, orgId).find((x) => x.customerId === customerId) : undefined;
    if (!row) throw notFound();
    if (!row.name.trim()) throw bad('This case has no customer name yet. Fill in the name and save the case first.');
    // What the case already says about the customer (nationality, birth, occupation) is passed on as context, so the public search can tell namesakes apart.
    const ident = getCddIdentityV1(db, orgId, customerId);
    const known = ident ? [
      ident.countries.nationality ? `nationality ${countryName(ident.countries.nationality)}` : '', ident.countries.residence ? `lives in ${countryName(ident.countries.residence)}` : '',
      ident.data.DATE_OF_BIRTH ? `born ${ident.data.DATE_OF_BIRTH}` : '', ident.data.OCCUPATION ? `occupation: ${ident.data.OCCUPATION}` : '',
    ].filter(Boolean).join('; ') : '';
    const contextNote = typeof req.body?.additionalInfo === 'string' && req.body.additionalInfo.trim() ? req.body.additionalInfo.trim().slice(0, 1000) : known || null;
    const id = runScreening(db, { orgId, name: row.name, subjectType: row.customerType === 'COMPANY' ? 'ENTITY' : 'INDIVIDUAL', birthYear: ident?.data.DATE_OF_BIRTH ? Number(ident.data.DATE_OF_BIRTH.slice(0, 4)) : null,
      customerId: row.customerId, customerNumber: row.customerNumber, trigger: 'CDD_CASE', actor: currentUser(res), contextNote,
      passportNo: ident?.data.PASSPORT_NUMBER ?? ident?.data.LICENCE_NUMBER ?? null, nationalId: ident?.data.NATIONAL_ID_NUMBER ?? null,
      passportNos: ident?.all.passports ?? [], nationalIds: ident?.all.nationalIds ?? [], nationalityCodes: ident?.all.nationalities ?? [] });
    // For a company the case's "nationality" is its country of incorporation. A person with several nationalities is searched under all of them.
    const nats = (ident?.all.nationalities ?? []).map((c) => countryName(c));
    const nationality = nats.length ? nats.join(' / ') : ident?.countries.nationality ? countryName(ident.countries.nationality) : null;
    await runAdverseMedia(db, { orgId, screeningId: id, name: row.name, subjectType: row.customerType === 'COMPANY' ? 'ENTITY' : 'INDIVIDUAL',
      birthYear: ident?.data.DATE_OF_BIRTH ? Number(ident.data.DATE_OF_BIRTH.slice(0, 4)) || null : null, nationality, contextNote, actor: currentUser(res) });
    deps.events.emit('screening.decided.v1', { orgId, customerId: row.customerId, decision: 'RUN' });
    res.status(201).json(detail(one(db, 'SELECT * FROM m02_screenings WHERE id = ?', id), amendable(res, one(db, 'SELECT * FROM m02_screenings WHERE id = ?', id))));
  });

  r.get('/screenings', (req, res) => {
    const orgId = tenantOf(res);
    const page = req.query.page ? int(req.query.page, 'page', 1, 100000) : 1;
    const pageSize = req.query.pageSize ? int(req.query.pageSize, 'pageSize', 1, 100) : 25;
    const q = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase().slice(0, 100) : '';
    const wantStatus = req.query.status ? oneOf(req.query.status, STATUSES, 'status') : null;
    const nm = names(orgId);
    const rows = all(db, 'SELECT * FROM m02_screenings WHERE org_id = ? ORDER BY rowid DESC', orgId)
      .filter((s) => canSee(res, s))
      .filter((s) => !q || s.subject_name.toLowerCase().includes(q) || (s.customer_number ?? '').toLowerCase().includes(q))
      .map((s) => summary(s, nm))
      .filter((s) => !wantStatus || s.status === wantStatus);
    res.json({ total: rows.length, page, pageSize, items: rows.slice((page - 1) * pageSize, page * pageSize) });
  });

  r.get('/screenings/:id', (req, res) => { const s = load(req, res); res.json(detail(s, amendable(res, s))); });

  /** The screening as a report (PDF): subject, lists used, every result with its reviewer decision, and adverse media. */
  r.get('/screenings/:id/report.pdf', async (req, res) => {
    const user = currentUser(res);
    const s = load(req, res);
    const d = detail(s);
    const pdf = await buildScreeningPdf({ firmName: one(db, 'SELECT name FROM organizations WHERE id = ?', s.org_id).name, generatedBy: user.displayName, generatedAt: now(), screening: d as any });
    audit(db, { orgId: s.org_id, actor: user, category: 'CDD', action: 'SCREENING_REPORT_EXPORTED', objectType: 'SCREENING', objectId: s.id, details: {} });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Length', String(pdf.length));
    res.setHeader('Content-Disposition', 'attachment; filename="screening-report-' + s.id.slice(0, 8) + '.pdf"');
    res.setHeader('Cache-Control', 'private, no-store');
    res.end(pdf);
  });

  /** Screening history of one customer, newest first (for the CDD case screen). */
  r.get('/customers/:customerId', (req, res) => {
    const orgId = tenantOf(res);
    const customerId = String(req.params.customerId);
    const vis = visibleCddCustomersV1(db, orgId, currentUser(res));
    if ((vis !== 'ALL' && !vis.has(customerId)) || !getCddRiskInputsV1(db, orgId, customerId)) throw notFound();
    const nm = names(orgId);
    const items = all(db, 'SELECT * FROM m02_screenings WHERE org_id = ? AND customer_id = ? ORDER BY rowid DESC LIMIT 30', orgId, customerId).map((s) => summary(s, nm));
    res.json({ latest: items[0] ?? null, history: items });
  });

  r.post('/hits/:id/decision', officer, (req, res) => {
    const user = currentUser(res);
    const hit = one(db, 'SELECT * FROM m02_hits WHERE id = ? AND org_id = ?', String(req.params.id), tenantOf(res));
    if (!hit) throw notFound();
    const s = one(db, 'SELECT * FROM m02_screenings WHERE id = ?', hit.screening_id);
    if (!canSee(res, s)) throw notFound();
    const decision = oneOf(req.body?.decision, ['TRUE_MATCH', 'FALSE_MATCH'] as const, 'decision');
    const reason = str(req.body?.reason, 'reason', { min: 3, max: 2000 });
    decideHit(db, user, hit.id, decision, reason, amendable(res, s));
    if (s.customer_id) deps.events.emit('screening.decided.v1', { orgId: s.org_id, customerId: s.customer_id, decision });
    res.json(detail(s, amendable(res, s)));
  });

  return r;
}

/** Vendor side: list status and refresh controls, and each firm's thresholds. Configuration only; no screening data of any firm. */
export function masterSanctionsRoutes(deps: Deps): Router {
  const { db } = deps;
  const r = Router();
  r.get('/lists', (_req, res) => res.json({ lists: listStatus(db), refreshLog: recentRefreshLog(db, 30), jobs: jobStates(db) }));
  r.post('/lists/refresh', async (_req, res) => {
    const results = await refreshAllLists(db);
    const all5 = Object.values(results);
    const result = { outcome: all5.some((x) => x.outcome === 'FAILED') ? 'FAILED' : all5.some((x) => x.outcome === 'CHANGED') ? 'CHANGED' : 'UNCHANGED',
      message: Object.entries(results).map(([k, v]) => `${k}: ${v.message}`).join('. ') };
    audit(db, { orgId: null, actor: currentUser(res), category: 'CONFIG', action: 'SANCTIONS_LIST_REFRESH_REQUESTED', objectType: 'SANCTIONS_LIST', objectId: 'UN', details: { outcome: result.outcome } });
    res.json({ ...result, lists: listStatus(db) });
  });
  return r;
}

export function masterScreeningSettingsRoutes(deps: Deps): Router {
  const { db } = deps;
  const r = Router({ mergeParams: true });
  const orgIdOf = (req: Request) => {
    const id = String((req.params as any).orgId);
    if (!one(db, 'SELECT 1 AS x FROM organizations WHERE id = ?', id)) throw notFound();
    return id;
  };
  r.get('/', (req, res) => res.json({ ...settingsFor(db, orgIdOf(req)), defaults: { thresholdPct: DEFAULT_THRESHOLD, floorPct: DEFAULT_FLOOR } }));
  r.put('/', (req, res) => {
    const orgId = orgIdOf(req);
    const actor = currentUser(res);
    const thresholdPct = int(req.body?.thresholdPct, 'thresholdPct', 50, 100);
    const floorPct = int(req.body?.floorPct, 'floorPct', 30, 100);
    if (floorPct > thresholdPct) throw bad('The lowest score shown cannot be higher than the match threshold');
    const prev = settingsFor(db, orgId);
    tx(db, () => {
      run(db, `INSERT INTO m02_settings (org_id, threshold_pct, floor_pct, updated_by, updated_at) VALUES (?, ?, ?, ?, ?)
               ON CONFLICT(org_id) DO UPDATE SET threshold_pct = excluded.threshold_pct, floor_pct = excluded.floor_pct, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
        orgId, thresholdPct, floorPct, actor.id, now());
      audit(db, { orgId, actor, category: 'CONFIG', action: 'SCREENING_SETTINGS_CHANGED', objectType: 'SCREENING_SETTINGS', objectId: orgId,
        details: { previous: { thresholdPct: prev.thresholdPct, floorPct: prev.floorPct }, next: { thresholdPct, floorPct } } });
    });
    res.json({ ...settingsFor(db, orgId), defaults: { thresholdPct: DEFAULT_THRESHOLD, floorPct: DEFAULT_FLOOR } });
  });
  return r;
}
