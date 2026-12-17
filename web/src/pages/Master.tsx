import { useCallback, useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, fmt, label } from '../api';
import { ErrorNote, useSession } from '../App';
import { AuditTable, UsersPanel } from '../components/UsersPanel';
import { RetentionPanel } from './Archive';
import { ScreeningSettingsPanel } from './Sanctions';
import { RiskCountryPanel, RiskRoutesPanel } from './Risk';

export function OrgList() {
  const { meta } = useSession();
  const nav = useNavigate();
  const [orgs, setOrgs] = useState<any[]>([]);
  const [error, setError] = useState<unknown>(null);
  const [form, setForm] = useState({ name: '', sector: meta.sectors[0], jurisdiction: meta.jurisdictions[0], enableCdd: true, maxUsers: '', adminName: '', adminEmail: '' });
  const [created, setCreated] = useState<{ id: string; name: string; admin: { email: string; temporaryPassword: string } | null } | null>(null);
  useEffect(() => { api('GET', '/master/organizations').then(setOrgs).catch(setError); }, []);
  const create = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      const o = await api('POST', '/master/organizations', { ...form, maxUsers: form.maxUsers ? Number(form.maxUsers) : null });
      if (o.admin) setCreated({ id: o.id, name: o.name, admin: o.admin }); else nav(`/master/organizations/${o.id}`);
    } catch (err) { setError(err); }
  };
  return (
    <>
      <div className="head"><div><h1>Organizations</h1><div className="muted">Subscribing firms. Configuration only: the Master Configurer has no access to any firm's CDD records or documents.</div></div></div>
      <ErrorNote error={error} />
      <div className="card">
        <table>
          <thead><tr><th>Name</th><th>Sector</th><th>Jurisdiction</th><th>Status</th><th>Created</th></tr></thead>
          <tbody>
            {orgs.map((o) => (
              <tr key={o.id} className="click" onClick={() => nav(`/master/organizations/${o.id}`)}>
                <td><Link to={`/master/organizations/${o.id}`}>{o.name}</Link></td>
                <td>{label(o.sector)}</td><td>{label(o.jurisdiction)}</td>
                <td><span className={`badge ${o.status}`}>{label(o.status)}</span></td><td>{fmt(o.createdAt)}</td>
              </tr>
            ))}
            {orgs.length === 0 && <tr><td colSpan={5} className="muted">No organizations yet.</td></tr>}
          </tbody>
        </table>
      </div>
      {created && (
        <div className="notice ok">
          <b>{created.name} was created.</b> Give the administrator these sign-in details now; the temporary password is shown only once and must be changed at first sign-in.
          <div style={{ marginTop: 6 }}>E-mail: <b>{created.admin?.email}</b> · Temporary password: <b><code>{created.admin?.temporaryPassword}</code></b></div>
          <button className="sm" style={{ marginTop: 8 }} onClick={() => nav(`/master/organizations/${created.id}`)}>Open the organization</button>
        </div>
      )}
      <form className="card" onSubmit={create}>
        <h2>New organization</h2>
        <div className="grid3">
          <label className="f">Name <span className="help">Use a synthetic test name.</span>
            <input type="text" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required /></label>
          <label className="f">Sector <span className="help">Recorded label; no sector rules are attached.</span>
            <select value={form.sector} onChange={(e) => setForm({ ...form, sector: e.target.value })}>{meta.sectors.map((s) => <option key={s} value={s}>{label(s)}</option>)}</select></label>
          <label className="f">Jurisdiction <span className="help">Recorded label; no jurisdiction rules are attached.</span>
            <select value={form.jurisdiction} onChange={(e) => setForm({ ...form, jurisdiction: e.target.value })}>{meta.jurisdictions.map((s) => <option key={s} value={s}>{label(s)}</option>)}</select></label>
        </div>
        <div className="grid3" style={{ marginTop: 12 }}>
          <label className="f">Number of users allowed <span className="help">How many users the organization's admin may create. Leave empty for no limit.</span>
            <input type="number" min={1} max={10000} value={form.maxUsers} onChange={(e) => setForm({ ...form, maxUsers: e.target.value })} /></label>
          <label className="f">Admin name <span className="help">Optional: create the organization's admin now.</span>
            <input type="text" value={form.adminName} onChange={(e) => setForm({ ...form, adminName: e.target.value })} /></label>
          <label className="f">Admin e-mail <span className="help">Becomes the admin's sign-in.</span>
            <input type="email" value={form.adminEmail} onChange={(e) => setForm({ ...form, adminEmail: e.target.value })} /></label>
        </div>
        <div style={{ margin: '12px 0' }}>
          <label className="check"><input type="checkbox" checked={form.enableCdd} onChange={(e) => setForm({ ...form, enableCdd: e.target.checked })} />Enable module M01 (CDD) for this organization</label>
        </div>
        <button className="primary">Create organization</button>
      </form>
    </>
  );
}

