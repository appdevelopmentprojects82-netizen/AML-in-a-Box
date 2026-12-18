import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, download, fmt } from '../api';
import { ErrorNote, useSession } from '../App';

export const DISPOSITIONS: { value: string; text: string; help: string }[] = [
  { value: 'FALSE_MATCH', text: 'False match', help: 'The customer is not the listed person.' },
  { value: 'TRUE_MATCH', text: 'True match', help: 'The customer is the listed person.' },
  { value: 'CLOSED_SATISFACTORY', text: 'Closed satisfactory', help: 'Investigated and the outcome is acceptable to the firm.' },
  { value: 'CLOSED_UNSATISFACTORY', text: 'Closed unsatisfactory', help: 'Investigated and the outcome is not acceptable to the firm.' },
];
export const dispText = (v?: string | null) => DISPOSITIONS.find((d) => d.value === v)?.text ?? (v ?? '');
const ACTIONS = [{ value: 'ADD_TO_WATCHLIST', text: 'Add to Internal Watchlist' }, { value: 'SAR_FILING', text: 'SAR filing (creates a goAML SAR draft)' }];
const STATUS_TEXT: Record<string, string> = { OPEN: 'Open', PENDING_APPROVAL: 'Waiting for the checker', CLOSED: 'Closed' };
const EVENT_TEXT: Record<string, string> = {
  RAISED: 'Alert raised', TAKEN: 'Taken for investigation', NOTE: 'Note', DOCUMENT: 'Document added', SUBMITTED: 'Closure submitted for approval', APPROVED: 'Closure approved',
  RETURNED: 'Returned to the maker', HIT_DECISIONS: 'Match decisions recorded', WATCHLIST_REQUESTED: 'Watchlist entry requested', SAR_DRAFT_CREATED: 'goAML SAR draft created',
};

/** M06 Alerts and Investigations: matches found by the overnight screening, investigated by a maker and closed with a checker's approval. */
export function AlertsPage() {
  const { me, modules } = useSession();
  const nav = useNavigate();
  const enabled = !!modules.find((m) => m.id === 'M06')?.enabled;
  const [status, setStatus] = useState('');
  const [q, setQ] = useState('');
  const [d, setD] = useState<{ counts: Record<string, number>; items: any[] } | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [ran, setRan] = useState('');
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    const t = setTimeout(() => api('GET', `/firm/alerts?status=${status}&q=${encodeURIComponent(q)}`).then(setD).catch(setError), 150);
    return () => clearTimeout(t);
  }, [enabled, status, q, tick]);
  const runNow = async () => {
    setError(null); setRan('');
    try { const r = await api('POST', '/firm/alerts/run-overnight', {}); setRan(`${r.screened} customer name(s) screened. ${r.newPotentialMatches} new potential match(es) found.`); setTick((x) => x + 1); } catch (e) { setError(e); }
  };
  const head = <div className="head"><div><h1>Alerts and Investigations</h1><div className="muted">The overnight screening checks every approved customer against the sanctions lists and the internal watchlist. A new potential match becomes an alert here. Your own work to do is in <Link to="/queue">My queue</Link>.</div></div></div>;
  if (!enabled) return <>{head}<div className="notice info">This module is not enabled for your firm.</div></>;
  return (
    <>
      {head}
      <ErrorNote error={error} />
      {ran && <div className="notice ok">{ran}</div>}
      {me.roles.includes('COMPLIANCE_OFFICER') && (
        <div className="card"><div className="spread"><div><b>Overnight screening</b><div className="muted small">Runs by itself every night after 02:00 UAE time against all approved customers. You can also run it now.</div></div>
          <button onClick={() => window.confirm('Screen every approved customer against the current lists now?') && runNow()}>Run the screening now</button></div></div>
      )}
      <div className="pills">
        <button className={`pill ${status === '' ? 'on' : ''}`} onClick={() => setStatus('')}>All</button>
        {Object.entries(STATUS_TEXT).map(([k, v]) => <button key={k} className={`pill ${status === k ? 'on' : ''}`} onClick={() => setStatus(status === k ? '' : k)}>{v} <b>{d?.counts?.[k] ?? 0}</b></button>)}
      </div>
      <div className="card">
        <div className="spread" style={{ marginBottom: 10 }}>
          <input type="search" placeholder="Search by alert number, name or customer number" style={{ maxWidth: 380, marginTop: 0 }} value={q} onChange={(e) => setQ(e.target.value)} />
          <span className="muted small">{d?.items.length ?? 0} alert(s)</span>
        </div>
        <table>
          <thead><tr><th>Alert</th><th>Customer</th><th>Status</th><th>Outcome</th><th>Investigator</th><th>Raised</th></tr></thead>
          <tbody>
            {d?.items.map((a) => (
              <tr key={a.id} className="click" onClick={() => nav(`/alerts/${a.id}`)}>
                <td className="nowrap"><b>{a.number}</b></td>
                <td>{a.subjectName}<div className="muted small">{a.customerNumber}</div></td>
                <td><span className={`badge ${a.status}`}>{STATUS_TEXT[a.status] ?? a.status}</span></td>
                <td>{a.disposition ? <><span className={`badge ${a.disposition}`}>{dispText(a.disposition)}</span>{a.actions.length > 0 && <div className="muted small">{a.actions.map((x: string) => ACTIONS.find((y) => y.value === x)?.text.split(' (')[0] ?? x).join(', ')}</div>}</> : <span className="muted">—</span>}</td>
                <td className="small">{a.assignedTo ?? <span className="muted">Not taken</span>}</td>
                <td className="nowrap small">{fmt(a.createdAt)}</td>
              </tr>
            ))}
            {d && d.items.length === 0 && <tr><td colSpan={6} className="muted">No alerts.</td></tr>}
          </tbody>
        </table>
      </div>
    </>
  );
}

