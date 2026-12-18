import { Link } from 'react-router-dom';
import { ModuleArt } from '../components/Art';
import { useSession } from '../App';
import { useMyQueue } from './Queue';

const ALL_FIRM = ['CDD_MAKER', 'CDD_CHECKER', 'BUSINESS_HEAD', 'COMPLIANCE_OFFICER', 'READ_ONLY_AUDITOR'];
interface Tile { id: string; code: string; title: string; text: string; to: string | null; flag?: string; dev?: boolean; off?: boolean; count?: number }

/** The landing page: one tall tile per module with its own artwork and name. */
export function Home() {
  const { me, modules } = useSession();
  const queue = useMyQueue();
  const tasks = queue?.length ?? 0;
  const decider = me.roles.some((r) => ['CDD_MAKER', 'CDD_CHECKER', 'BUSINESS_HEAD', 'COMPLIANCE_OFFICER'].includes(r));

  if (me.isMaster) {
    const master: Tile[] = [
      { id: 'master-orgs', code: 'Vendor', title: 'Organizations', text: 'Firms, users, modules, CDD forms, approval routes and retention.', to: '/master/organizations' },
      { id: 'master-lists', code: 'Vendor', title: 'Sanctions lists', text: 'UN, UAE, OFAC, EU and UK lists: status and checks.', to: '/master/sanctions' },
      { id: 'master-country', code: 'Vendor', title: 'Country risk', text: 'Country-risk table, restricted currencies and sanctioned banks.', to: '/master/country-risk' },
      { id: 'master-audit', code: 'Vendor', title: 'Configuration history', text: 'Every configuration change, in order.', to: '/master/audit' },
    ];
    return (
      <>
        <div className="home-head"><h1>Master Configurer</h1><div className="muted">Configuration only. The vendor side never sees a firm's customers, documents or screenings.</div></div>
        <TileGrid tiles={master} />
      </>
    );
  }

  const has = (id: string, roles: string[]) => {
    const enabled = !!modules.find((m) => m.id === id)?.enabled;
    const allowed = me.roles.some((r) => roles.includes(r));
    return { enabled, allowed };
  };
  const live = (id: string, title: string, text: string, to: string, roles: string[], extra: Partial<Tile> = {}): Tile => {
    const { enabled, allowed } = has(id, roles);
    return { id, code: id, title, text, to: enabled && allowed ? to : enabled ? null : to, flag: !enabled ? 'Not enabled' : !allowed ? 'No access' : undefined, off: !enabled || !allowed, ...extra };
  };
  const tiles: Tile[] = [
    ...(decider ? [{ id: 'QUEUE', code: 'Work', title: 'My Queue', text: 'Everything waiting for you: onboarding cases, watchlist entries, alerts and goAML reports.', to: '/queue', count: tasks } as Tile] : []),
    live('M01', 'Onboarding', 'Customer due diligence, documents, screening and risk assessment, then maker-checker approval.', '/cdd-dashboard', ALL_FIRM),
    live('M02', 'Screening', 'Screen a name against UN, UAE, OFAC, EU and UK lists and public adverse media. Export a PDF report.', '/screening', ALL_FIRM),
    live('M06', 'Alerts & Investigations', 'Potential matches from the overnight screening, investigated and closed with a checker\'s approval.', '/alerts', ALL_FIRM),
    live('M04', 'Internal Watchlist', 'The firm\'s own restricted and prohibited names, with the reason. Every screening searches it.', '/watchlist', ALL_FIRM),
    live('M03', 'Risk Assessment', 'Low, medium, high or restricted, with the reason behind every rating.', '/risk', ALL_FIRM),
    live('M15', '360 Database', 'Find any customer by name, passport, national ID, phone or e-mail.', '/db360', ALL_FIRM),
    live('M07', 'goAML Reporting', 'SAR, STR, CNMR, PNMR, DPMSR and REAR forms: prepared by a maker, approved by a checker, downloaded as Word or PDF.', '/goaml', ALL_FIRM),
    live('M16', 'Document Reader', 'Upload documents, read the details into editable fields and make a PDF.', '/doc-reader', ALL_FIRM),
    live('M09', 'Policies & Procedures', 'The firm\'s policy library by category, newest version first.', '/policies', [...ALL_FIRM, 'FIRM_ADMIN']),
    live('M11', 'Training Records', 'Staff training records, entered or uploaded from the Excel template.', '/training', [...ALL_FIRM, 'FIRM_ADMIN']),
    live('M13', 'Reports', 'Customer reports by date, with Excel and PDF, and a full file per customer.', '/reports', ALL_FIRM),
  ];
  const admin: Tile[] = [];
  if (me.roles.includes('FIRM_ADMIN')) admin.push({ id: 'master-orgs', code: 'Firm', title: 'Users and roles', text: 'Create users, assign roles and reset passwords.', to: '/firm/users' });
  if (me.roles.some((r) => ['READ_ONLY_AUDITOR', 'COMPLIANCE_OFFICER'].includes(r))) admin.push({ id: 'master-audit', code: 'Firm', title: 'Audit trail', text: 'A tamper-evident record of what happened and who did it.', to: '/firm/audit' });
  const dev: Tile[] = modules.filter((m) => m.status !== 'IMPLEMENTED').map((m) => ({ id: m.id, code: m.id, title: m.name, text: m.description, to: `/modules/${m.id}`, flag: 'Under development', dev: true }));

  return (
    <>
      <div className="home-head">
        <h1>Welcome, {me.displayName.split(' (')[0]}</h1>
        <div className="muted">{me.orgName} · choose a module to begin.</div>
      </div>
      <TileGrid tiles={tiles} />
      {admin.length > 0 && <><div className="section-label">Administration</div><TileGrid tiles={admin} /></>}
      {dev.length > 0 && <><div className="section-label">Coming next</div><TileGrid tiles={dev} /></>}
    </>
  );
}

function TileGrid({ tiles }: { tiles: Tile[] }) {
  return (
    <div className="tilegrid">
      {tiles.map((t) => {
        const body = (
          <>
            <ModuleArt id={t.id} />
            {t.count ? <span className="tcount" title="Cases waiting for your decision">{t.count}</span> : null}
            {t.flag && <span className="flag">{t.flag}</span>}
            <div className="cap"><div className="code">{t.code}</div><h3>{t.title}</h3><p>{t.text}</p></div>
          </>
        );
        const cls = `mtile${t.dev ? ' dev' : ''}${t.off ? ' off' : ''}`;
        return t.to ? <Link key={`${t.id}-${t.title}`} to={t.to} className={cls}>{body}</Link> : <div key={`${t.id}-${t.title}`} className={cls} style={{ cursor: 'not-allowed' }}>{body}</div>;
      })}
    </div>
  );
}
