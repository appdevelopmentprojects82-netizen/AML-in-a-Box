import { useCallback, useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { api, countryName, fmt, fmtDate } from '../api';
import { ErrorNote, useSession } from '../App';
import { DateInput } from '../components/FormRenderer';

const EMPTY = { name: '', restriction: '', reason: '', passportNo: '', nationalId: '', dateOfBirth: '', address: '', nationality: '', placeOfBirth: '' };

/** M04 Internal Watchlist: names the firm will not deal with (restricted) or must not deal with at all (prohibited). Every screening searches this list. */
export function WatchlistPage() {
  const { me, modules, meta } = useSession();
  const enabled = !!modules.find((m) => m.id === 'M04')?.enabled;
  const [d, setD] = useState<{ items: any[]; canAdd: boolean; canRemove: boolean; canApprove?: boolean } | null>(null);
  const [q, setQ] = useState('');
  const [form, setForm] = useState(EMPTY);
  const [error, setError] = useState<unknown>(null);
  const [msg, setMsg] = useState('');
  const load = useCallback(() => { if (enabled) api('GET', `/firm/watchlist?q=${encodeURIComponent(q)}`).then(setD).catch(setError); }, [enabled, q]);
  useEffect(() => { load(); }, [load]);

  const head = <div className="head"><div><h1>Internal Watchlist</h1><div className="muted">The firm's own list of restricted and prohibited names. Every screening also searches this list, and a match is shown with the reason.</div></div></div>;
  if (!enabled) return <>{head}<div className="notice info">This module is not enabled for your firm.</div></>;

  const add = async (e: FormEvent) => {
    e.preventDefault(); setError(null); setMsg('');
    try {
      await api('POST', '/firm/watchlist', { ...form, nationalId: form.nationalId.replace(/[\s-]/g, '') });
      setForm(EMPTY); setMsg('Submitted for approval. It appears in the checker\'s queue and is searched by screenings once a checker approves it.'); load();
    } catch (err) { setError(err); }
  };
  const decide = async (it: any, decision: 'APPROVE' | 'REJECT') => {
    let note = '';
    if (decision === 'REJECT') { const r = window.prompt(`Reject "${it.name}"? Give the reason:`); if (r === null) return; note = r; }
    setError(null); setMsg('');
    try { await api('POST', `/firm/watchlist/${it.id}/decide`, { decision, note }); setMsg(decision === 'APPROVE' ? 'Approved. The entry is now searched by every screening.' : 'Rejected.'); load(); } catch (err) { setError(err); }
  };
  const deleteDraft = async (it: any) => {
    if (!window.confirm(`Delete ${it.number} (${it.name}) permanently? It is still waiting for approval, so nothing has used it yet. This cannot be undone.`)) return;
    setError(null); setMsg('');
    try { await api('DELETE', `/firm/watchlist/${it.id}/draft`); setMsg('Deleted.'); load(); } catch (err) { setError(err); }
  };
  const remove = async (it: any) => {
    const reason = window.prompt(`Remove "${it.name}" from the watchlist? Give the reason for removing it (kept in the record):`);
    if (reason === null) return;
    setError(null); setMsg('');
    try { await api('DELETE', `/firm/watchlist/${it.id}`, { reason }); setMsg('Removed from the watchlist.'); load(); } catch (err) { setError(err); }
  };

  return (
    <>
      {head}
      <ErrorNote error={error} />
      {msg && <div className="notice ok">{msg}</div>}
      {d?.canAdd && (
        <form className="card" onSubmit={add}>
          <h2>Add a name to the watchlist</h2>
          <p className="muted small">A new entry goes to a checker for approval, and it appears in the checker's My queue. It is only searched by screenings once it is approved.</p>
          <p className="muted small">Only the name, the restriction and the reason are required. The other details help the screening tell people with the same name apart. The passport number box is also used for a company registration number.</p>
          <div className="grid3">
            <label className="f">Name <span className="req">*</span><input type="text" value={form.name} maxLength={200} required onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
            <label className="f">Restriction <span className="req">*</span>
              <select value={form.restriction} required onChange={(e) => setForm({ ...form, restriction: e.target.value })}>
                <option value="">Select…</option><option value="RESTRICTED">Restricted</option><option value="PROHIBITED">Prohibited</option>
              </select></label>
            <label className="f">Passport / company registration number<input type="text" value={form.passportNo} maxLength={40} onChange={(e) => setForm({ ...form, passportNo: e.target.value })} /></label>
            <label className="f">National ID (digits only, no dashes)<input type="text" value={form.nationalId} maxLength={40} onChange={(e) => setForm({ ...form, nationalId: e.target.value.replace(/[\s-]/g, '') })} /></label>
            <div><div className="f" style={{ fontWeight: 600, fontSize: 13 }}>Date of birth (dd-mmm-yyyy)</div><DateInput value={form.dateOfBirth} set={(v) => setForm({ ...form, dateOfBirth: v })} noFuture /></div>
            <label className="f">Nationality
              <select value={form.nationality} onChange={(e) => setForm({ ...form, nationality: e.target.value })}>
                <option value="">Select…</option>
                {[...meta.countries].sort((a, b) => countryName(a).localeCompare(countryName(b))).map((c) => <option key={c} value={c}>{countryName(c)}</option>)}
              </select></label>
            <label className="f">Place of birth<input type="text" value={form.placeOfBirth} maxLength={120} onChange={(e) => setForm({ ...form, placeOfBirth: e.target.value })} /></label>
            <label className="f" style={{ gridColumn: 'span 2' }}>Address<input type="text" value={form.address} maxLength={500} onChange={(e) => setForm({ ...form, address: e.target.value })} /></label>
          </div>
          <label className="f" style={{ marginTop: 10 }}>Reason <span className="req">*</span>
            <span className="help">Why is this name restricted or prohibited? This text is shown to anyone whose screening matches the name.</span>
            <textarea value={form.reason} maxLength={2000} required onChange={(e) => setForm({ ...form, reason: e.target.value })} /></label>
          <div className="row" style={{ marginTop: 12 }}><button className="primary">Submit for approval</button></div>
        </form>
      )}
      <div className="card">
        <div className="spread"><h2 style={{ margin: 0 }}>Watchlist {d && <span className="muted small">{d.items.length}</span>}</h2>
          <input type="search" placeholder="Search WL number, name, passport or ID" value={q} onChange={(e) => setQ(e.target.value)} style={{ maxWidth: 320 }} /></div>
        <table style={{ marginTop: 10 }}>
          <thead><tr><th>No.</th><th>Name</th><th>Restriction</th><th>Reason</th><th>Details</th><th>Status</th><th>Added</th><th /></tr></thead>
          <tbody>
            {d?.items.map((it) => (
              <tr key={it.id}>
                <td className="nowrap"><b>{it.number}</b></td>
                <td><b>{it.name}</b></td>
                <td><span className={`badge ${it.restriction === 'PROHIBITED' ? 'REJECTED' : 'RETURNED'}`}>{it.restriction === 'PROHIBITED' ? 'Prohibited' : 'Restricted'}</span></td>
                <td style={{ whiteSpace: 'pre-wrap', maxWidth: 320 }}>{it.reason}</td>
                <td className="small">
                  {it.passportNo && <div>Passport / reg. no.: {it.passportNo}</div>}
                  {it.nationalId && <div>National ID: {it.nationalId}</div>}
                  {it.dateOfBirth && <div>Born: {fmtDate(it.dateOfBirth)}{it.placeOfBirth ? `, ${it.placeOfBirth}` : ''}</div>}
                  {!it.dateOfBirth && it.placeOfBirth && <div>Born in: {it.placeOfBirth}</div>}
                  {it.nationality && <div>Nationality: {countryName(it.nationality)}</div>}
                  {it.address && <div>{it.address}</div>}
                </td>
                <td>
                  <span className={`badge ${it.status === 'ACTIVE' ? 'APPROVED' : it.status}`}>{it.status === 'ACTIVE' ? 'Active' : it.status === 'REJECTED' ? 'Rejected' : 'Waiting for approval'}</span>
                  {it.decisionNote && <div className="small muted" style={{ maxWidth: 200 }}>{it.decisionNote}</div>}
                  {it.sourceAlertId && <div className="small muted">From an alert closure</div>}
                </td>
                <td className="nowrap small">{fmt(it.createdAt)}<div className="muted">{it.createdBy}</div></td>
                <td className="nowrap">
                  {it.status === 'PENDING_APPROVAL' && d.canApprove && it.createdBy !== me.displayName && <><button className="sm primary" onClick={() => decide(it, 'APPROVE')}>Approve</button> <button className="sm" onClick={() => decide(it, 'REJECT')}>Reject</button> </>}
                  {it.status === 'PENDING_APPROVAL' && !it.sourceAlertId && it.createdById === me.id && <button className="sm danger" onClick={() => deleteDraft(it)}>Delete</button>}
                  {d.canRemove && it.status !== 'REJECTED' && <button className="sm" onClick={() => remove(it)}>Remove</button>}
                </td>
              </tr>
            ))}
            {d && d.items.length === 0 && <tr><td colSpan={8} className="muted">The watchlist is empty.</td></tr>}
          </tbody>
        </table>
      </div>
    </>
  );
}
