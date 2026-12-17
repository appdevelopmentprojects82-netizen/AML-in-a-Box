/**
 * Web news search connector (Serper, https://serper.dev). Used by adverse media when SERPER_API_KEY is set, so that the
 * articles come from a real search service and the language model only judges them (it can no longer invent a source).
 * The key stays in the server environment. Nothing here pretends to have searched: a failed call throws.
 */
export interface NewsHit { title: string; link: string; snippet: string; source: string; date: string }
/** 'news' = Google News results; 'web' = ordinary web results (used with site: filters for registers, customs and vessel sites). */
export type SearchKind = 'news' | 'web';
export type NewsSearch = (query: string, num: number, kind?: SearchKind) => Promise<NewsHit[]>;

export function searchConfigured(): boolean { return !!process.env.SERPER_API_KEY?.trim(); }

let override: NewsSearch | null = null;
/** Tests install a fake search here; production code never calls this. */
export function setNewsSearchForTests(f: NewsSearch | null): void { override = f; }

/** Serper gives "3 days ago" or "Mar 5, 2021". Returns YYYY-MM-DD, or '' when it cannot be read. */
export function isoFromSerperDate(raw: unknown, today = new Date()): string {
  const s = typeof raw === 'string' ? raw.trim() : '';
  if (!s) return '';
  const rel = /^(\d+)\s+(minute|hour|day|week|month|year)s?\s+ago$/i.exec(s);
  if (rel) {
    const d = new Date(today.getTime());
    const n = Number(rel[1]);
    const u = rel[2].toLowerCase();
    if (u === 'minute' || u === 'hour') return d.toISOString().slice(0, 10);
    if (u === 'day') d.setUTCDate(d.getUTCDate() - n);
    else if (u === 'week') d.setUTCDate(d.getUTCDate() - 7 * n);
    else if (u === 'month') d.setUTCMonth(d.getUTCMonth() - n);
    else d.setUTCFullYear(d.getUTCFullYear() - n);
    return d.toISOString().slice(0, 10);
  }
  const t = Date.parse(`${s} UTC`);
  if (!Number.isNaN(t)) return new Date(t).toISOString().slice(0, 10);
  const t2 = Date.parse(s);
  return Number.isNaN(t2) ? '' : new Date(t2).toISOString().slice(0, 10);
}

const hostOf = (u: string) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; } };

const serperNews: NewsSearch = async (query, num, kind = 'news') => {
  const key = process.env.SERPER_API_KEY?.trim();
  if (!key) throw new Error('SEARCH_NOT_CONFIGURED');
  const res = await fetch(`https://google.serper.dev/${kind === 'web' ? 'search' : 'news'}`, {
    method: 'POST', signal: AbortSignal.timeout(30_000),
    headers: { 'content-type': 'application/json', 'x-api-key': key },
    body: JSON.stringify({ q: query, num }),
  });
  const json: any = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`Search service answered HTTP ${res.status}${json?.message ? `: ${String(json.message).slice(0, 160)}` : ''}`);
  return (Array.isArray(kind === 'web' ? json?.organic : json?.news) ? (kind === 'web' ? json.organic : json.news) : []).map((n: any) => ({
    title: String(n?.title ?? '').slice(0, 300), link: String(n?.link ?? ''), snippet: String(n?.snippet ?? '').slice(0, 500),
    source: String(n?.source ?? hostOf(String(n?.link ?? ''))).slice(0, 120), date: isoFromSerperDate(n?.date),
  })).filter((n: NewsHit) => /^https?:\/\//i.test(n.link) && n.title);
};

export const searchNews: NewsSearch = (q, n, kind) => (override ?? serperNews)(q, n, kind);
