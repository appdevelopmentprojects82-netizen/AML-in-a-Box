import { Timeline } from '../components/Timeline';
import { useCallback, useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { api, fmt, fmtDate, label } from '../api';
import { ErrorNote, useSession } from '../App';
import { DateInput } from '../components/FormRenderer';

interface Line {
  customerId: string; customerNumber: string; name: string; customerType: string; status: string; createdAt: string; createdBy: string;
  firstSubmittedAt: string | null; approvedAt: string | null; approvedBy: string | null; phone: string; email: string; revisions: number; screening: string; risk: string;
}
const STATUSES = ['DRAFT', 'PENDING_APPROVAL', 'RETURNED_FOR_AMENDMENT', 'APPROVED', 'REJECTED', 'AMENDMENT_DRAFT'];

const RISK_NOTE = 'Risk rating = the latest risk assessment (module M03) from the approved CDD, the firm country lists and the sanctions result. "Not assessed" or "Incomplete" means there is no rating, never a guess.';
const SCREENING_NOTE = 'Screening final result = the latest sanctions screening of the customer name (module M02), decided by a Compliance Officer as true or false match. The lists covered are named in each result. "Not screened" or "Not available" means there is no result, never a guess.';

const EMPTY_FILTER = { from: '', to: '', basis: 'created', status: '', type: '', nationality: '', residenceStatus: '', residence: '', occupation: '', incomeType: '', risk: '', screening: '' };
function qs(o: Record<string, string>) {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(o)) if (v) p.set(k, v);
  const s = p.toString();
  return s ? `?${s}` : '';
}

function LineTable({ rows, onOpen }: { rows: Line[]; onOpen?: (l: Line) => void }) {
  return (
    <div style={{ overflowX: 'auto' }}>
      <table>
        <thead>
          <tr><th>Customer no.</th><th>Name</th><th>Type</th><th>Status</th><th>Case created</th><th>First submitted</th><th>CDD approved</th><th>Phone</th><th>E-mail</th><th>Screening result</th><th>Risk rating</th>{onOpen && <th />}</tr>
        </thead>
        <tbody>
          {rows.map((l) => (
            <tr key={l.customerId}>
              <td className="nowrap">{l.customerNumber}</td><td className="nowrap">{l.name || <span className="muted">—</span>}</td><td>{label(l.customerType)}</td>
              <td><span className={`badge ${l.status}`}>{label(l.status)}</span></td>
              <td className="nowrap">{fmt(l.createdAt)}<div className="muted small">{l.createdBy}</div></td>
              <td className="nowrap">{fmt(l.firstSubmittedAt)}</td>
              <td className="nowrap">{fmt(l.approvedAt)}{l.approvedBy && <div className="muted small">{l.approvedBy}</div>}</td>
              <td className="nowrap">{l.phone || '—'}</td><td className="nowrap">{l.email || '—'}</td>
              <td>{l.screening}</td>
              <td><b>{l.risk}</b></td>
              {onOpen && <td className="right"><button className="sm" onClick={() => onOpen(l)}>Details</button></td>}
            </tr>
          ))}
          {rows.length === 0 && <tr><td colSpan={onOpen ? 12 : 11} className="muted">No customers found.</td></tr>}
        </tbody>
      </table>
    </div>
  );
}

