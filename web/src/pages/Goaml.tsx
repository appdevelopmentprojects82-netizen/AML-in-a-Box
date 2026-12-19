import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, download, fmt } from '../api';
import { ErrorNote, useSession } from '../App';
import { DateInput } from '../components/FormRenderer';

interface FieldDef { key: string; label: string; type: 'text' | 'textarea' | 'date' | 'datetime' | 'decimal' }
interface SectionDef { title: string; repeat: string; fields: FieldDef[] }
interface FormDef { name: string; description?: string; sections: SectionDef[] }

const STATUS_TEXT: Record<string, string> = { DRAFT: 'Draft', PENDING_APPROVAL: 'Waiting for the checker', RETURNED: 'Returned to the maker', APPROVED: 'Approved' };
const codeBadge = (code: string) => <span className="kind k-GOAML">{code}</span>;
const pretty = (t: string) => t.replace(/\s+\/\s+/, ' — ').replace(/\s{2,}/g, ' ').trim();

/** M07 goAML Reporting: the six report forms are prepared by a maker, approved by a checker, then downloaded as Word or PDF to be keyed into goAML. */
export function GoamlPage() {
  const { me, modules } = useSession();
  const nav = useNavigate();
  const enabled = !!modules.find((m) => m.id === 'M07')?.enabled;
  const isMaker = me.roles.includes('CDD_MAKER');
  const [forms, setForms] = useState<Record<string, FormDef>>({});
  const [d, setD] = useState<any[] | null>(null);
  const [code, setCode] = useState('');
  const [status, setStatus] = useState('');
  const [q, setQ] = useState('');
  const [newCode, setNewCode] = useState('STR');
  const [cq, setCq] = useState('');
  const [found, setFound] = useState<any[]>([]);
  const [customer, setCustomer] = useState<any>(null);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => { if (enabled) api('GET', '/firm/goaml/forms').then((r) => setForms(r.forms)).catch(setError); }, [enabled]);
  useEffect(() => {
    if (!enabled) return;
    const t = setTimeout(() => api('GET', `/firm/goaml?status=${status}&code=${code}&q=${encodeURIComponent(q)}`).then((r) => setD(r.items)).catch(setError), 150);
    return () => clearTimeout(t);
  }, [enabled, status, code, q]);
  useEffect(() => {
    if (cq.trim().length < 2 || customer) { setFound([]); return; }
    const t = setTimeout(() => api('GET', `/firm/goaml/customers?q=${encodeURIComponent(cq.trim())}`).then(setFound).catch(() => setFound([])), 200);
    return () => clearTimeout(t);
  }, [cq, customer]);

  const head = <div className="head"><div><h1>goAML Reporting</h1><div className="muted">Prepare SAR, STR, CNMR, PNMR, DPMSR and REAR reports. A maker prepares each one and a checker approves it. Approved reports are downloaded as Word or PDF and keyed into goAML. Nothing here is filed for you.</div></div></div>;
  if (!enabled) return <>{head}<div className="notice info">This module is not enabled for your firm.</div></>;
  const reload = () => api('GET', `/firm/goaml?status=${status}&code=${code}&q=${encodeURIComponent(q)}`).then((r) => setD(r.items)).catch(setError);
  const deleteDraft = async (r: any) => {
    if (!window.confirm(`Delete draft ${r.reference} permanently? It was never submitted, so nothing else depends on it. This cannot be undone.`)) return;
    setError(null);
    try { await api('DELETE', `/firm/goaml/${r.id}`); await reload(); } catch (e) { setError(e); }
  };
  const create = async () => {
    setError(null);
    try { const r = await api('POST', '/firm/goaml', { code: newCode, customerId: customer?.customerId ?? '' }); nav(`/goaml/${r.id}`); } catch (e) { setError(e); }
  };
  return (
    <>
      {head}
      <ErrorNote error={error} />
      {isMaker && (
        <div className="card">
          <h2>New report</h2>
          <div className="grid2" style={{ alignItems: 'start' }}>
            <label className="f">Report type
              <select value={newCode} onChange={(e) => setNewCode(e.target.value)}>
                {Object.entries(forms).map(([k, f]) => <option key={k} value={k}>{k} · {f.name}</option>)}
              </select>
              {forms[newCode]?.description && <span className="help" style={{ marginTop: 6 }}>{forms[newCode].description}</span>}
            </label>
            <label className="f">Customer (optional)
              {customer
                ? <div className="row" style={{ marginTop: 6, minHeight: 38 }}><b>{customer.name}</b><span className="muted">{customer.customerNumber} · {customer.customerType === 'COMPANY' ? 'Company' : 'Individual'}{customer.nationalId ? ` · ID ${customer.nationalId}` : ''}{customer.passportNumber ? ` · Passport ${customer.passportNumber}` : ''}</span><button className="sm" onClick={() => { setCustomer(null); setCq(''); }}>Change</button></div>
                : <input type="search" value={cq} onChange={(e) => setCq(e.target.value)} placeholder="Customer number, name, passport, phone or e-mail" />}
              <span className="help" style={{ marginTop: 6 }}>Search by customer number (for example 2610001), name, passport, phone or e-mail. The customer's details are filled in for you and their documents are listed so you can choose which to include.</span>
            </label>
          </div>
          {found.length > 0 && !customer && (
            <table style={{ marginTop: 8 }}><tbody>{found.slice(0, 8).map((c) => <tr key={c.customerId} className="click" onClick={() => { setCustomer(c); setFound([]); }}><td><b>{c.name}</b></td><td className="muted small">{c.customerNumber}</td><td className="muted small">{c.customerType === 'COMPANY' ? 'Company' : 'Individual'}</td></tr>)}</tbody></table>
          )}
          <div className="row" style={{ marginTop: 10 }}><button className="primary" onClick={create}>Create the report</button></div>
        </div>
      )}
      <div className="pills">
        <button className={`pill ${code === '' ? 'on' : ''}`} onClick={() => setCode('')}>All types</button>
        {Object.keys(forms).map((k) => <button key={k} className={`pill ${code === k ? 'on' : ''}`} onClick={() => setCode(code === k ? '' : k)}>{k}</button>)}
        <span style={{ width: 16 }} />
        {Object.entries(STATUS_TEXT).map(([k, v]) => <button key={k} className={`pill ${status === k ? 'on' : ''}`} onClick={() => setStatus(status === k ? '' : k)}>{v}</button>)}
      </div>
      <div className="card">
        <div className="spread" style={{ marginBottom: 10 }}>
          <input type="search" placeholder="Search by reference or customer number" style={{ maxWidth: 360, marginTop: 0 }} value={q} onChange={(e) => setQ(e.target.value)} />
          <span className="muted small">{d?.length ?? 0} report(s)</span>
        </div>
        <table>
          <thead><tr><th>Reference</th><th>Type</th><th>Customer</th><th>Status</th><th>Prepared by</th><th>Updated</th><th /></tr></thead>
          <tbody>
            {d?.map((r) => (
              <tr key={r.id} className="click" onClick={() => nav(`/goaml/${r.id}`)}>
                <td className="nowrap"><b>{r.reference}</b></td><td>{codeBadge(r.code)} <span className="small">{r.formName}</span></td>
                <td className="small">{r.customerNumber ?? <span className="muted">None</span>}</td>
                <td><span className={`badge ${r.status}`}>{STATUS_TEXT[r.status] ?? r.status}</span></td>
                <td className="small">{r.author}</td><td className="nowrap small">{fmt(r.updatedAt)}</td>
                <td className="nowrap" onClick={(e) => e.stopPropagation()}>{isMaker && r.authorId === me.id && r.status === 'DRAFT' && !r.submittedAt && <button className="sm danger" onClick={() => deleteDraft(r)}>Delete draft</button>}</td>
              </tr>
            ))}
            {d && d.length === 0 && <tr><td colSpan={7} className="muted">No reports yet.</td></tr>}
          </tbody>
        </table>
      </div>
    </>
  );
}

