let csrf = '';
export const setCsrf = (t: string) => { csrf = t; };

export class ApiError extends Error {
  status: number;
  code: string;
  details: any;
  constructor(status: number, code: string, message: string, details?: any) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export async function api<T = any>(method: string, path: string, body?: unknown): Promise<T> {
  const isForm = body instanceof FormData;
  const res = await fetch(`/api/v1${path}`, {
    method,
    credentials: 'same-origin',
    // Never reuse an earlier answer from the browser's cache: every page shows what the server holds now.
    cache: 'no-store',
    headers: {
      ...(method !== 'GET' ? { 'X-CSRF-Token': csrf } : {}),
      ...(body !== undefined && !isForm ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body === undefined ? undefined : isForm ? body : JSON.stringify(body),
  });
  if (res.status === 204) return undefined as T;
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    throw new ApiError(res.status, data?.error?.code ?? 'ERROR', data?.error?.message ?? res.statusText, data?.error?.details);
  }
  return data as T;
}

export interface Me {
  id: string; email: string; displayName: string; roles: string[];
  orgId: string | null; orgName: string | null; firmCountry?: string | null; firmCurrency?: string | null; isMaster: boolean; mustChangePassword: boolean;
  allRoles?: string[]; profiles?: string[]; activeProfile?: string | null;
}
export interface Meta {
  countries: string[]; fieldTypes: string[]; sectors: string[]; jurisdictions: string[];
  firmRoles: string[]; approverRoles: string[]; upload: { maxBytes: number; extensions: string[] };
  docCategories: { id: string; label: string; types: { id: string; label: string }[] }[];
}
export interface ModuleInfo { id: string; name: string; description: string; status: string; version: string | null; enabled: boolean }

export interface FieldDef {
  id: string; label: string; type: string; required: boolean; help?: string;
  options?: { value: string; label: string }[]; min?: number; max?: number; maxLength?: number;
  showInList?: boolean; deprecated?: boolean; noFuture?: boolean; format?: 'amount'; riskRole?: string;
  dataRole?: string; currencyFieldId?: string; showIf?: { fieldId: string; equals: string };
  sumOf?: { sectionId: string; fieldId: string; plus?: { sectionId: string; fieldId: string; times: number } }; currencyFrom?: { sectionId: string; fieldId: string };
  usdEquivalent?: boolean; currencyDefault?: 'FIRM'; checkbox?: boolean; mustTick?: boolean; requiredUnless?: string; subsection?: string; beside?: string; onlyOne?: boolean;
}
export interface SectionDef { id: string; title: string; repeatable: boolean; minItems?: number; maxItems?: number; addLabel?: string; group?: string; fields: FieldDef[] }
export interface DocCategoryDef { id: string; label: string; required: boolean; deprecated?: boolean }
export interface TemplateDefinition { sections: SectionDef[]; documentCategories: DocCategoryDef[] }

export const CURRENCIES = ('AED USD EUR GBP SAR QAR KWD BHD OMR INR PKR EGP JOD LBP TRY CHF JPY CNY HKD SGD AUD CAD NZD ZAR RUB BYN IRR SYP KPW CUP SDG ' +
  'AFN ALL AMD AOA ARS AZN BDT BGN BRL BWP CZK DKK ETB GEL GHS HUF IDR ILS IQD KES KGS KRW KZT LKR MAD MXN MYR NGN NOK NPR PEN PHP PLN RON RSD SEK THB TND TWD TZS UAH UGX UZS VND XAF XOF YER ZMW').split(' ');

/** Is a field shown given the other answers of its section? (A field with showIf is hidden until its trigger value is chosen.) */
export const isShown = (f: FieldDef, item: any) => !f.showIf || String(item?.[f.showIf.fieldId] ?? (f.showIf.equals === 'false' ? 'false' : '')) === f.showIf.equals;

/** One date format everywhere: dd-mmm-yyyy (for example 05-Jan-2026). Stored values stay ISO. */
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const fmtDate = (v?: string | null) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(v ?? '');
  return m && MON[Number(m[2]) - 1] ? `${m[3]}-${MON[Number(m[2]) - 1]}-${m[1]}` : (v ?? '');
};
/** Date and time, shown in the viewer's local time: 05-Jan-2026 14:30. */
export const fmt = (iso?: string | null) => {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getDate())}-${MON[d.getMonth()]}-${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}`;
};

const ACRONYMS = new Set(['uae', 'difc', 'adgm', 'cdd', 'ubo', 'edd']);
export const label = (code: string) =>
  code.toLowerCase().split('_')
    .map((w, i) => (ACRONYMS.has(w) ? w.toUpperCase() : i === 0 ? w.charAt(0).toUpperCase() + w.slice(1) : w))
    .join(' ');

const regionNames = new Intl.DisplayNames(['en'], { type: 'region' });
export const countryName = (code: string) => {
  try { return regionNames.of(code) ?? code; } catch { return code; }
};

/** Sends a request and saves the file the server answers with (PDF, Word, ZIP). */
export async function download(method: string, path: string, body: unknown, fallbackName: string): Promise<void> {
  const res = await fetch(`/api/v1${path}`, {
    method, credentials: 'same-origin',
    headers: { ...(method !== 'GET' ? { 'X-CSRF-Token': csrf } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) { const d = await res.json().catch(() => null); throw new ApiError(res.status, d?.error?.code ?? 'ERROR', d?.error?.message ?? res.statusText); }
  const cd = res.headers.get('Content-Disposition') ?? '';
  const name = /filename="?([^";]+)"?/.exec(cd)?.[1] ?? fallbackName;
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement('a');
  a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

/** Phone numbers are kept as +<country code><number>, no spaces (for example +971551234567 or +447911123456). Mirrors the server rule. */
export const PHONE_HELP = 'Format: +971551234567 (UAE) or +447911123456 (UK)';
export function normalizePhone(raw: string): string | null {
  let s = raw.trim().replace(/[\s\-.()]/g, '');
  if (s === '') return '';
  if (s.startsWith('00')) s = '+' + s.slice(2);
  else if (/^0[2-9]\d{7,8}$/.test(s)) s = '+971' + s.slice(1);
  else if (/^971\d{9}$/.test(s)) s = '+' + s;
  if (!/^\+[1-9]\d{7,14}$/.test(s)) return null;
  if (s.startsWith('+971') && s.length !== 13) return null;
  return s;
}
