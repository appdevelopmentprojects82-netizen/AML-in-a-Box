import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { useSession } from '../App';
import { Arrow, ICON_FOR, Icon, Sparkle } from '../components/Icons';
import { useMyQueue } from './Queue';

const ALL_FIRM = ['CDD_MAKER', 'CDD_CHECKER', 'BUSINESS_HEAD', 'COMPLIANCE_OFFICER', 'READ_ONLY_AUDITOR'];
interface Tile { id: string; title: string; text: string; to: string | null; status?: string; tone?: 'ok' | 'accent' | 'warn'; icon?: string; iconTone?: 'ok' | 'warn'; flag?: string; off?: boolean }

const greeting = () => { const h = new Date().getHours(); return h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening'; };

/** The landing page (Kestrel Pearl Graphite design): what needs the person now, then a tile for every module. */
export function Home() {
  const { me, modules } = useSession();
  const queue = useMyQueue();
  const decider = me.roles.some((r) => ['CDD_MAKER', 'CDD_CHECKER', 'BUSINESS_HEAD', 'COMPLIANCE_OFFICER'].includes(r));
  const on = (id: string) => !!modules.find((m) => m.id === id)?.enabled;
  const [alerts, setAlerts] = useState<{ OPEN: number; PENDING_APPROVAL: number } | null>(null);
  useEffect(() => {
    if (me.isMaster || !on('M06') || !me.roles.some((r) => ALL_FIRM.includes(r))) return;
    let live = true;
    api('GET', '/firm/alerts').then((r) => live && setAlerts(r.counts)).catch(() => {});
    return () => { live = false; };
  }, [me.isMaster, modules.length]); // eslint-disable-line react-hooks/exhaustive-deps
  const first = me.displayName.replace(/\s*\(demo\)\s*/gi, '').trim().split(/\s+/)[0] ?? '';

  if (me.isMaster) {
    const master: Tile[] = [
      { id: 'master-orgs', title: 'Organizations', text: 'Firms, users, modules, CDD forms, approval routes and retention.', to: '/master/organizations' },
      { id: 'master-lists', title: 'Sanctions lists', text: 'UN, UAE, OFAC, EU and UK lists: status and checks.', to: '/master/sanctions' },
      { id: 'master-country', title: 'Country risk', text: 'Country-risk table, restricted currencies and sanctioned banks.', to: '/master/country-risk' },
      { id: 'master-audit', title: 'Configuration history', text: 'Every configuration change, in order.', to: '/master/audit' },
    ];
    return (
      <>
        <div className="k-greeting"><h1>{greeting()}, <em>{first}</em></h1><p>Configuration only. The vendor side never sees a firm's customers, documents or screenings.</p></div>
        <Section label="Vendor" tiles={master} />
      </>
    );
  }

  const live = (id: string, title: string, text: string, to: string, roles: string[], extra: Partial<Tile> = {}): Tile => {
    const enabled = on(id); const allowed = me.roles.some((r) => roles.includes(r));
    return { id, title, text, to: enabled && allowed ? to : null, flag: !enabled ? 'Not enabled' : !allowed ? 'No access' : undefined, off: !enabled || !allowed, ...extra };
  };
  const mine = queue ?? [];
  const waiting = mine.length;
  const onboardingWaiting = mine.filter((i) => i.kind === 'ONBOARDING');
  const returned = onboardingWaiting.filter((i) => i.badge === 'RETURNED').length;
  const awaitingMe = onboardingWaiting.filter((i) => i.badge === 'PENDING_APPROVAL').length;
  const openAlerts = alerts ? alerts.OPEN + alerts.PENDING_APPROVAL : null;

  const customers: Tile[] = [
    ...(decider ? [{ id: 'QUEUE', title: 'My Queue', text: 'Everything waiting for you: onboarding cases, watchlist entries, alerts and goAML reports.', to: '/queue', status: queue === null ? undefined : waiting ? `${waiting} waiting` : 'Nothing waiting', tone: waiting ? 'accent' : undefined } as Tile] : []),
    live('M01', 'Onboarding', 'Customer due diligence, documents, screening and risk assessment, then maker-checker approval.', '/cdd-dashboard', ALL_FIRM),
    live('M04', 'Internal Watchlist', 'The firm\'s own restricted and prohibited names, with the reason. Every screening searches it.', '/watchlist', ALL_FIRM),
    live('M15', '360 Customer View', 'Every onboarded customer, A to Z. Find one by name, passport, national ID, phone or e-mail.', '/db360', ALL_FIRM),
    live('M06', 'Alerts & Investigations', 'Potential matches from the overnight screening, investigated and closed with a checker\'s approval.', '/alerts', ALL_FIRM, { iconTone: 'warn', status: openAlerts === null ? undefined : openAlerts ? `${alerts!.OPEN} open · ${alerts!.PENDING_APPROVAL} awaiting approval` : 'No open alerts', tone: openAlerts ? 'warn' : undefined }),
    live('M02', 'Quick Screen', 'Check any name against UN, UAE, OFAC, EU and UK lists and public adverse media. Export a PDF report.', '/screening', ALL_FIRM, { iconTone: 'ok' }),
    live('M03', 'Risk Assessment', 'Low, medium, high or restricted, with the reason behind every rating.', '/risk', ALL_FIRM),
    live('M16', 'Document Reader', 'Turn a passport, Emirates ID or trade licence into editable fields.', '/doc-reader', ALL_FIRM),
  ];
  const reporting: Tile[] = [
    live('M07', 'goAML Reporting', 'SAR, STR, CNMR, PNMR, DPMSR and REAR forms: prepared by a maker, approved by a checker, downloaded as Word or PDF.', '/goaml', ALL_FIRM, { iconTone: 'warn' }),
    live('M13', 'Reports', 'Customer reports by date, with Excel and PDF, and a full file per customer.', '/reports', ALL_FIRM),
    live('M09', 'Policies & Procedures', 'The firm\'s policy library by category, newest version first.', '/policies', [...ALL_FIRM, 'FIRM_ADMIN']),
    live('M11', 'Training Records', 'Staff training records, entered one by one or uploaded from the Excel template.', '/training', [...ALL_FIRM, 'FIRM_ADMIN']),
  ];
  const admin: Tile[] = [];
  if (me.roles.includes('FIRM_ADMIN')) admin.push({ id: 'firm-users', title: 'Users and roles', text: 'Create users, assign roles and reset passwords.', to: '/firm/users' });
  if (me.roles.includes('FIRM_ADMIN')) admin.push({ id: 'firm-holidays', title: 'Public holidays', text: 'Holidays of the head-office country, left out of the turnaround-time clock.', to: '/firm/holidays' });
  if (me.roles.includes('FIRM_ADMIN')) admin.push({ id: 'firm-appetite', title: 'Risk appetite', text: 'Nationalities the firm restricts or does not deal with.', to: '/firm/risk-appetite' });
  if (me.roles.some((r) => ['READ_ONLY_AUDITOR', 'COMPLIANCE_OFFICER'].includes(r))) admin.push({ id: 'firm-audit', title: 'Audit trail', text: 'A tamper-evident record of what happened and who did it.', to: '/firm/audit' });
  const dev: Tile[] = modules.filter((m) => m.status !== 'IMPLEMENTED').map((m) => ({ id: m.id, title: m.name, text: m.description, to: `/modules/${m.id}`, flag: 'Under development' }));

  const showAction = decider && (on('M01') || on('M06'));
  return (
    <>
      <div className="k-greeting">
        <h1>{greeting()}, <em>{first}</em></h1>
        <p>{me.orgName} · {decider && queue !== null ? (waiting ? 'Here is what needs you today.' : 'Nothing is waiting for you right now.') : 'Choose a module to begin.'}</p>
      </div>

      {showAction && (
        <section className="k-panel" aria-labelledby="k-action">
          <h2 className="k-panel__title" id="k-action">Action required</h2>
          <div className="k-action-grid">
            {on('M01') && (
              <Link className="k-action-card" to="/queue">
                <div className="k-gfx" aria-hidden="true"><span className="k-id k-id--1" /><span className="k-id k-id--2" /><span className="k-id k-id--3" /></div>
                <div>
                  <div className="k-action-card__value">{queue === null ? '–' : onboardingWaiting.length}</div>
                  <div className="k-action-card__label">Onboarding requests</div>
                  <div className="k-action-card__meta">{queue === null ? 'Loading…' : onboardingWaiting.length === 0 ? 'None waiting' : [awaitingMe ? `${awaitingMe} waiting for your approval` : '', returned ? `${returned} returned for amendment` : ''].filter(Boolean).join(' · ') || 'Drafts to complete'}</div>
                </div>
                <span className="k-go"><Arrow size={18} /></span>
              </Link>
            )}
            {on('M06') && (
              <Link className="k-action-card" to="/alerts">
                <div className="k-gfx" aria-hidden="true"><div className="k-radar"><span className="k-radar__sweep" />
                  <span className="k-radar__blip" style={{ left: '30%', top: '32%' }} /><span className="k-radar__blip" style={{ left: '68%', top: '26%', animationDelay: '.6s' }} />
                  <span className="k-radar__blip" style={{ left: '74%', top: '62%', animationDelay: '1.2s' }} /><span className="k-radar__blip k-radar__blip--ok" style={{ left: '55%', top: '48%', animationDelay: '2.4s' }} /></div></div>
                <div>
                  <div className={`k-action-card__value${openAlerts ? ' k-action-card__value--warn' : ''}`}>{openAlerts === null ? '–' : openAlerts}</div>
                  <div className="k-action-card__label">Open alerts</div>
                  <div className="k-action-card__meta">{alerts === null ? 'Loading…' : openAlerts ? `${alerts.OPEN} to investigate · ${alerts.PENDING_APPROVAL} awaiting approval` : 'None open'}</div>
                </div>
                <span className="k-go"><Arrow size={18} /></span>
              </Link>
            )}
          </div>
        </section>
      )}

      <Section label="Customers" tiles={customers} />
      <Section label="Reporting & governance" tiles={reporting} />
      {admin.length > 0 && <Section label="Administration" tiles={admin} />}
      {dev.length > 0 && <Section label="Coming next" tiles={dev} />}
    </>
  );
}

function Section({ label, tiles }: { label: string; tiles: Tile[] }) {
  return (
    <section>
      <h2 className="k-section-label"><Sparkle />{label}</h2>
      <div className="k-tile-grid">
        {tiles.map((t) => {
          const body = (
            <>
              <div className="k-tile__head">
                <span className={`k-tile__icon${t.iconTone ? ` k-tile__icon--${t.iconTone}` : ''}`}><Icon name={t.icon ?? ICON_FOR[t.id] ?? 'database'} /></span>
                <span className="k-tile__go" aria-hidden="true"><Arrow /></span>
              </div>
              <div><h3 className="k-tile__title">{t.title}</h3>{t.status && <div className={`k-tile__status${t.tone ? ` k-tile__status--${t.tone}` : ''}`}>{t.status}</div>}</div>
              <p className="k-tile__desc">{t.text}</p>
              {t.flag && <span className="k-tile__flag">{t.flag}</span>}
            </>
          );
          return t.to
            ? <Link key={`${t.id}-${t.title}`} to={t.to} className="k-tile">{body}</Link>
            : <div key={`${t.id}-${t.title}`} className={`k-tile${t.off ? ' off' : ''}`} aria-disabled="true">{body}</div>;
        })}
      </div>
    </section>
  );
}
