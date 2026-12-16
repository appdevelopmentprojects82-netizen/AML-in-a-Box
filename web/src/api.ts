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
  orgId: string | null; orgName: string | null; isMaster: boolean; mustChangePassword: boolean;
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
  dataRole?: string; showIf?: { fieldId: string; equals: string };
}
export interface SectionDef { id: string; title: string; repeatable: boolean; minItems?: number; maxItems?: number; fields: FieldDef[] }
export interface DocCategoryDef { id: string; label: string; required: boolean; deprecated?: boolean }
export interface TemplateDefinition { sections: SectionDef[]; documentCategories: DocCategoryDef[] }

export const CURRENCIES = ('AED USD EUR GBP SAR QAR KWD BHD OMR INR PKR EGP JOD LBP TRY CHF JPY CNY HKD SGD AUD CAD NZD ZAR RUB BYN IRR SYP KPW CUP SDG ' +
  'AFN ALL AMD AOA ARS AZN BDT BGN BRL BWP CZK DKK ETB GEL GHS HUF IDR ILS IQD KES KGS KRW KZT LKR MAD MXN MYR NGN NOK NPR PEN PHP PLN RON RSD SEK THB TND TWD TZS UAH UGX UZS VND XAF XOF YER ZMW').split(' ');

/** Is a field shown given the other answers of its section? (A field with showIf is hidden until its trigger value is chosen.) */
export const isShown = (f: FieldDef, item: any) => !f.showIf || String(item?.[f.showIf.fieldId] ?? '') === f.showIf.equals;

export const fmt = (iso?: string | null) =>
  iso ? new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '—';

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