export function AlertPage() {
  const { id } = useParams();
  const [a, setA] = useState<any>(null);
  const [error, setError] = useState<unknown>(null);
  const [msg, setMsg] = useState('');
  const [note, setNote] = useState('');
  const [close, setClose] = useState({ disposition: '', findings: '', actions: [] as string[] });
  const [decisionNote, setDecisionNote] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);
  const load = useCallback(() => api('GET', `/firm/alerts/${id}`).then((r) => { setA(r); setError(null); }).catch(setError), [id]);
  useEffect(() => { load(); }, [load]);
  const act = async (fn: () => Promise<any>, done: string) => { setError(null); setMsg(''); try { const r = await fn(); if (r && r.id) setA(r); else await load(); setMsg(done); } catch (e) { setError(e); } };

  if (!a) return error ? <><ErrorNote error={error} /><Link to="/alerts">Back to alerts</Link></> : <div className="muted">Loading…</div>;
  const p = a.permissions;
  const base = `/firm/alerts/${a.id}`;
  const toggle = (v: string) => setClose({ ...close, actions: close.actions.includes(v) ? close.actions.filter((x) => x !== v) : [...close.actions, v] });
  const upload = async () => {
    const file = fileRef.current?.files?.[0];
    if (!file) return;
    const form = new FormData(); form.set('file', file);
    await act(() => api('POST', `${base}/documents`, form), 'Document added.');
    if (fileRef.current) fileRef.current.value = '';
  };

  return (
    <>
      <div className="head">
        <div>
          <div className="crumbs"><Link to="/alerts">Alerts and Investigations</Link> /</div>
          <h1>{a.number} · {a.subjectName}</h1>
          <span className={`badge ${a.status}`}>{STATUS_TEXT[a.status] ?? a.status}</span>{' '}
          {a.disposition && <span className={`badge ${a.disposition}`}>{dispText(a.disposition)}</span>}{' '}
          <span className="muted">Customer {a.customerNumber} · raised {fmt(a.createdAt)}{a.assignedTo ? ` · investigator ${a.assignedTo}` : ''}</span>
        </div>
        <div className="row">
          <Link className="btn" to={`/cdd/${a.customerId}`}>Onboarding case</Link>
          {a.screeningId && <Link className="btn" to={`/screening/results/${a.screeningId}`}>Screening result</Link>}
          {p.canTake && <button className="primary" onClick={() => act(() => api('POST', `${base}/take`, {}), 'You are now the investigator.')}>Take this alert</button>}
        </div>
      </div>
      <ErrorNote error={error} />
      {msg && <div className="notice ok">{msg}</div>}
      {p.selfApprovalBlocked && <div className="notice info">You proposed this closure, so another approver must decide it.</div>}
      {a.decisionNote && <div className="notice info"><b>Checker's note:</b> {a.decisionNote}</div>}

      <div className="cols">
        <div>
          <div className="card">
            <h2>Potential matches</h2>
            <table>
              <thead><tr><th>List</th><th>Matched name</th><th>Reference</th><th>Match</th><th>Decision</th></tr></thead>
              <tbody>
                {a.hits.map((h: any) => (
                  <tr key={h.id}><td>{h.source}</td><td><b>{h.matchedName}</b><div className="muted small">{h.kind}{h.birthYear ? ' · birth year agrees' : ''}</div></td><td className="small">{h.ref}</td>
                    <td><b>{Math.round(h.score)}%</b></td>
                    <td>{h.decision ? <span className={`badge ${h.decision}`}>{dispText(h.decision)}</span> : <span className="muted small">Not decided</span>}</td></tr>
                ))}
                {a.hits.length === 0 && <tr><td colSpan={5} className="muted">No matches recorded.</td></tr>}
              </tbody>
            </table>
          </div>

          <div className="card">
            <h2>Documents</h2>
            <p className="muted small">Documents obtained during the investigation, for example proof of identity or source of funds.</p>
            {a.documents.length === 0 && <div className="muted">None yet.</div>}
            {a.documents.map((d: any) => (
              <div key={d.id} className="spread" style={{ padding: '4px 0' }}>
                <span>{d.fileName} <span className="muted small">· {fmt(d.uploadedAt)} · {d.uploadedBy}</span></span>
                <button className="sm" onClick={() => download('GET', `${base}/documents/${d.id}/content`, undefined, d.fileName).catch(setError)}>Open</button>
              </div>
            ))}
            {p.canInvestigate && (
              <div className="row" style={{ marginTop: 10 }}><input ref={fileRef} type="file" accept=".pdf,.png,.jpg,.jpeg,.docx,.xlsx" /><button onClick={upload}>Add document</button></div>
            )}
          </div>

          {p.canInvestigate && (
            <div className="card">
              <h2>Close the alert</h2>
              <p className="muted small">Choose the outcome of your investigation. A checker must approve it before the alert closes. A true or false match is recorded against every potential match above when it is approved.</p>
              <div className="grid2">
                {DISPOSITIONS.map((d) => (
                  <label key={d.value} className={`check`} style={{ display: 'block', padding: 8, border: '1px solid var(--line)', borderRadius: 8, background: close.disposition === d.value ? '#e8f0fc' : '#fff' }}>
                    <input type="radio" name="disp" checked={close.disposition === d.value} onChange={() => setClose({ ...close, disposition: d.value })} /> <b>{d.text}</b><div className="muted small">{d.help}</div>
                  </label>
                ))}
              </div>
              <div style={{ marginTop: 10 }}>
                <b className="small">Further actions (optional)</b>
                {ACTIONS.map((x) => <label key={x.value} className="check"><input type="checkbox" checked={close.actions.includes(x.value)} onChange={() => toggle(x.value)} /> {x.text}</label>)}
                {close.actions.includes('ADD_TO_WATCHLIST') && <div className="muted small">A watchlist entry is requested. It is {close.disposition === 'TRUE_MATCH' || close.disposition === 'CLOSED_UNSATISFACTORY' ? 'prohibited' : 'restricted'} and needs its own approval from a checker.</div>}
              </div>
              <label className="f" style={{ marginTop: 10 }}>Findings <span className="req">*</span><span className="help">What you checked and why you reached this outcome (at least 10 characters).</span>
                <textarea value={close.findings} maxLength={4000} onChange={(e) => setClose({ ...close, findings: e.target.value })} /></label>
              <div className="row" style={{ marginTop: 10 }}>
                <button className="primary" disabled={!close.disposition || close.findings.trim().length < 10}
                  onClick={() => window.confirm('Submit the closure for approval?') && act(() => api('POST', `${base}/submit`, close), 'Submitted for approval.')}>Submit for approval</button>
              </div>
            </div>
          )}

          {p.canDecide && (
            <div className="card">
              <h2>Decision</h2>
              <p><b>Proposed outcome:</b> <span className={`badge ${a.disposition}`}>{dispText(a.disposition)}</span>{a.actions.length > 0 && <> with {a.actions.map((x: string) => ACTIONS.find((y) => y.value === x)?.text.split(' (')[0]).join(' and ')}</>}</p>
              <p style={{ whiteSpace: 'pre-wrap' }}><b>Findings:</b> {a.findings}</p>
              <label className="f">Note <span className="help">Required when you return the alert.</span><textarea value={decisionNote} maxLength={2000} onChange={(e) => setDecisionNote(e.target.value)} /></label>
              <div className="row" style={{ marginTop: 10 }}>
                <button className="primary" onClick={() => window.confirm('Approve and close this alert?') && act(() => api('POST', `${base}/decide`, { decision: 'APPROVE', note: decisionNote }), 'Alert closed.')}>Approve and close</button>
                <button onClick={() => act(() => api('POST', `${base}/decide`, { decision: 'RETURN', note: decisionNote }), 'Returned to the maker.')}>Return to the maker</button>
              </div>
            </div>
          )}
        </div>

        <div>
          {p.canInvestigate && (
            <div className="card">
              <h2>Add a note</h2>
              <textarea value={note} maxLength={2000} onChange={(e) => setNote(e.target.value)} placeholder="What you did, who you contacted, what you found." />
              <div className="row" style={{ marginTop: 8 }}><button disabled={note.trim().length < 3} onClick={async () => { await act(() => api('POST', `${base}/notes`, { text: note }), 'Note added.'); setNote(''); }}>Add note</button></div>
            </div>
          )}
          <div className="card">
            <h2>History</h2>
            <ul className="timeline">
              {[...a.events].reverse().map((e: any, i: number) => (
                <li key={i}><div className="tl-title">{EVENT_TEXT[e.action] ?? e.action}</div>{e.note && <div style={{ whiteSpace: 'pre-wrap' }}>{e.note}</div>}<div className="tl-meta">{fmt(e.at)} · {e.by}</div></li>
              ))}
            </ul>
          </div>
        </div>
      </div>
    </>
  );
}
