import { useState } from 'react';
import type { FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { api, countryName, fmt, label } from '../api';
import { ErrorNote, useSession } from '../App';
import { RatingBadge } from './Risk';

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
  const head = <div className="head"><div><h1>360 Database</h1><div className="muted">Search a customer by name, passport number, national ID (without dashes), phone number, e-mail address or customer number.</div></div></div>;
  if (!enabled) return <>{head}<div className="notice info">This module is not enabled for your firm.</div></>;

  const search = async (e: FormEvent) => {
    e.preventDefault(); setError(null); setBusy(true); setProfile(null);
    try { setRes(await api('GET', `/firm/db360/search?q=${encodeURIComponent(q.trim())}`)); } catch (err) { setError(err); } finally { setBusy(false); }
  };
  const open = async (id: string) => { setError(null); try { setProfile(await api('GET', `/firm/db360/customers/${id}`)); window.scrollTo({ top: 0 }); } catch (err) { setError(err); } };

  if (profile) {
    const idn = profile.identity;
    const rows: [string, string | undefined][] = [
      ['Customer number', idn.customerNumber], ['Name', idn.name], ['Type', label(idn.customerType)], ['Status', label(idn.status)],
      ['Date of birth', idn.data.DATE_OF_BIRTH], ['Place of birth', idn.data.PLACE_OF_BIRTH],
      ['Nationality', idn.countries.nationality ? countryName(idn.countries.nationality) : undefined], ['Second nationality', idn.countries.secondNationality ? countryName(idn.countries.secondNationality) : undefined],
      ['Country of residence', idn.countries.residence ? countryName(idn.countries.residence) : undefined],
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
            {idn.parties.length > 0 && (
              <div className="card"><h2>Owners and related parties</h2>
                <table><thead><tr><th>Name</th><th>Role</th><th>%</th><th>Nationality</th><th>Residence</th></tr></thead>
                  <tbody>{idn.parties.map((p: any, i: number) => <tr key={i}><td>{p.name}</td><td>{label(p.role)}</td><td>{p.percent ?? '—'}</td><td>{p.nationality ? countryName(p.nationality) : '—'}</td><td>{p.residence ? countryName(p.residence) : '—'}</td></tr>)}</tbody></table></div>
            )}
            <div className="card"><h2>Documents ({profile.documents.length})</h2>
              <table><thead><tr><th>File</th><th>Category</th><th>Uploaded</th><th /></tr></thead>
                <tbody>{profile.documents.map((d: any) => <tr key={d.id}><td>{d.fileName}</td><td>{label(d.categoryId)}{d.docType ? ` · ${label(d.docType)}` : ''}</td><td className="small">{fmt(d.uploadedAt)}</td>
                  <td className="right">{d.available && <a className="btn" href={`/api/v1/firm/cdd/${idn.customerId}/documents/${d.id}/content`} target="_blank" rel="noreferrer">Open</a>}</td></tr>)}
                  {profile.documents.length === 0 && <tr><td colSpan={4} className="muted">None.</td></tr>}</tbody></table></div>
          </div>
          <div>
            <div className="card"><h2>Risk and screening</h2>
              <dl className="ro">
                <dt>Risk rating</dt><dd>{profile.risk ? <RatingBadge r={profile.risk.status === 'INCOMPLETE' ? null : profile.risk.overall} /> : <span className="muted">Not assessed</span>}{profile.risk && <> <Link to={`/risk/assessments/${profile.risk.assessmentId}`}>reasons</Link></>}</dd>
                <dt>Sanctions screening</dt><dd>{profile.screening ? <>{SCREEN_TEXT[profile.screening.status] ?? profile.screening.status} <Link to={`/screening/results/${profile.screening.screeningId}`}>open</Link></> : <span className="muted">Not screened</span>}</dd>
                <dt>Adverse media</dt><dd>{profile.adverseMedia ? label(profile.adverseMedia) : <span className="muted">Not searched</span>}</dd>
              </dl></div>
            {profile.archive && <div className="card"><h2>Archive</h2>{profile.archive.length === 0 ? <div className="muted">Nothing archived yet.</div> : <ul>{profile.archive.map((a: any, i: number) => <li key={i}>{a.label ?? a.fileName ?? 'Archived item'} <span className="muted small">{a.archivedAt ? fmt(a.archivedAt) : ''}</span></li>)}</ul>}</div>}
            {profile.sarReports && <div className="card"><h2>SAR / STR reports</h2>{profile.sarReports.length === 0 ? <div className="muted">None.</div> : profile.sarReports.map((s: any) => <div key={s.id}><Link to={`/sar/${s.id}`}>{s.reference}</Link> <span className="muted small">{s.type} · {label(s.status)} · {fmt(s.updatedAt)}</span></div>)}</div>}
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
      {res && (
        <div className="card">
          <h2>{res.total} result{res.total === 1 ? '' : 's'}</h2>
          <table>
            <thead><tr><th>Customer</th><th>Passport / National ID</th><th>Phone · E-mail</th><th>Risk</th><th>Screening</th><th>Matched on</th></tr></thead>
            <tbody>
              {res.items.map((c: any) => (
                <tr key={c.customerId} className="click" onClick={() => open(c.customerId)}>
                  <td><b>{c.name}</b><div className="muted small">{c.customerNumber} · {label(c.customerType)} · {label(c.status)}</div></td>
                  <td className="small">{c.passportNumber ?? '—'}<br />{c.nationalId ?? '—'}</td>
                  <td className="small">{c.phone ?? '—'}<br />{c.email ?? '—'}</td>
                  <td>{c.risk ? <RatingBadge r={c.risk === 'INCOMPLETE' ? null : c.risk} /> : <span className="muted">—</span>}</td>
                  <td className="small">{c.screening ? SCREEN_TEXT[c.screening] ?? c.screening : '—'}</td>
                  <td>{c.matchedOn.map((m: string) => <span className="chip hit" key={m}>{MATCH_TEXT[m]}</span>)}</td>
                </tr>
              ))}
              {res.items.length === 0 && <tr><td colSpan={6} className="muted">No customer matches. Only cases you are allowed to see are searched.</td></tr>}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
