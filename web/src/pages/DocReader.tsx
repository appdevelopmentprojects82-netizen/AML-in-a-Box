import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { api, download } from '../api';
import { ErrorNote, useSession } from '../App';
import { Organogram } from '../components/Organogram';

const LABELS: Record<string, string> = {
  fullName: 'Name as per passport / ID', dateOfBirth: 'Date of birth', placeOfBirth: 'Place of birth', nationality: 'Nationality', passportNumber: 'Passport number',
  passportIssueDate: 'Passport issue date', passportExpiryDate: 'Passport expiry date', nationalIdNumber: 'National ID number (no dashes)', nationalIdIssueDate: 'National ID issue date',
  nationalIdExpiryDate: 'National ID expiry date', address: 'Address', companyName: 'Company name', licenceNumber: 'Licence / registration number', incorporationDate: 'Incorporation date', businessActivity: 'Business activity',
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
  const [owners, setOwners] = useState<{ name: string; percent: string; nationality: string }[]>([]);
  const [links, setLinks] = useState<{ owner: string; owned: string; percent: number | null }[]>([]);
  const [docs, setDocs] = useState<any[]>([]);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  useEffect(() => { if (enabled) api('GET', '/firm/doc-reader/status').then(setStatus).catch(setError); }, [enabled]);
  const head = <div className="head"><div><h1>Document Reader</h1><div className="muted">Upload passports, IDs, trade licences and ownership documents. The details are read into editable fields; you check them and make a PDF. Nothing is saved.</div></div></div>;
  if (!enabled) return <>{head}<div className="notice info">This module is not enabled for your firm.</div></>;

  const read = async (e: FormEvent) => {
    e.preventDefault(); setError(null); setBusy(true); setDone(false);
    try {
      const form = new FormData(); files.forEach((f) => form.append('files', f));
      const r = await api('POST', '/firm/doc-reader/extract', form);
      setRows(r.fields.map((f: any) => ({ key: f.key, label: LABELS[f.key] ?? f.key, value: f.value, original: f.value, confidence: f.confidence, warnings: f.warnings, source: f.source, verified: f.verifiedByMrz })));
      setOwners(r.owners.map((o: any) => ({ name: o.name, percent: o.percent === null ? '' : String(o.percent), nationality: o.nationality ?? '' })));
      setLinks(r.links); setDocs(r.documents); setWarnings(r.warnings); setDone(true);
    } catch (err) { setError(err); } finally { setBusy(false); }
  };
  const pdf = () => {
    setError(null);
    download('POST', '/firm/doc-reader/pdf', {
      fields: rows.filter((r) => r.value.trim()).map((r) => ({ label: r.label, value: r.value, confidence: r.confidence, edited: r.value !== r.original, warnings: r.warnings })),
      owners: owners.filter((o) => o.name.trim()).map((o) => ({ name: o.name, percent: o.percent === '' ? null : Number(o.percent), nationality: o.nationality })),
      links, sources: docs.map((d) => d.fileName),
    }, 'document-reader-report.pdf').catch(setError);
  };
  const setRow = (i: number, v: string) => setRows(rows.map((r, j) => (j === i ? { ...r, value: v } : r)));
  const missingKeys = Object.keys(LABELS).filter((k) => !rows.some((r) => r.key === k));

  return (
    <>
      {head}
      {status && !status.ai.configured && <div className="notice warn"><b>Reading is switched off.</b> {status.ai.note}</div>}
      <ErrorNote error={error} />
      <form className="card" onSubmit={read}>
        <h2>1 · Choose the documents</h2>
        <input type="file" ref={fileRef} multiple accept=".pdf,.jpg,.jpeg,.png" onChange={(e) => setFiles(Array.from(e.target.files ?? []))} required />
        <p className="muted small">Up to {status?.maxFiles ?? 10} files (PDF, JPG, PNG). {files.length > 0 && <b>{files.length} chosen.</b>}</p>
        <button className="primary" disabled={busy || files.length === 0 || (status && !status.ai.configured)}>{busy ? 'Reading… this can take a minute' : 'Read the documents'}</button>
      </form>

      {done && (
        <>
          <div className="card">
            <h2>2 · Check and correct the details</h2>
            <p className="muted small">Every value can be changed. Values the reader was unsure about are marked. A passport number, date of birth and expiry date that agree with the passport's check digits show a tick.</p>
            {docs.map((d, i) => <div key={i} className={`small ${d.readable ? 'muted' : 'err'}`}>{d.fileName}: {d.readable ? `read as ${d.documentType ? d.documentType.replace(/_/g, ' ') : 'a document'}` : d.warnings.join(' ')}</div>)}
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

          <div className="card">
            <h2>Owners and beneficial owners</h2>
            <table>
              <thead><tr><th>Name</th><th style={{ width: 110 }}>Ownership %</th><th>Nationality</th><th /></tr></thead>
              <tbody>
                {owners.map((o, i) => (
                  <tr key={i}>
                    <td><input type="text" value={o.name} onChange={(e) => setOwners(owners.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} /></td>
                    <td><input type="number" min={0} max={100} step="0.01" value={o.percent} onChange={(e) => setOwners(owners.map((x, j) => (j === i ? { ...x, percent: e.target.value } : x)))} /></td>
                    <td><input type="text" value={o.nationality} onChange={(e) => setOwners(owners.map((x, j) => (j === i ? { ...x, nationality: e.target.value } : x)))} /></td>
                    <td><button className="sm" type="button" onClick={() => setOwners(owners.filter((_, j) => j !== i))}>Remove</button></td>
                  </tr>
                ))}
                {owners.length === 0 && <tr><td colSpan={4} className="muted">No owners found in these documents.</td></tr>}
              </tbody>
            </table>
            <button className="sm" type="button" style={{ marginTop: 8 }} onClick={() => setOwners([...owners, { name: '', percent: '', nationality: '' }])}>+ Add an owner</button>
            {links.length > 0 && <><h3 style={{ marginTop: 18 }}>Ownership structure</h3><Organogram links={links} /></>}
          </div>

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
