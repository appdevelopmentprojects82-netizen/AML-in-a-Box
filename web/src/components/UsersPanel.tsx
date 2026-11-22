import { useCallback, useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { api, label } from '../api';
import { ErrorNote, useSession } from '../App';

/** User administration shared by the Master Configurer (any firm) and the Firm Admin (own firm). */
export function UsersPanel({ basePath }: { basePath: string }) {
  const { meta, me } = useSession();
  const [users, setUsers] = useState<any[]>([]);
  const [error, setError] = useState<unknown>(null);
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [roles, setRoles] = useState<string[]>([]);
  const [issued, setIssued] = useState<{ email: string; password: string } | null>(null);

  const load = useCallback(() => api('GET', basePath).then(setUsers).catch(setError), [basePath]);
  useEffect(() => { load(); }, [load]);

  const act = async (fn: () => Promise<unknown>) => {
    setError(null);
    try { await fn(); await load(); } catch (e) { setError(e); }
  };
  const create = (e: FormEvent) => {
    e.preventDefault();
    act(async () => {
      const r = await api('POST', basePath, { email, displayName: name, roles });
      setIssued({ email, password: r.temporaryPassword });
      setEmail(''); setName(''); setRoles([]);
    });
  };
  const toggleRole = (u: any, role: string) => {
    const next = u.roles.includes(role) ? u.roles.filter((r: string) => r !== role) : [...u.roles, role];
    if (next.length) act(() => api('PATCH', `${basePath}/${u.id}`, { roles: next }));
  };

  return (
    <div className="card">
      <h2>Users and roles</h2>
      <ErrorNote error={error} />
      {issued && (
        <div className="notice ok">
          Temporary password for <b>{issued.email}</b>: <code>{issued.password}</code><br />
          <span className="small">Shown once. Pass it to the user securely; they must replace it at first sign-in.</span>{' '}
          <button className="link small" onClick={() => setIssued(null)}>Dismiss</button>
        </div>
      )}
      <table>
        <thead><tr><th>User</th><th>Roles</th><th>Status</th><th /></tr></thead>
        <tbody>
          {users.map((u) => (
            <tr key={u.id}>
              <td>{u.displayName}<div className="muted small">{u.email}{u.mustChangePassword ? ' · temporary password' : ''}</div></td>
              <td>
                {meta.firmRoles.map((r) => (
                  <label key={r} className="check small">
                    <input type="checkbox" checked={u.roles.includes(r)} disabled={u.id === me.id} onChange={() => toggleRole(u, r)} />{label(r)}
                  </label>
                ))}
              </td>
              <td><span className={`badge ${u.status}`}>{label(u.status)}</span></td>
              <td className="nowrap right">
                {u.id !== me.id && (
                  <>
                    <button className="sm" onClick={() => act(() => api('PATCH', `${basePath}/${u.id}`, { status: u.status === 'ACTIVE' ? 'DISABLED' : 'ACTIVE' }))}>
                      {u.status === 'ACTIVE' ? 'Disable' : 'Enable'}
                    </button>{' '}
                    <button className="sm" onClick={() => act(async () => {
                      const r = await api('POST', `${basePath}/${u.id}/reset-password`, {});
                      setIssued({ email: u.email, password: r.temporaryPassword });
                    })}>Reset password</button>
                  </>
                )}
              </td>
            </tr>
          ))}
          {users.length === 0 && <tr><td colSpan={4} className="muted">No users yet.</td></tr>}
        </tbody>
      </table>
      <form onSubmit={create} className="section">
        <h3>Add user</h3>
        <div className="grid2">
          <label className="f">E-mail<input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required /></label>
          <label className="f">Display name<input type="text" value={name} onChange={(e) => setName(e.target.value)} required /></label>
        </div>
        <div style={{ margin: '10px 0' }}>
          {meta.firmRoles.map((r) => (
            <label key={r} className="check">
              <input type="checkbox" checked={roles.includes(r)} onChange={(e) => setRoles(e.target.checked ? [...roles, r] : roles.filter((x) => x !== r))} />{label(r)}
            </label>
          ))}
        </div>
        <button className="primary" disabled={roles.length === 0}>Create user with temporary password</button>
      </form>
    </div>
  );
}

export function AuditTable({ events, showOrg }: { events: any[]; showOrg?: boolean }) {
  return (
    <table>
      <thead><tr><th>When</th><th>Actor</th>{showOrg && <th>Organization</th>}<th>Action</th><th>Details</th></tr></thead>
      <tbody>
        {events.map((e) => (
          <tr key={e.id}>
            <td className="nowrap">{new Date(e.at).toLocaleString()}</td>
            <td>{e.actor}</td>
            {showOrg && <td>{e.organization ?? '—'}</td>}
            <td><code>{e.action}</code></td>
            <td className="small" style={{ wordBreak: 'break-word' }}>
              <details><summary className="muted">{Object.keys(e.details).join(', ') || '—'}</summary><pre style={{ whiteSpace: 'pre-wrap', margin: 0 }}>{JSON.stringify(e.details, null, 1)}</pre></details>
            </td>
          </tr>
        ))}
        {events.length === 0 && <tr><td colSpan={5} className="muted">No events.</td></tr>}
      </tbody>
    </table>
  );
}
