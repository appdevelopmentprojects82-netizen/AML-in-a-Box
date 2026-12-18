import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { CURRENCIES, api, countryName, fmt, label } from '../api';
import { CreateCddButton } from '../components/CreateCddButton';
import type { PrefillParty } from '../components/CreateCddButton';
import { ErrorNote, useSession } from '../App';

export const RISK_ROLES = ['CDD_MAKER', 'CDD_CHECKER', 'BUSINESS_HEAD', 'COMPLIANCE_OFFICER', 'READ_ONLY_AUDITOR'];
const RATING_TEXT: Record<string, string> = { LOW: 'Low', MEDIUM: 'Medium', HIGH: 'High', RESTRICTED: 'Restricted', PROHIBITED: 'Restricted', INCOMPLETE: 'Incomplete' };
// colour classes already in the stylesheet
const RATING_BADGE: Record<string, string> = { LOW: 'ACTIVE', MEDIUM: 'PENDING', HIGH: 'RETURNED', RESTRICTED: 'REJECTED', PROHIBITED: 'REJECTED', INCOMPLETE: 'DRAFT' };
const TRIGGER_TEXT: Record<string, string> = { AUTO_ON_SUBMISSION: 'Automatically when the CDD was submitted', AUTO_ON_APPROVAL: 'Automatically on CDD approval', AUTO_SCREENING_DECISION: 'Automatically after a screening decision', MANUAL: 'Run manually (Run Risk Assessment)' };

export const RatingBadge = ({ r }: { r: string | null }) => (r ? <span className={`badge ${RATING_BADGE[r]}`} style={r === 'PROHIBITED' ? { background: '#3b0a0a', color: '#fff' } : undefined}>{RATING_TEXT[r]}</span> : <span className="muted">—</span>);

const SECTION_NOTE = 'Four ratings only: Low, Medium, High, Restricted. Section 1 looks at nationality, country of residence, source of income (salaried is low; self-employed from a high-risk country is high), mode of payment, currency and the country risk table. Section 2 holds the policy overrides: sanctioned countries (Iran, Syria and North Korea one level higher), restricted currencies, sanctioned banks, sanctioned regions of Ukraine, owners from sanctioned countries (resident in the UAE: Medium; non-resident elsewhere: High; living in a sanctioned country: Restricted), PEP, adverse news and a true screening match. The overall rating is the higher of the two sections, with Restricted always winning. Every step is explained. A rating is a policy classification, not a prediction.';

const PAY_MODES: [string, string][] = [['bank_transfer', 'Bank transfer'], ['cheque', 'Cheque'], ['card', 'Card'], ['cash', 'Cash'], ['virtual_asset', 'Virtual asset (crypto)'], ['other', 'Other']];
type Tri = '' | 'yes' | 'no';
const triValue = (t: Tri): boolean | undefined => (t === 'yes' ? true : t === 'no' ? false : undefined);

