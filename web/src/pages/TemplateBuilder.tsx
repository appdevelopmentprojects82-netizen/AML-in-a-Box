import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, fmt, label } from '../api';
import type { DocCategoryDef, FieldDef, SectionDef, TemplateDefinition } from '../api';
import { ErrorNote, useSession } from '../App';
import { FormRenderer } from '../components/FormRenderer';
import type { Answers, ErrorMap } from '../components/FormRenderer';

const RISK_ROLE_LABEL: Record<string, string> = {
  NATIONALITY: 'Nationality (first / only)', SECOND_NATIONALITY: 'Second nationality (dual nationals)', RESIDENCE_COUNTRY: 'Country of residence',
  INCOME_TYPE: 'Source of income (salaried / self-employed)', SANCTIONED_FLOWS: 'Earns or remits money to/from a sanctioned country',
  PEP: 'Politically exposed person (PEP)', ADVERSE_NEWS: 'Adverse news about the customer', CASH_USE: 'Will use cash for part or all of the amount',
  PAYMENT_MODE: 'Mode of payment (options: cash, bank_transfer, cheque, card, virtual_asset, other)', CURRENCY: 'Currency of the payment', ORIGIN_BANK: 'Bank the money comes from',
  ORIGIN_COUNTRY: 'Country the money comes from', SANCTIONED_REGION: 'Involves a sanctioned region of Ukraine (Crimea, Donetsk, Luhansk…)',
};
const DATA_ROLE_LABEL: Record<string, string> = {
  FULL_NAME: 'Full name (as in the passport)', DATE_OF_BIRTH: 'Date of birth', PLACE_OF_BIRTH: 'Place of birth', PASSPORT_NUMBER: 'Passport number', PASSPORT_ISSUE_DATE: 'Passport issue date',
  PASSPORT_EXPIRY_DATE: 'Passport expiry date', NATIONAL_ID_NUMBER: 'National ID number (no dashes)', NATIONAL_ID_ISSUE_DATE: 'National ID issue date', NATIONAL_ID_EXPIRY_DATE: 'National ID expiry date',
  COMPANY_NAME: 'Company name', LICENCE_NUMBER: 'Licence / registration number', INCORPORATION_DATE: 'Incorporation date', BUSINESS_ACTIVITY: 'Business activity', ADDRESS: 'Address',
  OCCUPATION: 'Occupation', PHONE: 'Phone number', EMAIL: 'E-mail address', OWNERSHIP_STRUCTURE: 'Ownership structure (text)', PARTY_NAME: 'Owner / related party name',
};
const DATA_ROLE_FOR_TYPE: Record<string, string[]> = {
  text: ['FULL_NAME', 'PLACE_OF_BIRTH', 'PASSPORT_NUMBER', 'NATIONAL_ID_NUMBER', 'COMPANY_NAME', 'LICENCE_NUMBER', 'OCCUPATION', 'PHONE', 'EMAIL', 'PARTY_NAME'],
  longtext: ['ADDRESS', 'BUSINESS_ACTIVITY', 'OWNERSHIP_STRUCTURE'],
  date: ['DATE_OF_BIRTH', 'PASSPORT_ISSUE_DATE', 'PASSPORT_EXPIRY_DATE', 'NATIONAL_ID_ISSUE_DATE', 'NATIONAL_ID_EXPIRY_DATE', 'INCORPORATION_DATE'],
};
const RISK_ROLE_FOR_TYPE: Record<string, string[]> = {
  country: ['NATIONALITY', 'SECOND_NATIONALITY', 'RESIDENCE_COUNTRY', 'ORIGIN_COUNTRY'], select: ['INCOME_TYPE', 'PAYMENT_MODE'], yesno: ['SANCTIONED_FLOWS', 'PEP', 'ADVERSE_NEWS', 'CASH_USE', 'SANCTIONED_REGION'],
  currency: ['CURRENCY'], text: ['ORIGIN_BANK'],
};
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').replace(/^(\d)/, 'f_$1').slice(0, 40) || 'item';
const unique = (base: string, taken: string[]) => {
  let id = base;
  for (let i = 2; taken.includes(id); i++) id = `${base}_${i}`;
  return id;
};
const move = <T,>(list: T[], i: number, by: number): T[] => {
  const j = i + by;
  if (j < 0 || j >= list.length) return list;
  const next = [...list];
  [next[i], next[j]] = [next[j], next[i]];
  return next;
};
const optionsToText = (f: FieldDef) => (f.options ?? []).map((o) => `${o.value} | ${o.label}`).join('\n');
const textToOptions = (text: string) => text.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => {
  const [a, ...rest] = l.split('|');
  const lab = rest.join('|').trim();
  return lab ? { value: a.trim(), label: lab } : { value: slug(a), label: a.trim() };
});

