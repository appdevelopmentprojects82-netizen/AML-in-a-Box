import { useEffect, useState } from 'react';
import { api, fmtDate } from '../api';
import { DateInput } from '../components/FormRenderer';
import { ErrorNote, useSession } from '../App';
import { AuditTable, UsersPanel } from '../components/UsersPanel';

export function FirmUsers() {
  const [allow, setAllow] = useState<{ maxUsers: number | null; used: number } | null>(null);
  useEffect(() => { api('GET', '/firm/admin/user-allowance').then(setAllow).catch(() => {}); }, []);
  return (
    <>
      <div className="head"><div><h1>Users and roles</h1></div></div>
      {allow && <div className={`notice ${allow.maxUsers !== null && allow.used >= allow.maxUsers ? 'warn' : 'info'}`}>{allow.maxUsers === null ? `${allow.used} active users. No limit has been set for your firm.` : `${allow.used} of ${allow.maxUsers} allowed users are in use.${allow.used >= allow.maxUsers ? ' You cannot create more users until the vendor raises the limit or you disable someone.' : ''}`}</div>}
      <UsersPanel basePath="/firm/admin/users" />
    </>
  );
}

export function FirmAudit() {
  const [events, setEvents] = useState<any[]>([]);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => { api('GET', '/firm/audit').then(setEvents).catch(setError); }, []);
  return (
    <>
      <div className="head"><div><h1>Audit trail</h1></div></div>
      <ErrorNote error={error} />
      <div className="card"><AuditTable events={events} /></div>
    </>
  );
}

/** Public holidays of the country of the firm's head office. They are not counted in the turnaround-time clock of My Queue (weekends never are). */
export function FirmHolidays() {
  const [list, setList] = useState<{ id: string; date: string; name: string }[]>([]);
  const [date, setDate] = useState('');
  const [name, setName] = useState('');
  const [error, setError] = useState<unknown>(null);
  const load = () => api('GET', '/firm/holidays').then(setList).catch(setError);
  useEffect(() => { load(); }, []);
  const add = async (e: React.FormEvent) => {
    e.preventDefault(); setError(null);
    try { await api('POST', '/firm/holidays', { date, name }); setDate(''); setName(''); await load(); } catch (x) { setError(x); }
  };
  const remove = async (id: string) => { setError(null); try { await api('DELETE', `/firm/holidays/${id}`); await load(); } catch (x) { setError(x); } };
  return (
    <>
      <div className="head"><div><h1>Public holidays</h1></div></div>
      <ErrorNote error={error} />
      <div className="card">
        <form className="row" onSubmit={add} style={{ alignItems: 'flex-end' }}>
          <label className="f">Date <DateInput value={date} set={setDate} noFuture={false} /></label>
          <label className="f" style={{ flex: 1, minWidth: 220 }}>Holiday <input type="text" value={name} onChange={(e) => setName(e.target.value)} maxLength={100} placeholder="For example: UAE National Day" required /></label>
          <button className="primary" disabled={!date || !name.trim()}>Add holiday</button>
        </form>
        <table style={{ marginTop: 14 }}>
          <thead><tr><th>Date</th><th>Holiday</th><th /></tr></thead>
          <tbody>
            {list.map((h) => <tr key={h.id}><td className="nowrap">{fmtDate(h.date)}</td><td>{h.name}</td><td className="right"><button className="sm" onClick={() => remove(h.id)}>Remove</button></td></tr>)}
            {list.length === 0 && <tr><td colSpan={3} className="muted">No public holidays are listed yet, so only weekends are left out.</td></tr>}
          </tbody>
        </table>
      </div>
    </>
  );
}

/** The firm's risk appetite: nationalities it restricts or does not deal with at all. Risk assessments and screening use it. */
export function FirmRiskAppetite() {
  const { meta } = useSession();
  const [list, setList] = useState<{ id: string; country: string; countryName: string; level: string; comment: string }[]>([]);
  const [f, setF] = useState({ country: '', level: '', comment: '' });
  const [error, setError] = useState<unknown>(null);
  const load = () => api('GET', '/firm/risk-appetite').then((r) => setList(r.items)).catch(setError);
  useEffect(() => { load(); }, []);
  const save = async (e: React.FormEvent) => {
    e.preventDefault(); setError(null);
    try { await api('POST', '/firm/risk-appetite', f); setF({ country: '', level: '', comment: '' }); await load(); } catch (x) { setError(x); }
  };
  const remove = async (id: string) => { setError(null); try { await api('DELETE', `/firm/risk-appetite/${id}`); await load(); } catch (x) { setError(x); } };
  const names = new Intl.DisplayNames(['en'], { type: 'region' });
  const nm = (c: string) => { try { return names.of(c) ?? c; } catch { return c; } };
  return (
    <>
      <div className="head"><div><h1>Risk appetite</h1></div></div>
      <ErrorNote error={error} />
      <div className="card">
        <form onSubmit={save}>
          <div className="row" style={{ alignItems: 'flex-end' }}>
            <label className="f">Nationality
              <select value={f.country} onChange={(e) => setF({ ...f, country: e.target.value })} required>
                <option value="">Select…</option>
                {[...meta.countries].sort((a: string, b: string) => nm(a).localeCompare(nm(b))).map((c: string) => <option key={c} value={c}>{nm(c)}</option>)}
              </select></label>
            <label className="f">Level
              <select value={f.level} onChange={(e) => setF({ ...f, level: e.target.value })} required>
                <option value="">Select…</option><option value="RESTRICTED">Restricted</option><option value="PROHIBITED">Prohibited</option>
              </select></label>
            <label className="f" style={{ flex: 1, minWidth: 260 }}>Comment
              <input type="text" value={f.comment} maxLength={1000} required onChange={(e) => setF({ ...f, comment: e.target.value })} placeholder="The reason, from the firm's policy" /></label>
            <button className="primary" disabled={!f.country || !f.level || f.comment.trim().length < 3}>Save</button>
          </div>
        </form>
        <table style={{ marginTop: 14 }}>
          <thead><tr><th>Nationality</th><th>Level</th><th>Comment</th><th /></tr></thead>
          <tbody>
            {list.map((a) => <tr key={a.id}><td><b>{nm(a.country)}</b></td><td><span className={`badge ${a.level === 'PROHIBITED' ? 'REJECTED' : 'RETURNED'}`}>{a.level === 'PROHIBITED' ? 'Prohibited' : 'Restricted'}</span></td><td style={{ whiteSpace: 'pre-wrap' }}>{a.comment}</td><td className="right"><button className="sm" onClick={() => remove(a.id)}>Remove</button></td></tr>)}
            {list.length === 0 && <tr><td colSpan={4} className="muted">No nationality is restricted or prohibited yet.</td></tr>}
          </tbody>
        </table>
      </div>
    </>
  );
}
