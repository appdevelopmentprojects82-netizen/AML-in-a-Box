import { useCallback, useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { api, fmt, label } from '../api';
import { ErrorNote, useSession } from '../App';

const STATUS_BADGE: Record<string, string> = { RETAINED: 'ACTIVE', ON_LEGAL_HOLD: 'RETURNED', RETENTION_PERIOD_ENDED: 'REJECTED' };
const STATUS_TEXT: Record<string, string> = { RETAINED: 'Retained', ON_LEGAL_HOLD: 'On legal hold', RETENTION_PERIOD_ENDED: 'Retention period ended' };
const EVENT_TEXT: Record<string, string> = { CDD_APPROVAL: 'CDD approval date', DOCUMENT_UPLOAD: 'Document upload date' };
const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { dateStyle: 'medium' });
const kb = (n: number) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`);

export const ARCHIVE_ROLES = ['COMPLIANCE_OFFICER', 'READ_ONLY_AUDITOR', 'CDD_MAKER', 'CDD_CHECKER'];

/** M10 firm screen: archived evidence, legal holds, migration runs and integrity checks. */
export function ArchivePage() {
  const { modules, me } = useSession();
  const enabled = !!modules.find((m) => m.id === 'M10')?.enabled;
  const allowed = me.roles.some((r) => ARCHIVE_ROLES.includes(r));
  const admin = me.roles.some((r) => ['COMPLIANCE_OFFICER', 'READ_ONLY_AUDITOR'].includes(r));
  const [summary, setSummary] = useState<any>(null);
  const [list, setList] = useState<any>({ total: 0, items: [], page: 1, pageSize: 25 });
  const [runs, setRuns] = useState<any[]>([]);
  const [holds, setHolds] = useState<any[]>([]);
  const [checks, setChecks] = useState<any[]>([]);
  const [q, setQ] = useState('');
  const [classId, setClassId] = useState('');
  const [page, setPage] = useState(1);
  const [error, setError] = useState<unknown>(null);
  const [msg, setMsg] = useState('');
  const [hold, setHold] = useState({ customerNumber: '', reason: '' });
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    if (!enabled || !allowed) return;
    try {
      const params = new URLSearchParams({ page: String(page) });
      if (q.trim()) params.set('q', q.trim());
      if (classId) params.set('classId', classId);
      const none = Promise.resolve([]);
      const [s, l, r, h, c] = await Promise.all([
        api('GET', '/firm/archive/summary'), api('GET', `/firm/archive/items?${params}`), admin ? api('GET', '/firm/archive/runs') : none,
        admin ? api('GET', '/firm/archive/holds') : none, admin ? api('GET', '/firm/archive/integrity-checks') : none,
      ]);
      setSummary(s); setList(l); setRuns(r); setHolds(h); setChecks(c);
    } catch (e) { setError(e); }
  }, [enabled, allowed, admin, page, q, classId]);
  useEffect(() => { load(); }, [load]);

  const act = async (fn: () => Promise<string>) => {
    setError(null); setMsg(''); setBusy(true);
    try { const m = await fn(); await load(); setMsg(m); } catch (e) { setError(e); } finally { setBusy(false); }
  };

  const head = (
    <div className="head"><div><h1>M10 · Document retention and archive</h1>
      <div className="muted">Encrypted copies of the evidence attached to approved CDD records, with retention dates and legal holds.</div></div></div>
  );
  if (!enabled) return <>{head}<div className="notice info">This module is not enabled for your firm. Nothing is copied to the archive while it is off.</div></>;
  if (!allowed) return <>{head}<div className="notice info">Your role has no access to the archive.</div></>;
  if (!summary) return <>{head}<ErrorNote error={error} /></>;

  const c = summary.counts;
  const canAct = summary.canAct;
  const placeHold = (e: FormEvent) => {
    e.preventDefault();
    act(async () => { await api('POST', '/firm/archive/holds', hold); setHold({ customerNumber: '', reason: '' }); return 'Legal hold placed.'; });
  };
  const release = (id: string) => {
    const reason = window.prompt('Reason for releasing this legal hold (required):');
    if (!reason) return;
    act(async () => { await api('POST', `/firm/archive/holds/${id}/release`, { reason }); return 'Legal hold released.'; });
  };
  const pages = Math.max(1, Math.ceil(list.total / list.pageSize));

  return (
    <>
      {head}
      <div className="notice warn">
        <b>Test archive, not a cloud service.</b> {summary.storage.description} Cloud storage: NOT IMPLEMENTED. Deletion of archived
        documents: NOT IMPLEMENTED (items past their date are only flagged). Retention periods are configured values and have not been legally reviewed unless marked.
      </div>
      {summary.scope === 'OWN_RECORDS' && <div className="notice info">You see the archived documents of CDD records you created or revised. Archived documents cannot be changed or deleted.</div>}
      <ErrorNote error={error} />
      {msg && <div className="notice ok">{msg}</div>}

      <div className="tiles">
        <div className="tile"><b>{c.total}</b>Archived documents</div>
        <div className="tile"><b>{c.retained}</b>Retained</div>
        <div className="tile"><b>{c.onLegalHold}</b>On legal hold</div>
        <div className="tile"><b>{c.retentionPeriodEnded}</b>Retention period ended</div>
        {admin && <div className="tile"><b>{c.awaitingArchive}</b>Approved, not yet archived</div>}
        {admin && <div className="tile"><b>{c.activeHolds}</b>Active legal holds</div>}
      </div>

      {canAct && (
        <div className="card">
          <h2>Actions</h2>
          <div className="row">
            <button className="primary" disabled={busy} onClick={() => act(async () => {
              const r = await api('POST', '/firm/archive/migrate', {});
              return `Migration finished: ${r.eligible} approved document(s) checked, ${r.archived} archived, ${r.alreadyArchived} already in the archive, ${r.failed} failed.`;
            })}>Archive approved documents now</button>
            <button disabled={busy} onClick={() => act(async () => {
              const r = await api('POST', '/firm/archive/integrity-check', {});
              return `Integrity check finished: ${r.checked} checked, ${r.ok} intact, ${r.failed} failed.`;
            })}>Run integrity check</button>
            <a className="btn" href="/api/v1/firm/archive/manifest.csv">Download archive index (CSV)</a>
          </div>
          <p className="muted small" style={{ marginBottom: 0 }}>
            Documents are archived automatically when a CDD record is approved. "Archive approved documents now" picks up anything approved
            before the module was enabled or that failed earlier. Originals stay in the CDD module. Exporting the files as a bundle: NOT IMPLEMENTED.
          </p>
        </div>
      )}

      <div className="card">
        <h2>Archived documents <span className="muted small">{list.total} found</span></h2>
        <div className="row" style={{ marginBottom: 10 }}>
          <input type="text" placeholder="Customer number" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} />
          <select value={classId} onChange={(e) => { setClassId(e.target.value); setPage(1); }}>
            <option value="">All retention classes</option>
            {summary.policies.map((p: any) => <option key={p.classId} value={p.classId}>{p.label}</option>)}
          </select>
        </div>
        <table>
          <thead><tr><th>Customer</th><th>File</th><th>Retention class</th><th>Archived</th><th>Retain until</th><th>Status</th><th /></tr></thead>
          <tbody>
            {list.items.map((i: any) => (
              <tr key={i.id}>
                <td>{i.customerNumber}</td>
                <td>{i.fileName}<div className="muted small">{kb(i.sizeBytes)} · SHA-256 {i.sha256.slice(0, 12)}…</div></td>
                <td>{summary.policies.find((p: any) => p.classId === i.classId)?.label ?? i.classId}<div className="muted small">category: {i.categoryId}</div></td>
                <td>{fmt(i.archivedAt)}</td>
                <td>{day(i.retainUntil)}<div className="muted small">{i.retentionYears} years from {EVENT_TEXT[i.retentionStartEvent].toLowerCase()}</div></td>
                <td><span className={`badge ${STATUS_BADGE[i.status]}`}>{STATUS_TEXT[i.status]}</span></td>
                <td className="right nowrap">
                  <a className="btn" href={`/api/v1/firm/archive/items/${i.id}/content`} target="_blank" rel="noreferrer">View</a>{' '}
                  <a className="btn" href={`/api/v1/firm/archive/items/${i.id}/content?download=1`}>Download</a>
                </td>
              </tr>
            ))}
            {list.items.length === 0 && <tr><td colSpan={7} className="muted">Nothing archived yet.</td></tr>}
          </tbody>
        </table>
        {pages > 1 && (
          <div className="row" style={{ marginTop: 10 }}>
            <button className="sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button>
            <span className="muted">Page {page} of {pages}</span>
            <button className="sm" disabled={page >= pages} onClick={() => setPage(page + 1)}>Next</button>
          </div>
        )}
      </div>

      {admin && <div className="card">
        <h2>Legal holds</h2>
        <p className="muted small">A hold covers every archived document of one customer. Because nothing can be deleted in this version, a hold is a recorded flag; it will block deletion when deletion is introduced.</p>
        {canAct && (
          <form className="row" onSubmit={placeHold} style={{ marginBottom: 10, alignItems: 'flex-end' }}>
            <label className="f">Customer number<input type="text" value={hold.customerNumber} onChange={(e) => setHold({ ...hold, customerNumber: e.target.value })} placeholder="CUS-2026-000001" required /></label>
            <label className="f" style={{ flex: 1 }}>Reason<input type="text" value={hold.reason} onChange={(e) => setHold({ ...hold, reason: e.target.value })} minLength={3} required /></label>
            <button disabled={busy}>Place legal hold</button>
          </form>
        )}
        <table>
          <thead><tr><th>Customer</th><th>Reason</th><th>Placed</th><th>Status</th><th /></tr></thead>
          <tbody>
            {holds.map((h) => (
              <tr key={h.id}>
                <td>{h.customerNumber}</td>
                <td>{h.reason}{h.releaseReason && <div className="muted small">Release reason: {h.releaseReason}</div>}</td>
                <td>{fmt(h.placedAt)}<div className="muted small">{h.placedBy}</div></td>
                <td>{h.active ? <span className="badge RETURNED">Active</span> : <span className="muted">Released {fmt(h.releasedAt)} by {h.releasedBy}</span>}</td>
                <td className="right">{canAct && h.active && <button className="sm" onClick={() => release(h.id)}>Release</button>}</td>
              </tr>
            ))}
            {holds.length === 0 && <tr><td colSpan={5} className="muted">No legal holds.</td></tr>}
          </tbody>
        </table>
      </div>}

      <div className="card">
        <h2>Retention rules for your firm</h2>
        <p className="muted small">Set by the vendor's Master Configurer. A change applies to documents archived after it; documents already archived keep the date calculated when they were archived.</p>
        <table>
          <thead><tr><th>Retention class</th><th>Period</th><th>Starts from</th><th>Legal review</th></tr></thead>
          <tbody>
            {summary.policies.map((p: any) => (
              <tr key={p.classId}>
                <td>{p.label}{!p.hasSource && <div className="muted small">Nothing is produced for this class yet</div>}</td>
                <td>{p.retentionYears} years</td><td>{EVENT_TEXT[p.startEvent]}</td>
                <td>{p.legallyReviewed ? 'Marked as reviewed' : <span className="badge NOT_IMPLEMENTED">Not legally reviewed</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {admin && <div className="card">
        <h2>Archive runs and reconciliation</h2>
        <table>
          <thead><tr><th>Started</th><th>Trigger</th><th>By</th><th>Checked</th><th>Archived</th><th>Already archived</th><th>Failed</th></tr></thead>
          <tbody>
            {runs.map((r) => (
              <tr key={r.id}>
                <td>{fmt(r.startedAt)}</td><td>{label(r.trigger)}</td><td>{r.startedBy}</td><td>{r.eligible}</td><td>{r.archived}</td><td>{r.alreadyArchived}</td>
                <td>{r.failed > 0 ? <span className="badge REJECTED">{r.failed} · {[...new Set(r.failures.map((f: any) => label(f.reason)))].join(', ')}</span> : 0}</td>
              </tr>
            ))}
            {runs.length === 0 && <tr><td colSpan={7} className="muted">No runs yet.</td></tr>}
          </tbody>
        </table>
        <h2 style={{ marginTop: 16 }}>Integrity checks</h2>
        <table>
          <thead><tr><th>Run</th><th>By</th><th>Checked</th><th>Intact</th><th>Failed</th></tr></thead>
          <tbody>
            {checks.map((k) => (
              <tr key={k.id}><td>{fmt(k.runAt)}</td><td>{k.runBy}</td><td>{k.checked}</td><td>{k.ok}</td>
                <td>{k.failed > 0 ? <span className="badge REJECTED">{k.failed}</span> : 0}</td></tr>
            ))}
            {checks.length === 0 && <tr><td colSpan={5} className="muted">No integrity check has been run.</td></tr>}
          </tbody>
        </table>
      </div>}
    </>
  );
}

/** Master Configurer: retention rules and category mapping for one organization. Configuration only. */
export function RetentionPanel({ base }: { base: string }) {
  const [v, setV] = useState<any>(null);
  const [policies, setPolicies] = useState<any[]>([]);
  const [map, setMap] = useState<Record<string, string>>({});
  const [error, setError] = useState<unknown>(null);
  const [msg, setMsg] = useState('');
  const apply = (d: any) => { setV(d); setPolicies(d.policies); setMap(Object.fromEntries(d.categories.map((c: any) => [c.id, c.classId]))); };
  useEffect(() => { api('GET', `${base}/retention`).then(apply).catch(setError); }, [base]);
  const save = async (text: string, fn: () => Promise<any>) => {
    setError(null); setMsg('');
    try { apply(await fn()); setMsg(text); } catch (e) { setError(e); }
  };
  if (!v) return <div className="card"><h2>M10 · Retention rules</h2><ErrorNote error={error} /></div>;
  const set = (classId: string, patch: any) => setPolicies(policies.map((p) => (p.classId === classId ? { ...p, ...patch } : p)));
  return (
    <div className="card">
      <h2>M10 · Retention rules</h2>
      <p className="muted small">
        Applies when M10 is enabled for this organization. The 10-year default is an editable starting value, not a verified legal rule.
        Changes apply to documents archived afterwards. Archive storage: local test archive; cloud storage NOT IMPLEMENTED. This screen shows configuration only, never archived documents.
      </p>
      <ErrorNote error={error} />
      {msg && <div className="notice ok">{msg}</div>}
      <table>
        <thead><tr><th>Retention class</th><th>Years</th><th>Starts from</th><th>Legally reviewed</th></tr></thead>
        <tbody>
          {policies.map((p) => (
            <tr key={p.classId}>
              <td>{p.label}{!p.hasSource && <div className="muted small">Nothing is produced for this class yet</div>}</td>
              <td><input type="number" min={1} max={100} style={{ width: 80 }} value={p.retentionYears} onChange={(e) => set(p.classId, { retentionYears: Number(e.target.value) })} /></td>
              <td><select value={p.startEvent} onChange={(e) => set(p.classId, { startEvent: e.target.value })}>{v.startEvents.map((s: string) => <option key={s} value={s}>{EVENT_TEXT[s]}</option>)}</select></td>
              <td><label className="check"><input type="checkbox" checked={p.legallyReviewed} onChange={(e) => set(p.classId, { legallyReviewed: e.target.checked })} />Reviewed</label></td>
            </tr>
          ))}
        </tbody>
      </table>
      <button className="primary" style={{ marginTop: 10 }} onClick={() => save('Retention rules saved.', () => api('PUT', `${base}/retention/policies`,
        { policies: policies.map((p) => ({ classId: p.classId, retentionYears: p.retentionYears, startEvent: p.startEvent, legallyReviewed: p.legallyReviewed })) }))}>Save retention rules</button>

      <h2 style={{ marginTop: 18 }}>Document category → retention class</h2>
      <p className="muted small">Categories come from this organization's published CDD templates. Unmapped categories are archived under "Other documents".</p>
      <table>
        <thead><tr><th>CDD document category</th><th>Retention class</th></tr></thead>
        <tbody>
          {v.categories.map((c: any) => (
            <tr key={c.id}>
              <td>{c.label} <span className="muted small">({c.id})</span></td>
              <td><select value={map[c.id]} onChange={(e) => setMap({ ...map, [c.id]: e.target.value })}>
                {v.classes.filter((k: any) => k.hasSource).map((k: any) => <option key={k.id} value={k.id}>{k.label}</option>)}</select></td>
            </tr>
          ))}
          {v.categories.length === 0 && <tr><td colSpan={2} className="muted">No published CDD template yet.</td></tr>}
        </tbody>
      </table>
      {v.categories.length > 0 && <button style={{ marginTop: 10 }} onClick={() => save('Category mapping saved.', () => api('PUT', `${base}/retention/category-map`, { map }))}>Save mapping</button>}
    </div>
  );
}
