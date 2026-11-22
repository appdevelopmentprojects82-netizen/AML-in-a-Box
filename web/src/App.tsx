import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { NavLink, Navigate, Route, Routes, useLocation, useNavigate, useParams } from 'react-router-dom';
import { ApiError, api, fmt, setCsrf } from './api';
import type { Me, Meta, ModuleInfo } from './api';
import { OrgDetail, OrgList, MasterAudit } from './pages/Master';
import { TemplateBuilder } from './pages/TemplateBuilder';
import { CddDashboard, CddTasks } from './pages/CddList';
import { CddDetail } from './pages/CddDetail';
import { FirmAudit, FirmUsers } from './pages/FirmAdmin';
import { ARCHIVE_ROLES, ArchivePage } from './pages/Archive';
import { ReportsPage } from './pages/Reports';
import { AssessmentPage, RISK_ROLES, RiskPage } from './pages/Risk';
import { MasterSanctionsPage, SCREEN_ROLES, SanctionsPage, ScreeningPage } from './pages/Sanctions';

interface Session { me: Me; meta: Meta; modules: ModuleInfo[]; reload: () => Promise<void>; logout: () => Promise<void> }
const Ctx = createContext<Session | null>(null);
export const useSession = () => useContext(Ctx)!;

export const CDD_ROLES = ['CDD_MAKER', 'CDD_CHECKER', 'BUSINESS_HEAD', 'COMPLIANCE_OFFICER', 'READ_ONLY_AUDITOR'];

export function ErrorNote({ error, pathLabel }: { error: unknown; pathLabel?: (path: string) => string }) {
  if (!error) return null;
  const e = error as ApiError;
  const details: any[] = Array.isArray(e.details) ? e.details : [];
  const name = (path: string) => (pathLabel ? pathLabel(path) : path);
  return (
    <div className="notice bad" role="alert">
      {e.message ?? String(error)}
      {details.length > 0 && <ul>{details.map((d, i) => <li key={i}>{typeof d === 'string' ? d : `${d.path ? `${name(d.path)}: ` : ''}${d.message}`}</li>)}</ul>}
    </div>
  );
}

function Login({ onDone }: { onDone: () => Promise<void> }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<unknown>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      const r = await api('POST', '/auth/login', { email, password });
      setCsrf(r.csrfToken);
      await onDone();
    } catch (err) { setError(err); }
  };
  return (
    <div className="login">
      <div className="card">
        <h1>AML-in-a-Box</h1>
        <p className="muted">Prototype · Master Configurer and firm sign-in</p>
        <div className="notice warn">Synthetic test data only. Do not enter real customer information.</div>
        <ErrorNote error={error} />
        <form onSubmit={submit}>
          <label className="f">E-mail<input type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" required /></label>
          <label className="f" style={{ marginTop: 10 }}>Password<input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required /></label>
          <button className="primary" style={{ marginTop: 14, width: '100%' }}>Sign in</button>
        </form>
      </div>
    </div>
  );
}

function ChangePassword({ forced }: { forced?: boolean }) {
  const { reload } = useSession();
  const nav = useNavigate();
  const [cur, setCur] = useState('');
  const [next, setNext] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [done, setDone] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await api('POST', '/auth/change-password', { currentPassword: cur, newPassword: next });
      setDone(true);
      await reload();
      if (forced) nav('/');
    } catch (err) { setError(err); }
  };
  return (
    <div className="card" style={{ maxWidth: 460 }}>
      <h2>{forced ? 'Choose a new password to continue' : 'Change password'}</h2>
      {forced && <div className="notice info">You signed in with a temporary password. It must be replaced before you can use the system.</div>}
      {done && <div className="notice ok">Password changed.</div>}
      <ErrorNote error={error} />
      <form onSubmit={submit}>
        <label className="f">Current password<input type="password" value={cur} onChange={(e) => setCur(e.target.value)} autoComplete="current-password" required /></label>
        <label className="f" style={{ marginTop: 10 }}>New password <span className="help">At least 12 characters.</span>
          <input type="password" value={next} onChange={(e) => setNext(e.target.value)} autoComplete="new-password" minLength={12} required /></label>
        <button className="primary" style={{ marginTop: 14 }}>Change password</button>
      </form>
    </div>
  );
}

/** Placeholder for every module that is not built. It calls no API and shows no data. */
function ModulePlaceholder() {
  const { id } = useParams();
  const { modules } = useSession();
  const m = modules.find((x) => x.id === id);
  if (!m || m.status === 'IMPLEMENTED') return <Navigate to="/" replace />;
  return (
    <div className="card placeholder">
      <div className="big">🚧</div>
      <h1>{m.id} · {m.name}</h1>
      <p><span className="badge NOT_IMPLEMENTED">NOT IMPLEMENTED</span></p>
      <h2 style={{ marginTop: 16 }}>Under development</h2>
      <p className="muted" style={{ maxWidth: 560, margin: '0 auto' }}>
        {m.description} This tab exists for interface testing only. The module has no functionality, performs no checks
        and produces no results. Nothing shown elsewhere in the system comes from it.
      </p>
    </div>
  );
}

