import { useCallback, useEffect, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, download, fmt, label } from '../api';
import { ErrorNote, useSession } from '../App';
import { DateInput } from '../components/FormRenderer';

type Sar = any;
const T = ({ v, set, ...rest }: { v: string; set: (s: string) => void; type?: string; ph?: string }) => rest.type === 'date'
  ? <DateInput value={v} set={set} noFuture={false} />
  : <input type={rest.type ?? 'text'} value={v} placeholder={rest.ph} onChange={(e) => set(e.target.value)} />;
const L = ({ t, children, wide }: { t: string; children: ReactNode; wide?: boolean }) => <label className="f" style={wide ? { gridColumn: '1 / -1' } : undefined}>{t}{children}</label>;

/** M07: SAR / STR drafting. Choose a client to fill the form from the CDD record; what a person must judge stays blank. */
export function SarPage() {
  const { id } = useParams();
  const { modules, me } = useSession();
  const enabled = !!modules.find((m) => m.id === 'M07')?.enabled;
  const canWrite = me.roles.includes('COMPLIANCE_OFFICER');
  return enabled ? (id ? <SarEditor id={id} canWrite={canWrite} /> : <SarList canWrite={canWrite} />) : <><div className="head"><div><h1>goAML SAR / STR</h1></div></div><div className="notice info">This module is not enabled for your firm.</div></>;
}

function SarList({ canWrite }: { canWrite: boolean }) {
  const nav = useNavigate();
  const [items, setItems] = useState<any[]>([]);
  const [error, setError] = useState<unknown>(null);
  const [q, setQ] = useState('');
  const [found, setFound] = useState<any[]>([]);
  const [type, setType] = useState('STR');
  useEffect(() => { api('GET', '/firm/sar').then(setItems).catch(setError); }, []);
  const search = async (e: FormEvent) => { e.preventDefault(); setError(null); try { setFound(await api('GET', `/firm/sar/customers?q=${encodeURIComponent(q.trim())}`)); } catch (err) { setError(err); } };
  const create = async (customerId?: string) => { setError(null); try { const r = await api('POST', '/firm/sar', { type, ...(customerId ? { customerId } : {}) }); nav(`/sar/${r.id}`); } catch (err) { setError(err); } };
  return (
    <>
      <div className="head"><div><h1>goAML SAR / STR</h1><div className="muted">A fillable Suspicious Activity / Transaction Report in the goAML layout. It is a working draft exported to Word; it is <b>not</b> filed from here — the officer files it in goAML.</div></div></div>
      <ErrorNote error={error} />
      {canWrite && (
        <div className="card">
          <h2>Start a report</h2>
          <form className="row" onSubmit={search}>
            <select value={type} onChange={(e) => setType(e.target.value)} style={{ width: 160, margin: 0 }}><option value="STR">STR (transaction)</option><option value="SAR">SAR (activity)</option></select>
            <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search the client: name, passport, national ID, phone, e-mail" required minLength={2} style={{ flex: 1, margin: 0 }} />
            <button className="primary">Search client</button>
            <button type="button" onClick={() => create()}>Start a blank report</button>
          </form>
          {found.length > 0 && (
            <table style={{ marginTop: 10 }}><tbody>{found.map((c) => (
              <tr key={c.customerId}><td><b>{c.name}</b><div className="muted small">{c.customerNumber} · {label(c.customerType)}</div></td><td className="small">{c.passportNumber ?? ''} {c.nationalId ?? ''}</td><td className="right"><button className="primary sm" onClick={() => create(c.customerId)}>Use this client</button></td></tr>
            ))}</tbody></table>
          )}
          {found.length === 0 && q && <p className="muted small">Press "Search client" to see matches.</p>}
        </div>
      )}
      <div className="card">
        <h2>Reports</h2>
        <table>
          <thead><tr><th>Reference</th><th>Type</th><th>Subject</th><th>Status</th><th>Updated</th></tr></thead>
          <tbody>{items.map((s) => <tr key={s.id} className="click" onClick={() => nav(`/sar/${s.id}`)}><td><b>{s.reference}</b></td><td>{s.type}</td><td>{s.subjectName || '—'}<div className="muted small">{s.customerNumber ?? ''}</div></td><td><span className={`badge ${s.status === 'EXPORTED' ? 'ACTIVE' : 'DRAFT'}`}>{label(s.status)}</span></td><td className="nowrap">{fmt(s.updatedAt)}</td></tr>)}
            {items.length === 0 && <tr><td colSpan={5} className="muted">No reports yet.</td></tr>}</tbody>
        </table>
      </div>
    </>
  );
}

