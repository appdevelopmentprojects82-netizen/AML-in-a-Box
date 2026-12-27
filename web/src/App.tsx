import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { NavLink, Navigate, Route, Routes, useLocation, useNavigate, useParams } from 'react-router-dom';
import { ApiError, api, fmt, setCsrf } from './api';
import type { Me, Meta, ModuleInfo } from './api';
import { OrgDetail, OrgList, MasterAudit } from './pages/Master';
import { TemplateBuilder } from './pages/TemplateBuilder';
import { CddDashboard, CddTasks } from './pages/CddList';
import { QueuePage } from './pages/Queue';
import { AlertPage, AlertsPage } from './pages/Alerts';
import { GoamlEditor, GoamlPage } from './pages/Goaml';
import { TrainingPage } from './pages/Training';
import { CddDetail } from './pages/CddDetail';
import { FirmAudit, FirmHolidays, FirmRiskAppetite, FirmUsers } from './pages/FirmAdmin';
import { ReportsPage } from './pages/Reports';
import { AssessmentPage, RiskPage } from './pages/Risk';
import { MasterSanctionsPage, SanctionsPage, ScreeningPage } from './pages/Sanctions';
import { Home } from './pages/Home';
import { Db360Page } from './pages/Db360';
import { DocReaderPage } from './pages/DocReader';
import { PoliciesPage } from './pages/Policies';
import { WatchlistPage } from './pages/Watchlist';
import { MasterCountryRiskPage } from './pages/CountryRisk';
import { Bell, Icon, Mark } from './components/Icons';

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
    <div className="login-wrap"><div className="login">
      <div className="card">
        <div className="logo"><Mark layout="stacked" height={150} /><div className="brand__tagline">Smart AML &amp; Governance</div></div>
        <p className="muted">Sign in</p>
        <ErrorNote error={error} />
        <form onSubmit={submit}>
          <label className="f">E-mail<input type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" required /></label>
          <label className="f" style={{ marginTop: 10 }}>Password<input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required /></label>
          <button className="primary" style={{ marginTop: 14, width: '100%' }}>Sign in</button>
        </form>
      </div>
      <PoweredBy />
    </div></div>
  );
}

/** Small footnote shown at the bottom of every screen. */
export function PoweredBy() { return <div className="powered">Powered by Kestrel Intelligence © 2027</div>; }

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
      <h2>{forced ? 'Choose a new password to continue' : 'Update password'}</h2>
      {forced && <div className="notice info">You signed in with a temporary password. It must be replaced before you can use the system.</div>}
      {done && <div className="notice ok">Password updated.</div>}
      <ErrorNote error={error} />
      <form onSubmit={submit}>
        <label className="f">Current password<input type="password" value={cur} onChange={(e) => setCur(e.target.value)} autoComplete="current-password" required /></label>
        <label className="f" style={{ marginTop: 10 }}>New password <span className="help">At least 12 characters.</span>
          <input type="password" value={next} onChange={(e) => setNext(e.target.value)} autoComplete="new-password" minLength={12} required /></label>
        <button className="primary" style={{ marginTop: 14 }}>Update password</button>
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
      <h1>{m.name}</h1><div className="muted small">{m.id}</div>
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
      <button className="bell" onClick={toggle} aria-label={unread ? `Notifications, ${unread} new` : 'Notifications'} aria-expanded={open}><Bell />{unread > 0 && <span className="bell__badge">{unread}</span>}</button>
      {open && <div className="profile-shade" onClick={() => { setOpen(false); load(); }} />}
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

const ACCESS: Record<string, string> = {
  CDD_MAKER: 'Maker', CDD_CHECKER: 'Checker', FIRM_ADMIN: 'Admin', BUSINESS_HEAD: 'Business Head',
  COMPLIANCE_OFFICER: 'Compliance Officer', READ_ONLY_AUDITOR: 'Auditor', MASTER_CONFIGURER: 'Master Admin',
};
const cleanName = (n: string) => n.replace(/\s*\(demo\)\s*/gi, '').trim();
const accessOf = (me: Me) => (me.isMaster ? 'Master Admin' : me.roles.map((r) => ACCESS[r] ?? r.replace(/_/g, ' ').toLowerCase()).join(', '));
const initials = (n: string) => n.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('');

/** Round avatar in the top bar; opens the profile with update password and sign out. */
function ProfileMenu() {
  const { me, logout, reload } = useSession();
  const [open, setOpen] = useState(false);
  const [err, setErr] = useState('');
  const nav = useNavigate();
  const name = cleanName(me.displayName);
  const profiles = me.profiles ?? [];
  const switchTo = async (role: string) => {
    if (role === me.activeProfile) return;
    setErr('');
    try { await api('POST', '/auth/switch-profile', { role }); setOpen(false); await reload(); nav('/home'); } catch (e) { setErr((e as Error).message); }
  };
  return (
    <div className="profile-menu">
      <button className="avatar" onClick={() => setOpen(!open)} aria-label="Profile" aria-expanded={open}>{initials(name)}</button>
      {open && (
        <>
          <div className="profile-shade" onClick={() => setOpen(false)} />
          <div className="profile-pop" role="menu">
            <div className="profile-head"><span className="avatar big">{initials(name)}</span><div><b>{name}</b><div className="muted small">{me.email}</div></div></div>
            <div className="profile-rows">
              <div><span className="muted small">Name</span><b>{name}</b></div>
              <div><span className="muted small">E-mail</span><b>{me.email}</b></div>
              <div><span className="muted small">Access</span><b>{accessOf(me)}</b></div>
            </div>
            {profiles.length > 1 && (
              <>
                <div className="muted small" style={{ marginTop: 10 }}>Switch profile</div>
                <div className="switch">{profiles.map((r) => <button key={r} className={r === me.activeProfile ? 'on' : ''} onClick={() => switchTo(r)}>{ACCESS[r] ?? r}</button>)}</div>
                {err && <div className="small" style={{ color: 'var(--bad)', marginTop: 6 }}>{err}</div>}
              </>
            )}
            <button onClick={() => { setOpen(false); nav('/account'); }}>Update password</button>
            <button onClick={() => { setOpen(false); logout(); }}>Sign out</button>
          </div>
        </>
      )}
    </div>
  );
}

