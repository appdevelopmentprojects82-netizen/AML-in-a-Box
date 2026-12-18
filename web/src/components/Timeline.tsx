import { Link } from 'react-router-dom';
import { fmt } from '../api';

export interface HistoryEntry { at: string; kind: string; title: string; detail: string; status?: string; link?: string }
const KIND_TEXT: Record<string, string> = { ONBOARDING: 'Onboarding', DOCUMENT: 'Document', ID_RENEWAL: 'ID renewal', SCREENING: 'Screening', RISK: 'Risk assessment', ALERT: 'Alert', GOAML: 'goAML report' };

/** Everything that has happened to a customer, newest first. */
export function Timeline({ items }: { items: HistoryEntry[] }) {
  if (!items?.length) return <div className="muted">Nothing recorded yet.</div>;
  return (
    <ul className="timeline">
      {items.map((h, i) => (
        <li key={i} className={h.kind}>
          <div className="tl-title">{h.link ? <Link to={h.link}>{h.title}</Link> : h.title} <span className="chip">{KIND_TEXT[h.kind] ?? h.kind}</span></div>
          {h.detail && <div className="small">{h.detail}</div>}
          <div className="tl-meta">{fmt(h.at)}</div>
        </li>
      ))}
    </ul>
  );
}
