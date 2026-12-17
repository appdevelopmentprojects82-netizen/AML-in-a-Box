import { useEffect, useState } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import { ApiError, api, fmt, label } from '../api';
import { ErrorNote, useSession } from '../App';

const STATUSES = ['DRAFT', 'PENDING_APPROVAL', 'RETURNED_FOR_AMENDMENT', 'REJECTED', 'APPROVED', 'AMENDMENT_DRAFT'];

function Rows({ items, extra }: { items: any[]; extra?: boolean }) {
  const nav = useNavigate();
  return (
    <table>
      <thead><tr><th>Customer no.</th><th>Name</th><th>Type</th><th>Status</th><th>Maker</th><th>{extra ? 'Submitted' : 'Updated'}</th></tr></thead>
      <tbody>
        {items.map((c) => (
          <tr key={c.id} className="click" onClick={() => nav(`/cdd/${c.id}`)}>
            <td className="nowrap"><Link to={`/cdd/${c.id}`}>{c.customerNumber}</Link></td>
            <td>{c.displayLabel || <span className="muted">Not yet entered</span>}</td>
            <td>{label(c.customerType)}</td>
            <td><span className={`badge ${c.status}`}>{label(c.status)}</span></td>
            <td>{c.maker}</td>
            <td className="nowrap">{fmt(extra ? c.submittedAt : c.updatedAt)}</td>
          </tr>
        ))}
        {items.length === 0 && <tr><td colSpan={6} className="muted">Nothing to show.</td></tr>}
      </tbody>
    </table>
  );
}

function NotEnabled({ error }: { error: unknown }) {
  if ((error as ApiError)?.code === 'MODULE_NOT_ENABLED') {
    return <div className="card placeholder"><h1>Onboarding is not enabled</h1><p className="muted">Your organization has no active entitlement for this module. Contact the vendor's Master Configurer.</p></div>;
  }
  return <ErrorNote error={error} />;
}

export function CddDashboard() {
  const { me } = useSession();
  const nav = useNavigate();
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [status, setStatus] = useState('');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [list, setList] = useState<{ total: number; pageSize: number; items: any[] }>({ total: 0, pageSize: 25, items: [] });
  const [templates, setTemplates] = useState<any[]>([]);
  const [error, setError] = useState<unknown>(null);
  const isMaker = me.roles.includes('CDD_MAKER');

  useEffect(() => {
    api('GET', '/firm/cdd/summary').then((r) => setCounts(r.counts)).catch(setError);
    if (isMaker) api('GET', '/firm/cdd/templates/active').then(setTemplates).catch(() => {});
  }, [isMaker]);
  useEffect(() => {
    const p = new URLSearchParams({ page: String(page) });
    if (status) p.set('status', status);
    if (q.trim()) p.set('q', q.trim());
    const t = setTimeout(() => api('GET', `/firm/cdd?${p}`).then(setList).catch(setError), 200);
    return () => clearTimeout(t);
  }, [status, q, page]);

  const create = async (customerType: string) => {
    try {
      const d = await api('POST', '/firm/cdd', { customerType });
      nav(`/cdd/${d.customer.id}`);
    } catch (e) { setError(e); }
  };
  if ((error as ApiError)?.code === 'MODULE_NOT_ENABLED') return <NotEnabled error={error} />;
  const pages = Math.max(1, Math.ceil(list.total / list.pageSize));

  return (
    <>
      <div className="head">
        <div><h1>Onboarding dashboard</h1><div className="muted">All cases, including the completed ones, that your role may see. Your current work is in your queue.</div></div>
        <div className="row">
          {me.roles.some((r) => ['CDD_MAKER', 'CDD_CHECKER', 'BUSINESS_HEAD', 'COMPLIANCE_OFFICER'].includes(r)) && <Link className="btn gold" to="/cdd">My queue</Link>}
        </div>
        {isMaker && (
          <div className="row">
            {templates.map((t) => <button key={t.customerType} className="primary" onClick={() => create(t.customerType)} title={`${t.name} · v${t.version}`}>+ New {label(t.customerType).toLowerCase()} CDD</button>)}
            {templates.length === 0 && <span className="muted">No published template is configured yet.</span>}
          </div>
        )}
      </div>
      <ErrorNote error={error} />
      <div className="tiles">
        {STATUSES.map((s) => (
          <button key={s} className={`tile ${status === s ? 'on' : ''}`} onClick={() => { setStatus(status === s ? '' : s); setPage(1); }}>
            <b>{counts[s] ?? 0}</b>{label(s)}
          </button>
        ))}
      </div>
      <div className="card">
        <div className="spread" style={{ marginBottom: 10 }}>
          <input type="search" placeholder="Search by customer number or name" style={{ maxWidth: 360, marginTop: 0 }} value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} />
          <span className="muted small">{list.total} record(s){status ? ` · ${label(status)}` : ''}</span>
        </div>
        <Rows items={list.items} />
        {pages > 1 && (
          <div className="row" style={{ marginTop: 10 }}>
            <button className="sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button>
            <span className="small">Page {page} of {pages}</span>
            <button className="sm" disabled={page >= pages} onClick={() => setPage(page + 1)}>Next</button>
          </div>
        )}
      </div>
    </>
  );
}

/** The working queue: only what is in this person's hands now. Completed and submitted cases are in the dashboard. */
export function CddQueue() {
  const nav = useNavigate();
  const [q, setQ] = useState<any>(null);
  const [templates, setTemplates] = useState<any[]>([]);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    api('GET', '/firm/cdd/queue').then((r) => { setQ(r); if (r.isMaker) api('GET', '/firm/cdd/templates/active').then(setTemplates).catch(() => {}); }).catch(setError);
  }, []);
  if (error) return <NotEnabled error={error} />;
  if (!q) return <div className="muted">Loading…</div>;
  if (!q.isMaker && !q.isApprover) return <Navigate to="/cdd-dashboard" replace />;
  const create = async (customerType: string) => {
    try { const d = await api('POST', '/firm/cdd', { customerType }); nav(`/cdd/${d.customer.id}`); } catch (e) { setError(e); }
  };
  return (
    <>
      <div className="head">
        <div><h1>My queue</h1><div className="muted">Only the cases that need you now. Finished cases are in the dashboard.</div></div>
        <div className="row">
          {q.isMaker && templates.map((t) => <button key={t.customerType} className="primary" onClick={() => create(t.customerType)} title={`${t.name} · v${t.version}`}>+ New {label(t.customerType).toLowerCase()} CDD</button>)}
          <Link className="btn" to="/cdd-dashboard">Dashboard and completed cases</Link>
        </div>
      </div>
      {q.isMaker && (
        <div className="card">
          <h2>To complete or amend <span className="badge DRAFT">{q.maker.length}</span></h2>
          <p className="muted small">Drafts you are working on and cases a checker returned to you. Once you submit a case it leaves this list.</p>
          <Rows items={q.maker} />
        </div>
      )}
      {q.isApprover && (
        <div className="card">
          <h2>Waiting for your decision <span className="badge DRAFT">{q.approvals.length}</span></h2>
          <p className="muted small">Cases submitted for approval at a level your role can decide. Cases you submitted yourself never appear here.</p>
          <Rows items={q.approvals} extra />
        </div>
      )}
    </>
  );
}

export function CddTasks() { return <Navigate to="/cdd" replace />; }
