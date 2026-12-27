import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { api, countryName, fmt, label } from '../api';
import { ErrorNote, useSession } from '../App';
import { RatingBadge } from './Risk';
import { Timeline } from '../components/Timeline';

const MATCH_TEXT: Record<string, string> = { NAME: 'name', PASSPORT: 'passport number', NATIONAL_ID: 'national ID', PHONE: 'phone', EMAIL: 'e-mail', CUSTOMER_NUMBER: 'customer number' };
const SCREEN_TEXT: Record<string, string> = { NO_MATCH: 'No match', PENDING_REVIEW: 'Pending review', TRUE_MATCH: 'True match', FALSE_MATCH: 'False match' };

/** M15: one search box, one profile page. Reads only what the other modules publish. */
export function Db360Page() {
  const { modules } = useSession();
  const enabled = !!modules.find((m) => m.id === 'M15')?.enabled;
  const [q, setQ] = useState('');
  const [res, setRes] = useState<any>(null);
  const [profile, setProfile] = useState<any>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [list, setList] = useState<{ total: number; items: any[] } | null>(null);
  useEffect(() => { if (enabled && !profile) api('GET', '/firm/db360/customers').then(setList).catch(setError); }, [enabled, profile]);
  const head = <div className="head"><div><h1>360 Customer View</h1></div></div>;
  if (!enabled) return <>{head}<div className="notice info">This module is not enabled for your firm.</div></>;

  const search = async (e: FormEvent) => {
    e.preventDefault(); setError(null); setBusy(true); setProfile(null);
    try { setRes(await api('GET', `/firm/db360/search?q=${encodeURIComponent(q.trim())}`)); } catch (err) { setError(err); } finally { setBusy(false); }
  };
  const open = async (id: string) => { setError(null); try { setProfile(await api('GET', `/firm/db360/customers/${id}`)); window.scrollTo({ top: 0 }); } catch (err) { setError(err); } };

  if (profile) {
    const idn = profile.identity;
    const rows: [string, string | undefined][] = [
      ['Customer number (CIF)', profile.cif?.number ?? idn.customerNumber], ['Name', idn.name], ['Type', label(idn.customerType)], ['Status', label(idn.status)],
      ['Date of birth', idn.data.DATE_OF_BIRTH], ['Place of birth', idn.data.PLACE_OF_BIRTH],
      ['Nationality', idn.countries.nationality ? countryName(idn.countries.nationality) : undefined], ['Second nationality', idn.countries.secondNationality ? countryName(idn.countries.secondNationality) : undefined],
      ['Country of residence', idn.countries.residence ? countryName(idn.countries.residence) : undefined],
      ['All nationalities', idn.all?.nationalities?.length > 1 ? idn.all.nationalities.map(countryName).join(', ') : undefined],
      ['Passport numbers', idn.all?.passports?.length > 1 ? idn.all.passports.join(', ') : undefined], ['National IDs', idn.all?.nationalIds?.length > 1 ? idn.all.nationalIds.join(', ') : undefined],
      ['Phone numbers', idn.all?.phones?.length > 1 ? idn.all.phones.join(', ') : undefined],
      ['Passport number', idn.data.PASSPORT_NUMBER], ['Passport issued', idn.data.PASSPORT_ISSUE_DATE], ['Passport expires', idn.data.PASSPORT_EXPIRY_DATE],
      ['National ID', idn.data.NATIONAL_ID_NUMBER], ['National ID issued', idn.data.NATIONAL_ID_ISSUE_DATE], ['National ID expires', idn.data.NATIONAL_ID_EXPIRY_DATE],
      ['Phone', idn.data.PHONE], ['E-mail', idn.data.EMAIL], ['Address', idn.data.ADDRESS], ['Company licence number', idn.data.LICENCE_NUMBER], ['Incorporation date', idn.data.INCORPORATION_DATE],
    ];
    return (
      <>
        {head}
        <div className="row" style={{ marginBottom: 12 }}><button onClick={() => setProfile(null)}>← Back to results</button><Link className="btn primary" to={`/cdd/${idn.customerId}`}>Open the onboarding case</Link></div>
        <ErrorNote error={error} />
        <div className="cols">
          <div>
            <div className="card"><h2>{idn.name}</h2><dl className="ro">{rows.filter(([, v]) => v).map(([k, v]) => <><dt key={`t${k}`}>{k}</dt><dd key={`d${k}`}>{v}</dd></>)}</dl></div>
            {profile.cif?.cases?.length > 1 && (
              <div className="card"><h2>Held under {profile.cif.number}</h2>
                <p className="muted small">These cases belong to the same customer. Their documents and history are shown together below.</p>
                <table><thead><tr><th>Number</th><th>Name</th><th>Status</th><th /></tr></thead>
                  <tbody>{profile.cif.cases.map((k: any) => <tr key={k.id}><td><b>{k.number}</b>{k.isMaster ? ' (CIF)' : ''}</td><td>{k.name}</td><td>{label(k.status)}</td><td className="right"><Link className="btn" to={`/cdd/${k.id}`}>Open</Link></td></tr>)}</tbody></table>
              </div>
            )}
            {idn.parties.length > 0 && (
              <div className="card"><h2>Owners and related parties</h2>
                <table><thead><tr><th>Name</th><th>Role</th><th>%</th><th>Nationality</th><th>Residence</th></tr></thead>
                  <tbody>{idn.parties.map((p: any, i: number) => <tr key={i}><td>{p.name}</td><td>{label(p.role)}</td><td>{p.percent ?? '—'}</td><td>{p.nationality ? countryName(p.nationality) : '—'}</td><td>{p.residence ? countryName(p.residence) : '—'}</td></tr>)}</tbody></table></div>
            )}
            <div className="card"><h2>Customer history</h2><p className="muted small">Onboarding, documents (including renewed ID documents), screenings, risk assessments, alerts and goAML reports, newest first.</p><Timeline items={profile.history ?? []} /></div>
            <div className="card"><h2>Documents ({profile.documents.length})</h2>
              {profile.documentGroups.length === 0 && <div className="muted">No documents.</div>}
              {profile.documentGroups.map((g: any) => (
                <div key={g.categoryId} style={{ marginTop: 10 }}>
                  <h3 style={{ margin: '0 0 4px' }}>{g.label} <span className="muted small">({g.documents.length})</span></h3>
                  <table><thead><tr><th>File</th><th>Type</th><th>Uploaded</th><th /></tr></thead>
                    <tbody>{g.documents.map((d: any) => <tr key={d.id}><td>{d.fileName}{d.fromCase && <span className="muted small"> · {d.fromCase}</span>}</td><td className="small">{d.typeLabel ?? (d.docType ? label(d.docType) : '—')}</td><td className="small">{fmt(d.uploadedAt)}</td>
                      <td className="right">{d.available && <a className="btn" href={`/api/v1/firm/cdd/${d.caseId ?? idn.customerId}/documents/${d.id}/content`} target="_blank" rel="noreferrer">Open</a>}</td></tr>)}</tbody></table>
                </div>
              ))}
            </div>
          </div>
          <div>
            <div className="card"><h2>Risk and screening</h2>
              <dl className="ro">
                <dt>Risk rating</dt><dd>{profile.risk ? <RatingBadge r={profile.risk.status === 'INCOMPLETE' ? null : profile.risk.overall} /> : <span className="muted">Not assessed</span>}{profile.risk && <> <Link to={`/risk/assessments/${profile.risk.assessmentId}`}>reasons</Link></>}</dd>
                <dt>Sanctions screening</dt><dd>{profile.screening ? <>{SCREEN_TEXT[profile.screening.status] ?? profile.screening.status} <Link to={`/screening/results/${profile.screening.screeningId}`}>open</Link></> : <span className="muted">Not screened</span>}</dd>
                <dt>Adverse media</dt><dd>{profile.adverseMedia ? label(profile.adverseMedia) : <span className="muted">Not searched</span>}</dd>
              </dl></div>
            {profile.alerts && (
              <div className="card"><h2>Alerts</h2>
                {profile.alerts.length === 0 ? <div className="muted">None.</div> : profile.alerts.map((a: any) => (
                  <div key={a.id} style={{ marginBottom: 6 }}><Link to={`/alerts/${a.id}`}><b>{a.number}</b></Link> <span className={`badge ${a.status}`}>{a.status === 'CLOSED' ? 'Closed' : a.status === 'OPEN' ? 'Open' : 'Waiting for the checker'}</span>
                    <div className="muted small">{a.disposition ? `${label(a.disposition)} · ` : ''}raised {fmt(a.createdAt)}</div></div>
                ))}
              </div>
            )}
            {profile.goamlReports && (
              <div className="card"><h2>goAML reports</h2>
                {profile.goamlReports.length === 0 ? <div className="muted">None.</div> : profile.goamlReports.map((g: any) => (
                  <div key={g.id} style={{ marginBottom: 6 }}><Link to={`/goaml/${g.id}`}><b>{g.reference}</b></Link> <span className={`badge ${g.status}`}>{g.statusText}</span>
                    <div className="muted small">{g.formName} · updated {fmt(g.updatedAt)}</div></div>
                ))}
              </div>
            )}
          </div>
        </div>
      </>
    );
  }

  return (
    <>
      {head}
      <form className="card search-big" onSubmit={search}>
        <input type="search" autoFocus placeholder="Name, passport number, national ID, phone, e-mail…" value={q} onChange={(e) => setQ(e.target.value)} minLength={2} maxLength={100} required />
        <button className="primary" disabled={busy}>{busy ? 'Searching…' : 'Search'}</button>
      </form>
      <ErrorNote error={error} />
      {res && <div className="row" style={{ marginBottom: 10 }}><button onClick={() => { setRes(null); setQ(''); }}>← All customers</button></div>}
      {(res ?? list) && (
        <div className="card">
          <h2>{res ? `${res.total} result${res.total === 1 ? '' : 's'}` : `All onboarded customers (${list!.total}), A to Z`}</h2>
          <table>
            <thead><tr><th>Customer</th><th>Passport / National ID</th><th>Phone · E-mail</th><th>Risk</th><th>Screening</th>{res && <th>Matched on</th>}</tr></thead>
            <tbody>
              {(res ?? list)!.items.map((c: any) => (
                <tr key={c.customerId} className="click" onClick={() => open(c.customerId)}>
                  <td><button className="link" style={{ fontWeight: 600, textAlign: 'left' }} onClick={(e) => { e.stopPropagation(); open(c.customerId); }}>{c.name}</button><div className="muted small">{c.customerNumber} · {label(c.customerType)} · {label(c.status)}</div></td>
                  <td className="small">{c.passportNumber ?? '—'}<br />{c.nationalId ?? '—'}</td>
                  <td className="small">{c.phone ?? '—'}<br />{c.email ?? '—'}</td>
                  <td>{c.risk ? <RatingBadge r={c.risk === 'INCOMPLETE' ? null : c.risk} /> : <span className="muted">—</span>}</td>
                  <td className="small">{c.screening ? SCREEN_TEXT[c.screening] ?? c.screening : '—'}</td>
                  {res && <td>{c.matchedOn.map((m: string) => <span className="chip hit" key={m}>{MATCH_TEXT[m]}</span>)}</td>}
                </tr>
              ))}
              {(res ?? list)!.items.length === 0 && <tr><td colSpan={res ? 6 : 5} className="muted">{res ? 'No customer matches. Only cases you are allowed to see are searched.' : 'No customer has been onboarded yet. Approved cases appear here.'}</td></tr>}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
