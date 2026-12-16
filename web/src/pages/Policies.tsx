import { useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { api, fmt } from '../api';
import { ErrorNote, useSession } from '../App';

const kb = (n: number) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

/** M09: the firm's policy library. Newest upload first inside each category; the trash can removes a document. */
export function PoliciesPage() {
  const { modules } = useSession();
  const enabled = !!modules.find((m) => m.id === 'M09')?.enabled;
  const [d, setD] = useState<any>(null);
  const [error, setError] = useState<unknown>(null);
  const [msg, setMsg] = useState('');
  const [newCat, setNewCat] = useState('');
  const [up, setUp] = useState({ categoryId: '', title: '' });
  const fileRef = useRef<HTMLInputElement>(null);
  const load = useCallback(() => { if (enabled) api('GET', '/firm/policies').then(setD).catch(setError); }, [enabled]);
  useEffect(() => { load(); }, [load]);
  const head = <div className="head"><div><h1>Policies &amp; Procedures</h1><div className="muted">The firm's central library of policies and procedures. The newest version of each is at the top of its category.</div></div></div>;
  if (!enabled) return <>{head}<div className="notice info">This module is not enabled for your firm.</div></>;

  const act = async (fn: () => Promise<any>, ok: string) => { setError(null); setMsg(''); try { await fn(); setMsg(ok); load(); return true; } catch (e) { setError(e); return false; } };
  const addCat = (e: FormEvent) => { e.preventDefault(); act(() => api('POST', '/firm/policies/categories', { name: newCat.trim() }), 'Category added.').then((ok) => ok && setNewCat('')); };
  const upload = (e: FormEvent) => {
    e.preventDefault();
    const f = fileRef.current?.files?.[0]; if (!f) return;
    const form = new FormData(); form.set('categoryId', up.categoryId); if (up.title.trim()) form.set('title', up.title.trim()); form.set('file', f);
    act(() => api('POST', '/firm/policies/documents', form), 'Document uploaded. It is now the newest in its category.').then((ok) => { if (ok) { if (fileRef.current) fileRef.current.value = ''; setUp({ ...up, title: '' }); } });
  };
  const remove = (doc: any) => { if (window.confirm(`Delete "${doc.title}"? It disappears from the library.`)) act(() => api('DELETE', `/firm/policies/documents/${doc.id}`), 'Document deleted.'); };

  return (
    <>
      {head}
      <ErrorNote error={error} />
      {msg && <div className="notice ok">{msg}</div>}
      {d?.canManage && (
        <div className="grid2">
          <form className="card" onSubmit={addCat}>
            <h2>Add a policy category</h2>
            <div className="row"><input type="text" value={newCat} onChange={(e) => setNewCat(e.target.value)} placeholder="e.g. AML Policy, Sanctions Procedure" minLength={2} maxLength={80} required style={{ flex: 1, margin: 0 }} /><button className="primary">Add</button></div>
          </form>
          <form className="card" onSubmit={upload}>
            <h2>Upload a document</h2>
            <div className="stack">
              <select value={up.categoryId} onChange={(e) => setUp({ ...up, categoryId: e.target.value })} required><option value="">Choose the category…</option>{d.categories.map((c: any) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
              <input type="text" value={up.title} onChange={(e) => setUp({ ...up, title: e.target.value })} placeholder="Title (optional; the file name is used otherwise)" maxLength={160} />
              <div className="row"><input type="file" ref={fileRef} required accept=".pdf,.docx,.xlsx,.jpg,.jpeg,.png" style={{ flex: 1 }} /><button className="primary">Upload</button></div>
            </div>
          </form>
        </div>
      )}
      {d && d.categories.length === 0 && <div className="notice info">No categories yet.{d.canManage ? ' Add the first one above.' : ' A Compliance Officer or the firm administrator can add them.'}</div>}
      {d?.categories.map((c: any) => (
        <div className="card" key={c.id}>
          <h2>{c.name} <span className="muted small">{c.documents.length} document{c.documents.length === 1 ? '' : 's'}</span></h2>
          <table>
            <thead><tr><th>Document</th><th>Uploaded</th><th>By</th><th /></tr></thead>
            <tbody>
              {c.documents.map((doc: any) => (
                <tr key={doc.id}>
                  <td><b>{doc.title}</b> {doc.isLatest && <span className="badge ACTIVE">Current</span>}<div className="muted small">{doc.fileName} · {kb(doc.sizeBytes)}</div></td>
                  <td className="nowrap">{fmt(doc.uploadedAt)}</td><td>{doc.uploadedBy}</td>
                  <td className="right nowrap">
                    {doc.available && <a className="btn" href={`/api/v1/firm/policies/documents/${doc.id}/content`} target="_blank" rel="noreferrer">{doc.inline ? 'View' : 'Download'}</a>}{' '}
                    {d.canManage && <button className="icon" title="Delete" aria-label={`Delete ${doc.title}`} onClick={() => remove(doc)}>🗑</button>}
                  </td>
                </tr>
              ))}
              {c.documents.length === 0 && <tr><td colSpan={4} className="muted">Nothing uploaded in this category yet.</td></tr>}
            </tbody>
          </table>
        </div>
      ))}
    </>
  );
}
