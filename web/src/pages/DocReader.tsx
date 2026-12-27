import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, download } from '../api';
import { ErrorNote, useSession } from '../App';
import { Organogram } from '../components/Organogram';
import { CreateCddButton } from '../components/CreateCddButton';
import type { PrefillParty } from '../components/CreateCddButton';
import { StructureEditor } from '../components/StructureEditor';
import type { TreeNode } from '../components/StructureEditor';

const LABELS: Record<string, string> = {
  fullName: 'Name as per passport / ID', dateOfBirth: 'Date of birth', placeOfBirth: 'Place of birth', nationality: 'Nationality', passportNumber: 'Passport number',
  passportIssueDate: 'Passport issue date', passportExpiryDate: 'Passport expiry date', nationalIdNumber: 'National ID number (no dashes)', nationalIdIssueDate: 'National ID issue date',
  nationalIdExpiryDate: 'National ID expiry date', address: 'Address', companyName: 'Company name', licenceNumber: 'Licence / registration number', incorporationDate: 'Incorporation date', businessActivity: 'Business activity', jurisdiction: 'Country / jurisdiction of incorporation',
};
const COMPANY_KEYS = new Set(['companyName', 'licenceNumber', 'incorporationDate', 'businessActivity', 'jurisdiction']);
const DOC_TEXT: Record<string, string> = {
  passport: 'a passport', emirates_id: 'an Emirates ID', national_id: 'a national ID', residence_visa: 'a residence visa', work_permit: 'a work permit', green_card: 'a green card', trade_license: 'a trade licence',
  certificate_of_incorporation: 'a certificate of incorporation', certificate_of_incumbency: 'a certificate of incumbency', good_standing_certificate: 'a certificate of good standing', moa_aoa: 'a memorandum / articles of association',
  share_certificate: 'a share certificate', register_of_members: 'a register of members', register_of_directors: 'a register of directors', registry_extract: 'a company-registry page or extract', bank_statement: 'a bank statement', financial_statement: 'a financial statement', other: 'another kind of document',
};
const ROLES = ['Director', 'Secretary', 'Manager', 'Authorised signatory', 'Partner', 'Registered agent', 'Other'];
const ROLE_OF_KEY: Record<string, string> = {
  fullName: 'FULL_NAME', dateOfBirth: 'DATE_OF_BIRTH', placeOfBirth: 'PLACE_OF_BIRTH', nationality: 'NATIONALITY', passportNumber: 'PASSPORT_NUMBER', passportIssueDate: 'PASSPORT_ISSUE_DATE',
  passportExpiryDate: 'PASSPORT_EXPIRY_DATE', nationalIdNumber: 'NATIONAL_ID_NUMBER', nationalIdIssueDate: 'NATIONAL_ID_ISSUE_DATE', nationalIdExpiryDate: 'NATIONAL_ID_EXPIRY_DATE', address: 'ADDRESS',
  companyName: 'COMPANY_NAME', licenceNumber: 'LICENCE_NUMBER', incorporationDate: 'INCORPORATION_DATE', businessActivity: 'BUSINESS_ACTIVITY', jurisdiction: 'NATIONALITY',
};
const DATE_KEYS = new Set(['dateOfBirth', 'passportIssueDate', 'passportExpiryDate', 'nationalIdIssueDate', 'nationalIdExpiryDate', 'incorporationDate']);
interface Row { key: string; label: string; value: string; original: string; confidence: number | null; warnings: string[]; source: string; verified: boolean }