/** Quick risk check: only the answers that drive the rating, no customer record and no screening. Nothing is saved. */
function QuickRiskCheck() {
  const { meta } = useSession();
  const [f, setF] = useState({ customerType: 'INDIVIDUAL', nationality: '', residence: '', incomeType: 'salaried', paymentMode: 'bank_transfer', currency: 'AED', originBank: '', originCountry: '', pep: '' as Tri, sanctionedFlows: '' as Tri, adverseNews: '' as Tri, cashUse: '' as Tri, sanctionedRegion: '' as Tri });
  const [owners, setOwners] = useState([{ name: '', nationality: '', residence: '', percent: '' }]);
  const [res, setRes] = useState<any>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const countries = [...meta.countries].sort((a, b) => countryName(a).localeCompare(countryName(b)));
  const company = f.customerType === 'COMPANY';
  const set = (k: string, v: string) => { setF({ ...f, [k]: v }); setRes(null); };
  const country = (value: string, on: (v: string) => void) => (
    <select value={value} onChange={(e) => on(e.target.value)} required><option value="">Select…</option>{countries.map((c) => <option key={c} value={c}>{countryName(c)}</option>)}</select>
  );
  const body = () => ({
    customerType: f.customerType, nationality: f.nationality, residence: f.residence, paymentMode: f.paymentMode, currency: f.currency,
    ...(company ? {} : { incomeType: f.incomeType }),
    ...(f.originBank.trim() ? { originBank: f.originBank.trim() } : {}), ...(f.originCountry ? { originCountry: f.originCountry } : {}),
    ...Object.fromEntries((['pep', 'sanctionedFlows', 'adverseNews', 'cashUse', 'sanctionedRegion'] as const).map((k) => [k, triValue(f[k])]).filter(([, v]) => v !== undefined)),
    ...(company ? { parties: owners.filter((o) => o.name.trim() || o.nationality || o.residence).map((o) => ({ name: o.name, nationality: o.nationality, residence: o.residence, percent: o.percent === '' ? null : Number(o.percent) })) } : {}),
  });
  const run = async (e: React.FormEvent) => {
    e.preventDefault(); setError(null); setBusy(true);
    try { setRes(await api('POST', '/firm/risk/quick-check', body())); } catch (err) { setError(err); setRes(null); } finally { setBusy(false); }
  };
  const cddFields = (): Record<string, string | boolean> => ({
    NATIONALITY: f.nationality, RESIDENCE_COUNTRY: f.residence, PAYMENT_MODE: f.paymentMode, CURRENCY: f.currency,
    ...(company ? {} : { INCOME_TYPE: f.incomeType }),
    ...(f.originBank.trim() ? { ORIGIN_BANK: f.originBank.trim() } : {}), ...(f.originCountry ? { ORIGIN_COUNTRY: f.originCountry } : {}),
    ...(triValue(f.pep) !== undefined ? { PEP: triValue(f.pep)! } : {}), ...(triValue(f.sanctionedFlows) !== undefined ? { SANCTIONED_FLOWS: triValue(f.sanctionedFlows)! } : {}),
    ...(triValue(f.adverseNews) !== undefined ? { ADVERSE_NEWS: triValue(f.adverseNews)! } : {}), ...(triValue(f.cashUse) !== undefined ? { CASH_USE: triValue(f.cashUse)! } : {}),
    ...(triValue(f.sanctionedRegion) !== undefined ? { SANCTIONED_REGION: triValue(f.sanctionedRegion)! } : {}),
  });
  const parties: PrefillParty[] = company ? owners.filter((o) => o.name.trim()).map((o) => ({ name: o.name.trim(), role: 'ubo', percent: o.percent === '' ? null : Number(o.percent), nationality: o.nationality || null, residence: o.residence || null })) : [];
  const tri = (k: 'pep' | 'sanctionedFlows' | 'adverseNews' | 'cashUse' | 'sanctionedRegion', text: string) => (
    <label className="f">{text}<select value={f[k]} onChange={(e) => set(k, e.target.value)}><option value="">Not asked (treated as No)</option><option value="no">No</option><option value="yes">Yes</option></select></label>
  );
  return (
    <div className="card">
      <h2>Quick risk check</h2>
      <p className="muted small">Fill in the few answers that drive the rating and see the result straight away. No customer is created, no screening is run and nothing is saved. Press Create CDD afterwards to start the full onboarding with these answers.</p>
      <ErrorNote error={error} />
      <form onSubmit={run}>
        <div className="grid3">
          <label className="f">Individual or company
            <select value={f.customerType} onChange={(e) => set('customerType', e.target.value)}><option value="INDIVIDUAL">Individual</option><option value="COMPANY">Company</option></select></label>
          <label className="f">{company ? 'Country of incorporation' : 'Nationality'} <span className="req">*</span>{country(f.nationality, (v) => set('nationality', v))}</label>
          <label className="f">{company ? 'Country the company operates from' : 'Country of residence'} <span className="req">*</span>{country(f.residence, (v) => set('residence', v))}</label>
          {!company && <label className="f">Salaried or self-employed <span className="req">*</span>
            <select value={f.incomeType} onChange={(e) => set('incomeType', e.target.value)}><option value="salaried">Salaried</option><option value="self_employed">Self-employed</option></select></label>}
          <label className="f">Mode of payment <span className="req">*</span>
            <select value={f.paymentMode} onChange={(e) => set('paymentMode', e.target.value)}>{PAY_MODES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
          <label className="f">Currency <span className="req">*</span>
            <select value={f.currency} onChange={(e) => set('currency', e.target.value)}>{CURRENCIES.map((c) => <option key={c} value={c}>{c}</option>)}</select></label>
        </div>
        {company && (
          <>
            <h3>Owners / beneficial owners <span className="req">*</span></h3>
            <table>
              <thead><tr><th>Name</th><th>Nationality</th><th>Country of residence</th><th style={{ width: 100 }}>Ownership %</th><th /></tr></thead>
              <tbody>{owners.map((o, i) => (
                <tr key={i}>
                  <td><input type="text" value={o.name} onChange={(e) => setOwners(owners.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} placeholder="Name" /></td>
                  <td>{country(o.nationality, (v) => setOwners(owners.map((x, j) => (j === i ? { ...x, nationality: v } : x))))}</td>
                  <td>{country(o.residence, (v) => setOwners(owners.map((x, j) => (j === i ? { ...x, residence: v } : x))))}</td>
                  <td><input type="number" min={0} max={100} step="0.01" value={o.percent} onChange={(e) => setOwners(owners.map((x, j) => (j === i ? { ...x, percent: e.target.value } : x)))} /></td>
                  <td><button type="button" className="sm" disabled={owners.length === 1} onClick={() => setOwners(owners.filter((_, j) => j !== i))}>Remove</button></td>
                </tr>))}</tbody>
            </table>
            <button type="button" className="sm" style={{ marginTop: 8 }} onClick={() => setOwners([...owners, { name: '', nationality: '', residence: '', percent: '' }])}>+ Add an owner</button>
          </>
        )}
        <details style={{ marginTop: 12 }}>
          <summary>More questions (optional)</summary>
          <div className="grid3" style={{ marginTop: 8 }}>
            <label className="f">Bank the money comes from<input type="text" value={f.originBank} maxLength={120} onChange={(e) => set('originBank', e.target.value)} /></label>
            <label className="f">Country the money comes from<select value={f.originCountry} onChange={(e) => set('originCountry', e.target.value)}><option value="">Not given</option>{countries.map((c) => <option key={c} value={c}>{countryName(c)}</option>)}</select></label>
            {tri('cashUse', 'Any part paid in cash?')}
            {tri('pep', 'Politically exposed person?')}
            {tri('sanctionedFlows', 'Income from or payments to a sanctioned country?')}
            {tri('adverseNews', 'Adverse news about the customer?')}
            {tri('sanctionedRegion', 'Linked to the sanctioned areas of Ukraine?')}
          </div>
        </details>
        <div className="row" style={{ marginTop: 14 }}><button className="primary" disabled={busy}>{busy ? 'Checking…' : 'Run risk assessment'}</button></div>
      </form>

      {res && (
        <div style={{ marginTop: 18, borderTop: '1px solid var(--line)', paddingTop: 14 }}>
          <div className="spread">
            <h2 style={{ margin: 0 }}>{res.status === 'INCOMPLETE' ? 'Cannot be rated yet' : <>Overall rating <RatingBadge r={res.overall} /></>}</h2>
            <div className="row"><CreateCddButton source="RISK_CHECK" customerType={f.customerType as 'INDIVIDUAL' | 'COMPANY'} fields={cddFields()} parties={parties} /></div>
          </div>
          <p className="muted small">Quick check from the answers above · country lists version {res.rulesVersion} · {fmt(res.ranAt)} · not saved, no screening run.</p>
          {res.status === 'INCOMPLETE' && <div className="notice warn"><ul style={{ margin: 0 }}>{res.missing.map((m: any) => <li key={m.key}>{m.label} is missing</li>)}</ul></div>}
          {res.assumed.length > 0 && <div className="notice info"><b>Treated as No because they were not asked:</b> {res.assumed.join(' · ')}. The rating can go up if any of these is Yes.</div>}
          <ol>{res.steps.map((x: string, i: number) => <li key={i}>{x}</li>)}</ol>
          <table>
            <thead><tr><th>Factor</th><th>Answer</th><th>Rating</th><th>Why</th></tr></thead>
            <tbody>{(res.section1?.factors ?? []).map((x: any, i: number) => <tr key={i}><td>{x.label}</td><td>{x.value}</td><td><RatingBadge r={x.rating} /></td><td className="small">{x.reason}</td></tr>)}</tbody>
          </table>
          {(res.section2?.overrides ?? []).some((o: any) => o.rating) && (
            <table style={{ marginTop: 10 }}>
              <thead><tr><th>Policy override triggered</th><th>Rating</th><th>Why</th></tr></thead>
              <tbody>{res.section2.overrides.filter((o: any) => o.rating).map((o: any) => <tr key={o.key}><td>{o.label}</td><td><RatingBadge r={o.rating} /></td><td className="small">{o.note}</td></tr>)}</tbody>
            </table>
          )}
        </div>
      )}
    </div>
  );
}

/** M03 firm screen: ratings of customers, the country lists in force and the latest assessments. */
export function RiskPage() {
  const { modules } = useSession();
  const nav = useNavigate();
  const enabled = !!modules.find((m) => m.id === 'M03')?.enabled;
  const [sum, setSum] = useState<any>(null);
  const [list, setList] = useState<any>({ total: 0, items: [] });
  const [filter, setFilter] = useState({ rating: '', q: '' });
  const [error, setError] = useState<unknown>(null);
  const load = useCallback(async () => {
    if (!enabled) return;
    try {
      const p = new URLSearchParams();
      if (filter.rating) p.set('rating', filter.rating);
      if (filter.q.trim()) p.set('q', filter.q.trim());
      const [s, l] = await Promise.all([api('GET', '/firm/risk/summary'), api('GET', `/firm/risk/assessments?${p}`)]);
      setSum(s); setList(l);
    } catch (e) { setError(e); }
  }, [enabled, filter]);
  useEffect(() => { load(); }, [load]);

  const head = <div className="head"><div><h1>Risk Assessment</h1><div className="muted">Risk rating of each customer from its approved CDD answers, the country lists and the sanctions-screening result.</div></div></div>;
  if (!enabled) return <>{head}<div className="notice info">This module is not enabled for your firm.</div></>;
  if (!sum) return <>{head}<ErrorNote error={error} /></>;
  const c = sum.counts;

  return (
    <>
      {head}
      {sum.canAssess && <QuickRiskCheck />}
      <div className="notice info">{SECTION_NOTE}</div>
      <ErrorNote error={error} />
      <div className="tiles" style={{ gridTemplateColumns: 'repeat(5, 1fr)' }}>
        {['LOW', 'MEDIUM', 'HIGH', 'RESTRICTED', 'INCOMPLETE'].map((k) => (
          <button key={k} className={`tile ${filter.rating === k ? 'on' : ''}`} onClick={() => setFilter({ ...filter, rating: filter.rating === k ? '' : k })}>
            <b>{c[k] ?? 0}</b>{RATING_TEXT[k]}
          </button>
        ))}
      </div>
      {sum.approvedNotAssessed > 0 && <div className="notice warn">{sum.approvedNotAssessed} approved customer(s) have no risk assessment yet (for example approved before this module was switched on). Open the customer's CDD case and press "Assess now".</div>}
      <div className="card">
        <h2>Who approves each rating</h2>
        <p className="muted small">The rating decides the approvals a case needs. Set by the Master Configurer for your firm.</p>
        <table><tbody>{['LOW', 'MEDIUM', 'HIGH', 'RESTRICTED', 'INCOMPLETE'].map((k) => <tr key={k}><td style={{ width: 140 }}><RatingBadge r={k} /></td><td>{sum.routes[k]}</td></tr>)}</tbody></table>
        <p className="muted small" style={{ marginBottom: 0 }}>Incomplete = required CDD answers are missing, so the case takes the strictest route. If a rating changes while a case waits, it cannot be approved until it is returned to the maker and resubmitted.</p>
      </div>

      <div className="card">
        <h2>Customers <span className="muted small">{list.total}</span></h2>
        <div className="row" style={{ marginBottom: 10 }}>
          <input type="search" placeholder="Name or customer number" value={filter.q} onChange={(e) => setFilter({ ...filter, q: e.target.value })} />
          {filter.rating && <button className="sm" onClick={() => setFilter({ ...filter, rating: '' })}>Clear {RATING_TEXT[filter.rating]} filter</button>}
        </div>
        <table>
          <thead><tr><th>Customer</th><th>Overall</th><th>Section 1</th><th>Section 2</th><th>Assessed</th><th>How</th><th>Version</th></tr></thead>
          <tbody>
            {list.items.map((a: any) => (
              <tr key={a.id} className="click" onClick={() => nav(`/risk/assessments/${a.id}`)}>
                <td>{a.customerNumber}<div className="muted small">{a.customerName}</div></td>
                <td>{a.status === 'INCOMPLETE' ? <><RatingBadge r="INCOMPLETE" /><div className="muted small">missing: {a.missing.join(', ')}</div></> : <RatingBadge r={a.overall} />}</td>
                <td><RatingBadge r={a.section1} /></td><td><RatingBadge r={a.section2} /></td>
                <td className="nowrap">{fmt(a.runAt)}</td><td className="small">{TRIGGER_TEXT[a.trigger]}</td><td>{a.versionNo}</td>
              </tr>
            ))}
            {list.items.length === 0 && <tr><td colSpan={7} className="muted">No assessments yet. A customer is assessed automatically when its CDD case is approved.</td></tr>}
          </tbody>
        </table>
      </div>

      <div className="card">
        <h2>Country lists in force</h2>
        <p className="muted small">Set by the Master Configurer for your firm (version {sum.rules.version}). Sanctioned: <b>{sum.rules.sanctionedNames.join(', ') || 'none'}</b> — source: {sum.rules.sanctionedSource}.
          High-risk: <b>{sum.rules.highRiskCount}</b> countries — source: {sum.rules.highRiskSource}. {sum.countryRisk ? <>Country-risk table: {sum.countryRisk.entries} countries, source: {sum.countryRisk.source ?? 'none'}.</> : null}</p>
        <details><summary>Show the high-risk countries</summary><div className="small" style={{ marginTop: 8 }}>{sum.rules.highRisk.map(countryName).join(' · ')}</div></details>
      </div>
    </>
  );
}

export function AssessmentView({ a, canAssess, onNew }: { a: any; canAssess: boolean; onNew?: (a: any) => void }) {
  const [error, setError] = useState<unknown>(null);
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const d = a.detail;
  const res = d.result;
  const reassess = async () => {
    setError(null); setMsg(''); setBusy(true);
    try {
      const r = await api('POST', `/firm/risk/customers/${a.customerId}/assess`, {});
      if (r.created) onNew?.(r); else setMsg('Nothing has changed since this assessment, so no new version was created.');
    } catch (e) { setError(e); } finally { setBusy(false); }
  };
  const flagText = (v: boolean | null) => (v === null ? 'Not answered' : v ? 'Yes' : 'No');
  return (
    <div className="card">
      <div className="spread">
        <h2 style={{ margin: 0 }}>{a.customerNumber}{a.customerName ? ` · ${a.customerName}` : ''} — {res.status === 'INCOMPLETE' ? 'cannot be rated yet' : <>overall <RatingBadge r={a.overall} /></>}</h2>
        <div className="row">
          <Link className="btn" to={a.customerId ? `/cdd/${a.customerId}` : '/cdd-dashboard'}>Open CDD case</Link>
          {canAssess && <button onClick={reassess} disabled={busy}>{busy ? 'Assessing…' : 'Assess again now'}</button>}
        </div>
      </div>
      <p className="muted small">Version {a.versionNo} · {fmt(a.runAt)} · {a.runBy} · {TRIGGER_TEXT[a.trigger]} · based on CDD revision {d.cddRevision.revisionNo} ({d.cddRevision.approvedAt ? `approved ${fmt(d.cddRevision.approvedAt)}` : d.cddRevision.state === 'PENDING' ? 'as entered and submitted, awaiting approval' : label(d.cddRevision.state)}) · country lists version {d.rules.version}</p>
      <ErrorNote error={error} />
      {msg && <div className="notice info">{msg}</div>}

      {res.status === 'INCOMPLETE' && (
        <div className="notice warn">
          <b>No overall rating can be given.</b> These answers are missing from the CDD:
          <ul>{res.missing.map((m: any) => <li key={m.key}>{m.label} — {m.reason === 'NO_FIELD_IN_FORM' ? 'the CDD form used has no field for it' : 'not answered'}</li>)}</ul>
          {a.provisionalFloor && <div><b>Already {RATING_TEXT[a.provisionalFloor]} or worse</b> from the answers that exist; missing answers cannot lower this.</div>}
          To complete it, return the case to the maker (or amend it if already approved) so the missing answers are entered, then resubmit.
        </div>
      )}

      <h3>How the overall rating was reached</h3>
      <ol>{res.steps.map((s: string, i: number) => <li key={i}>{s}</li>)}</ol>

      <h3>Section 1 · Customer information {res.section1 && <RatingBadge r={res.section1.rating} />}</h3>
      <table>
        <thead><tr><th>Factor</th><th>Customer's answer</th><th>Rating</th><th>Why</th></tr></thead>
        <tbody>{(res.section1?.factors ?? []).map((f: any) => <tr key={f.key}><td>{f.label}</td><td>{f.value}</td><td><RatingBadge r={f.rating} /></td><td>{f.reason}</td></tr>)}</tbody>
      </table>

      <h3>Section 2 · Policy overrides {res.section2 && <RatingBadge r={res.section2.rating} />}</h3>
      <table>
        <thead><tr><th>Override</th><th>Triggered?</th><th>Result</th><th>Note</th></tr></thead>
        <tbody>{(res.section2?.overrides ?? []).map((o: any) => (
          <tr key={o.key}><td>{o.label}</td><td>{o.triggered === null ? <span className="muted">Not evaluated</span> : o.triggered ? <b>Yes</b> : 'No'}</td><td>{o.rating ? <RatingBadge r={o.rating} /> : <span className="muted">—</span>}</td><td className="small">{o.note}</td></tr>
        ))}</tbody>
      </table>

      <h3>Inputs used</h3>
      <dl className="ro">
        <dt>Nationality</dt><dd>{d.inputs.nationalities.map((n: any) => n.name).join(' and ') || 'Not answered'}</dd>
        <dt>Country of residence</dt><dd>{d.inputs.residence?.name ?? 'Not answered'}</dd>
        {d.customerType === 'INDIVIDUAL' && <><dt>Source of income</dt><dd>{d.inputs.incomeType ? label(d.inputs.incomeType) : 'Not answered'}</dd></>}
        <dt>Mode of payment</dt><dd>{d.inputs.paymentMode ? label(d.inputs.paymentMode) : 'Not answered'}</dd>
        <dt>Currency</dt><dd>{d.inputs.currency ?? 'Not answered'}</dd>
        <dt>Bank the money comes from</dt><dd>{d.inputs.originBank || 'Not answered'}</dd>
        <dt>Country the money comes from</dt><dd>{d.inputs.originCountry?.name ?? 'Not answered'}</dd>
        <dt>Sanctioned region of Ukraine involved</dt><dd>{flagText(d.inputs.sanctionedRegion)}</dd>
        <dt>Money to/from a sanctioned country</dt><dd>{flagText(d.inputs.sanctionedFlows)}</dd>
        <dt>PEP</dt><dd>{flagText(d.inputs.pep)}</dd>
        <dt>Adverse news</dt><dd>{flagText(d.inputs.adverseNews)}</dd>
        <dt>Cash</dt><dd>{flagText(d.inputs.cashUse)}</dd>
        <dt>Sanctions screening</dt><dd>{!d.screening.available ? 'Module M02 not enabled for this firm: the true-match override was not evaluated' : d.screening.trueMatch ? 'TRUE match recorded' : d.screening.status ? `Latest result: ${label(d.screening.status)}` : 'Customer not screened yet'}{d.screening.basis === 'EARLIER_STILL_PENDING' ? ' (an earlier true match still counts until a reviewer decides the new result)' : ''}</dd>
      </dl>
      <details><summary>Country lists used for this assessment (version {d.rules.version})</summary>
        <div className="small" style={{ marginTop: 8 }}><b>Sanctioned:</b> {d.rules.sanctioned.map(countryName).join(', ')}<br /><b>High-risk:</b> {d.rules.highRisk.map(countryName).join(', ')}<br /><span className="muted">{d.rules.highRiskSource}</span></div>
      </details>
      <p className="muted small" style={{ marginBottom: 0 }}>Assessments are permanent records. A Restricted rating routes the case to the Business Head first and then to the Compliance Officer; the system does not itself block onboarding, that is a decision for the firm's own procedures.</p>
    </div>
  );
}

export function AssessmentPage() {
  const { id } = useParams();
  const nav = useNavigate();
  const [a, setA] = useState<any>(null);
  const [canAssess, setCanAssess] = useState(false);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    Promise.all([api('GET', `/firm/risk/assessments/${id}`), api('GET', '/firm/risk/summary')]).then(([x, s]) => { setA(x); setCanAssess(s.canAssess); }).catch(setError);
  }, [id]);
  return (
    <>
      <div className="head"><div><div className="small"><Link to="/risk">Risk assessment</Link> /</div><h1>Risk assessment</h1></div></div>
      <ErrorNote error={error} />
      {a && <AssessmentView a={a} canAssess={canAssess} onNew={(n) => nav(`/risk/assessments/${n.id}`)} />}
    </>
  );
}

/** Card on a CDD case: the latest rating and a button to assess now. Shown only when M03 is enabled for the firm. */
export function CaseRiskCard({ customerId, status }: { customerId: string; status: string }) {
  const { modules, me } = useSession();
  const enabled = !!modules.find((m) => m.id === 'M03')?.enabled;
  const [data, setData] = useState<any>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const canAssess = me.roles.some((r) => ['CDD_MAKER', 'CDD_CHECKER', 'BUSINESS_HEAD', 'COMPLIANCE_OFFICER'].includes(r));
  const load = useCallback(() => { if (enabled) api('GET', `/firm/risk/customers/${customerId}`).then(setData).catch(setError); }, [enabled, customerId]);
  useEffect(() => { load(); }, [load, status]);
  if (!enabled) return null;
  const latest = data?.latest;
  const run = async () => { setError(null); setBusy(true); try { await api('POST', `/firm/risk/customers/${customerId}/assess`, {}); load(); } catch (e) { setError(e); } finally { setBusy(false); } };
  return (
    <div className="card">
      <h2>Risk assessment</h2>
      <ErrorNote error={error} />
      {!latest && data && <div className="notice info" style={{ marginBottom: 8 }}>{status === 'APPROVED' ? 'This customer has not been assessed yet.' : 'The risk assessment is made from the answers as entered, when the case is submitted for approval.'}</div>}
      {latest && (
        <p style={{ marginTop: 0 }}>
          {latest.status === 'INCOMPLETE' ? <><RatingBadge r="INCOMPLETE" /> <span className="small">missing: {latest.missing.join(', ')}</span></> : <>Overall <RatingBadge r={latest.overall} /> <span className="small muted">Section 1 {RATING_TEXT[latest.section1 ?? 'LOW']} · Section 2 {RATING_TEXT[latest.section2 ?? 'LOW']}</span></>}
          <div className="small muted">Assessed {fmt(latest.runAt)} · {TRIGGER_TEXT[latest.trigger]} · CDD revision {latest.revisionNo}</div>
          <Link to={`/risk/assessments/${latest.id}`}>Show the reasons</Link>
        </p>
      )}
      <div className="row">{canAssess && status === 'APPROVED' && <button onClick={run} disabled={busy}>{busy ? 'Assessing…' : latest ? 'Assess again now' : 'Assess now'}</button>}</div>
    </div>
  );
}

// ---------------------------------------------------------------- Master Configurer

export function RiskCountryPanel({ base }: { base: string }) {
  const { meta } = useSession();
  const [s, setS] = useState<any>(null);
  const [error, setError] = useState<unknown>(null);
  const [msg, setMsg] = useState('');
  const [add, setAdd] = useState({ sanctioned: '', highRisk: '' });
  useEffect(() => { api('GET', `${base}/risk-rules`).then(setS).catch(setError); }, [base]);
  if (!s) return <div className="card"><h2>M03 · Risk country lists</h2><ErrorNote error={error} /></div>;
  const sorted = (codes: string[]) => [...codes].sort((a, b) => countryName(a).localeCompare(countryName(b)));
  const act = async (text: string, fn: () => Promise<any>) => { setError(null); setMsg(''); try { setS(await fn()); setMsg(text); } catch (e) { setError(e); } };
  const save = (next: { sanctioned: string[]; highRisk: string[] }) => act('Country lists saved. New assessments use them; earlier assessments keep the lists they used.', () => api('PUT', `${base}/risk-rules`, next));
  const list = (key: 'sanctioned' | 'highRisk', title: string) => (
    <div>
      <h3 style={{ marginTop: 0 }}>{title} ({s[key].length})</h3>
      <div className="row" style={{ flexWrap: 'wrap', gap: 6, marginBottom: 8 }}>
        {sorted(s[key]).map((c) => (
          <span key={c} className="badge DRAFT" style={{ padding: '3px 8px' }}>{countryName(c)} <button className="link" aria-label={`Remove ${countryName(c)}`} onClick={() => save({ sanctioned: s.sanctioned, highRisk: s.highRisk, [key]: s[key].filter((x: string) => x !== c) } as any)}>✕</button></span>
        ))}
      </div>
      <div className="row">
        <select value={add[key]} onChange={(e) => setAdd({ ...add, [key]: e.target.value })}>
          <option value="">Add a country…</option>
          {sorted(meta.countries.filter((c) => !s[key].includes(c))).map((c) => <option key={c} value={c}>{countryName(c)}</option>)}
        </select>
        <button className="sm" disabled={!add[key]} onClick={() => { const c = add[key]; setAdd({ ...add, [key]: '' }); save({ sanctioned: s.sanctioned, highRisk: s.highRisk, [key]: [...s[key], c] } as any); }}>Add</button>
      </div>
    </div>
  );
  return (
    <div className="card">
      <h2>M03 · Risk country lists <span className="muted small">version {s.version}</span></h2>
      <p className="muted small">Used by the risk assessment. <b>Sanctioned</b> source: {s.sanctionedSource}. <b>High-risk</b> source: {s.highRiskSource}. The FATF lists change about three times a year and nothing updates them automatically: check the FATF website and edit here. A country on both lists is treated as sanctioned.</p>
      <ErrorNote error={error} />
      {msg && <div className="notice ok">{msg}</div>}
      <div className="grid2">{list('sanctioned', 'Sanctioned countries')}{list('highRisk', 'High-risk countries')}</div>
      <button style={{ marginTop: 12 }} onClick={() => window.confirm(`Reset both lists to the owner's sanctioned list and the FATF lists of ${s.fatfSnapshotDate}?`) && act('Lists reset.', () => api('POST', `${base}/risk-rules/reset`, {}))}>Reset to the original lists (FATF {s.fatfSnapshotDate})</button>
    </div>
  );
}

/** Master Configurer: which approval levels each risk rating needs for one firm. */
export function RiskRoutesPanel({ base }: { base: string }) {
  const { meta } = useSession();
  const [d, setD] = useState<any>(null);
  const [routes, setRoutes] = useState<Record<string, { roles: string[] }[]>>({});
  const [error, setError] = useState<unknown>(null);
  const [msg, setMsg] = useState('');
  const apply = (x: any) => { setD(x); setRoutes(x.routes); };
  useEffect(() => { api('GET', `${base}/risk-routes`).then(apply).catch(setError); }, [base]);
  if (!d) return <div className="card"><h2>M03 · Approvals by risk rating</h2><ErrorNote error={error} /></div>;
  const setLevel = (k: string, i: number, role: string, on: boolean) =>
    setRoutes({ ...routes, [k]: routes[k].map((s, j) => (j !== i ? s : { roles: on ? [...s.roles, role] : s.roles.filter((x) => x !== role) })) });
  const save = async () => {
    setError(null); setMsg('');
    try { apply(await api('PUT', `${base}/risk-routes`, { routes })); setMsg('Approval routes saved. They apply to cases submitted from now on; cases already submitted keep theirs.'); } catch (e) { setError(e); }
  };
  return (
    <div className="card">
      <h2>M03 · Approvals by risk rating</h2>
      <p className="muted small">When risk assessment (M03) is enabled for this firm, a submitted CDD is rated from its answers and routed to the approvals set here, level by level. A case that cannot be rated yet (missing answers) uses "Incomplete". If M03 is off, the firm's standard approval route above applies. The Business head role must be given to a user before a route that needs it can be used.</p>
      <ErrorNote error={error} />
      {msg && <div className="notice ok">{msg}</div>}
      <table>
        <thead><tr><th>Rating</th><th>Approval levels (in order; any one of the ticked roles can decide a level)</th></tr></thead>
        <tbody>
          {d.keys.map((k: string) => (
            <tr key={k}>
              <td><RatingBadge r={k} /></td>
              <td>
                {(routes[k] ?? []).map((s, i) => (
                  <div className="row" key={i} style={{ marginBottom: 6 }}>
                    <b>Level {i + 1}</b>
                    {meta.approverRoles.map((role) => (
                      <label className="check" key={role}><input type="checkbox" checked={s.roles.includes(role)} onChange={(e) => setLevel(k, i, role, e.target.checked)} />{label(role)}</label>
                    ))}
                    {routes[k].length > 1 && <button className="sm" onClick={() => setRoutes({ ...routes, [k]: routes[k].filter((_, j) => j !== i) })}>Remove level</button>}
                  </div>
                ))}
                {(routes[k] ?? []).length < 5 && <button className="sm" onClick={() => setRoutes({ ...routes, [k]: [...(routes[k] ?? []), { roles: [] }] })}>+ Add level</button>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="row" style={{ marginTop: 10 }}>
        <button className="primary" onClick={save}>Save approval routes</button>
        <button onClick={() => setRoutes(d.defaults)}>Reset the screen to the starting mapping</button>
      </div>
    </div>
  );
}
