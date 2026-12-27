import { useCallback, useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { api, countryName, fmt, fmtDate } from '../api';
import { ErrorNote, useSession } from '../App';
import { DateInput } from '../components/FormRenderer';

const EMPTY = { name: '', restriction: '', category: '', reason: '', passportNo: '', nationalId: '', dateOfBirth: '', address: '', nationality: '', placeOfBirth: '' };
const STATUS_TEXT: Record<string, string> = { ACTIVE: 'Active', PENDING_APPROVAL: 'Waiting for approval', REJECTED: 'Rejected', SUSPENDED: 'Suspended (removed)' };
const kb = (n: number) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

/** Builds the request body; with files it is sent as a form, otherwise as plain JSON. */
function bodyOf(fields: Record<string, string>, files: File[]): FormData | Record<string, string> {
  if (!files.length) return fields;
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  for (const file of files) f.append('files', file);
  return f;
}

function Details({ form, setForm, countries, categories }: { form: typeof EMPTY; setForm: (f: typeof EMPTY) => void; countries: string[]; categories: string[] }) {
  return (
    <>
      <div className="grid3">
        <label className="f">Name <span className="req">*</span><input type="text" value={form.name} maxLength={200} required onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
        <label className="f">Listing Category <span className="req">*</span>
          <select value={form.category} required onChange={(e) => setForm({ ...form, category: e.target.value })}>
            <option value="">Select…</option>{categories.map((c) => <option key={c} value={c}>{c}</option>)}
          </select></label>
        <label className="f">Restriction <span className="req">*</span>
          <select value={form.restriction} required onChange={(e) => setForm({ ...form, restriction: e.target.value })}>
            <option value="">Select…</option><option value="RESTRICTED">Restricted</option><option value="PROHIBITED">Prohibited</option>
          </select></label>
        <label className="f">Passport / company registration number<input type="text" value={form.passportNo} maxLength={40} onChange={(e) => setForm({ ...form, passportNo: e.target.value })} /></label>
        <label className="f">National ID (no dashes)<input type="text" value={form.nationalId} maxLength={40} onChange={(e) => setForm({ ...form, nationalId: e.target.value.replace(/[\s-]/g, '') })} /></label>
        <div><div className="f" style={{ fontWeight: 600, fontSize: 13 }}>Date of birth</div><DateInput value={form.dateOfBirth} set={(v) => setForm({ ...form, dateOfBirth: v })} noFuture /></div>
        <label className="f">Nationality
          <select value={form.nationality} onChange={(e) => setForm({ ...form, nationality: e.target.value })}>
            <option value="">Select…</option>
            {[...countries].sort((a, b) => countryName(a).localeCompare(countryName(b))).map((c) => <option key={c} value={c}>{countryName(c)}</option>)}
          </select></label>
        <label className="f">Place of birth<input type="text" value={form.placeOfBirth} maxLength={120} onChange={(e) => setForm({ ...form, placeOfBirth: e.target.value })} /></label>
        <label className="f" style={{ gridColumn: 'span 2' }}>Address<input type="text" value={form.address} maxLength={500} onChange={(e) => setForm({ ...form, address: e.target.value })} /></label>
      </div>
      <label className="f" style={{ marginTop: 10 }}>Reason for listing <span className="req">*</span>
        <textarea value={form.reason} maxLength={2000} required onChange={(e) => setForm({ ...form, reason: e.target.value })} /></label>
    </>
  );
}

function Attach({ files, setFiles }: { files: File[]; setFiles: (f: File[]) => void }) {
  return (
    <label className="f" style={{ marginTop: 10 }}>Documents <span className="help">Optional. PDF, JPG, PNG, Word or Excel; up to 10 files, 10 MB each.</span>
      <input type="file" multiple onChange={(e) => setFiles(Array.from(e.target.files ?? []).slice(0, 10))} />
      {files.length > 0 && <span className="muted small">{files.map((f) => `${f.name} (${kb(f.size)})`).join(', ')}</span>}
    </label>
  );
}

/** M04 Internal Watchlist: names the firm will not deal with (restricted) or must not deal with at all (prohibited). Every screening searches this list. */
export function WatchlistPage() {
  const { me, modules, meta } = useSession();
  const enabled = !!modules.find((m) => m.id === 'M04')?.enabled;
  const [d, setD] = useState<{ items: any[]; categories: string[]; canAdd: boolean; canRemove: boolean; canAmend: boolean; canApprove?: boolean } | null>(null);
  const [q, setQ] = useState('');
  const [flt, setFlt] = useState({ status: '', category: '' });
  const [mode, setMode] = useState<'' | 'add' | 'remove' | 'amend'>('');
  const [form, setForm] = useState(EMPTY);
  const [files, setFiles] = useState<File[]>([]);
  const [removal, setRemoval] = useState({ entryId: '', number: '', name: '', passportNo: '', nationalId: '', reason: '' });
  const [amend, setAmend] = useState<any>(null);
  const [amendReason, setAmendReason] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [msg, setMsg] = useState('');
  const load = useCallback(() => {
    if (!enabled) return;
    const p = new URLSearchParams({ q }); if (flt.status) p.set('status', flt.status); if (flt.category) p.set('category', flt.category);
    api('GET', `/firm/watchlist?${p}`).then(setD).catch(setError);
  }, [enabled, q, flt]);
  useEffect(() => { load(); }, [load]);

  const head = <div className="head"><div><h1>Internal Watchlist</h1></div></div>;
  if (!enabled) return <>{head}<div className="notice info">This module is not enabled for your firm.</div></>;

  const done = (text: string) => { setMsg(text); setMode(''); setFiles([]); setAmend(null); setAmendReason(''); load(); };
  const add = async (e: FormEvent) => {
    e.preventDefault(); setError(null); setMsg('');
    try { await api('POST', '/firm/watchlist', bodyOf({ ...form }, files)); setForm(EMPTY); done('Submitted for approval. It appears in the checker\'s queue and is searched by screenings once a checker approves it.'); } catch (err) { setError(err); }
  };
  const raiseRemoval = async (e: FormEvent) => {
    e.preventDefault(); setError(null); setMsg('');
    try { await api('POST', '/firm/watchlist/removals', bodyOf({ ...removal }, files)); setRemoval({ entryId: '', number: '', name: '', passportNo: '', nationalId: '', reason: '' }); done('The removal was submitted for approval. The entry stays in force until a checker approves.'); } catch (err) { setError(err); }
  };
  const raiseAmendment = async (e: FormEvent) => {
    e.preventDefault(); setError(null); setMsg('');
    try { await api('POST', `/firm/watchlist/${amend.id}/amendment`, bodyOf({ ...form, amendmentReason: amendReason }, files)); setForm(EMPTY); done('The amendment was submitted for approval. The entry stays as it is until a checker approves.'); } catch (err) { setError(err); }
  };
  const startAmend = (it: any) => {
    setAmend(it); setMode('amend'); setMsg(''); setFiles([]);
    setForm({ name: it.name, restriction: it.restriction, category: it.category ?? '', reason: it.reason, passportNo: it.passportNo ?? '', nationalId: it.nationalId ?? '', dateOfBirth: it.dateOfBirth ?? '', address: it.address ?? '', nationality: it.nationality ?? '', placeOfBirth: it.placeOfBirth ?? '' });
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };
  const startRemoval = (it: any) => { setMode('remove'); setMsg(''); setRemoval({ entryId: it.id, number: it.number, name: it.name, passportNo: it.passportNo ?? '', nationalId: it.nationalId ?? '', reason: '' }); window.scrollTo({ top: 0, behavior: 'smooth' }); };
  const decide = async (it: any, decision: 'APPROVE' | 'REJECT') => {
    let note = '';
    if (decision === 'REJECT') { const r = window.prompt(`Reject "${it.name}"? Give the reason:`); if (r === null) return; note = r; }
    setError(null); setMsg('');
    try { await api('POST', `/firm/watchlist/${it.id}/decide`, { decision, note }); setMsg(decision === 'APPROVE' ? 'Approved. The entry is now searched by every screening.' : 'Rejected.'); load(); } catch (err) { setError(err); }
  };
  const decideReq = async (it: any, decision: 'APPROVE' | 'REJECT') => {
    let note = '';
    if (decision === 'REJECT') { const r = window.prompt(`Reject the ${it.pendingRequest.type === 'REMOVAL' ? 'removal' : 'amendment'} of "${it.name}"? Give the reason:`); if (r === null) return; note = r; }
    setError(null); setMsg('');
    try { await api('POST', `/firm/watchlist/requests/${it.pendingRequest.id}/decide`, { decision, note }); setMsg(decision === 'APPROVE' ? 'Approved.' : 'Rejected.'); load(); } catch (err) { setError(err); }
  };
  const deleteDraft = async (it: any) => {
    if (!window.confirm(`Delete ${it.number} (${it.name}) permanently? It is still waiting for approval, so nothing has used it yet. This cannot be undone.`)) return;
    setError(null); setMsg('');
    try { await api('DELETE', `/firm/watchlist/${it.id}/draft`); setMsg('Deleted.'); load(); } catch (err) { setError(err); }
  };
  const cats = d?.categories ?? [];

  return (
    <>
      {head}
      <ErrorNote error={error} />
      {msg && <div className="notice ok">{msg}</div>}
      <div className="card">
        <div className="spread">
          <input type="search" placeholder="Search WL number, name, passport, ID or category" value={q} onChange={(e) => setQ(e.target.value)} style={{ maxWidth: 380 }} />
          <div className="row">
            {d?.canAdd && <button className={mode === 'add' ? 'primary' : ''} onClick={() => { setMode(mode === 'add' ? '' : 'add'); setForm(EMPTY); setFiles([]); setAmend(null); setMsg(''); }}>Addition</button>}
            {d?.canRemove && <button className={mode === 'remove' ? 'primary' : ''} onClick={() => { setMode(mode === 'remove' ? '' : 'remove'); setFiles([]); setMsg(''); setRemoval({ entryId: '', number: '', name: '', passportNo: '', nationalId: '', reason: '' }); }}>Removal</button>}
            {d?.canAmend && <button className={mode === 'amend' ? 'primary' : ''} onClick={() => { setMode(mode === 'amend' ? '' : 'amend'); setAmend(null); setFiles([]); setMsg(''); }}>Amendment</button>}
            <a className="btn" href="/api/v1/firm/watchlist/export.xlsx">Export to Excel</a>
          </div>
        </div>
      </div>

      {mode === 'add' && (
        <form className="card" onSubmit={add}>
          <h2>Addition</h2>
          <Details form={form} setForm={setForm} countries={meta.countries} categories={cats} />
          <Attach files={files} setFiles={setFiles} />
          <div className="row" style={{ marginTop: 12 }}><button className="primary">Submit for approval</button></div>
        </form>
      )}
      {mode === 'remove' && (
        <form className="card" onSubmit={raiseRemoval}>
          <h2>Removal</h2>
          <div className="grid3">
            <label className="f">WL number<input type="text" value={removal.number} placeholder="WL00001" maxLength={20} onChange={(e) => setRemoval({ ...removal, number: e.target.value, entryId: '' })} /></label>
            <label className="f">Name<input type="text" value={removal.name} maxLength={200} onChange={(e) => setRemoval({ ...removal, name: e.target.value, entryId: '' })} /></label>
            <label className="f">Passport / company registration number<input type="text" value={removal.passportNo} maxLength={40} onChange={(e) => setRemoval({ ...removal, passportNo: e.target.value, entryId: '' })} /></label>
            <label className="f">National ID (no dashes)<input type="text" value={removal.nationalId} maxLength={40} onChange={(e) => setRemoval({ ...removal, nationalId: e.target.value.replace(/[\s-]/g, ''), entryId: '' })} /></label>
          </div>
          <label className="f" style={{ marginTop: 10 }}>Reason for removal <span className="req">*</span>
            <textarea value={removal.reason} maxLength={2000} required onChange={(e) => setRemoval({ ...removal, reason: e.target.value })} /></label>
          <Attach files={files} setFiles={setFiles} />
          <div className="row" style={{ marginTop: 12 }}><button className="primary">Submit for approval</button></div>
        </form>
      )}
      {mode === 'amend' && !amend && <div className="notice info">Choose the listing to amend in the database below and press Amend.</div>}
      {mode === 'amend' && amend && (
        <form className="card" onSubmit={raiseAmendment}>
          <h2>Amendment of {amend.number}</h2>
          <Details form={form} setForm={setForm} countries={meta.countries} categories={cats} />
          <label className="f" style={{ marginTop: 10 }}>Reason for the amendment <span className="req">*</span>
            <textarea value={amendReason} maxLength={2000} required onChange={(e) => setAmendReason(e.target.value)} /></label>
          <Attach files={files} setFiles={setFiles} />
          <div className="row" style={{ marginTop: 12 }}><button className="primary">Submit for approval</button> <button type="button" onClick={() => { setAmend(null); setMode(''); }}>Cancel</button></div>
        </form>
      )}

      <div className="card">
        <div className="spread"><h2 style={{ margin: 0 }}>Watchlist database {d && <span className="muted small">{d.items.length}</span>}</h2>
          <div className="row">
            <select value={flt.status} onChange={(e) => setFlt({ ...flt, status: e.target.value })}><option value="">All statuses</option>{Object.entries(STATUS_TEXT).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
            <select value={flt.category} onChange={(e) => setFlt({ ...flt, category: e.target.value })}><option value="">All categories</option>{cats.map((c) => <option key={c} value={c}>{c}</option>)}</select>
          </div>
        </div>
        <div style={{ overflowX: 'auto' }}>
        <table style={{ marginTop: 10 }}>
          <thead><tr><th>No.</th><th>Name</th><th>Category</th><th>Restriction</th><th>Reason</th><th>Details</th><th>Status</th><th>Added</th><th /></tr></thead>
          <tbody>
            {d?.items.map((it) => (
              <tr key={it.id} style={it.status === 'SUSPENDED' ? { opacity: 0.7 } : undefined}>
                <td className="nowrap"><b>{it.number}</b></td>
                <td><b>{it.name}</b></td>
                <td className="small">{it.category ?? <span className="muted">—</span>}</td>
                <td><span className={`badge ${it.restriction === 'PROHIBITED' ? 'REJECTED' : 'RETURNED'}`}>{it.restriction === 'PROHIBITED' ? 'Prohibited' : 'Restricted'}</span></td>
                <td style={{ whiteSpace: 'pre-wrap', maxWidth: 300 }}>{it.reason}</td>
                <td className="small">
                  {it.passportNo && <div>Passport / reg. no.: {it.passportNo}</div>}
                  {it.nationalId && <div>National ID: {it.nationalId}</div>}
                  {it.dateOfBirth && <div>Born: {fmtDate(it.dateOfBirth)}{it.placeOfBirth ? `, ${it.placeOfBirth}` : ''}</div>}
                  {!it.dateOfBirth && it.placeOfBirth && <div>Born in: {it.placeOfBirth}</div>}
                  {it.nationality && <div>Nationality: {countryName(it.nationality)}</div>}
                  {it.address && <div>{it.address}</div>}
                  {it.files.map((f: any) => <div key={f.id}><a href={`/api/v1/firm/watchlist/files/${f.id}`}>{f.fileName}</a></div>)}
                </td>
                <td>
                  <span className={`badge ${it.status === 'ACTIVE' ? 'APPROVED' : it.status === 'SUSPENDED' ? 'REJECTED' : it.status}`}>{STATUS_TEXT[it.status] ?? it.status}</span>
                  {it.status === 'SUSPENDED' && <div className="small" style={{ maxWidth: 220 }}><b>Removal reason:</b> {it.suspensionReason}<div className="muted">{fmt(it.suspendedAt)}</div></div>}
                  {it.pendingRequest && <div className="small muted">{it.pendingRequest.type === 'REMOVAL' ? 'Removal' : 'Amendment'} waiting for approval</div>}
                  {it.decisionNote && <div className="small muted" style={{ maxWidth: 200 }}>{it.decisionNote}</div>}
                  {it.sourceAlertId && <div className="small muted">From an alert closure</div>}
                </td>
                <td className="nowrap small">{fmt(it.createdAt)}<div className="muted">{it.createdBy}</div></td>
                <td className="nowrap">
                  {it.status === 'PENDING_APPROVAL' && d.canApprove && it.createdBy !== me.displayName && <><button className="sm primary" onClick={() => decide(it, 'APPROVE')}>Approve</button> <button className="sm" onClick={() => decide(it, 'REJECT')}>Reject</button> </>}
                  {it.status === 'PENDING_APPROVAL' && !it.sourceAlertId && it.createdById === me.id && <button className="sm danger" onClick={() => deleteDraft(it)}>Delete</button>}
                  {it.pendingRequest && d.canApprove && it.pendingRequest.requestedById !== me.id && <><button className="sm primary" onClick={() => decideReq(it, 'APPROVE')}>Approve {it.pendingRequest.type === 'REMOVAL' ? 'removal' : 'amendment'}</button> <button className="sm" onClick={() => decideReq(it, 'REJECT')}>Reject</button> </>}
                  {it.status === 'ACTIVE' && !it.pendingRequest && d.canAmend && <button className={`sm${mode === 'amend' ? ' primary' : ''}`} onClick={() => startAmend(it)}>Amend</button>}{' '}
                  {it.status === 'ACTIVE' && !it.pendingRequest && d.canRemove && <button className="sm" onClick={() => startRemoval(it)}>Remove</button>}
                </td>
              </tr>
            ))}
            {d && d.items.length === 0 && <tr><td colSpan={9} className="muted">Nothing on the watchlist matches.</td></tr>}
          </tbody>
        </table>
        </div>
      </div>
    </>
  );
}
