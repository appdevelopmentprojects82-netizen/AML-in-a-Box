import { useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { api, download, fmtDate } from '../api';
import { ErrorNote, useSession } from '../App';
import { DateInput } from '../components/FormRenderer';

const EMPTY = { staffNo: '', staffName: '', lineManager: '', trainingName: '', trainingDate: '' };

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
  const [result, setResult] = useState<{ imported: number; duplicates: number; errors: { row: number; message: string }[] } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const load = useCallback(() => {
    if (!enabled) return;
    api('GET', `/firm/training?q=${encodeURIComponent(q)}&from=${from}&to=${to}`).then(setD).catch(setError);
  }, [enabled, q, from, to]);
  useEffect(() => { const t = setTimeout(load, 150); return () => clearTimeout(t); }, [load]);

  const head = <div className="head"><div><h1>Training Records</h1><div className="muted">The firm's record of staff training. Add a record, or download the Excel template, fill it in and upload it. Records are kept and cannot be changed or deleted.</div></div></div>;
  if (!enabled) return <>{head}<div className="notice info">This module is not enabled for your firm.</div></>;

  const add = async (e: FormEvent) => {
    e.preventDefault(); setError(null); setMsg(''); setResult(null);
    try { await api('POST', '/firm/training', { ...form, trainingDate: form.trainingDate }); setForm(EMPTY); setMsg('Training record added.'); load(); } catch (err) { setError(err); }
  };
  const upload = async () => {
    const file = fileRef.current?.files?.[0];
    if (!file) { setError(new Error('Choose the filled Excel file first')); return; }
    setError(null); setMsg(''); setResult(null);
    const body = new FormData(); body.set('file', file);
    try { const r = await api('POST', '/firm/training/upload', body); setResult(r); if (fileRef.current) fileRef.current.value = ''; load(); } catch (err) { setError(err); }
  };
  const params = `q=${encodeURIComponent(q)}&from=${from}&to=${to}`;

  return (
    <>
      {head}
      <ErrorNote error={error} />
      {msg && <div className="notice ok">{msg}</div>}
      {d?.canWrite && (
        <div className="cols">
          <form className="card" onSubmit={add}>
            <h2>Add a training record</h2>
            <div className="grid2">
              <label className="f">Staff number <span className="req">*</span><input type="text" value={form.staffNo} maxLength={40} required onChange={(e) => setForm({ ...form, staffNo: e.target.value })} /></label>
              <label className="f">Staff name <span className="req">*</span><input type="text" value={form.staffName} maxLength={120} required onChange={(e) => setForm({ ...form, staffName: e.target.value })} /></label>
              <label className="f">Line manager <span className="req">*</span><input type="text" value={form.lineManager} maxLength={120} required onChange={(e) => setForm({ ...form, lineManager: e.target.value })} /></label>
              <label className="f">Training name <span className="req">*</span><input type="text" value={form.trainingName} maxLength={200} required onChange={(e) => setForm({ ...form, trainingName: e.target.value })} /></label>
              <div><div style={{ fontWeight: 600, fontSize: 13 }}>Training date <span className="req">*</span></div><DateInput value={form.trainingDate} set={(v) => setForm({ ...form, trainingDate: v })} noFuture={false} /></div>
            </div>
            <div className="row" style={{ marginTop: 12 }}><button className="primary" disabled={!form.trainingDate}>Add record</button></div>
          </form>
          <div className="card">
            <h2>Upload from Excel</h2>
            <p className="muted small">Columns: staff number, staff name, line manager, training name and training date (dd-mmm-yyyy). Rows already held are skipped, and rows with a problem are listed so you can correct them.</p>
            <div className="row"><button onClick={() => download('GET', '/firm/training/template.xlsx', undefined, 'Training_Records_Template.xlsx').catch(setError)}>Download the template</button></div>
            <div className="row" style={{ marginTop: 10 }}><input ref={fileRef} type="file" accept=".xlsx" /><button className="primary" onClick={upload}>Upload</button></div>
            {result && (
              <div className={`notice ${result.errors.length ? 'warn' : 'ok'}`} style={{ marginTop: 10 }}>
                {result.imported} record(s) added, {result.duplicates} already held (skipped), {result.errors.length} with a problem.
                {result.errors.length > 0 && <ul>{result.errors.slice(0, 30).map((e) => <li key={e.row}>Row {e.row}: {e.message}</li>)}</ul>}
              </div>
            )}
          </div>
        </div>
      )}
      <div className="card">
        <div className="spread" style={{ marginBottom: 10 }}>
          <div className="row">
            <input type="search" placeholder="Search staff, manager or training" style={{ maxWidth: 320, marginTop: 0 }} value={q} onChange={(e) => setQ(e.target.value)} />
            <div className="row small" style={{ alignItems: 'flex-end' }}>From <DateInput value={from} set={setFrom} noFuture={false} /></div>
            <div className="row small" style={{ alignItems: 'flex-end' }}>To <DateInput value={to} set={setTo} noFuture={false} /></div>
          </div>
          <div className="row"><span className="muted small">{d?.total ?? 0} record(s)</span><button onClick={() => download('GET', `/firm/training/export.xlsx?${params}`, undefined, 'Training_Records.xlsx').catch(setError)}>Export to Excel</button></div>
        </div>
        <table>
          <thead><tr><th>Staff number</th><th>Staff name</th><th>Line manager</th><th>Training</th><th>Date</th><th>Source</th></tr></thead>
          <tbody>
            {d?.items.map((t) => <tr key={t.id}><td className="nowrap">{t.staffNo}</td><td>{t.staffName}</td><td>{t.lineManager}</td><td>{t.trainingName}</td><td className="nowrap">{fmtDate(t.trainingDate)}</td><td className="small muted">{t.source === 'UPLOAD' ? 'Excel upload' : 'Entered'}</td></tr>)}
            {d && d.items.length === 0 && <tr><td colSpan={6} className="muted">No training records.</td></tr>}
          </tbody>
        </table>
        {d && d.total > d.items.length && <div className="muted small" style={{ marginTop: 8 }}>The first {d.items.length} are shown. Narrow the search, or export to Excel for all of them.</div>}
      </div>
    </>
  );
}
