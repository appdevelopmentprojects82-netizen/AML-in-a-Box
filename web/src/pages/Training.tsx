import { useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { api, download, fmtDate } from '../api';
import { ErrorNote, useSession } from '../App';
import { DateInput } from '../components/FormRenderer';

const EMPTY = { staffNo: '', staffName: '', trainingName: '', deliveryChannel: '', dueDate: '', completedDate: '' };
const CHANNEL: Record<string, string> = { FACE_TO_FACE: 'Face to face', ONLINE: 'Online' };

/** M11 Training Records: who was trained in what, and when. Entered one by one or uploaded from the Excel template. Records are kept and cannot be edited or deleted. */
export function TrainingPage() {
  const { modules } = useSession();
  const enabled = !!modules.find((m) => m.id === 'M11')?.enabled;
  const [d, setD] = useState<{ total: number; items: any[]; canWrite: boolean } | null>(null);
  const [q, setQ] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [form, setForm] = useState(EMPTY);
  const [error, setError] = useState<unknown>(null);
  const [msg, setMsg] = useState('');
  const [panel, setPanel] = useState<'' | 'add' | 'upload'>('');
  const [result, setResult] = useState<{ imported: number; duplicates: number; errors: { row: number; message: string }[] } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const load = useCallback(() => {
    if (!enabled) return;
    api('GET', `/firm/training?q=${encodeURIComponent(q)}&from=${from}&to=${to}`).then(setD).catch(setError);
  }, [enabled, q, from, to]);
  useEffect(() => { const t = setTimeout(load, 150); return () => clearTimeout(t); }, [load]);

  const head = <div className="head"><div><h1>Training Records</h1><div className="muted">The firm's record of staff training. Add a record with the + button, or upload a filled Excel template. Records are grouped by the year the training was completed, and are kept: they cannot be changed or deleted.</div></div></div>;
  if (!enabled) return <>{head}<div className="notice info">This module is not enabled for your firm.</div></>;

  const add = async (e: FormEvent) => {
    e.preventDefault(); setError(null); setMsg(''); setResult(null);
    try { await api('POST', '/firm/training', form); setForm(EMPTY); setMsg('Training record added.'); setPanel(''); load(); } catch (err) { setError(err); }
  };
  const upload = async () => {
    const file = fileRef.current?.files?.[0];
    if (!file) { setError(new Error('Choose the filled Excel file first')); return; }
    setError(null); setMsg(''); setResult(null);
    const body = new FormData(); body.set('file', file);
    try { const r = await api('POST', '/firm/training/upload', body); setResult(r); if (fileRef.current) fileRef.current.value = ''; if (!r.errors?.length) setPanel(''); setMsg(`${r.imported} record(s) added from the Excel file.`); load(); } catch (err) { setError(err); }
  };
  const params = `q=${encodeURIComponent(q)}&from=${from}&to=${to}`;
  const byYear = new Map<string, any[]>();
  for (const t of d?.items ?? []) { const y = String(t.completedDate).slice(0, 4); byYear.set(y, [...(byYear.get(y) ?? []), t]); }
  const years = [...byYear.entries()].sort((a, b) => b[0].localeCompare(a[0]));

  return (
    <>
      {head}
      <ErrorNote error={error} />
      {msg && <div className="notice ok">{msg}</div>}
      {d?.canWrite && panel === 'add' && (
        <form className="card" onSubmit={add}>
          <div className="spread"><h2 style={{ margin: 0 }}>Add a training record</h2><button type="button" className="sm" onClick={() => setPanel('')}>Close</button></div>
          <div className="grid3" style={{ marginTop: 12 }}>
            <label className="f">Staff number <span className="req">*</span><input type="text" value={form.staffNo} maxLength={40} required onChange={(e) => setForm({ ...form, staffNo: e.target.value })} /></label>
            <label className="f">Staff name <span className="req">*</span><input type="text" value={form.staffName} maxLength={120} required onChange={(e) => setForm({ ...form, staffName: e.target.value })} /></label>
            <label className="f">Training name <span className="req">*</span><input type="text" value={form.trainingName} maxLength={200} required onChange={(e) => setForm({ ...form, trainingName: e.target.value })} /></label>
            <label className="f">Delivery channel <span className="req">*</span>
              <select value={form.deliveryChannel} required onChange={(e) => setForm({ ...form, deliveryChannel: e.target.value })}>
                <option value="">Select…</option><option value="FACE_TO_FACE">Face to face</option><option value="ONLINE">Online</option>
              </select>
            </label>
            <div><div style={{ fontWeight: 600, fontSize: 13 }}>Due date</div><DateInput value={form.dueDate} set={(v) => setForm({ ...form, dueDate: v })} noFuture={false} /></div>
            <div><div style={{ fontWeight: 600, fontSize: 13 }}>Date completed <span className="req">*</span></div><DateInput value={form.completedDate} set={(v) => setForm({ ...form, completedDate: v })} noFuture={false} /></div>
          </div>
          <div className="row" style={{ marginTop: 14 }}><button className="primary" disabled={!form.completedDate || !form.deliveryChannel}>Add record</button></div>
        </form>
      )}
      {d?.canWrite && panel === 'upload' && (
        <div className="card">
          <div className="spread"><h2 style={{ margin: 0 }}>Upload training records from Excel</h2><button type="button" className="sm" onClick={() => setPanel('')}>Close</button></div>
          <p className="muted small">Columns: staff number, staff name, training name, delivery channel (face to face or online), due date and date completed (dd-mmm-yyyy). Download the template, fill it in and upload it. Uploaded records are added to the page below. Rows already held are skipped, and rows with a problem are listed so you can correct them.</p>
          <div className="row"><button onClick={() => download('GET', '/firm/training/template.xlsx', undefined, 'Training_Records_Template.xlsx').catch(setError)}>Download the template</button></div>
          <div className="row" style={{ marginTop: 10 }}><input ref={fileRef} type="file" accept=".xlsx" /><button className="primary" onClick={upload}>Upload the file</button></div>
          {result && (
            <div className={`notice ${result.errors.length ? 'warn' : 'ok'}`} style={{ marginTop: 10 }}>
              {result.imported} record(s) added, {result.duplicates} already held (skipped), {result.errors.length} with a problem.
              {result.errors.length > 0 && <ul>{result.errors.slice(0, 30).map((e) => <li key={e.row}>Row {e.row}: {e.message}</li>)}</ul>}
            </div>
          )}
        </div>
      )}
      <div className="card">
        <div className="spread" style={{ marginBottom: 10 }}>
          <div className="row">
            <input type="search" placeholder="Search staff or training" style={{ maxWidth: 320, marginTop: 0 }} value={q} onChange={(e) => setQ(e.target.value)} />
            <div className="row small" style={{ alignItems: 'flex-end' }}>Completed from <DateInput value={from} set={setFrom} noFuture={false} /></div>
            <div className="row small" style={{ alignItems: 'flex-end' }}>To <DateInput value={to} set={setTo} noFuture={false} /></div>
          </div>
          <div className="row">
            <span className="muted small">{d?.total ?? 0} record(s)</span>
            {d?.canWrite && <button className="primary" onClick={() => { setPanel(panel === 'add' ? '' : 'add'); setResult(null); }} aria-label="Add a training record" title="Add a training record"><b style={{ fontSize: 18, lineHeight: 1, marginRight: 6 }}>+</b>Add record</button>}
            {d?.canWrite && <button onClick={() => { setPanel(panel === 'upload' ? '' : 'upload'); setResult(null); }}>Upload Excel</button>}
            <button onClick={() => download('GET', `/firm/training/export.xlsx?${params}`, undefined, 'Training_Records.xlsx').catch(setError)}>Export to Excel</button>
          </div>
        </div>
        {d && d.items.length === 0 && <div className="muted">No training records.</div>}
        {years.map(([year, rows], i) => (
          <details className="collapse" key={year} open={i === 0}>
            <summary><span className="sumtitle">{year}</span><span className="badge">{rows.length} record(s)</span></summary>
            <div className="collapse-body">
              <table>
                <thead><tr><th>Staff number</th><th>Staff name</th><th>Training</th><th>Delivery channel</th><th>Due date</th><th>Date completed</th><th>Timing</th></tr></thead>
                <tbody>
                  {rows.map((t) => (
                    <tr key={t.id}>
                      <td className="nowrap">{t.staffNo}</td><td>{t.staffName}</td><td>{t.trainingName}</td>
                      <td>{t.deliveryChannel ? CHANNEL[t.deliveryChannel] : <span className="muted">—</span>}</td>
                      <td className="nowrap">{t.dueDate ? fmtDate(t.dueDate) : <span className="muted">—</span>}</td>
                      <td className="nowrap">{fmtDate(t.completedDate)}</td>
                      <td>{!t.dueDate ? <span className="muted">—</span> : t.completedDate <= t.dueDate ? <span className="badge ok">On time</span> : <span className="badge warn">Late</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
        ))}
        {d && d.total > d.items.length && <div className="muted small" style={{ marginTop: 8 }}>The first {d.items.length} are shown. Narrow the search, or export to Excel for all of them.</div>}
      </div>
    </>
  );
}