/** M16: read several documents, review and change what was read, then make a PDF. Nothing is stored. */
export function DocReaderPage() {
  const { modules } = useSession();
  const enabled = !!modules.find((m) => m.id === 'M16')?.enabled;
  const [status, setStatus] = useState<any>(null);
  const [files, setFiles] = useState<File[]>([]);
  const [rows, setRows] = useState<Row[]>([]);
  const [subjectType, setSubjectType] = useState<'INDIVIDUAL' | 'COMPANY'>('INDIVIDUAL');
  const [readType, setReadType] = useState<'INDIVIDUAL' | 'COMPANY'>('INDIVIDUAL');
  const [owners, setOwners] = useState<{ name: string; percent: string; nationality: string; kind: string | null; roles: string[]; percentText: string }[]>([]);
  const [officers, setOfficers] = useState<{ name: string; role: string; nationality: string; kind: string | null }[]>([]);
  const [hasCorporateDocs, setHasCorporateDocs] = useState(false);
  const [structure, setStructure] = useState<{ nodes: TreeNode[]; missing: string[] } | null>(null);
  const [structBusy, setStructBusy] = useState(false);
  const [links, setLinks] = useState<{ owner: string; owned: string; percent: number | null }[]>([]);
  const [docs, setDocs] = useState<any[]>([]);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [screening, setScreening] = useState(false);
  const navigate = useNavigate();
  const fileRef = useRef<HTMLInputElement>(null);
  useEffect(() => { if (enabled) api('GET', '/firm/doc-reader/status').then(setStatus).catch(setError); }, [enabled]);
  const head = <div className="head"><div><h1>Document Reader</h1></div></div>;
  if (!enabled) return <>{head}<div className="notice info">This module is not enabled for your firm.</div></>;

  const read = async (e: FormEvent) => {
    e.preventDefault(); setError(null); setBusy(true); setDone(false); setStructure(null);
    try {
      const form = new FormData(); form.append('subjectType', subjectType); files.forEach((f) => form.append('files', f));
      const r = await api('POST', '/firm/doc-reader/extract', form);
      setRows(r.fields.map((f: any) => ({ key: f.key, label: LABELS[f.key] ?? f.key, value: f.value, original: f.value, confidence: f.confidence, warnings: f.warnings, source: f.source, verified: f.verifiedByMrz })));
      setOwners(r.owners.map((o: any) => ({ name: o.name, percent: o.percent === null ? '' : String(o.percent), nationality: o.nationality ?? '', kind: o.kind ?? null, roles: o.roles ?? [], percentText: o.percentText ?? '' })));
      setOfficers((r.officers ?? []).map((o: any) => ({ name: o.name, role: o.role, nationality: o.nationality ?? '', kind: o.kind ?? null })));
      setHasCorporateDocs(!!r.hasCorporateDocs); setReadType(subjectType);
      setLinks(r.links); setDocs(r.documents); setWarnings(r.warnings); setDone(true);
    } catch (err) { setError(err); } finally { setBusy(false); }
  };
  const valueOf = (k: string) => rows.find((r) => r.key === k)?.value ?? '';
  /** Screens the name read from the documents (and its passport / ID numbers) and opens the result. Nothing is saved to a case. */
  const runScreening = async () => {
    setError(null);
    const isCompany = readType === 'COMPANY';
    const name = (isCompany ? valueOf('companyName') : valueOf('fullName')).trim();
    if (name.length < 2) { setError({ message: 'No name was read from the documents. Type the name in the details below, then run the screening.' }); return; }
    const year = /^\d{4}/.exec(valueOf('dateOfBirth'))?.[0];
    const extra = [valueOf('placeOfBirth') && `born in ${valueOf('placeOfBirth')}`, valueOf('occupation') && `occupation: ${valueOf('occupation')}`].filter(Boolean).join('; ');
    setScreening(true);
    try {
      const r = await api('POST', '/firm/sanctions/screen', {
        name, subjectType: isCompany ? 'ENTITY' : 'INDIVIDUAL', ...(!isCompany && year ? { birthYear: Number(year) } : {}),
        nationality: isCompany ? valueOf('jurisdiction') : valueOf('nationality'),
        passportNos: [valueOf('passportNumber'), isCompany ? valueOf('licenceNumber') : ''].filter(Boolean), nationalIds: [valueOf('nationalIdNumber')].filter(Boolean),
        additionalInfo: extra,
      });
      navigate(`/screening/results/${r.id}`);
    } catch (err) { setError(err); } finally { setScreening(false); }
  };
  const structurePayload = () => ({
    companyName: valueOf('companyName'), jurisdiction: valueOf('jurisdiction'),
    owners: owners.filter((o) => o.name.trim()).map((o) => ({ name: o.name, percent: o.percent === '' ? null : Number(o.percent), percentText: o.percentText, nationality: o.nationality, kind: o.kind, roles: o.roles })),
    officers: officers.filter((o) => o.name.trim()), links,
  });
  const generateStructure = async () => {
    setError(null); setStructBusy(true);
    try { setStructure(await api('POST', '/firm/doc-reader/structure', structurePayload())); } catch (err) { setError(err); } finally { setStructBusy(false); }
  };
  const pdf = () => {
    setError(null);
    download('POST', '/firm/doc-reader/pdf', {
      fields: rows.filter((r) => r.value.trim()).map((r) => ({ label: r.label, value: r.value, confidence: r.confidence, edited: r.value !== r.original, warnings: r.warnings })),
      owners: owners.filter((o) => o.name.trim()).map((o) => ({ name: o.name, percent: o.percent === '' ? null : Number(o.percent), nationality: o.nationality })),
      links, sources: docs.map((d) => d.fileName),
      ...(structure ? { ...structurePayload(), structureNodes: structure.nodes, structureMissing: structure.missing } : {}),
    }, 'document-reader-report.pdf').catch(setError);
  };
  const cddFields = () => {
    const out: Record<string, string> = {};
    for (const r of rows) {
      const role = ROLE_OF_KEY[r.key];
      if (!r.value.trim() || !role) continue;
      if (readType === 'COMPANY' ? ['fullName', 'dateOfBirth', 'placeOfBirth', 'nationality', 'passportNumber', 'passportIssueDate', 'passportExpiryDate'].includes(r.key) : COMPANY_KEYS.has(r.key)) continue;
      out[role] = r.value.trim();
    }
    return out;
  };
  const cddParties = (): PrefillParty[] => {
    if (readType !== 'COMPANY') return [];
    const seen = new Set<string>();
    const list: PrefillParty[] = [];
    for (const o of owners) if (o.name.trim() && !seen.has(o.name.trim().toLowerCase())) { seen.add(o.name.trim().toLowerCase()); list.push({ name: o.name.trim(), role: 'ubo', percent: o.percent === '' ? null : Number(o.percent), nationality: o.nationality || null }); }
    for (const o of officers) if (o.name.trim() && !seen.has(o.name.trim().toLowerCase())) { seen.add(o.name.trim().toLowerCase()); list.push({ name: o.name.trim(), role: o.role === 'Director' ? 'director' : 'signatory', percent: null, nationality: o.nationality || null }); }
    return list;
  };
  const setRow = (i: number, v: string) => setRows(rows.map((r, j) => (j === i ? { ...r, value: v } : r)));
  const missingKeys = Object.keys(LABELS).filter((k) => !rows.some((r) => r.key === k) && (readType === 'COMPANY' || !COMPANY_KEYS.has(k)));

  return (
    <>
      {head}
      {status && !status.ai.configured && <div className="notice warn"><b>Reading is switched off.</b> {status.ai.note}</div>}
      <ErrorNote error={error} />
      <form className="card" onSubmit={read}>
        <h2>1 · Choose the documents</h2>
        <label className="f" style={{ maxWidth: 320 }}>These documents are for
          <select value={subjectType} onChange={(e) => setSubjectType(e.target.value as 'INDIVIDUAL' | 'COMPANY')}>
            <option value="INDIVIDUAL">An individual (passport, ID, visa …)</option>
            <option value="COMPANY">A company (licence, incorporation, MoA, share certificates …)</option>
          </select></label>
        <input type="file" ref={fileRef} multiple accept=".pdf,.jpg,.jpeg,.png" onChange={(e) => setFiles(Array.from(e.target.files ?? []))} required />
        <p className="muted small">Up to {status?.maxFiles ?? 10} files (PDF, JPG, PNG, screenshots too). The reader works out what each document is by itself. {files.length > 0 && <b>{files.length} chosen.</b>}</p>
        <button className="primary" disabled={busy || files.length === 0 || (status && !status.ai.configured)}>{busy ? 'Reading… this can take a minute' : 'Read the documents'}</button>
      </form>

      {done && (
        <>
          <div className="card" style={{ background: 'var(--navy, #0b2545)', color: '#fff' }}>
            <div className="spread">
              <div><b>{readType === 'COMPANY' ? 'Company' : 'Individual'} documents read.</b> <span style={{ opacity: .85 }}>Start the {readType === 'COMPANY' ? 'company' : 'individual'} CDD with these details. You can still change everything in the CDD.</span></div>
              <div className="row"><button className="gold" type="button" disabled={screening} onClick={runScreening}>{screening ? 'Screening… this can take a minute' : 'Run screening'}</button> <CreateCddButton source="DOCUMENT_READER" className="gold" customerType={readType} fields={cddFields()} parties={cddParties()} /></div>
            </div>
          </div>
          <div className="card">
            <h2>2 · Check and correct the details</h2>
            <p className="muted small">Every value can be changed. Values the reader was unsure about are marked. A passport number, date of birth and expiry date that agree with the passport's check digits show a tick.</p>
            {docs.map((d, i) => <div key={i} className={`small ${d.readable ? 'muted' : 'err'}`}>{d.fileName}: {d.readable ? `read as ${d.documentType ? (DOC_TEXT[d.documentType] ?? d.documentType.replace(/_/g, ' ')) : 'a document'}` : d.warnings.join(' ')}</div>)}
            {warnings.filter((w) => !docs.some((d) => !d.readable && w.startsWith(d.fileName))).map((w, i) => <div className="hint warn" key={i}>⚠ {w}</div>)}
            <div className="grid2" style={{ marginTop: 12 }}>
              {rows.map((r, i) => (
                <div key={r.key}>
                  <label className="f">{r.label}
                    <input type={DATE_KEYS.has(r.key) ? 'date' : 'text'} value={r.value} onChange={(e) => setRow(i, r.key === 'nationalIdNumber' ? e.target.value.replace(/[\s-]/g, '') : e.target.value)} /></label>
                  <div className={`hint${r.warnings.length || (r.confidence ?? 1) < 0.8 ? ' warn' : ''}`}>
                    {r.verified ? '✓ Confirmed by the passport check digits · ' : r.confidence !== null ? `${Math.round(r.confidence * 100)}% sure · ` : ''}from {r.source}{r.value !== r.original && ' · edited by you'}
                    {r.warnings.map((w, k) => <div key={k}>⚠ {w}</div>)}
                  </div>
                </div>
              ))}
            </div>
            {rows.length === 0 && <div className="notice warn">Nothing could be read from these documents.</div>}
            {missingKeys.length > 0 && rows.length > 0 && <p className="muted small" style={{ marginBottom: 0 }}>Not found: {missingKeys.map((k) => LABELS[k]).join(', ')}.</p>}
          </div>

          {readType === 'COMPANY' && (
            <div className="card">
              <h2>Owners and beneficial owners</h2>
              <table>
                <thead><tr><th>Name</th><th style={{ width: 120 }}>Ownership %</th><th>Nationality</th><th /></tr></thead>
                <tbody>
                  {owners.map((o, i) => (
                    <tr key={i}>
                      <td><input type="text" value={o.name} onChange={(e) => setOwners(owners.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} /></td>
                      <td><input type="number" min={0} max={100} step="0.01" value={o.percent} placeholder={o.percentText} onChange={(e) => setOwners(owners.map((x, j) => (j === i ? { ...x, percent: e.target.value } : x)))} /></td>
                      <td><input type="text" value={o.nationality} onChange={(e) => setOwners(owners.map((x, j) => (j === i ? { ...x, nationality: e.target.value } : x)))} /></td>
                      <td><button className="sm" type="button" onClick={() => setOwners(owners.filter((_, j) => j !== i))}>Remove</button></td>
                    </tr>
                  ))}
                  {owners.length === 0 && <tr><td colSpan={4} className="muted">No owners found in these documents.</td></tr>}
                </tbody>
              </table>
              <button className="sm" type="button" style={{ marginTop: 8 }} onClick={() => setOwners([...owners, { name: '', percent: '', nationality: '', kind: null, roles: [], percentText: '' }])}>+ Add an owner</button>

              <h3 style={{ marginTop: 18 }}>Directors and other officers</h3>
              <table>
                <thead><tr><th>Name</th><th style={{ width: 190 }}>Role</th><th>Nationality</th><th /></tr></thead>
                <tbody>
                  {officers.map((o, i) => (
                    <tr key={i}>
                      <td><input type="text" value={o.name} onChange={(e) => setOfficers(officers.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} /></td>
                      <td><select value={o.role} onChange={(e) => setOfficers(officers.map((x, j) => (j === i ? { ...x, role: e.target.value } : x)))}>{ROLES.map((r) => <option key={r}>{r}</option>)}</select></td>
                      <td><input type="text" value={o.nationality} onChange={(e) => setOfficers(officers.map((x, j) => (j === i ? { ...x, nationality: e.target.value } : x)))} /></td>
                      <td><button className="sm" type="button" onClick={() => setOfficers(officers.filter((_, j) => j !== i))}>Remove</button></td>
                    </tr>
                  ))}
                  {officers.length === 0 && <tr><td colSpan={4} className="muted">No directors or officers found in these documents.</td></tr>}
                </tbody>
              </table>
              <button className="sm" type="button" style={{ marginTop: 8 }} onClick={() => setOfficers([...officers, { name: '', role: 'Director', nationality: '', kind: null }])}>+ Add an officer</button>

              <h3 style={{ marginTop: 18 }}>Company structure</h3>
              {hasCorporateDocs
                ? <button className="primary" type="button" disabled={structBusy} onClick={() => { if (structure && !window.confirm('Draw the chart again from the tables above? Changes you made to the boxes will be replaced.')) return; generateStructure(); }}>{structBusy ? 'Drawing…' : structure ? 'Redraw the company structure' : 'Generate company structure'}</button>
                : <div className="notice info" style={{ marginBottom: 0 }}>Upload incorporation documents (trade licence, certificate of incorporation, certificate of incumbency, MoA/AoA, share certificate, register of members or a registry page) to generate the company structure.</div>}
              {structure && <StructureEditor nodes={structure.nodes} onChange={(nodes) => setStructure({ ...structure, nodes })} />}
              {!structure && links.length > 0 && <><h3 style={{ marginTop: 18 }}>Ownership found in the documents</h3><Organogram links={links} /></>}
            </div>
          )}

          <div className="card">
            <h2>3 · Make the PDF</h2>
            <p className="muted small">The report lists each detail with how sure the reader was and whether you changed it, plus the owners and the ownership chart.</p>
            <button className="gold" onClick={pdf}>Generate PDF</button>
          </div>
        </>
      )}
    </>
  );
}