function Notifications() {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<any[]>([]);
  const nav = useNavigate();
  const load = useCallback(() => { api('GET', '/firm/notifications').then(setItems).catch(() => {}); }, []);
  useEffect(() => { load(); const t = setInterval(load, 20000); return () => clearInterval(t); }, [load]);
  const unread = items.filter((n) => !n.read).length;
  const toggle = async () => {
    setOpen(!open);
    if (!open && unread) { await api('POST', '/firm/notifications/read-all', {}); }
    if (open) load();
  };
  return (
    <>
      <button onClick={toggle} aria-label="Notifications">🔔 {unread > 0 && <span className="badge REJECTED">{unread}</span>}</button>
      {open && (
        <div className="pop">
          {items.length === 0 && <div className="muted">No notifications.</div>}
          {items.map((n) => (
            <div key={n.id} style={{ fontWeight: n.read ? 400 : 600, cursor: n.link ? 'pointer' : 'default' }}
              onClick={() => { if (n.link) { setOpen(false); load(); nav(n.link); } }}>
              {n.message}<div className="muted small">{fmt(n.createdAt)}</div>
            </div>
          ))}
        </div>
      )}
    </>
  );
}

function Shell({ children }: { children: ReactNode }) {
  const { me, modules, logout } = useSession();
  const [tasks, setTasks] = useState(0);
  const cddOn = modules.find((m) => m.id === 'M01')?.enabled && me.roles.some((r) => CDD_ROLES.includes(r));
  const decider = me.roles.some((r) => ['CDD_CHECKER', 'BUSINESS_HEAD', 'COMPLIANCE_OFFICER'].includes(r));
  const { pathname } = useLocation();
  useEffect(() => {
    if (!cddOn || !decider) return;
    const load = () => api('GET', '/firm/cdd/tasks').then((t) => setTasks(t.length)).catch(() => {});
    const first = setTimeout(load, 400);
    const t = setInterval(load, 20000);
    return () => { clearTimeout(first); clearInterval(t); };
  }, [cddOn, decider, pathname]);
  const link = ({ isActive }: { isActive: boolean }) => (isActive ? 'active' : '');
  return (
    <div className="shell">
      <nav className="side">
        <div className="brand">AML-in-a-Box</div>
        <div className="tenant">{me.isMaster ? 'Vendor · Master Configurer' : me.orgName}</div>
        {me.isMaster ? (
          <>
            <h4>Master Configurer</h4>
            <NavLink to="/master/organizations" className={link}>Organizations</NavLink>
            <NavLink to="/master/sanctions" className={link}>Sanctions lists</NavLink>
            <NavLink to="/master/audit" className={link}>Configuration history</NavLink>
          </>
        ) : (
          <>
            <h4>M01 · CDD</h4>
            {cddOn ? (
              <>
                <NavLink to="/cdd" end className={link}>CDD dashboard</NavLink>
                {decider && <NavLink to="/cdd-tasks" className={link}>My approval tasks {tasks > 0 && <span className="count">{tasks}</span>}</NavLink>}
              </>
            ) : <a className="muted">{modules.find((m) => m.id === 'M01')?.enabled ? 'No CDD role assigned' : 'Not enabled for your firm'}</a>}
            <h4>M03 · Risk</h4>
            {modules.find((m) => m.id === 'M03')?.enabled
              ? (me.roles.some((r) => RISK_ROLES.includes(r)) ? <NavLink to="/risk" className={link}>Risk assessment</NavLink> : <a className="muted">No access for your role</a>)
              : <a className="muted">Not enabled for your firm</a>}
            <h4>M02 · Sanctions</h4>
            {modules.find((m) => m.id === 'M02')?.enabled
              ? (me.roles.some((r) => SCREEN_ROLES.includes(r)) ? <NavLink to="/sanctions" className={link}>Sanctions screening</NavLink> : <a className="muted">No access for your role</a>)
              : <a className="muted">Not enabled for your firm</a>}
            <h4>M13 · Reports</h4>
            {modules.find((m) => m.id === 'M13')?.enabled
              ? (me.roles.some((r) => CDD_ROLES.includes(r)) ? <NavLink to="/reports" className={link}>Customer reports</NavLink> : <a className="muted">No reports access for your role</a>)
              : <a className="muted">Not enabled for your firm</a>}
            <h4>M10 · Archive</h4>
            {modules.find((m) => m.id === 'M10')?.enabled
              ? (me.roles.some((r) => ARCHIVE_ROLES.includes(r))
                ? <NavLink to="/archive" className={link}>Document archive</NavLink>
                : <a className="muted">No archive access for your role</a>)
              : <a className="muted">Not enabled for your firm</a>}
            {(me.roles.includes('FIRM_ADMIN') || me.roles.some((r) => ['READ_ONLY_AUDITOR', 'COMPLIANCE_OFFICER'].includes(r))) && <h4>Firm</h4>}
            {me.roles.includes('FIRM_ADMIN') && <NavLink to="/firm/users" className={link}>Users and roles</NavLink>}
            {me.roles.some((r) => ['READ_ONLY_AUDITOR', 'COMPLIANCE_OFFICER'].includes(r)) && <NavLink to="/firm/audit" className={link}>Audit trail</NavLink>}
          </>
        )}
        <h4>Other modules</h4>
        {modules.filter((m) => m.status !== 'IMPLEMENTED').map((m) => (
          <NavLink key={m.id} to={`/modules/${m.id}`} className={link} title={m.description}>
            <span>{m.id} · {m.name}</span><span className="tag">dev</span>
          </NavLink>
        ))}
      </nav>
      <div className="main">
        <div className="banner">Prototype for testing with <b>synthetic data only</b>. Not legally reviewed, not production-ready. Only M01 (CDD), M02 (sanctions: UN and UAE lists), M03 (customer risk rating), M10 (document archive, local test store) and M13 (reports) are implemented.</div>
        <div className="top">
          {!me.isMaster && <Notifications />}
          <span>{me.displayName} <span className="muted small">({me.roles.map((r) => r.replace(/_/g, ' ').toLowerCase()).join(', ')})</span></span>
          <NavLink to="/account">Password</NavLink>
          <button onClick={logout}>Sign out</button>
        </div>
        <div className="content">{children}</div>
      </div>
    </div>
  );
}

