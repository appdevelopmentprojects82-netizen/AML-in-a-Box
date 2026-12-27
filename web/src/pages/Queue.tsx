import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, fmt, label } from '../api';
import { useSession } from '../App';

export interface Tat { tatHours: number; elapsedHours: number; remainingHours: number; status: 'GREEN' | 'YELLOW' | 'RED' }
export interface QueueItem { key: string; since?: string; kind: 'ONBOARDING' | 'WATCHLIST' | 'ALERT' | 'GOAML'; request: string; need: string; ref: string; subject: string; from: string; at: string; to: string; badge?: string }

export const QUEUE_KINDS: Record<QueueItem['kind'], string> = { ONBOARDING: 'Onboarding', WATCHLIST: 'Internal watchlist', ALERT: 'Alert investigation', GOAML: 'goAML report' };
const MY_ROLES = ['CDD_MAKER', 'CDD_CHECKER', 'BUSINESS_HEAD', 'COMPLIANCE_OFFICER'];

/** Everything waiting for this person, from every module that is switched on. Each item says what the request is for. */
export function useMyQueue() {
  const { me, modules } = useSession();
  const [items, setItems] = useState<QueueItem[] | null>(null);
  const on = (id: string) => !!modules.find((m) => m.id === id)?.enabled;
  const relevant = me.roles.some((r) => MY_ROLES.includes(r));
  const key = `${on('M01')}${on('M04')}${on('M06')}${on('M07')}${me.roles.join()}`;
  useEffect(() => {
    if (!relevant) { setItems([]); return; }
    let live = true;
    const ask = (id: string, path: string) => (on(id) ? api('GET', path).catch(() => null) : Promise.resolve(null));
    Promise.all([ask('M01', '/firm/cdd/queue'), ask('M04', '/firm/watchlist/queue'), ask('M06', '/firm/alerts/queue'), ask('M07', '/firm/goaml/queue')]).then(([cdd, wl, al, gm]) => {
      if (!live) return;
      const out: QueueItem[] = [];
      for (const c of cdd?.maker ?? []) {
        const returned = c.status === 'RETURNED_FOR_AMENDMENT';
        out.push({ key: `c${c.id}`, kind: 'ONBOARDING', request: `${label(c.customerType)} customer onboarding (CDD)`, need: returned ? 'Returned by the checker. Amend and resubmit' : c.status === 'AMENDMENT_DRAFT' ? 'Amendment draft. Complete and submit' : 'Draft. Complete and submit for approval', ref: c.customerNumber, subject: c.displayLabel || 'Name not yet entered', from: c.maker, at: c.updatedAt, to: `/cdd/${c.id}`, badge: returned ? 'RETURNED' : 'DRAFT', since: returned ? c.updatedAt : (c.createdAt ?? c.updatedAt) });
      }
      for (const c of cdd?.approvals ?? []) {
        out.push({ key: `ca${c.id}`, kind: 'ONBOARDING', request: `${label(c.customerType)} customer onboarding (CDD)`, need: 'Submitted for your approval', ref: c.customerNumber, subject: c.displayLabel || 'Name not yet entered', from: c.maker, at: c.submittedAt ?? c.updatedAt, to: `/cdd/${c.id}`, badge: 'PENDING_APPROVAL' });
      }
      for (const w of wl?.approvals ?? []) {
        out.push({ key: `w${w.id}`, kind: 'WATCHLIST', request: `Add to internal watchlist as ${w.restriction === 'PROHIBITED' ? 'prohibited' : 'restricted'}${w.category ? ` (${w.category})` : ''}`, need: 'New entry waiting for your approval', ref: w.number, subject: w.name, from: w.createdBy ?? '', at: w.createdAt, to: '/watchlist', badge: 'PENDING_APPROVAL' });
      }
      for (const w of wl?.requests ?? []) {
        out.push({ key: `wr${w.id}`, kind: 'WATCHLIST', request: `${w.type === 'REMOVAL' ? 'Remove from' : 'Amend an entry of'} the internal watchlist`, need: `${w.type === 'REMOVAL' ? 'Removal' : 'Amendment'} waiting for your approval: ${w.reason}`.slice(0, 160), ref: w.number, subject: w.name, from: w.requestedBy, at: w.requestedAt, to: '/watchlist', badge: 'PENDING_APPROVAL' });
      }
      for (const a of al?.maker ?? []) {
        out.push({ key: `a${a.id}`, kind: 'ALERT', request: 'Overnight screening alert: potential match to investigate', need: a.assignedTo ? 'Assigned to you. Investigate and close' : 'Not yet taken. Take it to investigate', ref: a.number, subject: a.subjectName, from: 'Overnight screening', at: a.createdAt, to: `/alerts/${a.id}`, badge: 'DRAFT', since: a.createdAt });
      }
      for (const a of al?.approvals ?? []) {
        out.push({ key: `aa${a.id}`, kind: 'ALERT', request: `Alert closure: ${label(a.disposition ?? '')}${a.actions?.length ? ` with ${a.actions.map((x: string) => label(x)).join(' and ').toLowerCase()}` : ''}`, need: 'Closure proposed. Waiting for your approval', ref: a.number, subject: a.subjectName, from: a.proposedBy ?? '', at: a.submittedAt ?? a.createdAt, to: `/alerts/${a.id}`, badge: 'PENDING_APPROVAL' });
      }
      for (const g of gm?.maker ?? []) {
        out.push({ key: `g${g.id}`, kind: 'GOAML', request: `${g.code} report (${g.formName})`, need: g.status === 'RETURNED' ? 'Returned by the checker. Amend and resubmit' : 'Draft. Prepare and submit for approval', ref: g.reference, subject: g.customerNumber ? `Customer ${g.customerNumber}` : 'No customer linked', from: g.author, at: g.updatedAt, to: `/goaml/${g.id}`, badge: g.status === 'RETURNED' ? 'RETURNED' : 'DRAFT', since: g.status === 'RETURNED' ? g.updatedAt : (g.createdAt ?? g.updatedAt) });
      }
      for (const g of gm?.approvals ?? []) {
        out.push({ key: `ga${g.id}`, kind: 'GOAML', request: `${g.code} report (${g.formName})`, need: 'Submitted for your approval', ref: g.reference, subject: g.customerNumber ? `Customer ${g.customerNumber}` : 'No customer linked', from: g.author, at: g.submittedAt ?? g.updatedAt, to: `/goaml/${g.id}`, badge: 'PENDING_APPROVAL' });
      }
      out.sort((a, b) => (b.at ?? '').localeCompare(a.at ?? ''));
      setItems(out);
    });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, relevant]);
  return items;
}