function DetailReport({ id, onClose }: { id: string; onClose: () => void }) {
  const [d, setD] = useState<any>(null);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => { setD(null); api('GET', `/firm/reports/customers/${id}`).then(setD).catch(setError); }, [id]);
  const base = `/api/v1/firm/reports/customers/${id}`;
  if (!d) return <div className="card"><ErrorNote error={error} />{!error && <div className="muted">Loading…</div>}</div>;
  const row = d.row;
  const kv = (k: string, v: string) => <><dt>{k}</dt><dd>{v || '—'}</dd></>;
  return (
    <div className="card">
      <div className="spread">
        <h2 style={{ margin: 0 }}>Detail report · {row.customerNumber}{row.name ? ` · ${row.name}` : ''}</h2>
        <div className="row">
          <a className="btn" href={`${base}/detail.xlsx`}>Excel</a>
          <a className="btn" href={`${base}/detail.pdf`}>PDF</a>
          <button className="sm" onClick={onClose}>Close</button>
        </div>
      </div>
      <div className="notice warn" style={{ marginTop: 12 }}><b>Screening final result (true match / false match):</b> {d.screening.text}<div className="small">{d.screening.note}</div></div>
      <div className="notice info"><b>Risk rating:</b> {d.risk.text}<div className="small">{d.risk.note}</div></div>

      <h3>Customer</h3>
      <dl className="ro">
        {kv('Customer number', row.customerNumber)}{kv('Name', row.name)}{kv('Type', label(row.customerType))}{kv('Status of the case', label(row.status))}
        {kv('Phone', row.phones.join(', '))}{kv('E-mail', row.emails.join(', '))}
        {kv('Case created', `${fmt(row.createdAt)} by ${row.createdBy}`)}{kv('First submitted for approval', fmt(row.firstSubmittedAt))}
        {kv('CDD approved', row.approvedAt ? `${fmt(row.approvedAt)} by ${row.approvedBy ?? ''}` : '')}
        {kv('Revisions', String(row.revisionCount))}
        {kv('Revision shown', `Revision ${d.revision.revisionNo} (${label(d.revision.state)}), prepared by ${d.revision.maker}`)}
        {kv('Form used', `${d.revision.templateName}, version ${d.revision.templateVersion}`)}
      </dl>

      {d.sections.map((s: any, i: number) => (
        <div className="section" key={i}>
          <h3>{s.title}</h3>
          {s.entries.length === 0 && <div className="muted">None recorded.</div>}
          {s.entries.map((e: any, j: number) => (
            <div key={j} style={{ marginBottom: 8 }}>
              {e.heading && <b>{e.heading}</b>}
              <dl className="ro">{e.fields.map((f: any, k: number) => <span key={k} style={{ display: 'contents' }}><dt>{f.label}</dt><dd>{f.value}</dd></span>)}</dl>
            </div>
          ))}
        </div>
      ))}

      <div className="section">
        <h3>Documents ({d.documents.length})</h3>
        <table>
          <thead><tr><th>File</th><th>Category</th><th>Uploaded</th><th>SHA-256</th></tr></thead>
          <tbody>
            {d.documents.map((x: any, i: number) => (
              <tr key={i}><td>{x.fileName}</td><td>{x.category}</td><td className="small">{x.uploadedBy}<div className="muted">{fmt(x.uploadedAt)}</div></td><td className="small">{x.sha256.slice(0, 16)}…</td></tr>
            ))}
            {d.documents.length === 0 && <tr><td colSpan={4} className="muted">No documents attached.</td></tr>}
          </tbody>
        </table>
      </div>

      {d.archive && (
        <div className="section">
          <h3>Archive (M10) · {d.archive.length} document(s)</h3>
          <table>
            <thead><tr><th>File</th><th>Retention class</th><th>Archived</th><th>Retain until</th><th>Status</th></tr></thead>
            <tbody>
              {d.archive.map((a: any, i: number) => (
                <tr key={i}><td>{a.fileName}</td><td>{label(a.classId)}</td><td>{fmt(a.archivedAt)}</td><td>{fmtDate(a.retainUntil)}</td><td>{label(a.status)}</td></tr>
              ))}
              {d.archive.length === 0 && <tr><td colSpan={5} className="muted">Nothing archived yet.</td></tr>}
            </tbody>
          </table>
        </div>
      )}

      <div className="section">
        <h3>Customer history · {d.history?.length ?? 0} event(s)</h3>
        <Timeline items={d.history ?? []} />
      </div>

      <div className="section">
        <h3>Case audit trail</h3>
        <table>
          <thead><tr><th>Date and time</th><th>Action</th><th>By</th><th>Revision</th><th>Comment</th></tr></thead>
          <tbody>
            {d.trail.map((e: any, i: number) => (
              <tr key={i}><td className="nowrap">{fmt(e.at)}</td><td><b>{e.action}</b></td><td>{e.actor}</td><td>{e.revisionNo ?? '—'}</td><td style={{ whiteSpace: 'pre-wrap' }}>{e.comment || '—'}</td></tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** M13 reports: customer report by date range (Excel / PDF) and a searchable detail report per customer. */
export function ReportsPage() {
  const { modules } = useSession();
  const enabled = !!modules.find((m) => m.id === 'M13')?.enabled;
  const [tab, setTab] = useState<'range' | 'search'>('range');
  const [f, setF] = useState(EMPTY_FILTER);
  const [opts, setOpts] = useState<{ nationalities: { code: string; name: string }[]; residences: { code: string; name: string }[]; occupations: string[] }>({ nationalities: [], residences: [], occupations: [] });
  const [report, setReport] = useState<{ total: number; rows: Line[]; generatedAt: string } | null>(null);
  const [q, setQ] = useState('');
  const [found, setFound] = useState<Line[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);

  const run = useCallback(async (filter = f) => {
    setError(null);
    try { setReport(await api('GET', `/firm/reports/customers${qs(filter)}`)); } catch (e) { setError(e); }
  }, [f]);
  useEffect(() => { if (enabled) { run(); api('GET', '/firm/reports/filter-options').then(setOpts).catch(() => {}); } /* first load: whole history */ }, [enabled]); // eslint-disable-line react-hooks/exhaustive-deps

  const search = async (e?: FormEvent) => {
    e?.preventDefault();
    setError(null); setOpen(null);
    try { setFound((await api('GET', `/firm/reports/search?q=${encodeURIComponent(q)}`)).rows); } catch (err) { setError(err); }
  };

  const head = <div className="head"><div><h1>Reports</h1><div className="muted">Customer CDD reports by date range, and a detailed report for each customer. Download as Excel or PDF.</div></div></div>;
  if (!enabled) return <>{head}<div className="notice info">This module is not enabled for your firm.</div></>;

  return (
    <>
      {head}
      <div className="notice warn">{SCREENING_NOTE}</div>
      <div className="notice info">{RISK_NOTE}</div>
      <div className="row" style={{ marginBottom: 12 }}>
        <button className={tab === 'range' ? 'primary' : ''} onClick={() => setTab('range')}>Customer report by date range</button>
        <button className={tab === 'search' ? 'primary' : ''} onClick={() => setTab('search')}>Customer search and detail report</button>
      </div>
      <ErrorNote error={error} />

      {tab === 'range' && (
        <>
          <div className="card">
            <h2>Choose the period and the customers</h2>
            <div className="grid3">
              <div><div className="f" style={{ fontWeight: 600, fontSize: 13 }}>From</div><DateInput value={f.from} set={(v) => setF({ ...f, from: v })} noFuture /></div>
              <div><div className="f" style={{ fontWeight: 600, fontSize: 13 }}>To</div><DateInput value={f.to} set={(v) => setF({ ...f, to: v })} noFuture /></div>
              <label className="f">Date used for the range
                <select value={f.basis} onChange={(e) => setF({ ...f, basis: e.target.value })}>
                  <option value="created">Case created date</option><option value="approved">CDD approved date</option>
                </select></label>
              <label className="f">Status
                <select value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}>
                  <option value="">All statuses</option>{STATUSES.map((s) => <option key={s} value={s}>{label(s)}</option>)}
                </select></label>
              <label className="f">Customer type
                <select value={f.type} onChange={(e) => setF({ ...f, type: e.target.value })}>
                  <option value="">Individuals and companies</option><option value="INDIVIDUAL">Individual</option><option value="COMPANY">Company</option>
                </select></label>
            </div>
            <h3 style={{ marginBottom: 6 }}>Narrow the report</h3>
            <div className="grid3">
              <label className="f">Nationality
                <select value={f.nationality} onChange={(e) => setF({ ...f, nationality: e.target.value })}>
                  <option value="">All nationalities</option>{opts.nationalities.map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}
                </select></label>
              <label className="f">Residence status
                <select value={f.residenceStatus} onChange={(e) => setF({ ...f, residenceStatus: e.target.value })}>
                  <option value="">Resident and non-resident</option><option value="UAE_RESIDENT">UAE resident</option><option value="NON_RESIDENT">Non-resident (lives outside the UAE)</option>
                </select></label>
              <label className="f">Country of residence
                <select value={f.residence} onChange={(e) => setF({ ...f, residence: e.target.value })}>
                  <option value="">All countries</option>{opts.residences.map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}
                </select></label>
              <label className="f">Occupation
                <select value={f.occupation} onChange={(e) => setF({ ...f, occupation: e.target.value })}>
                  <option value="">All occupations</option>{opts.occupations.map((o) => <option key={o} value={o}>{o}</option>)}
                </select></label>
              <label className="f">Salaried or self-employed
                <select value={f.incomeType} onChange={(e) => setF({ ...f, incomeType: e.target.value })}>
                  <option value="">Either</option><option value="salaried">Salaried</option><option value="self_employed">Self-employed</option>
                </select></label>
              <label className="f">Risk rating
                <select value={f.risk} onChange={(e) => setF({ ...f, risk: e.target.value })}>
                  <option value="">Any rating</option><option value="LOW">Low</option><option value="MEDIUM">Medium</option><option value="HIGH">High</option><option value="RESTRICTED">Restricted</option><option value="NOT_ASSESSED">Not assessed</option>
                </select></label>
              <label className="f">Screening result
                <select value={f.screening} onChange={(e) => setF({ ...f, screening: e.target.value })}>
                  <option value="">Any result</option><option value="NO_MATCH">No match</option><option value="PENDING_REVIEW">Pending review</option><option value="TRUE_MATCH">True match</option><option value="FALSE_MATCH">False match</option><option value="NOT_SCREENED">Not screened</option>
                </select></label>
            </div>
            <div className="row" style={{ marginTop: 12 }}>
              <button className="primary" onClick={() => run()}>Show report</button>
              <button onClick={() => { setF(EMPTY_FILTER); run(EMPTY_FILTER); }}>Clear</button>
              <a className="btn" href={`/api/v1/firm/reports/customers.xlsx${qs(f)}`}>Download Excel</a>
              <a className="btn" href={`/api/v1/firm/reports/customers.pdf${qs(f)}`}>Download PDF</a>
            </div>
            <p className="muted small" style={{ marginBottom: 0 }}>Leave a date empty for no limit. Dates are in UTC. Downloads use the choices shown above, so press <b>Show report</b> first to see what you will get.</p>
          </div>
          <div className="card">
            <h2>Customers {report && <span className="muted small">{report.total} found</span>}</h2>
            {report && <LineTable rows={report.rows} onOpen={(l) => { setTab('search'); setFound([l]); setQ(l.customerNumber); setOpen(l.customerId); }} />}
          </div>
        </>
      )}

      {tab === 'search' && (
        <>
          <form className="card" onSubmit={search}>
            <h2>Find a customer</h2>
            <div className="row" style={{ alignItems: 'flex-end' }}>
              <label className="f" style={{ flex: 1 }}>Customer name, customer number, phone number or e-mail address
                <input type="search" value={q} onChange={(e) => setQ(e.target.value)} minLength={2} placeholder="e.g. Alice, CUS-2026-000001, 050 123 4567, name@example.com" /></label>
              <button className="primary">Search</button>
            </div>
          </form>
          {found && (
            <div className="card">
              <h2>Results <span className="muted small">{found.length}</span></h2>
              <LineTable rows={found} onOpen={(l) => setOpen(l.customerId)} />
            </div>
          )}
          {open && <DetailReport id={open} onClose={() => setOpen(null)} />}
        </>
      )}
    </>
  );
}