/** A date and time in UAE time. The saved value looks like 2026-12-18T14:30:00+04:00. */
function DateTimeInput({ value, set }: { value: string; set: (v: string) => void }) {
  const date = /^\d{4}-\d{2}-\d{2}/.test(value) ? value.slice(0, 10) : '';
  const time = /T(\d{2}:\d{2})/.exec(value)?.[1] ?? '';
  const offset = /([+-]\d{2}:\d{2}|Z)$/.exec(value)?.[1] ?? '+04:00';
  const build = (d: string, t: string) => (d ? `${d}T${t || '00:00'}:00${offset}` : '');
  return (
    <div className="row" style={{ alignItems: 'flex-end' }}>
      <DateInput value={date} set={(d) => set(build(d, time))} noFuture={false} />
      <input type="time" value={time} onChange={(e) => set(build(date, e.target.value))} style={{ width: 110 }} aria-label="Time (UAE)" />
      <span className="muted small">UAE time</span>
    </div>
  );
}

function FieldInput({ f, value, set }: { f: FieldDef; value: string; set: (v: string) => void }) {
  switch (f.type) {
    case 'textarea': return <textarea value={value ?? ''} onChange={(e) => set(e.target.value)} />;
    case 'date': return <DateInput value={value ?? ''} set={set} noFuture={false} />;
    case 'datetime': return <DateTimeInput value={value ?? ''} set={set} />;
    case 'decimal': return <input type="text" inputMode="decimal" value={value ?? ''} onChange={(e) => set(e.target.value)} placeholder="0.00" />;
    default: return <input type="text" value={value ?? ''} onChange={(e) => set(e.target.value)} />;
  }
}

