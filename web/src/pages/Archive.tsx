import { useCallback, useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { api, fmt, fmtDate, label } from '../api';
import { ErrorNote, useSession } from '../App';

const STATUS_BADGE: Record<string, string> = { RETAINED: 'ACTIVE', ON_LEGAL_HOLD: 'RETURNED', RETENTION_PERIOD_ENDED: 'REJECTED' };
const STATUS_TEXT: Record<string, string> = { RETAINED: 'Retained', ON_LEGAL_HOLD: 'On legal hold', RETENTION_PERIOD_ENDED: 'Retention period ended' };
const EVENT_TEXT: Record<string, string> = { CDD_APPROVAL: 'CDD approval date', DOCUMENT_UPLOAD: 'Document upload date' };
const day = (iso: string) => fmtDate(iso);
const kb = (n: number) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`);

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