export function OrgDetail() {
  const { orgId } = useParams();
  const { meta } = useSession();
  const [d, setD] = useState<any>(null);
  const [templates, setTemplates] = useState<any[]>([]);
  const [error, setError] = useState<unknown>(null);
  const [edit, setEdit] = useState<any>(null);
  const [steps, setSteps] = useState<{ roles: string[] }[]>([]);
  const [saved, setSaved] = useState('');
  const base = `/master/organizations/${orgId}`;

  const load = useCallback(async () => {
    try {
      const [detail, t] = await Promise.all([api('GET', base), api('GET', `${base}/cdd-templates`)]);
      setD(detail); setTemplates(t); setEdit(detail.organization); setSteps(detail.approvalRoute?.steps ?? []);
    } catch (e) { setError(e); }
  }, [base]);
  useEffect(() => { load(); }, [load]);

  const act = async (msg: string, fn: () => Promise<unknown>) => {
    setError(null); setSaved('');
    try { await fn(); await load(); setSaved(msg); } catch (e) { setError(e); }
  };
  if (!d) return <ErrorNote error={error} />;
  const o = d.organization;

  return (
    <>
      <div className="head">
        <div><div className="small"><Link to="/master/organizations">Organizations</Link> /</div><h1>{o.name}</h1>
          <span className={`badge ${o.status}`}>{label(o.status)}</span> <span className="muted">{label(o.sector)} · {label(o.jurisdiction)}</span></div>
      </div>
      <ErrorNote error={error} />
      {saved && <div className="notice ok">{saved}</div>}

      <div className="card">
        <h2>Organization</h2>
        <div className="grid2">
          <label className="f">Name<input type="text" value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></label>
          <label className="f">Status<select value={edit.status} onChange={(e) => setEdit({ ...edit, status: e.target.value })}><option value="ACTIVE">Active</option><option value="DISABLED">Disabled (users cannot sign in)</option></select></label>
          <label className="f">Sector<select value={edit.sector} onChange={(e) => setEdit({ ...edit, sector: e.target.value })}>{meta.sectors.map((s) => <option key={s} value={s}>{label(s)}</option>)}</select></label>
          <label className="f">Jurisdiction<select value={edit.jurisdiction} onChange={(e) => setEdit({ ...edit, jurisdiction: e.target.value })}>{meta.jurisdictions.map((s) => <option key={s} value={s}>{label(s)}</option>)}</select></label>
          <label className="f">Number of users allowed <span className="help">{d.userAllowance.used} active user{d.userAllowance.used === 1 ? '' : 's'} now. Empty = no limit.</span>
            <input type="number" min={1} max={10000} value={edit.maxUsers ?? ''} onChange={(e) => setEdit({ ...edit, maxUsers: e.target.value === '' ? null : Number(e.target.value) })} /></label>
        </div>
        <button style={{ marginTop: 12 }} onClick={() => act('Organization saved.', () => api('PATCH', base, { name: edit.name, status: edit.status, sector: edit.sector, jurisdiction: edit.jurisdiction, maxUsers: edit.maxUsers ?? null }))}>Save organization</button>
      </div>

      <div className="card">
        <h2>Module entitlements</h2>
        <p className="muted small">Entitlements are enforced by the server on every API call. Modules that are not implemented cannot be enabled.</p>
        <table>
          <thead><tr><th>Module</th><th>Build status</th><th>Entitlement</th><th /></tr></thead>
          <tbody>
            {d.modules.map((m: any) => (
              <tr key={m.id}>
                <td><b>{m.id}</b> · {m.name}</td>
                <td><span className={`badge ${m.status}`}>{label(m.status)}</span></td>
                <td>{m.status === 'IMPLEMENTED' ? <span className={`badge ${m.enabled ? 'ACTIVE' : 'DISABLED'}`}>{m.enabled ? 'Enabled' : 'Disabled'}</span> : <span className="muted">Unavailable</span>}</td>
                <td className="right">{m.status === 'IMPLEMENTED' && (
                  <button className="sm" onClick={() => act(`${m.id} ${m.enabled ? 'disabled' : 'enabled'}.`, () => api('PUT', `${base}/entitlements/${m.id}`, { enabled: !m.enabled }))}>{m.enabled ? 'Disable' : 'Enable'}</button>
                )}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="card">
        <h2>CDD templates</h2>
        <table>
          <thead><tr><th>Customer type</th><th>Template</th><th>Active version</th><th>Draft</th><th /></tr></thead>
          <tbody>
            {['INDIVIDUAL', 'COMPANY'].map((type) => {
              const t = templates.find((x) => x.customerType === type);
              return (
                <tr key={type}>
                  <td>{label(type)}</td>
                  <td>{t ? t.name : <span className="muted">Not configured</span>}</td>
                  <td>{t?.activeVersion ? `v${t.activeVersion}` : <span className="muted">None published</span>}</td>
                  <td>{t ? (t.hasUnpublishedChanges ? <span className="badge RETURNED">Unpublished changes</span> : <span className="muted">In sync</span>) : ''}</td>
                  <td className="right">
                    {t ? <Link className="btn" to={`${base}/templates/${t.id}`}>Open form builder</Link>
                      : <button onClick={() => act('Template created.', () => api('POST', `${base}/cdd-templates`, { customerType: type, name: `${label(type)} customer template` }))}>Create template</button>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <div className="card">
        <h2>Approval route {d.approvalRoute && <span className="muted small">version {d.approvalRoute.version}</span>}</h2>
        <p className="muted small">Levels are sequential. Any active user holding one of a level's roles may decide, except the maker of the record (segregation is always enforced). Records already submitted finish on the route version they were submitted under.</p>
        {steps.map((s, i) => (
          <div className="row" key={i} style={{ marginBottom: 8 }}>
            <b>Level {i + 1}</b>
            {meta.approverRoles.map((r) => (
              <label className="check" key={r}>
                <input type="checkbox" checked={s.roles.includes(r)}
                  onChange={(e) => setSteps(steps.map((x, j) => j !== i ? x : { roles: e.target.checked ? [...x.roles, r] : x.roles.filter((y) => y !== r) }))} />{label(r)}
              </label>
            ))}
            {steps.length > 1 && <button className="sm" onClick={() => setSteps(steps.filter((_, j) => j !== i))}>Remove level</button>}
          </div>
        ))}
        <div className="row">
          {steps.length < 5 && <button onClick={() => setSteps([...steps, { roles: [] }])}>+ Add level</button>}
          <button className="primary" onClick={() => act('Approval route saved as a new version.', () => api('PUT', `${base}/approval-route`, { steps }))}>Save route</button>
        </div>
      </div>

      <RiskRoutesPanel base={base} />

      <RiskCountryPanel base={base} />

      <ScreeningSettingsPanel base={base} />

      <RetentionPanel base={base} />

      <UsersPanel basePath={`${base}/users`} />
    </>
  );
}

export function MasterAudit() {
  const [events, setEvents] = useState<any[]>([]);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => { api('GET', '/master/audit').then(setEvents).catch(setError); }, []);
  return (
    <>
      <div className="head"><div><h1>Configuration history</h1><div className="muted">Latest 200 configuration changes across organizations, with actor, time and previous/new values. Firm CDD activity is not visible here.</div></div></div>
      <ErrorNote error={error} />
      <div className="card"><AuditTable events={events} showOrg /></div>
    </>
  );
}