export function App() {
  const [state, setState] = useState<{ me: Me; meta: Meta; modules: ModuleInfo[] } | null | 'anon'>(null);
  const nav = useNavigate();
  const reload = useCallback(async () => {
    try {
      const r = await api('GET', '/auth/me');
      setCsrf(r.csrfToken);
      if (r.user.mustChangePassword) { setState({ me: r.user, meta: {} as Meta, modules: [] }); return; }
      const [meta, modules] = await Promise.all([api<Meta>('GET', '/meta'), api<ModuleInfo[]>('GET', '/modules')]);
      setState({ me: r.user, meta, modules });
    } catch { setState('anon'); }
  }, []);
  useEffect(() => { reload(); }, [reload]);
  const logout = useCallback(async () => {
    await api('POST', '/auth/logout', {}).catch(() => {});
    setState('anon');
    nav('/');
  }, [nav]);

  if (state === null) return <div className="login muted">Loading…</div>;
  if (state === 'anon') return <Login onDone={reload} />;
  const session: Session = { ...state, reload, logout };
  const { me } = state;
  if (me.mustChangePassword) {
    return <Ctx.Provider value={session}><div className="login"><ChangePassword forced /></div></Ctx.Provider>;
  }
  const home = me.isMaster ? '/master/organizations'
    : me.roles.some((r) => CDD_ROLES.includes(r)) ? '/cdd'
    : me.roles.includes('FIRM_ADMIN') ? '/firm/users' : '/account';
  return (
    <Ctx.Provider value={session}>
      <Shell>
        <Routes>
          <Route path="/" element={<Navigate to={home} replace />} />
          <Route path="/account" element={<ChangePassword />} />
          <Route path="/modules/:id" element={<ModulePlaceholder />} />
          {me.isMaster ? (
            <>
              <Route path="/master/organizations" element={<OrgList />} />
              <Route path="/master/organizations/:orgId" element={<OrgDetail />} />
              <Route path="/master/organizations/:orgId/templates/:templateId" element={<TemplateBuilder />} />
              <Route path="/master/audit" element={<MasterAudit />} />
              <Route path="/master/sanctions" element={<MasterSanctionsPage />} />
            </>
          ) : (
            <>
              <Route path="/cdd" element={<CddDashboard />} />
              <Route path="/cdd-tasks" element={<CddTasks />} />
              <Route path="/cdd/:id" element={<CddDetail />} />
              <Route path="/archive" element={<ArchivePage />} />
              <Route path="/reports" element={<ReportsPage />} />
              <Route path="/risk" element={<RiskPage />} />
              <Route path="/risk/assessments/:id" element={<AssessmentPage />} />
              <Route path="/sanctions" element={<SanctionsPage />} />
              <Route path="/sanctions/screenings/:id" element={<ScreeningPage />} />
              <Route path="/firm/users" element={<FirmUsers />} />
              <Route path="/firm/audit" element={<FirmAudit />} />
            </>
          )}
          <Route path="*" element={<Navigate to={home} replace />} />
        </Routes>
      </Shell>
    </Ctx.Provider>
  );
}