function SarEditor({ id, canWrite }: { id: string; canWrite: boolean }) {
  const [s, setS] = useState<Sar>(null);
  const [data, setData] = useState<any>(null);
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [msg, setMsg] = useState('');
  const [q, setQ] = useState('');
  const [found, setFound] = useState<any[]>([]);
  const apply = useCallback((r: Sar) => { setS(r); setData(r.data); setDirty(false); }, []);
  useEffect(() => { api('GET', `/firm/sar/${id}`).then(apply).catch(setError); }, [id, apply]);
  if (!s || !data) return <><ErrorNote error={error} /><div className="muted">Loading…</div></>;
  const ro = !canWrite;
  const up = (fn: (d: any) => void) => { const d = JSON.parse(JSON.stringify(data)); fn(d); setData(d); setDirty(true); setMsg(''); };
  const save = async () => { setError(null); try { apply(await api('PUT', `/firm/sar/${id}`, { data })); setMsg('Saved.'); return true; } catch (e) { setError(e); return false; } };
  const search = async (e: FormEvent) => { e.preventDefault(); setError(null); try { setFound(await api('GET', `/firm/sar/customers?q=${encodeURIComponent(q.trim())}`)); } catch (err) { setError(err); } };
  const link = async (customerId: string) => {
    if (dirty && !(await save())) return;
    setError(null);
    try { apply(await api('POST', `/firm/sar/${id}/customer`, { customerId })); setFound([]); setQ(''); setMsg('The subject, related parties and payment details were filled from the CDD record. Check them and complete the blank fields.'); } catch (e) { setError(e); }
  };
  const exportDoc = async (kind: 'export.docx' | 'package.zip') => {
    if (dirty && !(await save())) return;
    setError(null);
    try { await download('GET', `/firm/sar/${id}/${kind}`, undefined, kind === 'export.docx' ? `${s.reference}.docx` : `${s.reference}.zip`); setMsg(kind === 'export.docx' ? 'Word file downloaded.' : 'The customer folder was downloaded as a ZIP: unzip it to get the folder with the Word report and all the customer\'s documents.'); } catch (e) { setError(e); }
  };
  const sub = data.subject; const person = sub.kind === 'PERSON';
  const f = (path: string[]) => ({ v: path.reduce((o: any, k) => o[k], data) as string, set: (val: string) => up((d) => { const last = path[path.length - 1]; path.slice(0, -1).reduce((o: any, k) => o[k], d)[last] = val; }) });

  return (
    <>
      <div className="head">
        <div><div className="crumbs"><Link to="/sar">goAML SAR / STR</Link> /</div><h1>{s.reference} · {s.type}</h1><span className={`badge ${s.status === 'EXPORTED' ? 'ACTIVE' : 'DRAFT'}`}>{label(s.status)}</span> <span className="muted small">Updated {fmt(s.updatedAt)}</span></div>
        <div className="row">
          {canWrite && <button onClick={save} disabled={!dirty}>Save draft</button>}
          <button className="primary" onClick={() => exportDoc('export.docx')}>Export to Word</button>
          <button className="gold" onClick={() => exportDoc('package.zip')} disabled={!s.customerId}>Export Word + customer folder</button>
        </div>
      </div>
      <ErrorNote error={error} />
      {msg && <div className="notice ok">{msg}</div>}
      <div className="notice info">Fields filled from the customer record come from the approved CDD. Fields that need a person's judgement (grounds for suspicion, indicators, transactions, action taken, sign-off) are left blank for the officer. Nothing is sent to the FIU.</div>

      {canWrite && (
        <form className="card" onSubmit={search}>
          <h2>Client</h2>
          <p className="small">{s.customerNumber ? <>Linked to <b>{s.customerNumber}</b> — {sub.name}. Choose another client to refill the subject section.</> : 'No client linked. Search and choose one to fill the form.'}</p>
          <div className="row"><input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Name, passport, national ID, phone, e-mail" minLength={2} style={{ flex: 1, margin: 0 }} required /><button className="primary">Search</button></div>
          {found.length > 0 && <table style={{ marginTop: 10 }}><tbody>{found.map((c) => <tr key={c.customerId}><td><b>{c.name}</b><div className="muted small">{c.customerNumber} · {label(c.customerType)}</div></td><td className="right"><button className="sm primary" type="button" onClick={() => link(c.customerId)}>Use this client</button></td></tr>)}</tbody></table>}
        </form>
      )}

      <fieldset disabled={ro} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
        <div className="card"><h2>1 · Report</h2><div className="grid3">
          <L t="Reference"><T {...f(['report', 'reference'])} /></L><L t="Report date"><T type="date" {...f(['report', 'reportDate'])} /></L>
          <L t="Priority (set by the officer)"><select value={data.report.priority} onChange={(e) => up((d) => { d.report.priority = e.target.value; })}><option value="">Select…</option><option>Normal</option><option>Urgent</option></select></L>
          <L t="Previous reference (if a follow-up)"><T {...f(['report', 'previousReference'])} /></L></div></div>

        <div className="card"><h2>2 · Reporting entity</h2><div className="grid3">
          <L t="Name"><T {...f(['reportingEntity', 'name'])} /></L><L t="goAML licence / registration"><T {...f(['reportingEntity', 'licence'])} /></L>
          <L t="Compliance officer"><T {...f(['reportingEntity', 'officer'])} /></L><L t="Officer e-mail"><T {...f(['reportingEntity', 'officerEmail'])} /></L><L t="Officer phone"><T {...f(['reportingEntity', 'phone'])} /></L></div></div>

        <div className="card"><h2>3 · Subject {person ? '(person)' : '(company)'}</h2><div className="grid3">
          <L t="Customer number"><T {...f(['subject', 'customerNumber'])} /></L>
          <L t="Subject type"><select value={sub.kind} onChange={(e) => up((d) => { d.subject.kind = e.target.value; })}><option value="PERSON">Person</option><option value="ENTITY">Company</option></select></L>
          <L t={person ? 'Full name' : 'Company name'}><T {...f(['subject', 'name'])} /></L>
          {person ? <>
            <L t="Date of birth"><T type="date" {...f(['subject', 'dateOfBirth'])} /></L><L t="Place of birth"><T {...f(['subject', 'placeOfBirth'])} /></L><L t="Occupation"><T {...f(['subject', 'occupation'])} /></L>
            <L t="Nationality"><T {...f(['subject', 'nationality'])} /></L><L t="Second nationality"><T {...f(['subject', 'secondNationality'])} /></L><L t="Country of residence"><T {...f(['subject', 'residence'])} /></L>
            <L t="Passport number"><T {...f(['subject', 'passportNumber'])} /></L><L t="Passport issue date"><T type="date" {...f(['subject', 'passportIssueDate'])} /></L><L t="Passport expiry date"><T type="date" {...f(['subject', 'passportExpiryDate'])} /></L>
            <L t="National ID (no dashes)"><T {...f(['subject', 'nationalId'])} /></L><L t="National ID issue date"><T type="date" {...f(['subject', 'nationalIdIssueDate'])} /></L><L t="National ID expiry date"><T type="date" {...f(['subject', 'nationalIdExpiryDate'])} /></L>
          </> : <>
            <L t="Licence / registration number"><T {...f(['subject', 'licenceNumber'])} /></L><L t="Incorporation date"><T type="date" {...f(['subject', 'incorporationDate'])} /></L><L t="Country of operation"><T {...f(['subject', 'residence'])} /></L>
            <L t="Country of incorporation"><T {...f(['subject', 'nationality'])} /></L><L t="Business activity" wide><T {...f(['subject', 'businessActivity'])} /></L>
          </>}
          <L t="Phone"><T {...f(['subject', 'phone'])} /></L><L t="E-mail"><T {...f(['subject', 'email'])} /></L><L t="Address" wide><T {...f(['subject', 'address'])} /></L></div></div>

        <div className="card"><h2>4 · Related parties</h2>
          <table><thead><tr><th>Name</th><th>Role</th><th>%</th><th>Nationality</th><th>Residence</th><th /></tr></thead><tbody>
            {data.parties.map((p: any, i: number) => <tr key={i}>{(['name', 'role', 'percent', 'nationality', 'residence'] as const).map((k) => <td key={k}><input type="text" value={p[k]} onChange={(e) => up((d) => { d.parties[i][k] = e.target.value; })} /></td>)}<td><button type="button" className="sm" onClick={() => up((d) => { d.parties.splice(i, 1); })}>Remove</button></td></tr>)}
            {data.parties.length === 0 && <tr><td colSpan={6} className="muted">None.</td></tr>}</tbody></table>
          {!ro && <button type="button" className="sm" style={{ marginTop: 8 }} onClick={() => up((d) => { d.parties.push({ name: '', role: '', percent: '', nationality: '', residence: '' }); })}>+ Add a party</button>}</div>

        <div className="card"><h2>5 · Grounds for suspicion <span className="muted small">for the officer to write</span></h2><div className="stack">
          <L t="Reason for suspicion (what happened and why it is suspicious)"><textarea style={{ minHeight: 140 }} value={data.reason} onChange={(e) => up((d) => { d.reason = e.target.value; })} /></L>
          <L t="Indicators observed"><textarea value={data.indicators} onChange={(e) => up((d) => { d.indicators = e.target.value; })} /></L>
          <L t="Action taken by the reporting entity"><textarea value={data.actionTaken} onChange={(e) => up((d) => { d.actionTaken = e.target.value; })} /></L></div></div>

        <div className="card"><h2>6 · Transactions</h2>
          {data.transactions.map((t: any, i: number) => (
            <div className="item" key={i}><div className="grid3">
              {([['date', 'Date', 'date'], ['type', 'Type'], ['amount', 'Amount'], ['currency', 'Currency'], ['mode', 'Mode of payment'], ['counterparty', 'Counterparty'], ['counterpartyBank', 'Counterparty bank'], ['country', 'Country']] as [string, string, string?][]).map(([k, lab, ty]) => (
                <L t={lab} key={k}><input type={ty ?? 'text'} value={t[k]} onChange={(e) => up((d) => { d.transactions[i][k] = e.target.value; })} /></L>))}
              <L t="Description" wide><input type="text" value={t.description} onChange={(e) => up((d) => { d.transactions[i].description = e.target.value; })} /></L></div>
              {!ro && data.transactions.length > 1 && <button type="button" className="sm" style={{ marginTop: 8 }} onClick={() => up((d) => { d.transactions.splice(i, 1); })}>Remove transaction</button>}</div>))}
          {!ro && <button type="button" className="sm" onClick={() => up((d) => { d.transactions.push({ date: '', type: '', amount: '', currency: '', mode: '', counterparty: '', counterpartyBank: '', country: '', description: '' }); })}>+ Add a transaction</button>}</div>

        <div className="card"><h2>7 · Attachments</h2>
          {data.attachments.length === 0 ? <div className="muted">No documents are linked to this client.</div> : <ul style={{ margin: 0 }}>{data.attachments.map((a: any, i: number) => <li key={i}>{a.fileName} <span className="muted small">— {a.category}</span></li>)}</ul>}
          <p className="muted small" style={{ marginBottom: 0 }}>"Export Word + customer folder" downloads one ZIP that unpacks to a folder named after the customer, holding the Word report and all of these documents sorted by category.</p></div>

        <div className="card"><h2>8 · Sign-off</h2><div className="grid2">
          <L t="Prepared by"><T {...f(['signOff', 'preparedBy'])} /></L><L t="Prepared on"><T type="date" {...f(['signOff', 'preparedOn'])} /></L>
          <L t="Approved by"><T {...f(['signOff', 'approvedBy'])} /></L><L t="Approved on"><T type="date" {...f(['signOff', 'approvedOn'])} /></L></div></div>
      </fieldset>
    </>
  );
}
