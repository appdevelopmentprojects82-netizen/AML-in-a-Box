import { useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { ApiError, api, fmt, label } from '../api';
import type { TemplateDefinition } from '../api';
import { ErrorNote, useSession } from '../App';
import { DateInput, FormRenderer, newItemId } from '../components/FormRenderer';
import { Organogram } from '../components/Organogram';
import { ScreeningResult } from './Sanctions';
import { AssessmentView, CaseRiskCard } from './Risk';
import type { Answers, ErrorMap } from '../components/FormRenderer';

const kb = (n: number) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

/** Related parties (entries of repeatable sections) a document can be linked to. */
function partiesOf(def: TemplateDefinition, answers: Answers) {
  const out: { ref: string; name: string }[] = [];
  for (const s of def.sections.filter((x) => x.repeatable)) {
    const first = s.fields.find((f) => f.type === 'text');
    (Array.isArray(answers[s.id]) ? answers[s.id] : []).forEach((item: any, i: number) => {
      if (item?._id) out.push({ ref: `${s.id}:${item._id}`, name: (first && item[first.id]) || `${s.title} entry ${i + 1}` });
    });
  }
  return out;
}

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
  const [upload, setUpload] = useState({ categoryId: '', docType: '', partyRef: '', documentDate: '' });
  const [hints, setHints] = useState<Record<string, { confidence: number; warnings: string[]; source: string; verified: boolean }>>({});
  const [fill, setFill] = useState<any>(null);
  const [screen, setScreen] = useState<any>(null);
  const [risk, setRisk] = useState<any>(null);
  const [busy, setBusy] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);

  const apply = useCallback((detail: any) => {
    setD(detail); setAnswers(detail.revision.answers); setDirty(false);
    api('GET', `/firm/cdd/${detail.customer.id}/history`).then(setHistory).catch(() => setHistory([]));
  }, []);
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
    if (!window.confirm('Submit for approval? The submitted revision is frozen and cannot be edited.')) return;
    const r = await run(() => api('POST', `${base}/submit`, { expectedRowVersion: rowVersion, comment: submitComment.trim() }), 'Submitted for approval.');
    if (r) setSubmitComment('');
  };
  const attach = async (e: FormEvent) => {
    e.preventDefault();
    const file = fileRef.current?.files?.[0];
    if (!file) return;
    if (dirty && !(await saveDraft())) return;
    const form = new FormData();
    form.set('categoryId', upload.categoryId);
    if (upload.docType) form.set('docType', upload.docType);
    if (upload.partyRef) form.set('partyRef', upload.partyRef);
    if (upload.documentDate) form.set('documentDate', upload.documentDate);
    form.set('file', file);
    const r = await run(() => api('POST', `${base}/documents`, form), 'Document attached.');
    if (r && fileRef.current) { fileRef.current.value = ''; setUpload({ categoryId: '', docType: '', partyRef: '', documentDate: '' }); }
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
      const newHints: typeof hints = {}; let filled = 0; let kept = 0;
      for (const sg of r.suggestions) {
        const cur = next[sg.sectionId]?.[sg.fieldId];
        if (cur !== undefined && cur !== null && cur !== '') { kept++; continue; }
        next[sg.sectionId] = { ...(next[sg.sectionId] ?? {}), [sg.fieldId]: sg.value };
        newHints[`${sg.sectionId}.${sg.fieldId}`] = { confidence: sg.confidence, warnings: sg.warnings, source: sg.source, verified: sg.verifiedByMrz };
        filled++;
      }
      let added = 0;
      const partySection = def.sections.find((x) => x.repeatable && x.fields.some((f) => f.dataRole === 'PARTY_NAME'));
      if (partySection && r.parties.length) {
        const nameF = partySection.fields.find((f) => f.dataRole === 'PARTY_NAME')!.id;
        const pctF = partySection.fields.find((f) => f.riskRole === 'PARTY_PERCENT')?.id;
        const natF = partySection.fields.find((f) => f.riskRole === 'PARTY_NATIONALITY')?.id;
        const existing: any[] = (Array.isArray(next[partySection.id]) ? next[partySection.id] : []).filter((it: any) => it && Object.keys(it).some((k) => k !== '_id' && it[k] !== '' && it[k] != null));
        for (const p of r.parties) {
          if (existing.some((it) => String(it[nameF] ?? '').toLowerCase() === p.name.toLowerCase())) continue;
          const item: any = { _id: newItemId(), [nameF]: p.name };
          if (pctF && p.percent !== null) item[pctF] = p.percent;
          if (natF && p.nationality) item[natF] = p.nationality;
          if (!item.party_role && partySection.fields.some((f) => f.id === 'party_role')) item.party_role = p.percent !== null && p.percent >= 25 ? 'ubo' : 'shareholder';
          existing.push(item); added++;
        }
        next[partySection.id] = existing;
      }
      setAnswers(next); setDirty(true); setHints(newHints); setFill(r);
      setMsg(`Filled ${filled} field(s)${added ? ` and added ${added} owner(s)` : ''} from the documents${kept ? `; ${kept} field(s) you had already filled were left alone` : ''}. Check every highlighted value against the document, then save.`);
    } catch (e) { fail(e); } finally { setBusy(''); }
  };
  const runScreening = async () => {
    setError(null); setMsg(''); setBusy('screen');
    try {
      if (dirty && !(await saveDraft())) return;
      const r = await api('POST', '/firm/sanctions/screen-customer', { customerId: c.id });
      setScreen(r);
    } catch (e) { fail(e); } finally { setBusy(''); }
  };
  const runRisk = async () => {
    setError(null); setMsg(''); setBusy('risk');
    try {
      if (dirty && !(await saveDraft())) return;
      const r = await api('POST', `/firm/risk/customers/${c.id}/assess`, {});
      setRisk(r);
      if (!r.created) setMsg('Nothing has changed since the last assessment, so the result below is the current one.');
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
      {editing && (
        <div className="notice warn">
          <b>Privacy notice.</b> This is a prototype for synthetic test data. Do not enter real personal data or attach real identity documents.
          Form values are stored in the application database on the machine running this system.
        </div>
      )}

      <div className="cols">
        <div>
          <div className="card">
            <FormRenderer definition={def} answers={editing ? answers : rev.answers} readOnly={!editing} errors={fieldErrors} countries={meta.countries}
              documents={d.documents} hints={hints} onChange={(a) => { setAnswers(a); setDirty(true); setMsg(''); }} />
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
                    <td style={{ wordBreak: 'break-word' }}>{doc.fileName}<div className="muted small">{kb(doc.sizeBytes)}{doc.documentDate ? ` · dated ${doc.documentDate}` : ''} · SHA-256 {doc.sha256.slice(0, 12)}…</div></td>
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
            {editing && (
              <form className="section" onSubmit={attach}>
                <h3>Upload a document</h3>
                <div className="grid3">
                  <label className="f">Category <span className="req">*</span>
                    <select value={upload.categoryId} onChange={(e) => setUpload({ ...upload, categoryId: e.target.value, docType: '' })} required>
                      <option value="">Select…</option>{categories.map((x) => <option key={x.id} value={x.id}>{x.label}{x.required ? ' (required)' : ''}</option>)}
                    </select></label>
                  {typesOf(upload.categoryId).length > 0 && (
                    <label className="f">Type of document <span className="req">*</span>
                      <select value={upload.docType} onChange={(e) => setUpload({ ...upload, docType: e.target.value })} required>
                        <option value="">Select…</option>{typesOf(upload.categoryId).map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}
                      </select></label>
                  )}
                  <label className="f">Related party
                    <select value={upload.partyRef} onChange={(e) => setUpload({ ...upload, partyRef: e.target.value })}>
                      <option value="">The customer</option>{parties.map((x) => <option key={x.ref} value={x.ref}>{x.name}</option>)}
                    </select></label>
                  <label className="f">Document date<DateInput value={upload.documentDate} set={(v) => setUpload({ ...upload, documentDate: v })} noFuture /></label>
                </div>
                <div className="row" style={{ marginTop: 10 }}>
                  <input type="file" ref={fileRef} accept={meta.upload.extensions.join(',')} required style={{ flex: 1 }}
                    onDragOver={(e) => e.preventDefault()} />
                  <button className="primary">Upload</button>
                </div>
                <div className="muted small">Choose a file or drop it on the control. Accepted: {meta.upload.extensions.join(', ')} up to {kb(meta.upload.maxBytes)}. Files are not scanned for malware in this prototype.</div>
              </form>
            )}
          </div>

          {editing && me.roles.includes('CDD_MAKER') && has('M16') && (
            <div className="card checks-card">
              <h2>Fill from the documents</h2>
              <p className="muted small">Reads the identity and company documents you uploaded and fills the <b>empty</b> fields: name as per passport, date of birth, passport and ID numbers and dates, place of birth, nationality, company name, owners with their percentage and the ownership structure. Passport numbers and dates are checked against the passport's own check digits. Nothing is final: every value stays editable, and anything the reader was unsure about is marked.</p>
              <button className="primary" onClick={autofill} disabled={busy === 'fill' || d.documents.length === 0}>{busy === 'fill' ? 'Reading the documents…' : 'Fill from documents'}</button>
              {d.documents.length === 0 && <span className="muted small"> Upload a document first.</span>}
              {fill && fill.links.length > 0 && <><h3 style={{ marginTop: 16 }}>Ownership structure found in the documents</h3><Organogram links={fill.links} /></>}
              {fill && fill.warnings.map((w: string, i: number) => <div className="hint warn" key={i}>⚠ {w}</div>)}
            </div>
          )}

          {rev.isCurrent && has('M02') && p.canEdit && (
            <div className="card checks-card">
              <h2>Screening</h2>
              <p className="muted small">Checks the customer's name and the owners against the UN, UAE, OFAC, EU and UK lists, and searches public adverse media for financial crime and sanctions.</p>
              <button className="primary" onClick={runScreening} disabled={busy === 'screen'}>{busy === 'screen' ? 'Screening… (can take a minute)' : 'Run Screening'}</button>
              {screen && <div style={{ marginTop: 14 }}><ScreeningResult d={screen} canDecide={me.roles.some((x) => ['CDD_MAKER', 'CDD_CHECKER', 'COMPLIANCE_OFFICER'].includes(x))} onChanged={setScreen} /></div>}
            </div>
          )}

          {rev.isCurrent && has('M03') && p.canEdit && (
            <div className="card checks-card">
              <h2>Risk assessment</h2>
              <p className="muted small">Rates this customer Low, Medium, High or Restricted from the answers on this page, the country risk table, payment mode, currency and the screening result. Before submission this is a preview; the official rating is made when the case is submitted.</p>
              <button className="primary" onClick={runRisk} disabled={busy === 'risk'}>{busy === 'risk' ? 'Assessing…' : 'Run Risk Assessment'}</button>
              {risk && <div style={{ marginTop: 14 }}><AssessmentView a={risk} canAssess={false} /></div>}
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

        <div>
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

          <div className="card">
            <h2>Approval</h2>
            {d.approval.steps.length === 0 && <div className="muted">The approval route is assigned when the record is submitted, from its risk rating.</div>}
            {d.approval.routeReason && <div className="small muted" style={{ marginBottom: 8 }}>{d.approval.routeReason}</div>}
            {d.approval.steps.map((s: any, i: number) => (
              <div key={i} style={{ marginBottom: 6 }}>
                <b>Level {i + 1}</b>: {s.roles.map(label).join(' or ')}{' '}
                {d.approval.currentLevel === i + 1 && <span className="badge PENDING">Awaiting decision</span>}
              </div>
            ))}
            <div className="section timeline">
              <h3>Decisions</h3>
              {d.decisions.length === 0 && <div className="muted">No decisions yet.</div>}
              {d.decisions.map((x: any) => (
                <div key={x.id}>
                  <span className={`badge ${x.decision}`}>{label(x.decision)}</span> revision {x.revisionNo}, level {x.level}
                  <div className="small">{x.actor} · {fmt(x.decidedAt)} · opened {x.documentsOpened} of {x.documentsTotal} document(s)</div>
                  {x.comment && <div style={{ whiteSpace: 'pre-wrap' }}>{x.comment}</div>}
                </div>
              ))}
            </div>
            {d.notes && d.notes.length > 0 && (
              <div className="section timeline">
                <h3>Internal reviewer notes</h3>
                {d.notes.map((n: any) => <div key={n.id}><div className="small muted">{n.actor} · {fmt(n.createdAt)} · revision {n.revisionNo}</div><div style={{ whiteSpace: 'pre-wrap' }}>{n.text}</div></div>)}
              </div>
            )}
          </div>

          <div className="card">
            <h2>Revisions</h2>
            <table>
              <tbody>
                {d.revisions.map((r: any) => (
                  <tr key={r.id} style={r.id === rev.id ? { background: '#f1f6ff' } : undefined}>
                    <td><button className="link" onClick={() => setParams(r.id === c.currentRevisionId ? {} : { revisionId: r.id })}>Revision {r.revisionNo}</button>
                      <div className="muted small">{r.maker} · template v{r.templateVersion} · {fmt(r.submittedAt ?? r.createdAt)}</div></td>
                    <td className="right"><span className={`badge ${r.state}`}>{label(r.state)}</span>{r.id === c.approvedRevisionId ? <div className="small muted">approved snapshot</div> : null}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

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
