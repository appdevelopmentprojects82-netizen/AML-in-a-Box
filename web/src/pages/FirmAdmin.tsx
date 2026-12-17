import { useEffect, useState } from 'react';
import { api } from '../api';
import { ErrorNote } from '../App';
import { AuditTable, UsersPanel } from '../components/UsersPanel';

export function FirmUsers() {
  const [allow, setAllow] = useState<{ maxUsers: number | null; used: number } | null>(null);
  useEffect(() => { api('GET', '/firm/admin/user-allowance').then(setAllow).catch(() => {}); }, []);
  return (
    <>
      <div className="head"><div><h1>Users and roles</h1><div className="muted">Delegated administration for your firm. You cannot change your own roles.</div></div></div>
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
      <div className="head"><div><h1>Audit trail</h1><div className="muted">Latest 200 events for your firm: case workflow, sign-ins, user and configuration changes, legal holds and archive runs. Routine activity (draft saves, document uploads and views) is recorded but not listed. Append-only; timestamps are the server clock shown in your local time.</div></div></div>
      <ErrorNote error={error} />
      <div className="card"><AuditTable events={events} /></div>
    </>
  );
}