function FieldEditor({ f, published, types, repeatable, onChange, onMove, onDelete }: {
  f: FieldDef; published: boolean; types: string[]; repeatable: boolean;
  onChange: (f: FieldDef) => void; onMove: (by: number) => void; onDelete: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [optText, setOptText] = useState(optionsToText(f));
  const hasOptions = f.type === 'select' || f.type === 'multiselect';
  const num = (v: string) => (v === '' ? undefined : Number(v));
  return (
    <div className="item">
      <div className="field-row">
        <input type="text" value={f.label} aria-label="Field label" onChange={(e) => onChange({ ...f, label: e.target.value })} />
        <select value={f.type} disabled={published} title={published ? 'The type of a published field cannot change' : ''} aria-label="Field type"
          onChange={(e) => onChange({ id: f.id, label: f.label, required: f.required, help: f.help, type: e.target.value, ...(['select', 'multiselect'].includes(e.target.value) ? { options: f.options ?? [] } : {}) })}>
          {types.map((t) => <option key={t} value={t}>{label(t)}</option>)}
        </select>
        <label className="check"><input type="checkbox" checked={f.required} onChange={(e) => onChange({ ...f, required: e.target.checked })} />Required</label>
        <span className="row">
          <button className="sm" onClick={() => onMove(-1)} title="Move up">↑</button>
          <button className="sm" onClick={() => onMove(1)} title="Move down">↓</button>
          <button className="sm" onClick={() => setOpen(!open)}>{open ? 'Less' : 'More'}</button>
          <button className="sm" onClick={onDelete} title="Remove from the next version. Answers already captured under earlier versions are kept.">Delete</button>
        </span>
      </div>
      <div className="small muted" style={{ marginTop: 4 }}>
        Field ID <code>{f.id}</code> (stable){f.deprecated ? ' · deprecated: hidden in new revisions' : ''}{f.showInList ? ' · shown in the CDD list' : ''}
        {hasOptions && (f.options ?? []).length === 0 ? <span className="err"> · add options under "More"</span> : ''}
      </div>
      {open && (
        <div className="grid2" style={{ marginTop: 10 }}>
          <label className="f" style={{ gridColumn: '1 / -1' }}>Help text<input type="text" value={f.help ?? ''} onChange={(e) => onChange({ ...f, help: e.target.value || undefined })} /></label>
          {(f.type === 'text' || f.type === 'longtext') && (
            <label className="f">Maximum length<input type="number" min={1} max={5000} value={f.maxLength ?? ''} onChange={(e) => onChange({ ...f, maxLength: num(e.target.value) })} /></label>
          )}
          {f.type === 'number' && (
            <>
              <label className="f">Minimum<input type="number" step="any" value={f.min ?? ''} onChange={(e) => onChange({ ...f, min: num(e.target.value) })} /></label>
              <label className="f">Maximum<input type="number" step="any" value={f.max ?? ''} onChange={(e) => onChange({ ...f, max: num(e.target.value) })} /></label>
            </>
          )}
          {hasOptions && (
            <label className="f" style={{ gridColumn: '1 / -1' }}>Options <span className="help">One per line, as "value | Label". A line without "|" gets a value generated from the label.</span>
              <textarea value={optText} onChange={(e) => setOptText(e.target.value)} onBlur={() => onChange({ ...f, options: textToOptions(optText) })} /></label>
          )}
          {!repeatable && RISK_ROLE_FOR_TYPE[f.type] && (
            <label className="f" style={{ gridColumn: '1 / -1' }}>Used by the risk assessment (M03)
              <span className="help">Tell the risk module what this answer means. Each role can be set on one field per form. {f.type === 'select' ? 'For an income-type field the option values must be salaried and/or self_employed.' : ''}</span>
              <select value={f.riskRole ?? ''} onChange={(e) => onChange({ ...f, riskRole: e.target.value || undefined })}>
                <option value="">Not used by the risk assessment</option>
                {RISK_ROLE_FOR_TYPE[f.type].map((r) => <option key={r} value={r}>{RISK_ROLE_LABEL[r]}</option>)}
              </select></label>
          )}
          {DATA_ROLE_FOR_TYPE[f.type] && (
            <label className="f" style={{ gridColumn: '1 / -1' }}>What this field holds (used to fill it from documents, in the 360 Customer View and in goAML reports)
              <select value={f.dataRole ?? ''} onChange={(e) => onChange({ ...f, dataRole: e.target.value || undefined })}>
                <option value="">Nothing special</option>
                {DATA_ROLE_FOR_TYPE[f.type].filter((r) => repeatable === (r === 'PARTY_NAME')).map((r) => <option key={r} value={r}>{DATA_ROLE_LABEL[r]}</option>)}
              </select></label>
          )}
          <label className="f">Show only when the field with this ID …<input type="text" value={f.showIf?.fieldId ?? ''} placeholder="e.g. business_sector"
            onChange={(e) => onChange({ ...f, showIf: e.target.value || f.showIf?.equals ? { fieldId: e.target.value, equals: f.showIf?.equals ?? '' } : undefined })} /></label>
          <label className="f">… has this value<input type="text" value={f.showIf?.equals ?? ''} placeholder="e.g. real_estate"
            onChange={(e) => onChange({ ...f, showIf: f.showIf?.fieldId || e.target.value ? { fieldId: f.showIf?.fieldId ?? '', equals: e.target.value } : undefined })} /></label>
          <div style={{ gridColumn: '1 / -1' }}>
            {f.type === 'text' && !repeatable && (
              <label className="check"><input type="checkbox" checked={!!f.showInList} onChange={(e) => onChange({ ...f, showInList: e.target.checked || undefined })} />Show in CDD list and make searchable</label>
            )}
            {f.type === 'date' && (
              <label className="check"><input type="checkbox" checked={!!f.noFuture} onChange={(e) => onChange({ ...f, noFuture: e.target.checked || undefined })} />Past dates only (no future dates, e.g. date of birth or incorporation)</label>
            )}
            {f.type === 'number' && (
              <label className="check"><input type="checkbox" checked={f.format === 'amount'} onChange={(e) => onChange({ ...f, format: e.target.checked ? 'amount' : undefined })} />Money amount (shown as 1,234,567.00)</label>
            )}
            <label className="check"><input type="checkbox" checked={!!f.deprecated} onChange={(e) => onChange({ ...f, deprecated: e.target.checked || undefined })} />Deprecated (keep the field ID but hide it from new revisions)</label>
          </div>
        </div>
      )}
    </div>
  );
}

export function TemplateBuilder() {
  const { orgId, templateId } = useParams();
  const { meta } = useSession();
  const base = `/master/organizations/${orgId}/cdd-templates/${templateId}`;
  const [t, setT] = useState<any>(null);
  const [def, setDef] = useState<TemplateDefinition>({ sections: [], documentCategories: [] });
  const [name, setName] = useState('');
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [msg, setMsg] = useState('');
  const [tab, setTab] = useState<'build' | 'preview' | 'versions'>('build');
  const [publishedDef, setPublishedDef] = useState<TemplateDefinition | null>(null);
  const [test, setTest] = useState<Answers>({});
  const [testErrors, setTestErrors] = useState<ErrorMap | null>(null);
  const [viewed, setViewed] = useState<{ version: number; definition: TemplateDefinition } | null>(null);
  const [newSection, setNewSection] = useState('');
  const [newCat, setNewCat] = useState('');
  const [newField, setNewField] = useState<Record<string, string>>({});

  const apply = useCallback(async (tpl: any) => {
    setT(tpl); setDef(tpl.draftDefinition); setName(tpl.name); setDirty(false);
    setPublishedDef(tpl.activeVersion ? (await api('GET', `${base}/versions/${tpl.activeVersion}`)).definition : null);
  }, [base]);
  useEffect(() => { api('GET', base).then(apply).catch(setError); }, [base, apply]);

  const change = (next: TemplateDefinition) => { setDef(next); setDirty(true); setMsg(''); };
  const setSection = (i: number, s: SectionDef) => change({ ...def, sections: def.sections.map((x, j) => (j === i ? s : x)) });
  const isPublishedField = (sid: string, fid: string) => !!publishedDef?.sections.find((s) => s.id === sid)?.fields.some((f) => f.id === fid);
  const isPublishedSection = (sid: string) => !!publishedDef?.sections.some((s) => s.id === sid);

  const save = async (): Promise<any | null> => {
    setError(null); setMsg('');
    try {
      const tpl = await api('PUT', `${base}/draft`, { definition: def, name, expectedDraftRev: t.draftRev });
      await apply(tpl);
      setMsg('Draft saved. It is not visible to the firm until you publish a new version.');
      return tpl;
    } catch (e) { setError(e); return null; }
  };
  const publish = async () => {
    const tpl = dirty ? await save() : t;
    if (!tpl) return;
    if (!window.confirm(`Publish version ${(tpl.activeVersion ?? 0) + 1}? New CDD records will use it. Existing records keep the version they were captured with.`)) return;
    setError(null);
    try {
      await apply(await api('POST', `${base}/publish`, { expectedDraftRev: tpl.draftRev }));
      setMsg('New version published.');
    } catch (e) { setError(e); }
  };
  const validateTest = async () => {
    const tpl = dirty ? await save() : t;
    if (!tpl) return;
    try {
      const r = await api('POST', `${base}/preview-validate`, { answers: test });
      setTestErrors(Object.fromEntries(r.errors.map((e: any) => [e.path, e.message])));
    } catch (e) { setError(e); }
  };

  if (!t) return <ErrorNote error={error} />;
  const docErrors = testErrors ? Object.entries(testErrors).filter(([p]) => p.startsWith('documents.')) : [];

  return (
    <>
      <div className="head">
        <div>
          <div className="small"><Link to="/master/organizations">Organizations</Link> / <Link to={`/master/organizations/${orgId}`}>Organization</Link> /</div>
          <h1>CDD form builder · {label(t.customerType)}</h1>
          <span className="muted">{t.activeVersion ? `Active version v${t.activeVersion}` : 'Nothing published yet'} · {t.hasUnpublishedChanges || dirty ? 'draft has unpublished changes' : 'draft matches the published version'}</span>
        </div>
        <div className="row">
          <button onClick={save} disabled={!dirty}>Save draft</button>
          <button className="primary" onClick={publish} disabled={!dirty && !t.hasUnpublishedChanges}>Publish new version</button>
        </div>
      </div>
      <ErrorNote error={error} />
      {msg && <div className="notice ok">{msg}</div>}
      <div className="row" style={{ marginBottom: 14 }}>
        {(['build', 'preview', 'versions'] as const).map((x) => (
          <button key={x} className={tab === x ? 'primary' : ''} onClick={() => setTab(x)}>{x === 'build' ? 'Build' : x === 'preview' ? 'Preview and test' : `Versions (${t.versions.length})`}</button>
        ))}
      </div>

      {tab === 'build' && (
        <>
          <div className="card">
            <label className="f">Template name<input type="text" value={name} onChange={(e) => { setName(e.target.value); setDirty(true); }} /></label>
            <p className="muted small" style={{ marginBottom: 0 }}>This builder defines structure only. It does not assert that any field list satisfies a legal requirement; the firm's approved CDD content must be confirmed separately.</p>
          </div>
          {def.sections.map((s, i) => (
            <div className="card" key={s.id}>
              <div className="spread" style={{ marginBottom: 10 }}>
                <label className="f" style={{ flex: 1 }}>Section title<input type="text" value={s.title} onChange={(e) => setSection(i, { ...s, title: e.target.value })} /></label>
                <span className="row">
                  <button className="sm" onClick={() => change({ ...def, sections: move(def.sections, i, -1) })}>↑</button>
                  <button className="sm" onClick={() => change({ ...def, sections: move(def.sections, i, 1) })}>↓</button>
                  <button className="sm" onClick={() => window.confirm(`Delete section "${s.title}" from the next version?`) && change({ ...def, sections: def.sections.filter((_, j) => j !== i) })}>Delete section</button>
                </span>
              </div>
              <div className="row small" style={{ marginBottom: 10 }}>
                <span className="muted">Section ID <code>{s.id}</code></span>
                <label className="check"><input type="checkbox" checked={s.repeatable} disabled={isPublishedSection(s.id)}
                  onChange={(e) => setSection(i, { ...s, repeatable: e.target.checked, fields: s.fields.map((f) => ({ ...f, showInList: undefined })) })} />
                  Repeatable (e.g. related parties){isPublishedSection(s.id) ? ' · fixed once published' : ''}</label>
                {s.repeatable && (
                  <>
                    <label>Min entries <input type="number" min={0} max={50} style={{ width: 70 }} value={s.minItems ?? ''} onChange={(e) => setSection(i, { ...s, minItems: e.target.value === '' ? undefined : Number(e.target.value) })} /></label>
                    <label>Max entries <input type="number" min={1} max={50} style={{ width: 70 }} value={s.maxItems ?? ''} onChange={(e) => setSection(i, { ...s, maxItems: e.target.value === '' ? undefined : Number(e.target.value) })} /></label>
                  </>
                )}
              </div>
              {s.fields.map((f, k) => (
                <FieldEditor key={f.id} f={f} types={meta.fieldTypes} repeatable={s.repeatable} published={isPublishedField(s.id, f.id)}
                  onChange={(nf) => setSection(i, { ...s, fields: s.fields.map((x, j) => (j === k ? nf : x)) })}
                  onMove={(by) => setSection(i, { ...s, fields: move(s.fields, k, by) })}
                  onDelete={() => setSection(i, { ...s, fields: s.fields.filter((_, j) => j !== k) })} />
              ))}
              <div className="row">
                <input type="text" placeholder="New field label" style={{ maxWidth: 320, marginTop: 0 }} value={newField[s.id] ?? ''} onChange={(e) => setNewField({ ...newField, [s.id]: e.target.value })} />
                <button disabled={!(newField[s.id] ?? '').trim()} onClick={() => {
                  const lab = newField[s.id].trim();
                  setSection(i, { ...s, fields: [...s.fields, { id: unique(slug(lab), s.fields.map((f) => f.id)), label: lab, type: 'text', required: false }] });
                  setNewField({ ...newField, [s.id]: '' });
                }}>+ Add field</button>
              </div>
            </div>
          ))}
          <div className="card">
            <div className="row">
              <input type="text" placeholder="New section title" style={{ maxWidth: 320, marginTop: 0 }} value={newSection} onChange={(e) => setNewSection(e.target.value)} />
              <button disabled={!newSection.trim()} onClick={() => {
                change({ ...def, sections: [...def.sections, { id: unique(slug(newSection), def.sections.map((s) => s.id)), title: newSection.trim(), repeatable: false, fields: [] }] });
                setNewSection('');
              }}>+ Add section</button>
            </div>
          </div>
          <div className="card">
            <h2>Document categories</h2>
            {def.documentCategories.map((c, i) => {
              const setCat = (n: DocCategoryDef) => change({ ...def, documentCategories: def.documentCategories.map((x, j) => (j === i ? n : x)) });
              return (
                <div className="row" key={c.id} style={{ marginBottom: 8 }}>
                  <input type="text" style={{ maxWidth: 300, marginTop: 0 }} value={c.label} onChange={(e) => setCat({ ...c, label: e.target.value })} />
                  <code>{c.id}</code>
                  <label className="check"><input type="checkbox" checked={c.required} onChange={(e) => setCat({ ...c, required: e.target.checked })} />At least one required to submit</label>
                  <label className="check"><input type="checkbox" checked={!!c.deprecated} onChange={(e) => setCat({ ...c, deprecated: e.target.checked || undefined })} />Deprecated</label>
                  <button className="sm" onClick={() => change({ ...def, documentCategories: def.documentCategories.filter((_, j) => j !== i) })}>Delete</button>
                </div>
              );
            })}
            <div className="row">
              <input type="text" placeholder="New category label" style={{ maxWidth: 300, marginTop: 0 }} value={newCat} onChange={(e) => setNewCat(e.target.value)} />
              <button disabled={!newCat.trim()} onClick={() => {
                change({ ...def, documentCategories: [...def.documentCategories, { id: unique(slug(newCat), def.documentCategories.map((c) => c.id)), label: newCat.trim(), required: false }] });
                setNewCat('');
              }}>+ Add category</button>
            </div>
          </div>
        </>
      )}

      {tab === 'preview' && (
        <div className="card">
          <div className="notice info">This is how a maker will see the draft form. Type synthetic test values and press "Validate test data" to run the real submission rules. Nothing entered here is stored.</div>
          <FormRenderer definition={def} answers={test} onChange={(a) => { setTest(a); setTestErrors(null); }} errors={testErrors ?? {}} countries={meta.countries} />
          <div className="section">
            <button className="primary" onClick={validateTest}>Validate test data</button>
            {testErrors && Object.keys(testErrors).length - docErrors.length === 0 && <span className="badge APPROVED" style={{ marginLeft: 10 }}>All field rules pass</span>}
            {testErrors && Object.keys(testErrors).length - docErrors.length > 0 && <span className="badge REJECTED" style={{ marginLeft: 10 }}>{Object.keys(testErrors).length - docErrors.length} field error(s) shown above</span>}
            {docErrors.length > 0 && <div className="muted small" style={{ marginTop: 8 }}>Document rules a real submission must also meet: {docErrors.map(([, m]) => m).join(' ')}</div>}
          </div>
        </div>
      )}

      {tab === 'versions' && (
        <div className="card">
          <p className="muted small">Published versions are immutable. Every CDD revision stays linked to the exact version it was captured with.</p>
          <table>
            <thead><tr><th>Version</th><th>Published</th><th>By</th><th /></tr></thead>
            <tbody>
              {t.versions.map((v: any) => (
                <tr key={v.version}><td>v{v.version}{v.version === t.activeVersion ? ' (active)' : ''}</td><td>{fmt(v.publishedAt)}</td><td>{v.publishedBy}</td>
                  <td className="right"><button className="sm" onClick={async () => setViewed(await api('GET', `${base}/versions/${v.version}`))}>View</button></td></tr>
              ))}
              {t.versions.length === 0 && <tr><td colSpan={4} className="muted">Nothing published yet.</td></tr>}
            </tbody>
          </table>
          {viewed && (
            <div className="section">
              <h3>Version v{viewed.version} (read-only)</h3>
              <fieldset disabled style={{ border: 0, padding: 0, margin: 0 }}>
                <FormRenderer definition={viewed.definition} answers={{}} countries={meta.countries} />
              </fieldset>
              <p className="small muted">Document categories: {viewed.definition.documentCategories.map((c) => `${c.label}${c.required ? ' (required)' : ''}`).join(', ') || 'none'}</p>
            </div>
          )}
        </div>
      )}
    </>
  );
}