/** My queue: one list of what is in this person's hands now, across onboarding, watchlist, alerts and goAML reports. Finished work is in each module's own list. */
export function QueuePage() {
  const { me } = useSession();
  const nav = useNavigate();
  const items = useMyQueue();
  const tat = useTat(items);
  const [kind, setKind] = useState('');
  const [templates, setTemplates] = useState<any[]>([]);
  const isMaker = me.roles.includes('CDD_MAKER');
  useEffect(() => { if (isMaker) api('GET', '/firm/cdd/templates/active').then(setTemplates).catch(() => {}); }, [isMaker]);
  const counts = useMemo(() => { const c: Record<string, number> = {}; (items ?? []).forEach((i) => { c[i.kind] = (c[i.kind] ?? 0) + 1; }); return c; }, [items]);
  const shown = (items ?? []).filter((i) => !kind || i.kind === kind);
  const create = async (customerType: string) => { const d = await api('POST', '/firm/cdd', { customerType }); nav(`/cdd/${d.customer.id}`); };

  return (
    <>
      <div className="head">
        <div><h1>My queue</h1></div>
        <div className="row">
          {isMaker && templates.map((t) => <button key={t.customerType} className="primary" onClick={() => create(t.customerType)} title={`${t.name} · v${t.version}`}>+ New {label(t.customerType).toLowerCase()} CDD</button>)}
          <Link className="btn" to="/cdd-dashboard">Onboarding dashboard</Link>
        </div>
      </div>
      <div className="pills">
        <button className={`pill ${kind === '' ? 'on' : ''}`} onClick={() => setKind('')}>All <b>{items?.length ?? 0}</b></button>
        {(Object.keys(QUEUE_KINDS) as QueueItem['kind'][]).map((k) => <button key={k} className={`pill k-${k} ${kind === k ? 'on' : ''}`} onClick={() => setKind(kind === k ? '' : k)}>{QUEUE_KINDS[k]} <b>{counts[k] ?? 0}</b></button>)}
      </div>
      <div className="muted small" style={{ margin: '0 0 8px' }}>Aging: Alerts &amp; Investigations and Internal Watchlist 24 hours (1 working day), Onboarding and goAML Reporting 48 hours (2 working days). Green is under half the time, yellow is half or more, red is overdue. Saturdays, Sundays and the firm's listed public holidays are not counted{tat && tat.holidaysListed === 0 ? ' (no public holidays are listed yet: the firm administrator adds them under Public holidays)' : ''}.</div>
      <div className="card">
        {items === null ? <div className="muted">Loading…</div> : (
          <table>
            <thead><tr><th>Request</th><th>Reference</th><th>Name / subject</th><th>What is needed from you</th><th>From</th><th>Date</th><th>Aging</th></tr></thead>
            <tbody>
              {shown.map((i) => (
                <tr key={i.key} className="click" onClick={() => nav(i.to)}>
                  <td><span className={`kind k-${i.kind}`}>{QUEUE_KINDS[i.kind]}</span><div className="small" style={{ marginTop: 3 }}>{i.request}</div></td>
                  <td className="nowrap"><Link to={i.to} onClick={(e) => e.stopPropagation()}>{i.ref}</Link></td>
                  <td>{i.subject}</td>
                  <td>{i.badge && <span className={`badge ${i.badge}`}>{label(i.badge)}</span>}<div className="small">{i.need}</div></td>
                  <td className="small">{i.from}</td>
                  <td className="nowrap small">{fmt(i.at)}</td>
                  <td><TatBar t={tat?.items[i.key]} /></td>
                </tr>
              ))}
              {shown.length === 0 && <tr><td colSpan={7} className="muted">Nothing is waiting for you.</td></tr>}
            </tbody>
          </table>
        )}
      </div>
    </>
  );
}