function Fields({ fields, data, set }: { fields: FieldDef[]; data: Record<string, any>; set: (k: string, v: string) => void }) {
  return (
    <div className="grid2">
      {fields.map((f) => (
        <div key={f.key} className={`gfield f${f.type === 'textarea' ? ' wide' : ''}`}>
          <div style={{ fontWeight: 600, fontSize: 13 }}>{f.label}</div>
          <FieldInput f={f} value={data[f.key]} set={(v) => set(f.key, v)} />
        </div>
      ))}
    </div>
  );
}

const fmtSize = (n: number) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

/** The customer's documents with a tick box each. Ticked documents are packed with the Word and PDF report into one folder (a ZIP). */
function DocumentsPanel({ base, reference, canExport, onError }: { base: string; reference: string; canExport: boolean; onError: (e: unknown) => void }) {
  const [data, setData] = useState<{ customerNumber: string | null; documents: any[] } | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  useEffect(() => { api('GET', `${base}/documents`).then(setData).catch(onError); }, [base, onError]);
  if (!data) return null;
  const docs = data.documents.filter((d) => d.available);
  const groups = [...new Set(docs.map((d) => d.category))];
  const toggle = (id: string) => setPicked((x) => { const n = new Set(x); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const folderName = `${data.customerNumber ?? 'customer'} - ${reference}`;
  const exportAll = async () => {
    setBusy(true);
    try { await download('GET', `${base}/package.zip?docs=${encodeURIComponent([...picked].join(','))}`, undefined, `${folderName}.zip`); } catch (e) { onError(e); } finally { setBusy(false); }
  };
  return (
    <div className="card">
      <div className="spread">
        <h2 style={{ margin: 0 }}>Documents to include <span className="muted small">{data.customerNumber}</span></h2>
        <div className="row">
          <button className="sm" disabled={docs.length === 0} onClick={() => setPicked(new Set(docs.map((d) => d.id)))}>Select all</button>
          <button className="sm" disabled={picked.size === 0} onClick={() => setPicked(new Set())}>Clear</button>
        </div>
      </div>
      <p className="muted small">Tick the documents to send with this report. The newest upload is first in each category.</p>
      {docs.length === 0 && <div className="notice info" style={{ marginBottom: 0 }}>No documents are held for this customer.</div>}
      {groups.map((g) => (
        <div key={g} style={{ marginBottom: 10 }}>
          <h3 style={{ margin: '8px 0 4px' }}>{g}</h3>
          <table><tbody>
            {docs.filter((d) => d.category === g).map((d) => (
              <tr key={d.id} className="click" onClick={() => toggle(d.id)}>
                <td style={{ width: 34 }}><input type="checkbox" checked={picked.has(d.id)} onChange={() => toggle(d.id)} onClick={(e) => e.stopPropagation()} aria-label={`Include ${d.fileName}`} /></td>
                <td>{d.fileName}{d.docType ? <span className="muted small"> · {String(d.docType).replace(/_/g, ' ')}</span> : null}</td>
                <td className="muted small nowrap">{fmtSize(d.sizeBytes)}</td><td className="muted small nowrap">{fmt(d.uploadedAt)}</td>
              </tr>
            ))}
          </tbody></table>
        </div>
      ))}
      <div className="row" style={{ marginTop: 8 }}>
        <button className="primary" disabled={!canExport || busy} onClick={exportAll}>{busy ? 'Preparing…' : `Export to Word with ${picked.size} document${picked.size === 1 ? '' : 's'}`}</button>
        {!canExport && <span className="muted small">Available after a checker approves the report.</span>}
      </div>
      <p className="muted small" style={{ marginBottom: 0 }}>The download is one ZIP file, saved to your Downloads folder, with the Word report, the PDF and the ticked documents inside a folder named “{folderName}”. Right-click it and choose Extract all to get the folder. A web page cannot create folders in Downloads by itself.</p>
    </div>
  );
}

export function GoamlEditor() {
  const { id } = useParams();
  const nav = useNavigate();
  const [forms, setForms] = useState<Record<string, FormDef>>({});
  const [r, setR] = useState<any>(null);
  const [payload, setPayload] = useState<Record<string, any>>({});
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [msg, setMsg] = useState('');
  const [note, setNote] = useState('');
  const apply = (v: any) => { setR(v); setPayload(v.payload); setDirty(false); };
  useEffect(() => { api('GET', '/firm/goaml/forms').then((x) => setForms(x.forms)).catch(setError); }, []);
  const load = useCallback(() => api('GET', `/firm/goaml/${id}`).then(apply).catch(setError), [id]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    if (!dirty) return;
    const h = (e: BeforeUnloadEvent) => { e.preventDefault(); };
    window.addEventListener('beforeunload', h);
    return () => window.removeEventListener('beforeunload', h);
  }, [dirty]);
  const form = r ? forms[r.code] : null;
  const p = r?.permissions;
  const base = `/firm/goaml/${id}`;
  const run = async (fn: () => Promise<any>, done: string) => { setError(null); setMsg(''); try { const v = await fn(); if (v?.payload) apply(v); setMsg(done); window.scrollTo({ top: 0, behavior: 'smooth' }); } catch (e) { setError(e); } };
  const setField = (k: string, v: string) => { setPayload((x) => ({ ...x, [k]: v })); setDirty(true); };
  const setRow = (group: string, i: number, k: string, v: string) => { setPayload((x) => ({ ...x, [group]: (x[group] as any[]).map((row, n) => (n === i ? { ...row, [k]: v } : row)) })); setDirty(true); };
  const addRow = (group: string) => { setPayload((x) => ({ ...x, [group]: [...(x[group] ?? []), { _id: '' }] })); setDirty(true); };
  const removeRow = (group: string, i: number) => { setPayload((x) => { const rows = (x[group] as any[]).filter((_, n) => n !== i); return { ...x, [group]: rows.length ? rows : [{ _id: '' }] }; }); setDirty(true); };
  const moveRow = (group: string, i: number, dir: -1 | 1) => {
    setPayload((x) => { const rows = [...(x[group] as any[])]; const j = i + dir; if (j < 0 || j >= rows.length) return x; [rows[i], rows[j]] = [rows[j], rows[i]]; return { ...x, [group]: rows }; }); setDirty(true);
  };
  const v = r?.validation;
  const sections = useMemo(() => form?.sections ?? [], [form]);

  if (!r || !form) return error ? <><ErrorNote error={error} /><Link to="/goaml">Back to goAML Reporting</Link></> : <div className="muted">Loading…</div>;
  const editable = !!p.canEdit;

  return (
    <div className="gform">
      <div className="head">
        <div>
          <div className="crumbs"><Link to="/goaml">goAML Reporting</Link> /</div>
          <h1>{r.reference} · {form.name}</h1>
          <span className={`badge ${r.status}`}>{STATUS_TEXT[r.status] ?? r.status}</span>{' '}
          <span className="muted">{r.code} form v{r.templateVersion} · saved version {r.revisionNo} · prepared by {r.author}{r.customerNumber ? ` · customer ${r.customerNumber}` : ''}</span>
        </div>
        <div className="row">
          {r.customerId && <Link className="btn" to={`/cdd/${r.customerId}`}>Onboarding case</Link>}
          {p.canExport && (
            <>
              <button className="primary" onClick={() => download('GET', `${base}/export.docx`, undefined, `${r.reference}.docx`).catch(setError)}>Download Word</button>
              <button className="primary" onClick={() => download('GET', `${base}/export.pdf`, undefined, `${r.reference}.pdf`).catch(setError)}>Download PDF</button>
            </>
          )}
        </div>
      </div>
      <ErrorNote error={error} />
      {msg && <div className="notice ok">{msg}</div>}
      {r.status === 'APPROVED' && <div className="notice info">Approved on {fmt(r.decidedAt)} by {r.reviewer}. Download the Word or PDF file and enter it in goAML yourself. This system does not file anything and does not mark a report as submitted.</div>}
      {r.status === 'RETURNED' && r.decisionNote && <div className="notice warn"><b>Returned by {r.reviewer}:</b> {r.decisionNote}</div>}
      {p.selfApprovalBlocked && <div className="notice info">You prepared this report, so another approver must decide it.</div>}
      {r.sourceAlertId && <div className="notice info">This report was started from an alert closure. Complete it from the case facts.</div>}

      {v && (v.errors.length > 0 || v.warnings.length > 0 || v.info.length > 0) && (
        <div>
          {v.errors.length > 0 && <div className="vbox err"><b>Must be fixed before the report can be submitted for approval</b><ul>{v.errors.map((x: string, i: number) => <li key={i}>{x}</li>)}</ul></div>}
          {v.warnings.length > 0 && <div className="vbox warn"><b>Please check</b> (these do not stop you)<ul>{v.warnings.map((x: string, i: number) => <li key={i}>{x}</li>)}</ul></div>}
          {v.info.length > 0 && <div className="vbox info"><ul style={{ margin: 0 }}>{v.info.map((x: string, i: number) => <li key={i}>{x}</li>)}</ul></div>}
        </div>
      )}
      {v?.calculated && (v.calculated.cashAed || v.calculated.totalAed) && (
        <div className="vbox calc"><b>Calculated by the system (your entered figures are not changed):</b> cash payments AED {v.calculated.cashAed ?? '—'} · all payments AED {v.calculated.totalAed ?? '—'}</div>
      )}

      {r.customerId && <DocumentsPanel base={base} reference={r.reference} canExport={!!p.canExport} onError={setError} />}

      <fieldset disabled={!editable} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
        {sections.map((s, si) => (
          <div key={si} className="card gsec">
            <h2>{pretty(s.title)}</h2>
            {!s.repeat && <Fields fields={s.fields} data={payload} set={setField} />}
            {s.repeat && (
              <>
                {(payload[s.repeat] as any[] ?? []).map((row, i, all) => (
                  <div key={row._id || `n${i}`} className="grecord">
                    <div className="ghead"><span>Record {i + 1} of {all.length}</span>
                      {editable && (
                        <span className="row">
                          <button className="sm" disabled={i === 0} onClick={() => moveRow(s.repeat, i, -1)}>Move up</button>
                          <button className="sm" disabled={i === all.length - 1} onClick={() => moveRow(s.repeat, i, 1)}>Move down</button>
                          <button className="sm danger" onClick={() => removeRow(s.repeat, i)}>Remove</button>
                        </span>
                      )}
                    </div>
                    <Fields fields={s.fields} data={row} set={(k, val) => setRow(s.repeat, i, k, val)} />
                  </div>
                ))}
                {editable && <button onClick={() => addRow(s.repeat)}>+ Add a record</button>}
              </>
            )}
          </div>
        ))}
      </fieldset>

      <div className="sticky-actions">
        {p.canEdit && <button onClick={() => run(() => api('PUT', base, { payload }), 'Saved as a new version.')} disabled={!dirty}>Save draft</button>}
        {p.canSubmit && <button className="primary" onClick={() => window.confirm('Submit this report to a checker for approval? It cannot be edited while it waits.') && run(() => api('POST', `${base}/submit`, { payload }), 'Submitted for approval.')}>Submit for approval</button>}
        {p.canDecide && (
          <>
            <input type="text" placeholder="Note (required when returning)" value={note} maxLength={2000} onChange={(e) => setNote(e.target.value)} style={{ maxWidth: 360, marginTop: 0 }} />
            <button className="primary" onClick={() => window.confirm('Approve this report?') && run(() => api('POST', `${base}/decide`, { decision: 'APPROVE', note }), 'Approved. You can now download the Word and PDF files.')}>Approve</button>
            <button onClick={() => run(() => api('POST', `${base}/decide`, { decision: 'RETURN', note }), 'Returned to the maker.')}>Return to the maker</button>
          </>
        )}
        {dirty && <span className="muted small">Unsaved changes</span>}
        <span style={{ flex: 1 }} />
        {p.canDelete && <button className="danger" onClick={async () => { if (!window.confirm(`Delete draft ${r.reference} permanently? It was never submitted. This cannot be undone.`)) return; try { await api('DELETE', base); nav('/goaml'); } catch (e) { setError(e); } }}>Delete draft</button>}
        <button onClick={() => nav('/goaml')}>Close</button>
      </div>
    </div>
  );
}
