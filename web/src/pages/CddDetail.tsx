import { useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { ApiError, api, countryName, fmt, label } from '../api';
import type { TemplateDefinition } from '../api';
import { ErrorNote, useSession } from '../App';
import { FormRenderer, newItemId, withCurrencyDefaults } from '../components/FormRenderer';
import { Organogram } from '../components/Organogram';
import { StructureEditor } from '../components/StructureEditor';
import type { TreeNode } from '../components/StructureEditor';
import { ScreeningResult } from './Sanctions';
import { AssessmentView, CaseRiskCard } from './Risk';
import type { Answers, ErrorMap } from '../components/FormRenderer';

const kb = (n: number) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

/** Related parties (entries of repeatable sections) a document can be linked to. */
function partiesOf(def: TemplateDefinition, answers: Answers) {
  const out: { ref: string; name: string }[] = [];
  for (const s of def.sections.filter((x) => x.repeatable && x.fields.some((f) => f.dataRole === 'PARTY_NAME'))) {
    const first = s.fields.find((f) => f.dataRole === 'PARTY_NAME') ?? s.fields.find((f) => f.type === 'text');
    (Array.isArray(answers[s.id]) ? answers[s.id] : []).forEach((item: any, i: number) => {
      if (item?._id) out.push({ ref: `${s.id}:${item._id}`, name: (first && item[first.id]) || `${s.title} entry ${i + 1}` });
    });
  }
  return out;
}

const MAX_FILES = 10;

export function CddDetail() {
  const { id } = useParams();
  const nav = useNavigate();
  const [params, setParams] = useSearchParams();
  const revisionId = params.get('revisionId');
  const { meta, modules, me } = useSession();
  const has = (m: string) => !!modules.find((x) => x.id === m)?.enabled;
  const [d, setD] = useState<any>(null);
  const [answers, setAnswers] = useState<Answers>({});
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [fieldErrors, setFieldErrors] = useState<ErrorMap>({});
  const [msg, setMsg] = useState('');
  const [comment, setComment] = useState('');
  const [submitComment, setSubmitComment] = useState('');
  const [note, setNote] = useState('');
  const [history, setHistory] = useState<any[] | null>(null);
  const [upload, setUpload] = useState({ categoryId: '' });
  const [picked, setPicked] = useState<File[]>([]);
  /** Where each value was read from, keyed by section / item id / field (so it survives a reload and a re-ordering of entries). */
  const [sources, setSources] = useState<Record<string, { docIds: string[]; source: string; confidence: number; warnings: string[]; verified: boolean }>>({});
  const [fill, setFill] = useState<any>(null);
  const [screen, setScreen] = useState<any>(null);
  const [risk, setRisk] = useState<any>(null);
  /** True when an answer was changed (or filled in by the screening) after the assessment shown was run. */
  const [riskStale, setRiskStale] = useState(false);
  const [dedupe, setDedupe] = useState<any>(null);
  const [structure, setStructure] = useState<{ nodes: TreeNode[]; missing: string[] } | null>(null);
  const [busy, setBusy] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);

  const apply = useCallback((detail: any) => {
    setD(detail); setDirty(false); setSources(detail.fieldSources ?? {});
    // A currency field that starts as the firm's currency is filled in on a draft that does not have one yet.
    const editable = ['DRAFT', 'AMENDMENT_DRAFT', 'RETURNED_FOR_AMENDMENT'].includes(detail.customer.status) && detail.revision.isCurrent;
    const withDefault = editable ? withCurrencyDefaults(detail.revision.template.definition, detail.revision.answers, me.firmCurrency) : detail.revision.answers;
    setAnswers(withDefault);
    if (withDefault !== detail.revision.answers) setDirty(true);
    api('GET', `/firm/cdd/${detail.customer.id}/history`).then(setHistory).catch(() => setHistory([]));
  }, [me.firmCurrency]);
  const load = useCallback(() => {
    setError(null);
    api('GET', `/firm/cdd/${id}${revisionId ? `?revisionId=${revisionId}` : ''}`).then(apply).catch(setError);
  }, [id, revisionId, apply]);
  useEffect(() => { load(); }, [load]);

  const fail = (e: unknown) => {
    setError(e);
    const details = (e as ApiError).details;
    if (Array.isArray(details)) setFieldErrors(Object.fromEntries(details.filter((x) => x?.path).map((x) => [x.path, x.message])));
  };
  const run = async (fn: () => Promise<any>, done?: string) => {
    setError(null); setMsg(''); setFieldErrors({});
    try {
      const r = await fn();
      if (r?.customer) apply(r);
      if (done) setMsg(done);
      return r;
    } catch (e) { fail(e); return null; }
  };

  if (!d) return error ? <><ErrorNote error={error} /><Link to="/queue">Back to My queue</Link></> : <div className="muted">Loading…</div>;

  const { customer: c, revision: rev, permissions: p } = d;
  const def: TemplateDefinition = rev.template.definition;
  const editing = p.canEdit && rev.isCurrent;
  const base = `/firm/cdd/${c.id}`;
  const lastReturn = d.decisions.find((x: any) => x.decision === 'RETURN');
  const parties = partiesOf(def, answers);
  /** The notes shown under filled fields, with the upload each value was read from ("Upload 1: passport.pdf"). Only for fields that still hold a value. */
  const hints: Record<string, { confidence: number; warnings: string[]; source: string; verified: boolean }> = {};
  for (const [key, v] of Object.entries(sources)) {
    const m = /^(\w+)\[([^\]]+)\]\.(\w+)$/.exec(key);
    let path = key; let value: unknown;
    if (m) {
      const list: any[] = Array.isArray(answers[m[1]]) ? answers[m[1]] : [];
      const at = list.findIndex((it) => it?._id === m[2]);
      if (at < 0) continue;
      path = `${m[1]}[${at}].${m[3]}`; value = list[at]?.[m[3]];
    } else { const m2 = /^(\w+)\.(\w+)$/.exec(key); value = m2 ? answers[m2[1]]?.[m2[2]] : undefined; }
    if (value === undefined || value === null || value === '') continue;
    const docsOf = (d.documents as any[]).filter((x) => v.docIds.includes(x.id));
    hints[path] = { ...v, source: docsOf.length ? docsOf.map((x) => `${x.refLabel}: ${x.fileName}`).join(', ') : v.source };
  }
  const categories = def.documentCategories.filter((x) => !x.deprecated);
  const catLabel = (cid: string) => def.documentCategories.find((x) => x.id === cid)?.label ?? cid;
  const partyName = (ref: string | null) => (ref ? partiesOf(def, rev.answers).find((x) => x.ref === ref)?.name ?? 'Removed party' : '—');

  const deleteDraft = async () => {
    if (!window.confirm(`Delete draft ${c.customerNumber} permanently? The details and every document attached to it are removed and cannot be recovered.`)) return;
    try { await api('DELETE', base); nav('/queue'); } catch (e) { fail(e); }
  };
  const saveDraft = () => run(() => api('PATCH', `${base}/draft`, { answers, expectedRowVersion: c.rowVersion }), 'Draft saved.');
  const submit = async () => {
    let rowVersion = c.rowVersion;
    if (dirty || c.status === 'RETURNED_FOR_AMENDMENT') {
      const saved = await saveDraft();
      if (!saved) return;
      rowVersion = saved.customer.rowVersion;
    }
    if (!window.confirm('Warning: Submit for approval?\n\nThe submitted revision is frozen and cannot be edited.')) return;
    const r = await run(() => api('POST', `${base}/submit`, { expectedRowVersion: rowVersion, comment: submitComment.trim() }), 'Submitted for approval.');
    if (r) setSubmitComment('');
  };
  const attach = async (e: FormEvent) => {
    e.preventDefault();
    if (picked.length === 0) return;
    if (dirty && !(await saveDraft())) return;
    const form = new FormData();
    form.set('categoryId', upload.categoryId);
    for (const f of picked) form.append('files', f);
    const r = await run(() => api('POST', `${base}/documents`, form), picked.length === 1 ? 'Document attached.' : `${picked.length} documents attached.`);
    if (r) { if (fileRef.current) fileRef.current.value = ''; setPicked([]); setUpload({ categoryId: '' }); }
  };
  const choose = (list: FileList | null) => {
    const files = Array.from(list ?? []);
    const limit = meta.upload.maxBytes;
    if (files.length > MAX_FILES) { setError(new Error(`At most ${MAX_FILES} files can be uploaded at a time. Choose fewer files.`)); if (fileRef.current) fileRef.current.value = ''; setPicked([]); return; }
    const big = files.find((f) => f.size > limit);
    if (big) { setError(new Error(`"${big.name}" is larger than ${kb(limit)}. Each file may be at most ${kb(limit)}.`)); if (fileRef.current) fileRef.current.value = ''; setPicked([]); return; }
    setError(null); setPicked(files);
  };
  const typesOf = (cid: string) => meta.docCategories?.find((x) => x.id === cid)?.types ?? [];
  const typeLabel = (cid: string, t: string | null) => (t ? typesOf(cid).find((x) => x.id === t)?.label ?? t : '');

  /** Reads the attached identity and company documents and fills EMPTY fields only; every value stays editable. */
  const autofill = async () => {
    setError(null); setMsg(''); setBusy('fill');
    try {
      if (dirty && !(await saveDraft())) return;
      const r = await api('POST', `${base}/autofill`, {});
      const next: Answers = JSON.parse(JSON.stringify(answers));
      type Hint = { confidence: number; warnings: string[]; source: string; verified: boolean };
      const newHints: Record<string, Hint> = {}; let filled = 0; let kept = 0;
      for (const sg of r.suggestions) {
        const cur = next[sg.sectionId]?.[sg.fieldId];
        if (cur !== undefined && cur !== null && cur !== '') { kept++; continue; }
        next[sg.sectionId] = { ...(next[sg.sectionId] ?? {}), [sg.fieldId]: sg.value };
        newHints[`${sg.sectionId}.${sg.fieldId}`] = { confidence: sg.confidence, warnings: sg.warnings, source: sg.source, verified: sg.verifiedByMrz };
        filled++;
      }
      // One entry per nationality, read from the passports and national IDs: an entry of the same nationality is completed, a new nationality is added.
      let natAdded = 0;
      for (const rp of (r.repeats ?? []) as { sectionId: string; items: { values: Record<string, string>; confidence: number; source: string; warnings: string[] }[] }[]) {
        const sec = def.sections.find((x) => x.id === rp.sectionId); if (!sec) continue;
        const natF = sec.fields.find((f) => f.riskRole === 'HOLDER_NATIONALITY')!.id;
        const used = (it: any) => it && Object.keys(it).some((k) => k !== '_id' && it[k] !== '' && it[k] != null);
        let list: any[] = (Array.isArray(next[sec.id]) ? next[sec.id] : []).map((it: any) => ({ ...it }));
        rp.items.forEach((found) => {
          const have = list.find((it) => it[natF] && it[natF] === found.values[natF]);
          const target = have ?? list.find((it) => !used(it)) ?? (() => { const it: any = { _id: newItemId() }; list.push(it); natAdded++; return it; })();
          if (!have && !list.includes(target)) list.push(target);
          const at = list.indexOf(target);
          for (const [fid, v] of Object.entries(found.values)) {
            if (target[fid] === undefined || target[fid] === '' || target[fid] === null) { target[fid] = v; newHints[`${sec.id}[${at}].${fid}`] = { confidence: found.confidence, warnings: found.warnings, source: found.source, verified: false }; filled++; }
            else kept++;
          }
        });
        next[sec.id] = list;
      }
      let added = 0;
      const partySection = def.sections.find((x) => x.repeatable && x.fields.some((f) => f.dataRole === 'PARTY_NAME'));
      if (partySection && r.parties.length) {
        const fid = (pick: (f: any) => boolean) => partySection.fields.find(pick)?.id;
        const nameF = fid((f) => f.dataRole === 'PARTY_NAME')!;
        const roleF = fid((f) => f.id === 'party_role');
        const pctF = fid((f) => f.riskRole === 'PARTY_PERCENT');
        const natF = fid((f) => f.riskRole === 'PARTY_NATIONALITY');
        const dobF = fid((f) => f.id === 'date_of_birth' && f.type === 'date');
        const idF = fid((f) => f.id === 'id_number');
        const same = (a: string, b: string) => a.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter(Boolean).sort().join(' ') === b.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter(Boolean).sort().join(' ');
        const existing: any[] = (Array.isArray(next[partySection.id]) ? next[partySection.id] : []).filter((it: any) => it && Object.keys(it).some((k) => k !== '_id' && it[k] !== '' && it[k] != null));
        for (const p of r.parties) {
          const have = existing.find((it) => same(String(it[nameF] ?? ''), p.name));
          if (have) {
            // A person already on the form keeps what the maker typed; only blank details are filled from the documents.
            if (dobF && !have[dobF] && p.dateOfBirth) have[dobF] = p.dateOfBirth;
            if (idF && !have[idF] && p.idNumber) have[idF] = p.idNumber;
            if (natF && !have[natF] && p.nationality) have[natF] = p.nationality;
            continue;
          }
          const item: any = { _id: newItemId(), [nameF]: p.name };
          if (roleF && p.role) item[roleF] = p.role;
          if (pctF && p.percent !== null) item[pctF] = p.percent;
          if (natF && p.nationality) item[natF] = p.nationality;
          if (dobF && p.dateOfBirth) item[dobF] = p.dateOfBirth;
          if (idF && p.idNumber) item[idF] = p.idNumber;
          existing.push(item); added++;
        }
        next[partySection.id] = existing;
      }
      // Remember which upload each filled value came from: index paths become item-id paths so they survive a re-ordering.
      const stored = { ...sources };
      for (const [path, h] of Object.entries(newHints)) {
        const m = /^(\w+)\[(\d+)\]\.(\w+)$/.exec(path);
        const key = m ? `${m[1]}[${next[m[1]]?.[Number(m[2])]?._id ?? m[2]}].${m[3]}` : path;
        stored[key] = { ...h, docIds: (d.documents as any[]).filter((x) => h.source.includes(x.fileName)).map((x) => x.id) };
      }
      setSources(stored);
      await api('PUT', `${base}/field-sources`, { sources: stored }).catch(() => undefined);
      setAnswers(next); setDirty(true); setFill(r);
      setMsg(`Filled ${filled} field(s)${natAdded ? `, added ${natAdded} nationalit${natAdded === 1 ? 'y' : 'ies'}` : ''}${added ? ` and added ${added} related part${added === 1 ? 'y' : 'ies'} (owners, directors and signatories named in the documents)` : ''} from the documents${kept ? `; ${kept} field(s) you had already filled were left alone` : ''}.${r.otherNames?.length ? ` Also named, with no matching role on the form: ${r.otherNames.map((x: any) => `${x.name} (${x.role})`).join(', ')}.` : ''} Check every value against the document, then save. People added from an identity document need their role chosen.`);
    } catch (e) { fail(e); } finally { setBusy(''); }
  };
  const runScreening = async () => {
    setError(null); setMsg(''); setBusy('screen');
    try {
      if (dirty && !(await saveDraft())) return;
      const r = await api('POST', '/firm/sanctions/screen-customer', { customerId: c.id });
      setScreen(r);
      // Adverse news is read from this screening by the risk assessment, so a rating made before it is out of date.
      setRiskStale(true);
    } catch (e) { fail(e); } finally { setBusy(''); }
  };
  /** Draws the structure of a company case from its owners, directors and signatories. Not saved: it is a working picture to check and correct. */
  const generateStructure = async () => {
    setError(null); setMsg(''); setBusy('struct');
    try {
      const fieldBy = (pick: (f: any) => boolean) => { for (const sg of def.sections.filter((x) => !x.repeatable)) { const f = sg.fields.find(pick); if (f) return answers[sg.id]?.[f.id]; } return undefined; };
      const partySection = def.sections.find((x) => x.repeatable && x.fields.some((f) => f.dataRole === 'PARTY_NAME'));
      const items: any[] = partySection && Array.isArray(answers[partySection.id]) ? answers[partySection.id] : [];
      const fid = (pick: (f: any) => boolean) => partySection?.fields.find(pick)?.id;
      const nameId = fid((f) => f.dataRole === 'PARTY_NAME'); const roleId = fid((f) => f.id === 'party_role'); const pctId = fid((f) => f.riskRole === 'PARTY_PERCENT'); const natId = fid((f) => f.riskRole === 'PARTY_NATIONALITY');
      const rows = items.filter((it) => nameId && String(it[nameId] ?? '').trim());
      const owners = rows.filter((it) => !roleId || ['ubo', 'shareholder', undefined, ''].includes(it[roleId])).map((it) => ({
        name: String(it[nameId!]).trim(), percent: typeof it[pctId!] === 'number' ? it[pctId!] : null, nationality: it[natId!] ? countryName(it[natId!]) : '', roles: it[roleId!] === 'ubo' ? ['UBO'] : [] }));
      const officers = rows.filter((it) => roleId && ['director', 'signatory'].includes(it[roleId])).map((it) => ({
        name: String(it[nameId!]).trim(), role: it[roleId!] === 'director' ? 'Director' : 'Authorised signatory', nationality: it[natId!] ? countryName(it[natId!]) : '' }));
      const incorporation = fieldBy((f) => f.riskRole === 'NATIONALITY');
      const r = await api('POST', '/firm/doc-reader/structure', {
        companyName: String(fieldBy((f) => f.dataRole === 'COMPANY_NAME') ?? c.displayLabel ?? ''), jurisdiction: incorporation ? countryName(incorporation) : '', owners, officers, links: [],
      });
      setStructure(r);
    } catch (e) { fail(e); } finally { setBusy(''); }
  };
  const runRisk = async () => {
    setError(null); setMsg(''); setBusy('risk');
    try {
      if (dirty && !(await saveDraft())) return;
      const r = await api('POST', `/firm/risk/customers/${c.id}/assess`, {});
      setRisk(r); setRiskStale(false);
      if (!r.created) setMsg('Nothing has changed since the last assessment, so the result below is the current one.');
    } catch (e) { fail(e); } finally { setBusy(''); }
  };
  /** Run Dedupe: finds the customer among those already held; a strong match merges the case under that customer number (CIF). */
  const runDedupe = async () => {
    setError(null); setMsg(''); setBusy('dedupe');
    try {
      if (dirty && !(await saveDraft())) return;
      const r = await api('POST', `${base}/dedupe`, {});
      setDedupe(r); await load();
    } catch (e) { fail(e); } finally { setBusy(''); }
  };
  const decide = (action: 'approve' | 'return' | 'reject') => {
    const text = { approve: 'Approve this revision?', return: 'Return this record to the maker for amendment?', reject: 'Reject this record? Rejection is final.' }[action];
    if (!window.confirm(text)) return;
    run(() => api('POST', `${base}/${action}`, { revisionId: rev.id, comment }), `Decision recorded: ${action}.`).then((r) => r && setComment(''));
  };

  return (
    <>
      <div className="head">
        <div>
          <div className="crumbs"><Link to="/queue">My queue</Link> · <Link to="/cdd-dashboard">Onboarding dashboard</Link> /</div>
          <h1>{c.customerNumber}{c.displayLabel ? ` · ${c.displayLabel}` : ''}</h1>
          {c.cifNumber && <div className="small" style={{ marginBottom: 4 }}><span className="badge APPROVED">CIF {c.cifNumber}</span> <span className="muted">This case is held under customer number {c.cifNumber}.</span></div>}
          <span className={`badge ${c.status}`}>{label(c.status)}</span>{' '}
          <span className="muted">{label(c.customerType)} · revision {rev.revisionNo}{rev.isCurrent ? '' : ' (earlier revision, read-only)'} · {rev.template.name} v{rev.template.version}</span>
        </div>
        <div className="row">
          {editing && <button onClick={saveDraft} disabled={!dirty}>Save draft</button>}
          {p.canExportPdf && <a className="btn" href={`/api/v1${base}/export.pdf${rev.isCurrent ? '' : `?revisionId=${rev.id}`}`}>Download as PDF</a>}
          {p.canDelete && <button className="danger" onClick={deleteDraft}>Delete draft</button>}
          {p.canAmend && rev.isCurrent && <button onClick={() => window.confirm('Start an amendment? A new draft revision is created; the approved snapshot stays in force until the amendment is approved.') && run(() => api('POST', `${base}/amend`, {}), 'Amendment draft created.')}>Start amendment</button>}
        </div>
      </div>

      <ErrorNote error={error} pathLabel={(path) => {
        const m = /^([a-z0-9_]+)(?:\[(\d+)\])?(?:\.([a-z0-9_]+))?$/.exec(path);
        if (!m) return path;
        if (m[1] === 'documents') return 'Documents';
        const s = def.sections.find((x) => x.id === m[1]);
        if (!s) return path;
        const f = s.fields.find((x) => x.id === m[3]);
        return [s.title, m[2] !== undefined ? `entry ${Number(m[2]) + 1}` : null, f?.label].filter(Boolean).join(' › ');
      }} />
      {msg && <div className="notice ok">{msg}</div>}
      {!rev.isCurrent && <div className="notice info">You are viewing revision {rev.revisionNo} as it was captured. <button className="link" onClick={() => setParams({})}>Go to the current revision</button></div>}
      {c.status === 'RETURNED_FOR_AMENDMENT' && lastReturn && rev.isCurrent && (
        <div className="notice warn"><b>Returned for amendment by {lastReturn.actor}:</b> {lastReturn.comment}{p.canEdit && <div className="small">Saving your changes creates revision {rev.revisionNo + 1}; revision {rev.revisionNo} is kept unchanged.</div>}</div>
      )}
      {c.status === 'REJECTED' && <div className="notice bad">This record was rejected. Rejection is final: it cannot be edited or resubmitted. A new CDD record must be created if the customer is reconsidered.</div>}
      {c.status === 'APPROVED' && rev.isCurrent && <div className="notice ok">Approved and read-only. Changes require an amendment, which creates a new revision for re-approval.</div>}
      {p.selfApprovalBlocked && <div className="notice info">You submitted this record, so you cannot decide on it (maker-checker segregation).</div>}

      <div className="cols">
        <div>
          <div className="card">
            <FormRenderer definition={def} answers={editing ? answers : rev.answers} readOnly={!editing} errors={fieldErrors} countries={meta.countries}
              documents={d.documents} hints={hints} firmCurrency={me.firmCurrency} onChange={(a) => { setAnswers(a); setDirty(true); setMsg(''); setRiskStale(true); }} />
          </div>

          <div className="card">
            <h2>Documents ({d.documents.length})</h2>
            <p className="muted small"><b>Where files are kept:</b> {d.storage.description} Any authorized user of your firm who can open this record can open its files through this application.</p>
            {Object.entries(fieldErrors).filter(([k]) => k.startsWith('documents.')).map(([k, m]) => <div className="err" key={k}>{m}</div>)}
            <table>
              <thead><tr><th>File</th><th>Category</th><th>Related party</th><th>Uploaded</th><th>Checker access</th><th /></tr></thead>
              <tbody>
                {d.documents.map((doc: any) => (
                  <tr key={doc.id}>
                    <td style={{ wordBreak: 'break-word' }}><b>{doc.refLabel}:</b> {doc.fileName}<div className="muted small">{kb(doc.sizeBytes)}{doc.documentDate ? ` · dated ${doc.documentDate}` : ''} · SHA-256 {doc.sha256.slice(0, 12)}…</div></td>
                    <td>{catLabel(doc.categoryId)}{doc.docType ? <div className="muted small">{typeLabel(doc.categoryId, doc.docType)}</div> : null}</td>
                    <td>{partyName(doc.partyRef)}</td>
                    <td className="small">{doc.uploadedBy}<div className="muted">{fmt(doc.uploadedAt)}</div></td>
                    <td>{doc.available ? <span className="badge APPROVED">Available</span> : <span className="badge REJECTED">File missing</span>}</td>
                    <td className="right nowrap">
                      {doc.available && <a className="btn" href={`/api/v1${base}/documents/${doc.id}/content`} target="_blank" rel="noreferrer">{doc.inline ? 'View' : 'Download'}</a>}{' '}
                      {editing && !doc.locked && <button className="sm" onClick={() => run(() => api('DELETE', `${base}/documents/${doc.id}`), 'Document removed from this draft.')}>Remove</button>}
                      {editing && doc.locked && <span className="muted small" title="This document was part of a submitted revision and cannot be removed.">🔒 Locked</span>}
                    </td>
                  </tr>
                ))}
                {d.documents.length === 0 && <tr><td colSpan={6} className="muted">No documents attached.</td></tr>}
              </tbody>
            </table>
            <p className="muted small">Documents cannot be removed once the case has been submitted; after a return you can only add more. Required categories: {categories.filter((x) => x.required).map((x) => x.label).join(', ') || 'none'}.</p>
          </div>

          {structure && (
            <div className="card">
              <div className="spread"><h2 style={{ margin: 0 }}>Company structure</h2><button className="sm" onClick={() => setStructure(null)}>Close the chart</button></div>
              <StructureEditor nodes={structure.nodes} onChange={(nodes) => setStructure({ ...structure, nodes })} />
            </div>
          )}

          {fill && (fill.links.length > 0 || fill.warnings.length > 0) && (
            <div className="card checks-card">
              <h2>Read from the documents</h2>
              {fill.links.length > 0 && <><h3 style={{ marginTop: 4 }}>Ownership structure found in the documents</h3><Organogram links={fill.links} /></>}
              {fill.warnings.map((w: string, i: number) => <div className="hint warn" key={i}>⚠ {w}</div>)}
            </div>
          )}

          {screen && (
            <div className="card checks-card">
              <h2>Screening result</h2>
              <ScreeningResult d={screen} canDecide={me.roles.some((x) => ['CDD_MAKER', 'CDD_CHECKER', 'COMPLIANCE_OFFICER'].includes(x))} onChanged={setScreen} />
            </div>
          )}

          {rev.isCurrent && has('M03') && p.canEdit && (
            <div className="card checks-card" id="risk-card">
              <h2>Risk assessment</h2>
              <p className="muted small">Rates this customer Low, Medium, High or Restricted from the answers on this page, the country risk table, payment mode, currency and the screening result. Before submission this is a preview; the official rating is made when the case is submitted.</p>
              <button className="primary" onClick={runRisk} disabled={busy === 'risk'}>{busy === 'risk' ? 'Assessing…' : 'Run Risk Assessment'}</button>
              {risk && riskStale && <div className="notice warn" style={{ marginTop: 14 }}>An answer has changed since this assessment was run, so the result below may be out of date. Run Risk Assessment again to refresh it.</div>}
              {risk && <div style={{ marginTop: 14, opacity: riskStale ? 0.55 : 1 }}><AssessmentView a={risk} canAssess={false} /></div>}
            </div>
          )}

          {p.canSubmit && rev.isCurrent && (
            <div className="card">
              <h2>Submit for approval</h2>
              <label className="f">Comment for the approver <span className="help">Optional. Shown to the approver and in the case audit trail.</span>
                <textarea value={submitComment} onChange={(e) => setSubmitComment(e.target.value)} maxLength={2000} /></label>
              <div className="row" style={{ marginTop: 10 }}>
                <button onClick={saveDraft} disabled={!dirty}>Save draft</button>
                <button className="primary" onClick={submit}>Submit for approval</button>
              </div>
              <p className="muted small" style={{ marginBottom: 0 }}>Once submitted, this revision and its documents are frozen.</p>
            </div>
          )}
        </div>

        <div className="sidecol">
          {editing && (
            <div className="card side-actions">
              <h2>Actions</h2>
              <form onSubmit={attach}>
                <h3 style={{ marginTop: 0 }}>Upload documents</h3>
                <label className="f">Category <span className="req">*</span>
                  <select value={upload.categoryId} onChange={(e) => setUpload({ categoryId: e.target.value })} required>
                    <option value="">Select…</option>{categories.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}
                  </select></label>
                <input type="file" ref={fileRef} multiple accept={meta.upload.extensions.join(',')} required style={{ marginTop: 10 }} onChange={(e) => choose(e.target.files)} />
                <div className="muted small" style={{ margin: '6px 0 10px' }}>PDF, JPG, PNG, Word and Excel files. Up to {MAX_FILES} files at a time, {kb(meta.upload.maxBytes)} each.{picked.length > 0 ? ` ${picked.length} selected.` : ''}</div>
                <button className="primary block" disabled={picked.length === 0 || !upload.categoryId}>{picked.length > 1 ? `Upload ${picked.length} documents` : 'Upload'}</button>
              </form>
              <ul className="doclist" aria-label="Documents uploaded">
                {d.documents.map((doc: any) => (
                  <li key={doc.id}>
                    <span className="doclist__name" title={doc.fileName}><b>{doc.refLabel}:</b> {doc.fileName}</span>
                    <span className="doclist__cat">{catLabel(doc.categoryId)}</span>
                    {doc.available && <a href={`/api/v1${base}/documents/${doc.id}/content`} target="_blank" rel="noreferrer">{doc.inline ? 'View' : 'Download'}</a>}
                  </li>
                ))}
                {d.documents.length === 0 && <li className="muted"><span>No documents uploaded yet.</span></li>}
              </ul>
              {me.roles.includes('CDD_MAKER') && has('M16') && (
                <div className="side-step">
                  <button className="primary block" onClick={autofill} disabled={busy === 'fill' || d.documents.length === 0} title="Reads the identity and company documents and fills the empty fields. Every value stays editable.">{busy === 'fill' ? 'Reading the documents…' : 'Fill from documents'}</button>
                  {d.documents.length === 0 && <div className="muted small">Upload a document first.</div>}
                </div>
              )}
              {has('M02') && (
                <div className="side-step">
                  <button className="primary block" onClick={runScreening} disabled={busy === 'screen'} title="UN, UAE, OFAC, EU and UK lists, internal watchlist and public adverse media.">{busy === 'screen' ? 'Screening… (can take a minute)' : 'Run Screening'}</button>
                </div>
              )}
              {has('M03') && rev.isCurrent && p.canEdit && (
                <div className="side-step">
                  <button className="primary block" onClick={async () => { await runRisk(); document.getElementById('risk-card')?.scrollIntoView({ behavior: 'smooth', block: 'start' }); }} disabled={busy === 'risk'} title="Rates the customer from the answers, the country risk table, payment mode, currency and the screening result.">{busy === 'risk' ? 'Assessing…' : 'Run Risk Assessment'}</button>
                </div>
              )}
              {rev.isCurrent && p.canEdit && (
                <div className="side-step">
                  <button className="block" onClick={runDedupe} disabled={busy === 'dedupe'} title="Checks whether this customer, or an owner or director on this case, is already held. A strong match puts the case under the existing customer number (CIF).">{busy === 'dedupe' ? 'Checking…' : 'Run Dedupe'}</button>
                  {dedupe && (
                    <div className="small" style={{ marginTop: 8 }}>
                      <div className={dedupe.merged ? 'hint' : 'hint warn'}>{dedupe.note}</div>
                      {dedupe.matches.map((m: any) => <div key={m.customerId} className="muted">{m.strength === 'STRONG' ? 'Match' : 'Possible'}: <b>{m.customerNumber}</b> {m.name}<div>{m.reasons.join('; ')}</div></div>)}
                      {dedupe.parties.map((p2: any, i: number) => <div key={i} className="muted">{p2.role ? `${p2.role} ` : ''}<b>{p2.name}</b> is already a customer: {p2.matches.map((m: any) => `${m.customerNumber} (${m.name})`).join(', ')}</div>)}
                    </div>
                  )}
                </div>
              )}
              {c.customerType === 'COMPANY' && has('M16') && (
                <div className="side-step">
                  <button className="block" onClick={generateStructure} disabled={busy === 'struct'}>{busy === 'struct' ? 'Drawing…' : structure ? 'Redraw the company structure' : 'Generate company structure'}</button>
                </div>
              )}
            </div>
          )}
          {(c.status === 'PENDING_APPROVAL' || c.status === 'APPROVED') && <CaseRiskCard customerId={c.id} status={c.status} />}
          {(p.canDecide || p.canAddNote) && rev.isCurrent && (
            <div className="card">
              <h2>Review decision</h2>
              <p className="muted small">Your decision applies to revision {rev.revisionNo} exactly as shown. The record of your decision notes how many of its {d.documents.length} document(s) you opened.</p>
              {p.canDecide && (
                <>
                  <label className="f">Comment <span className="help">Optional when approving; required to return or reject. Found an error in the data? Return it to the maker with a comment saying what to correct. Shown in the case audit trail.</span>
                    <textarea value={comment} onChange={(e) => setComment(e.target.value)} maxLength={2000} /></label>
                  <div className="row" style={{ marginTop: 10 }}>
                    <button className="ok" onClick={() => decide('approve')}>Approve</button>
                    <button className="warn" onClick={() => decide('return')} disabled={comment.trim().length < 3}>Return for amendment</button>
                    <button className="danger" onClick={() => decide('reject')} disabled={comment.trim().length < 3}>Reject</button>
                  </div>
                </>
              )}
              {p.canAddNote && (
                <div className="section">
                  <label className="f">Internal note <span className="help">Visible to reviewers and auditors only, not to the maker.</span>
                    <textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={2000} /></label>
                  <button style={{ marginTop: 8 }} disabled={!note.trim()} onClick={() => run(() => api('POST', `${base}/notes`, { text: note }), 'Note added.').then((r) => r && setNote(''))}>Add note</button>
                </div>
              )}
            </div>
          )}

        </div>
      </div>

      <div className="card">
        <h2>Case audit trail</h2>
        <div style={{ overflowX: 'auto' }}>
          <table>
            <thead><tr><th>Date and time</th><th>Action</th><th>By</th><th>Revision</th><th>Comment</th></tr></thead>
            <tbody>
              {(history ?? []).map((e, i) => (
                <tr key={i}>
                  <td className="nowrap">{fmt(e.at)}</td><td><b>{e.action}</b></td><td>{e.actor}</td><td>{e.revisionNo ?? '—'}</td>
                  <td style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>{e.comment || <span className="muted">—</span>}</td>
                </tr>
              ))}
              {history === null && <tr><td colSpan={5} className="muted">Loading…</td></tr>}
            </tbody>
          </table>
        </div>
      </div>
    </>
  );
}
