import { useCallback, useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, download, fmt, fmtDate, label } from '../api';
import { ErrorNote, useSession } from '../App';

const STATUS_TEXT: Record<string, string> = { NO_MATCH: 'No match', PENDING_REVIEW: 'Pending review', TRUE_MATCH: 'True match', FALSE_MATCH: 'False match' };
const STATUS_BADGE: Record<string, string> = { NO_MATCH: 'ACTIVE', PENDING_REVIEW: 'RETURNED', TRUE_MATCH: 'REJECTED', FALSE_MATCH: 'DISABLED' };
export const SCREEN_ROLES = ['CDD_MAKER', 'CDD_CHECKER', 'BUSINESS_HEAD', 'COMPLIANCE_OFFICER', 'READ_ONLY_AUDITOR'];

const StatusBadge = ({ s }: { s: string }) => <span className={`badge ${STATUS_BADGE[s]}`}>{STATUS_TEXT[s] ?? s}</span>;
const SOURCE_TEXT: Record<string, string> = { UN: 'UN Consolidated List', UAE: 'UAE Local Terrorist List', OFAC: 'US OFAC SDN List', EU: 'EU Consolidated Sanctions List', UK: 'UK HMT / OFSI Sanctions List', INTERNAL: 'Internal watchlist' };

const SIMILARITY_NOTE = 'The percentage is a similarity score between two names. It is not the probability that the person is sanctioned. A person must be confirmed by a reviewer.';