/** Turnaround-time status of each queue item (24 h = 1 working day; weekends and the firm's listed holidays do not count). */
export function useTat(items: QueueItem[] | null) {
  const [tat, setTat] = useState<{ items: Record<string, Tat>; holidaysListed: number } | null>(null);
  const sig = (items ?? []).map((i) => `${i.key}|${i.kind}|${i.since ?? i.at}`).join(';');
  useEffect(() => {
    if (!items || !items.length) { setTat(null); return; }
    let live = true;
    api('POST', '/firm/tat', { items: items.map((i) => ({ key: i.key, kind: i.kind, at: i.since ?? i.at })) }).then((r) => { if (live) setTat(r); }).catch(() => { if (live) setTat(null); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sig]);
  return tat;
}

const TAT_LABEL: Record<string, string> = { GREEN: 'Within TAT', YELLOW: 'Half the TAT has passed', RED: 'Overdue' };
export function TatBar({ t }: { t?: Tat }) {
  if (!t) return <span className="muted small">—</span>;
  const pct = Math.min(100, Math.round((t.elapsedHours / t.tatHours) * 100));
  const left = t.remainingHours;
  const hrs = (h: number) => (Math.abs(h) >= 24 ? `${(Math.abs(h) / 24).toFixed(1)} working days` : `${Math.abs(Math.round(h * 10) / 10)} working hours`);
  return (
    <div title={`${t.elapsedHours} of ${t.tatHours} working hours used`}>
      <span className={`tatbar tat--${t.status}`} role="img" aria-label={TAT_LABEL[t.status]}><i style={{ width: `${Math.max(6, pct)}%` }} /></span>
      <div className="tatnote">{TAT_LABEL[t.status]} · {left >= 0 ? `${hrs(left)} left` : `${hrs(left)} late`}</div>
    </div>
  );
}