function Shell({ children }: { children: ReactNode }) {
  const { me } = useSession();
  const { pathname } = useLocation();
  const home = pathname === '/home';
  return (
    <div className="shell">
      <div className="app__inner">
        <header className="topbar">
          <div className="topleft">
            <NavLink to="/home" className="brand" aria-label="Home">
              <span className="brandstack"><Mark height={58} /><span className="brand__tagline">{me.isMaster ? 'Vendor · Master Configurer' : 'Smart AML & Governance'}</span></span>
            </NavLink>
            {!home && <NavLink to="/home" className="homebtn" aria-label="Home" title="Home"><Icon name="home" size={22} /></NavLink>}
          </div>
          <div className="profile">
            {!me.isMaster && <Notifications />}
            <div className="profile__name"><strong>{cleanName(me.displayName)}</strong><span>{accessOf(me)}</span></div>
            <ProfileMenu />
          </div>
        </header>
        <main className="content">{children}</main>
        <PoweredBy />
      </div>
    </div>
  );
}

export function App() {
  const [state, setState] = useState<{ me: Me; meta: Meta; modules: ModuleInfo[] } | null | 'anon'>(null);
  const nav = useNavigate();
  const { pathname } = useLocation();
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
    return <Ctx.Provider value={session}><div className="login"><ChangePassword forced /><PoweredBy /></div></Ctx.Provider>;
  }
  const home = '/home';
  return (
    <Ctx.Provider value={session}>
      <Shell>
        {/* A page is rebuilt from scratch on every navigation, so nothing from one case (a drawn structure, a screening result) appears in another. What a person is working on is held by the server as a draft, not in the page. */}
        <Routes key={pathname}>
          <Route path="/" element={<Navigate to={home} replace />} />
          <Route path="/home" element={<Home />} />
          <Route path="/account" element={<ChangePassword />} />
          <Route path="/modules/:id" element={<ModulePlaceholder />} />
          {me.isMaster ? (
            <>
              <Route path="/master/organizations" element={<OrgList />} />
              <Route path="/master/organizations/:orgId" element={<OrgDetail />} />
              <Route path="/master/organizations/:orgId/templates/:templateId" element={<TemplateBuilder />} />
              <Route path="/master/audit" element={<MasterAudit />} />
              <Route path="/master/sanctions" element={<MasterSanctionsPage />} />
              <Route path="/master/country-risk" element={<MasterCountryRiskPage />} />
            </>
          ) : (
            <>
              <Route path="/queue" element={<QueuePage />} />
              <Route path="/cdd" element={<Navigate to="/queue" replace />} />
              <Route path="/alerts" element={<AlertsPage />} />
              <Route path="/alerts/:id" element={<AlertPage />} />
              <Route path="/goaml" element={<GoamlPage />} />
              <Route path="/goaml/:id" element={<GoamlEditor />} />
              <Route path="/training" element={<TrainingPage />} />
              <Route path="/cdd-dashboard" element={<CddDashboard />} />
              <Route path="/cdd-tasks" element={<CddTasks />} />
              <Route path="/cdd/:id" element={<CddDetail />} />
              <Route path="/reports" element={<ReportsPage />} />
              <Route path="/risk" element={<RiskPage />} />
              <Route path="/risk/assessments/:id" element={<AssessmentPage />} />
              <Route path="/screening" element={<SanctionsPage />} />
              <Route path="/screening/results/:id" element={<ScreeningPage />} />
              <Route path="/sanctions" element={<Navigate to="/screening" replace />} />
              <Route path="/db360" element={<Db360Page />} />
              <Route path="/sar" element={<Navigate to="/goaml" replace />} />
              <Route path="/sar/:id" element={<Navigate to="/goaml" replace />} />
              <Route path="/doc-reader" element={<DocReaderPage />} />
              <Route path="/policies" element={<PoliciesPage />} />
              <Route path="/watchlist" element={<WatchlistPage />} />
              <Route path="/firm/users" element={<FirmUsers />} />
              <Route path="/firm/holidays" element={<FirmHolidays />} />
              <Route path="/firm/risk-appetite" element={<FirmRiskAppetite />} />
              <Route path="/firm/audit" element={<FirmAudit />} />
            </>
          )}
          <Route path="*" element={<Navigate to={home} replace />} />
        </Routes>
      </Shell>
    </Ctx.Provider>
  );
}