export function ListStatus({ lists, jobs }: { lists: any[]; jobs?: any[] }) {
  return (
    <div className="card">
      <h2>Official lists</h2>
      <table>
        <thead><tr><th>List</th><th>Status</th><th>Entries</th><th>Published by the source</th><th>Last downloaded change</th><th>Last check</th></tr></thead>
        <tbody>
          {lists.map((l) => (
            <tr key={l.source}>
              <td><b>{SOURCE_TEXT[l.source] ?? l.name}</b><div className="muted small">{l.automaticRefresh ? 'Checked automatically every hour from the official site' : 'Not loaded automatically'}</div></td>
              <td>{l.loaded ? <span className="badge ACTIVE">Loaded</span> : <span className="badge NOT_IMPLEMENTED">NOT LOADED</span>}</td>
              <td>{l.loaded ? l.entryCount : '—'}</td>
              <td className="nowrap">{l.sourceGeneratedAt ? fmt(l.sourceGeneratedAt) : '—'}</td>
              <td className="nowrap">{l.fetchedAt ? fmt(l.fetchedAt) : '—'}</td>
              <td className="nowrap">{l.lastCheckAt ? <>{fmt(l.lastCheckAt)} <span className={`badge ${l.lastCheckOutcome === 'FAILED' ? 'REJECTED' : 'ACTIVE'}`}>{label(l.lastCheckOutcome)}</span>{l.lastCheckOutcome === 'FAILED' && <div className="small err">{l.lastCheckMessage}</div>}</> : '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {lists.some((l) => !l.loaded) && <div className="notice warn" style={{ marginTop: 10 }}><b>Not every official list is loaded yet.</b> A result of "no match" only covers the lists marked Loaded. The application keeps retrying every hour.</div>}
      {jobs && (
        <p className="muted small" style={{ marginBottom: 0 }}>
          {jobs.map((j) => `${j.job === 'LIST_REFRESH' ? 'Hourly list check' : 'Daily name re-screening'}: ${j.lastFinishedAt ? `last run ${fmt(j.lastFinishedAt)} (${label(j.lastOutcome ?? '')}${j.message ? `, ${j.message}` : ''})` : 'not run yet'}`).join(' · ')}
        </p>
      )}
    </div>
  );
}

/** The true / false match box: shows the current decision and its history; lets the maker change it while the case is still open. */
function DecisionBox({ current, history, canDecide, canAmend, waiting, onSubmit }: {
  current: any; history?: any[]; canDecide: boolean; canAmend: boolean; waiting?: boolean; onSubmit: (decision: 'TRUE_MATCH' | 'FALSE_MATCH', reason: string) => Promise<void>;
}) {
  const [reason, setReason] = useState('');
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const submit = async (decision: 'TRUE_MATCH' | 'FALSE_MATCH') => {
    setError(null);
    if (reason.trim().length < 3) { setError(new Error('Write a reason for your decision (at least 3 characters).')); return; }
    setBusy(true);
    try { await onSubmit(decision, reason.trim()); setReason(''); setEditing(false); } catch (e) { setError(e); } finally { setBusy(false); }
  };
  const form = (only?: 'TRUE_MATCH' | 'FALSE_MATCH') => (
    <div className="decide" style={{ marginTop: 8 }}>
      <label className="f">Reason for your {only ? 'change' : 'decision'} <span className="req">*</span>
        <textarea value={reason} onChange={(e) => setReason(e.target.value)} maxLength={2000} placeholder="Why is this a true or a false match? (required)" /></label>
      <ErrorNote error={error} />
      <div className="row" style={{ marginTop: 8 }}>
        {(!only || only === 'TRUE_MATCH') && <button className="danger" disabled={busy} onClick={() => submit('TRUE_MATCH')}>{only ? 'Change to true match' : 'True match'}</button>}
        {(!only || only === 'FALSE_MATCH') && <button className="ok" disabled={busy} onClick={() => submit('FALSE_MATCH')}>{only ? 'Change to false match' : 'False match'}</button>}
        {editing && <button disabled={busy} onClick={() => { setEditing(false); setError(null); }}>Cancel</button>}
      </div>
    </div>
  );
  if (!current) return canDecide ? form() : waiting ? <div className="muted small" style={{ marginTop: 8 }}>Waiting for a decision by someone who can run screenings.</div> : null;
  const opposite = current.decision === 'TRUE_MATCH' ? 'FALSE_MATCH' : 'TRUE_MATCH';
  return (
    <>
      <div className={`notice ${current.decision === 'TRUE_MATCH' ? 'bad' : 'ok'}`} style={{ marginTop: 8, marginBottom: 0 }}>
        <div className="spread">
          <span><b>{current.decision === 'TRUE_MATCH' ? 'True match' : 'False match'}</b>
            {current.carriedForward ? ' — carried forward from an earlier decision' : ` — decided by ${current.by ?? 'system'} on ${fmt(current.at)}`}</span>
          {canAmend && !editing && <button className="sm" onClick={() => setEditing(true)}>Change decision</button>}
        </div>
        <div style={{ whiteSpace: 'pre-wrap' }}>{current.reason}</div>
        {history && history.length > 0 && (
          <div className="small muted" style={{ marginTop: 6 }}>Earlier: {history.map((h) => `${h.decision === 'TRUE_MATCH' ? 'true' : 'false'} match by ${h.by ?? 'system'} on ${fmt(h.at)} (“${h.reason}”)`).join('; ')}</div>
        )}
      </div>
      {editing && form(opposite)}
    </>
  );
}

const Collapse = ({ title, badge, children, open = true }: { title: string; badge?: React.ReactNode; children: React.ReactNode; open?: boolean }) => (
  <details className="collapse" open={open}>
    <summary><span className="sumtitle">{title}</span> {badge}</summary>
    <div className="collapse-body">{children}</div>
  </details>
);

export function ScreeningResult({ d, canDecide, onChanged }: { d: any; canDecide: boolean; onChanged: (d: any) => void }) {
  const [error, setError] = useState<unknown>(null);
  const canAmend = !!d.canAmend;
  const decideHit = (hitId: string) => async (decision: 'TRUE_MATCH' | 'FALSE_MATCH', reason: string) => {
    onChanged(await api('POST', `/firm/sanctions/hits/${hitId}/decision`, { decision, reason }));
  };
  const hitCard = (h: any) => (
    <div className="item" key={h.id}>
      <div className="spread">
        <div><b>{h.entry.primaryName}</b> <span className="muted small">{SOURCE_TEXT[h.source] ?? h.source}{h.source === 'INTERNAL' ? (String(h.ref).startsWith('WL') ? ` · ${h.ref}` : '') : ` · ${h.ref} · ${label(h.entry.entryType)}`}</span></div>
        <div><span className="badge RETURNED">{h.score}% similar</span></div>
      </div>
      <div className="small" style={{ marginTop: 6 }}>
        Matched on {h.matchedKind === 'PRIMARY' ? 'the listed name' : h.matchedKind === 'ORIGINAL_SCRIPT' ? 'the name in its original script' : h.matchedKind === 'NAME' ? 'the name' : h.matchedKind === 'NATIONAL_ID' ? 'the national ID number' : h.matchedKind === 'PASSPORT_OR_REGISTRATION_NUMBER' ? 'the passport / registration number' : 'an alias'}: <b>{h.matchedName}</b>
        {d.birthYear && <> · Year of birth searched {d.birthYear}: <b>{h.birthYearMatch === 'MATCH' ? 'matches the list' : h.birthYearMatch === 'NO_MATCH' ? 'differs from the list' : 'not comparable'}</b></>}
      </div>
      {h.entry.watch && (
        <div className={`notice ${h.entry.watch.restriction === 'PROHIBITED' ? 'bad' : 'warn'}`} style={{ marginTop: 8, marginBottom: 0 }}>
          <b>{h.entry.watch.restriction === 'PROHIBITED' ? 'PROHIBITED' : 'RESTRICTED'}</b> on the firm's internal watchlist. Reason: {h.entry.watch.reason}
        </div>
      )}
      <dl className="ro" style={{ marginTop: 8 }}>
        <dt>Born</dt><dd>{h.entry.birthText.map((b: string) => (/^\d{4}-\d{2}-\d{2}$/.test(b) ? fmtDate(b) : b)).join('; ') || '—'}</dd>
        <dt>Nationality</dt><dd>{h.entry.nationalities.join('; ') || '—'}</dd>
        <dt>Listed on</dt><dd>{fmtDate(h.entry.listedOn) || '—'}{h.entry.committee ? ` (${h.entry.committee})` : ''}</dd>
        <dt>All listed names</dt><dd>{h.entry.allNames.join(' · ')}</dd>
        {h.entry.comments && <><dt>Notes from the list</dt><dd style={{ maxHeight: 110, overflow: 'auto' }}>{h.entry.comments}</dd></>}
      </dl>
      <DecisionBox current={h.decision} history={h.history} canDecide={canDecide} canAmend={canAmend} waiting onSubmit={decideHit(h.id)} />
    </div>
  );
  const listBadge = d.hits.length === 0 ? <span className="badge ACTIVE">No Match Found</span> : <span className="badge RETURNED">{d.hits.length} match{d.hits.length === 1 ? '' : 'es'}</span>;
  return (
    <div className="card">
      <div className="spread">
        <h2 style={{ margin: 0 }}>Result for “{d.subjectName}” <StatusBadge s={d.status} /></h2>
        <div className="row">
          {d.customerNumber && <Link to={d.customerId ? `/cdd/${d.customerId}` : '/cdd-dashboard'} className="btn">Open case {d.customerNumber}</Link>}
          <button className="gold" onClick={() => download('GET', `/firm/sanctions/screenings/${d.id}/report.pdf`, undefined, 'screening-report.pdf').catch(setError)}>Export PDF report</button>
        </div>
      </div>
      <p className="muted small">Screened {fmt(d.runAt)} by {d.runBy} ({label(d.trigger)}). Only matches of 80% or more are shown.</p>
      {d.contextNote && <p className="small"><b>Additional information given:</b> {d.contextNote}</p>}
      <ErrorNote error={error} />
      <Collapse title="Lists screening" badge={listBadge}>
        <div className="small" style={{ margin: '0 0 8px' }}>
          <b>Lists screened:</b> {d.listsUsed.map((l: any) => l.source === 'INTERNAL' ? 'Internal watchlist (current entries)' : `${SOURCE_TEXT[l.source]} (list generated ${l.generatedAt ? fmt(l.generatedAt) : 'unknown'}, loaded ${fmt(l.fetchedAt)})`).join('; ')}
        </div>
        {d.listsMissing.length > 0 && <div className="notice warn"><b>Not screened against: {d.listsMissing.map((s: string) => SOURCE_TEXT[s]).join(', ')}</b> — that list is not loaded, so this result says nothing about it.</div>}
        {d.hits.length === 0 ? <div className="notice ok" style={{ marginBottom: 0 }}><b>No Match Found</b></div> : <div className="notice info">{SIMILARITY_NOTE}</div>}
        {d.hits.map(hitCard)}
      </Collapse>
      {d.adverseMedia && <AdverseMedia m={d.adverseMedia} />}
    </div>
  );
}

function AdverseMedia({ m }: { m: any }) {
  const badge = m.status === 'NOT_CONFIGURED' ? <span className="badge NOT_IMPLEMENTED">NOT PERFORMED</span> : m.status === 'FAILED' ? <span className="badge REJECTED">FAILED</span>
    : m.status === 'CLEAR' ? <span className="badge ACTIVE">No Match Found</span> : <span className="badge REJECTED">{m.findings.length} adverse finding{m.findings.length === 1 ? '' : 's'}</span>;
  return (
    <Collapse title="Public-domain adverse media screening" badge={badge}>
      <p className="muted small" style={{ marginTop: 0 }}>Search of global and regional news, investigative and legal sites, Iran-watch sources, customs data and vessel sites for financial crime, money laundering, fraud, corruption, sanctions and similar matters. {m.model ? `Searched ${fmt(m.runAt)} by ${m.model}.` : ''} Only articles the AI judged to be about this person are listed, so there is no true or false match to record. They are leads to be read by a person, not proof.</p>
      {m.status === 'NOT_CONFIGURED' && <div className="notice warn">{m.summary}</div>}
      {m.status === 'FAILED' && <div className="notice bad">{m.summary}</div>}
      {m.status === 'CLEAR' && <div className="notice ok" style={{ marginBottom: 0 }}><b>No Match Found</b></div>}
      {m.findings.length > 0 && (
        <table className="adverse">
          <thead><tr><th style={{ width: '22%' }}>Matched name</th><th style={{ width: '18%' }}>Category</th><th>Date and summary</th></tr></thead>
          <tbody>
            {m.findings.map((f: any, i: number) => (
              <tr key={i}>
                <td><b>{f.matchedName || m.subjectName || '—'}</b></td>
                <td><span className="chip hit">{f.category || f.topic || 'Other'}</span></td>
                <td>
                  <div className="small muted">{f.date ? fmtDate(f.date) : 'Date not stated'}</div>
                  <div><b>{f.headline}</b></div>
                  {f.excerpt && <div className="small" style={{ marginTop: 2 }}>{f.excerpt}</div>}
                  <div className="small muted">{f.source ? `${f.source} · ` : ''}<a href={f.url} target="_blank" rel="noreferrer noopener">Open the article ↗</a></div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Collapse>
  );
}

/** M02 firm screen: official list status, a name search, and the history of screenings. */
export function SanctionsPage() {
  const { modules, me } = useSession();
  const nav = useNavigate();
  const enabled = !!modules.find((m) => m.id === 'M02')?.enabled;
  const [st, setSt] = useState<any>(null);
  const [form, setForm] = useState({ name: '', subjectType: 'INDIVIDUAL', birthYear: '', additionalInfo: '' });
  const [result, setResult] = useState<any>(null);
  const [list, setList] = useState<any>({ total: 0, items: [] });
  const [filter, setFilter] = useState({ status: '', q: '' });
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    if (!enabled) return;
    try {
      const params = new URLSearchParams();
      if (filter.status) params.set('status', filter.status);
      if (filter.q.trim()) params.set('q', filter.q.trim());
      const [s, l] = await Promise.all([api('GET', '/firm/sanctions/status'), api('GET', `/firm/sanctions/screenings?${params}`)]);
      setSt(s); setList(l);
    } catch (e) { setError(e); }
  }, [enabled, filter]);
  useEffect(() => { load(); }, [load]);

  const head = <div className="head"><div><h1>Screening</h1><div className="muted">Type a name, run the screening, and read the result below. Lists: UN, UAE, OFAC, EU and UK, plus public adverse media. A reviewer records the final true or false match.</div></div></div>;
  if (!enabled) return <>{head}<div className="notice info">This module is not enabled for your firm.</div></>;
  if (!st) return <>{head}<ErrorNote error={error} /></>;

  const search = async (e: FormEvent) => {
    e.preventDefault();
    setError(null); setBusy(true); setResult(null);
    try {
      setResult(await api('POST', '/firm/sanctions/screen', { name: form.name, subjectType: form.subjectType, additionalInfo: form.additionalInfo, ...(form.birthYear ? { birthYear: Number(form.birthYear) } : {}) }));
      await load();
    } catch (err) { setError(err); } finally { setBusy(false); }
  };

  return (
    <>
      {head}
      {st.pendingReview > 0 && (
        <div className="notice warn">{st.pendingReview} screening(s) have a potential match waiting for a decision. <button className="link" onClick={() => setFilter({ ...filter, status: 'PENDING_REVIEW' })}>Show them</button></div>
      )}
      {st.ai && !st.ai.configured && <div className="notice warn"><b>Adverse-media search is switched off.</b> {st.ai.note} The list screening still works.</div>}
      <ErrorNote error={error} />
      {st.canScreen && (
        <form className="card" onSubmit={search}>
          <h2>Run a screening</h2>
          <div className="grid3">
            <label className="f">Full name <span className="req">*</span>
              <input type="text" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} minLength={2} maxLength={200} required /></label>
            <label className="f">Individual or company
              <select value={form.subjectType} onChange={(e) => setForm({ ...form, subjectType: e.target.value })}><option value="INDIVIDUAL">Individual</option><option value="ENTITY">Company or organization</option></select></label>
            <label className="f">Year of birth <span className="help">Optional. Only used to help you compare.</span>
              <input type="number" min={1900} max={new Date().getFullYear()} value={form.birthYear} onChange={(e) => setForm({ ...form, birthYear: e.target.value })} /></label>
          </div>
          <label className="f" style={{ marginTop: 12 }}>Additional information about this name
            <span className="help">Optional, but it helps the public-domain search find the right person. For example: “Son of the former Prime Minister of Pakistan, Mian Nawaz Sharif”, or “Director of ABC Trading, Dubai”.</span>
            <textarea value={form.additionalInfo} onChange={(e) => setForm({ ...form, additionalInfo: e.target.value })} maxLength={1000} rows={3} /></label>
          <div className="row" style={{ marginTop: 12 }}><button className="primary" disabled={busy}>{busy ? 'Screening… (adverse media can take a minute)' : 'Run screening'}</button></div>
          <p className="muted small" style={{ marginBottom: 0 }}>Searches are recorded with the date, time, list versions and who ran them. {SIMILARITY_NOTE}</p>
        </form>
      )}
      {result && <ScreeningResult d={result} canDecide={st.canDecide} onChanged={(d) => { setResult(d); load(); }} />}
      <ListStatus lists={st.lists} jobs={st.jobs} />

      <div className="card">
        <h2>Screening history <span className="muted small">{list.total}</span></h2>
        <div className="row" style={{ marginBottom: 10 }}>
          <input type="search" placeholder="Name or customer number" value={filter.q} onChange={(e) => setFilter({ ...filter, q: e.target.value })} />
          <select value={filter.status} onChange={(e) => setFilter({ ...filter, status: e.target.value })}>
            <option value="">All results</option>{Object.entries(STATUS_TEXT).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </div>
        <table>
          <thead><tr><th>When</th><th>Name</th><th>Customer</th><th>How</th><th>By</th><th>Potential</th><th>Result</th></tr></thead>
          <tbody>
            {list.items.map((s: any) => (
              <tr key={s.id} className="click" onClick={() => nav(`/screening/results/${s.id}`)}>
                <td className="nowrap">{fmt(s.runAt)}</td><td>{s.subjectName}</td><td>{s.customerNumber ?? '—'}</td>
                <td>{label(s.trigger)}</td><td>{s.runBy}</td><td>{s.potential}{s.belowThreshold ? <span className="muted small"> (+{s.belowThreshold} below)</span> : null}</td><td><StatusBadge s={s.status} /></td>
              </tr>
            ))}
            {list.items.length === 0 && <tr><td colSpan={7} className="muted">No screenings yet.</td></tr>}
          </tbody>
        </table>
        {!st.canScreen && <p className="muted small" style={{ marginBottom: 0 }}>Your role ({me.roles.map((r) => label(r)).join(', ')}) can read screenings but not run them.</p>}
      </div>
    </>
  );
}

export function ScreeningPage() {
  const { id } = useParams();
  const [d, setD] = useState<any>(null);
  const [canDecide, setCanDecide] = useState(false);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    Promise.all([api('GET', `/firm/sanctions/screenings/${id}`), api('GET', '/firm/sanctions/status')])
      .then(([s, st]) => { setD(s); setCanDecide(st.canDecide); }).catch(setError);
  }, [id]);
  return (
    <>
      <div className="head"><div><div className="small"><Link to="/screening">Screening</Link> /</div><h1>Screening result</h1></div></div>
      <ErrorNote error={error} />
      {d && <ScreeningResult d={d} canDecide={canDecide} onChanged={setD} />}
    </>
  );
}

/** Card on a CDD case: latest screening result for this customer and a button to screen it now. */
export function CaseScreeningCard({ customerId, customerNumber }: { customerId: string; customerNumber: string }) {
  const { modules, me } = useSession();
  const enabled = !!modules.find((m) => m.id === 'M02')?.enabled;
  const [data, setData] = useState<any>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const canScreen = me.roles.some((r) => ['CDD_MAKER', 'CDD_CHECKER', 'COMPLIANCE_OFFICER'].includes(r));
  const load = useCallback(() => { if (enabled) api('GET', `/firm/sanctions/customers/${customerId}`).then(setData).catch(setError); }, [enabled, customerId]);
  useEffect(() => { load(); }, [load]);
  if (!enabled) return null;
  const latest = data?.latest;
  const run = async () => {
    setError(null); setBusy(true);
    try { await api('POST', '/firm/sanctions/screen-customer', { customerId }); load(); } catch (e) { setError(e); } finally { setBusy(false); }
  };
  return (
    <div className="card">
      <h2>Screening</h2>
      <ErrorNote error={error} />
      {!latest && data && <div className="notice warn" style={{ marginBottom: 8 }}><b>Not screened.</b> This case has no sanctions screening yet.</div>}
      {latest && (
        <p style={{ marginTop: 0 }}>
          <StatusBadge s={latest.status} /> <span className="small muted">screened {fmt(latest.runAt)} · {label(latest.trigger)}</span>
          {latest.listsMissing.length > 0 && <div className="small muted">Lists not covered: {latest.listsMissing.map((s: string) => SOURCE_TEXT[s]).join(', ')}</div>}
          <Link to={`/screening/results/${latest.id}`}>Open result</Link>
        </p>
      )}
      <div className="row">{canScreen && <button onClick={run} disabled={busy}>{busy ? 'Screening…' : latest ? 'Screen again now' : 'Screen this customer'}</button>}</div>
      <p className="muted small" style={{ marginBottom: 0 }}>Screens the customer name stored in {customerNumber} against the official lists. Approval of the case is not blocked by screening. The name is also re-screened automatically once a day.</p>
    </div>
  );
}

// ---------------------------------------------------------------- Master Configurer

export function MasterSanctionsPage() {
  const [d, setD] = useState<any>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const load = useCallback(() => { api('GET', '/master/screening/lists').then(setD).catch(setError); }, []);
  useEffect(() => { load(); }, [load]);
  const refresh = async () => {
    setError(null); setBusy(true); setMsg('');
    try { const r = await api('POST', '/master/screening/lists/refresh', {}); setMsg(`List check: ${label(r.outcome)}. ${r.message}`); load(); } catch (e) { setError(e); } finally { setBusy(false); }
  };
  return (
    <>
      <div className="head"><div><h1>Sanctions lists</h1><div className="muted">Official lists are shared by all firms. This screen shows configuration and status only, never a firm's screenings.</div></div></div>
      <ErrorNote error={error} />
      {msg && <div className="notice ok">{msg}</div>}
      {d && <ListStatus lists={d.lists} jobs={d.jobs} />}
      <div className="card"><div className="row"><button className="primary" onClick={refresh} disabled={busy}>{busy ? 'Checking…' : 'Check the lists now'}</button></div>
        <p className="muted small" style={{ marginBottom: 0 }}>While it is running, the application checks the UN, UAE EOCN, OFAC, EU and UK sources every hour by itself and stores a new version of a list only when its content changed.</p></div>
      {d && (
        <div className="card">
          <h2>Recent list checks</h2>
          <table>
            <thead><tr><th>When</th><th>List</th><th>Outcome</th><th>Detail</th></tr></thead>
            <tbody>{d.refreshLog.map((l: any, i: number) => <tr key={i}><td className="nowrap">{fmt(l.startedAt)}</td><td>{l.source}</td><td>{label(l.outcome)}</td><td>{l.message}</td></tr>)}
              {d.refreshLog.length === 0 && <tr><td colSpan={4} className="muted">No checks yet.</td></tr>}</tbody>
          </table>
        </div>
      )}
    </>
  );
}

export function ScreeningSettingsPanel({ base }: { base: string }) {
  const [s, setS] = useState<any>(null);
  const [error, setError] = useState<unknown>(null);
  const [msg, setMsg] = useState('');
  useEffect(() => { api('GET', `${base}/screening-settings`).then(setS).catch(setError); }, [base]);
  if (!s) return <div className="card"><h2>M02 · Screening thresholds</h2><ErrorNote error={error} /></div>;
  const save = async () => {
    setError(null); setMsg('');
    try { setS(await api('PUT', `${base}/screening-settings`, { thresholdPct: Number(s.thresholdPct), floorPct: Number(s.floorPct) })); setMsg('Screening settings saved.'); } catch (e) { setError(e); }
  };
  return (
    <div className="card">
      <h2>M02 · Screening thresholds</h2>
      <p className="muted small">Scores at or above the <b>match threshold</b> are potential matches that need a decision. Scores from the <b>lowest score shown</b> up to the threshold are still listed as below threshold. Defaults ({s.defaults.thresholdPct}% and {s.defaults.floorPct}%) are starting values, not validated for accuracy; the firm should test them on its own examples. A percentage is a similarity score, not a probability.</p>
      <ErrorNote error={error} />
      {msg && <div className="notice ok">{msg}</div>}
      <div className="grid2">
        <label className="f">Match threshold (%)<input type="number" min={50} max={100} value={s.thresholdPct} onChange={(e) => setS({ ...s, thresholdPct: e.target.value })} /></label>
        <label className="f">Lowest score shown (%)<input type="number" min={30} max={100} value={s.floorPct} onChange={(e) => setS({ ...s, floorPct: e.target.value })} /></label>
      </div>
      <button className="primary" style={{ marginTop: 10 }} onClick={save}>Save</button>
    </div>
  );
}
