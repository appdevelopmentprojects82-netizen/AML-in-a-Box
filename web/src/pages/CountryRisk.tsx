import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, CURRENCIES, api, countryName, fmt } from '../api';
import { ErrorNote, useSession } from '../App';

/** Master Configurer: the country-risk table, restricted currencies and sanctioned banks used by the risk assessment. */
export function MasterCountryRiskPage() {
  const { meta } = useSession();
  const [st, setSt] = useState<any>(null);
  const [log, setLog] = useState<any[]>([]);
  const [ratings, setRatings] = useState<any[]>([]);
  const [policy, setPolicy] = useState<{ currencyRules: any[]; banks: any[] } | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const [source, setSource] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);

  const load = useCallback(() => {
    Promise.all([api('GET', '/master/country-risk'), api('GET', '/master/country-risk/log'), api('GET', '/master/country-risk/ratings'), api('GET', '/master/country-risk/policy')])
      .then(([s, l, r, p]) => { setSt(s); setLog(l); setRatings(r); setPolicy({ currencyRules: p.currencyRules, banks: p.banks }); }).catch(setError);
  }, []);
  useEffect(() => { load(); }, [load]);

  const act = async (fn: () => Promise<any>, ok: (r: any) => string) => {
    setError(null); setMsg(''); setBusy(true);
    try { const r = await fn(); setMsg(ok(r)); load(); } catch (e) { setError(e); } finally { setBusy(false); }
  };
  const upload = () => {
    const f = fileRef.current?.files?.[0];
    if (!f) { setError(new ApiError(400, 'VALIDATION', 'Choose a CSV file first')); return; }
    const form = new FormData(); form.set('file', f); if (source.trim()) form.set('source', source.trim());
    act(() => api('POST', '/master/country-risk/upload', form), (r) => `Imported ${r.imported ?? r.status?.entries ?? ''} countries.`).then(() => { if (fileRef.current) fileRef.current.value = ''; });
  };
  const savePolicy = () => policy && act(() => api('PUT', '/master/country-risk/policy', {
    currencyRules: policy.currencyRules.map((c) => ({ country: c.country, currency: c.currency, rating: c.rating, note: c.note })),
    banks: policy.banks.map((b) => ({ name: b.name, country: b.country, note: b.note, active: b.active })),
  }), () => 'Policy saved. New assessments use it; earlier assessments keep what they used.');

  return (
    <>
      <div className="head"><div><h1>Country risk</h1><div className="muted">The country-risk table, restricted currencies and sanctioned banks used by every firm's risk assessment. Configuration only.</div></div></div>
      <ErrorNote error={error} />
      {msg && <div className="notice ok">{msg}</div>}
      {st && (
        <div className="card">
          <h2>Country-risk table</h2>
          <div className="notice info"><b>Source: complead AML Country Risk Index (complead.ai), read automatically every 24 hours.</b> Each country has a score from 0 to 100 (100 = highest risk) that blends the Basel AML Index (40%), sanctions intensity (35%) and FATF status (25%). The bands are <b>Low 0 to 34</b>, <b>Medium 35 to 54</b>, <b>High 55 to 74</b> and <b>Critical 75 to 100</b>. This application rates Low, Medium or High, so Critical counts as High. The table holds <b>{st.entries}</b> countries from <b>{st.source ?? 'no source'}</b>{st.asOf ? ` (read on ${st.asOf})` : ''}.
            {st.source && !/complead|Basel/i.test(st.source) && <> <b>The index has not been read yet</b>, so the table is only the FATF-based starting table: countries it does not list have no rating.</>}
            If the page cannot be read, the ratings already held stay in use and the failure is shown in the history. The sanctioned-country rules of the risk assessment (Restricted, and the currency and bank rules) apply on top of these ratings. To use a feed of your own instead, set <code>COUNTRY_RISK_FEED_URL</code> to a CSV address (country, rating or score), or upload a file below.</div>
          <p className="small">Low {st.counts.LOW} · Medium {st.counts.MEDIUM} · High {st.counts.HIGH} · Feed: {st.feedConfigured ? <b>your own feed ({st.feedUrl})</b> : <b>complead.ai (automatic)</b>}
            {st.lastCheck && <> · Last check {fmt(st.lastCheck.at)}: {st.lastCheck.outcome} — {st.lastCheck.message}</>}</p>
          <div className="grid2">
            <label className="f">CSV file<input type="file" accept=".csv,text/csv" ref={fileRef} /></label>
            <label className="f">Name of the source <span className="help">Shown on every assessment, leave empty to use "Basel AML Index 2026, Basic (Public) Edition" when the file holds scores.</span><input type="text" value={source} onChange={(e) => setSource(e.target.value)} maxLength={120} /></label>
          </div>
          <div className="row" style={{ marginTop: 10 }}>
            <button className="primary" onClick={upload} disabled={busy}>Upload and replace the table</button>
            <button onClick={() => act(() => api('POST', '/master/country-risk/refresh', {}), (r) => r.message ?? 'Checked.')} disabled={busy || !st.feedConfigured}>Fetch from the feed now</button>
          </div>
          <details style={{ marginTop: 12 }}><summary>Show the table ({ratings.length})</summary>
            <div className="small" style={{ marginTop: 8 }}>{(['HIGH', 'MEDIUM', 'LOW'] as const).map((k) => <p key={k}><b>{k}:</b> {ratings.filter((r) => r.rating === k).map((r) => r.name).join(' · ') || '—'}</p>)}</div></details>
        </div>
      )}

      {policy && (
        <div className="card">
          <h2>Restricted currencies by country</h2>
          <div className="notice info">Sudan and Cuba: the instruction was that the US dollar is not allowed, and to check it. <b>That could not be confirmed as a legal rule</b> (US sanctions on Sudan were largely lifted in 2017 and 2020 and Cuba is under the US embargo, but neither bans the dollar as such). The two rows below are therefore the firm owner's <b>policy</b>, not verified law. Please have compliance confirm them.</div>
          <table>
            <thead><tr><th>Country</th><th>Currency</th><th>Rating</th><th>Note</th><th /></tr></thead>
            <tbody>
              {policy.currencyRules.map((c, i) => (
                <tr key={i}>
                  <td><select value={c.country} onChange={(e) => setPolicy({ ...policy, currencyRules: policy.currencyRules.map((x, j) => (j === i ? { ...x, country: e.target.value, countryName: countryName(e.target.value) } : x)) })}>{meta.countries.map((k) => <option key={k} value={k}>{countryName(k)}</option>)}</select></td>
                  <td><select value={c.currency} onChange={(e) => setPolicy({ ...policy, currencyRules: policy.currencyRules.map((x, j) => (j === i ? { ...x, currency: e.target.value } : x)) })}>{CURRENCIES.map((k) => <option key={k}>{k}</option>)}</select></td>
                  <td><select value={c.rating} onChange={(e) => setPolicy({ ...policy, currencyRules: policy.currencyRules.map((x, j) => (j === i ? { ...x, rating: e.target.value } : x)) })}><option>HIGH</option><option>RESTRICTED</option></select></td>
                  <td><input type="text" value={c.note ?? ''} maxLength={300} onChange={(e) => setPolicy({ ...policy, currencyRules: policy.currencyRules.map((x, j) => (j === i ? { ...x, note: e.target.value } : x)) })} /></td>
                  <td><button className="sm" onClick={() => setPolicy({ ...policy, currencyRules: policy.currencyRules.filter((_, j) => j !== i) })}>Remove</button></td>
                </tr>
              ))}
            </tbody>
          </table>
          <button className="sm" style={{ marginTop: 8 }} onClick={() => setPolicy({ ...policy, currencyRules: [...policy.currencyRules, { country: 'SD', currency: 'USD', rating: 'RESTRICTED', note: '' }] })}>+ Add a rule</button>

          <h2 style={{ marginTop: 24 }}>Sanctioned banks (Russia and Belarus)</h2>
          <div className="notice warn">Money coming from a listed bank is rated <b>Restricted</b>. The starter list below was written by hand from public reports and <b>must be checked</b> against the current OFAC, EU and UK designations before real use.</div>
          <table>
            <thead><tr><th>Bank</th><th>Country</th><th>Note</th><th>Active</th><th /></tr></thead>
            <tbody>
              {policy.banks.map((b, i) => (
                <tr key={i}>
                  <td><input type="text" value={b.name} maxLength={120} onChange={(e) => setPolicy({ ...policy, banks: policy.banks.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)) })} /></td>
                  <td><select value={b.country} onChange={(e) => setPolicy({ ...policy, banks: policy.banks.map((x, j) => (j === i ? { ...x, country: e.target.value } : x)) })}>{meta.countries.map((k) => <option key={k} value={k}>{countryName(k)}</option>)}</select></td>
                  <td><input type="text" value={b.note ?? ''} maxLength={300} onChange={(e) => setPolicy({ ...policy, banks: policy.banks.map((x, j) => (j === i ? { ...x, note: e.target.value } : x)) })} /></td>
                  <td><input type="checkbox" checked={b.active} onChange={(e) => setPolicy({ ...policy, banks: policy.banks.map((x, j) => (j === i ? { ...x, active: e.target.checked } : x)) })} /></td>
                  <td><button className="sm" onClick={() => setPolicy({ ...policy, banks: policy.banks.filter((_, j) => j !== i) })}>Remove</button></td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="row" style={{ marginTop: 8 }}>
            <button className="sm" onClick={() => setPolicy({ ...policy, banks: [...policy.banks, { name: '', country: 'RU', note: '', active: true }] })}>+ Add a bank</button>
            <button className="primary" onClick={savePolicy} disabled={busy}>Save currency rules and banks</button>
          </div>
        </div>
      )}

      <div className="card">
        <h2>Recent country-risk updates</h2>
        <table>
          <thead><tr><th>When</th><th>How</th><th>Outcome</th><th>Detail</th></tr></thead>
          <tbody>{log.map((l, i) => <tr key={i}><td className="nowrap">{fmt(l.at)}</td><td>{l.origin}</td><td>{l.outcome}</td><td>{l.message}</td></tr>)}{log.length === 0 && <tr><td colSpan={4} className="muted">None yet.</td></tr>}</tbody>
        </table>
      </div>
    </>
  );
}
