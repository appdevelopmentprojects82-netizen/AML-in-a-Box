import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../api';
import { ErrorNote, useSession } from '../App';

export interface PrefillParty { name: string; role: 'ubo' | 'shareholder' | 'director' | 'signatory'; percent: number | null; nationality: string | null; residence?: string | null }

/**
 * "Create CDD": starts a new CDD draft (individual or company) with what is already known and opens it.
 * Shown to makers only, because only a maker can start a CDD record. Everything stays amendable in the draft.
 */
export function CreateCddButton({ customerType, fields, parties, source, className = 'primary' }: {
  customerType: 'INDIVIDUAL' | 'COMPANY'; fields: Record<string, string | boolean>; parties?: PrefillParty[]; source: 'SCREENING' | 'DOCUMENT_READER' | 'RISK_CHECK'; className?: string;
}) {
  const { me, modules } = useSession();
  const nav = useNavigate();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  if (!me.roles.includes('CDD_MAKER') || !modules.find((m) => m.id === 'M01')?.enabled) return null;
  const go = async () => {
    setError(null); setBusy(true);
    try {
      const d = await api('POST', '/firm/cdd', { customerType, source, prefill: { fields, parties: parties ?? [] } });
      nav(`/cdd/${d.customer.id}`);
    } catch (e) { setError(e); setBusy(false); }
  };
  return (
    <>
      <button className={className} onClick={go} disabled={busy}>{busy ? 'Creating…' : 'Create CDD'}</button>
      {!!error && <div style={{ flexBasis: '100%' }}><ErrorNote error={error} /></div>}
    </>
  );
}
