import crypto from 'node:crypto';
import { all, newId, now, one, run, tx } from '../../platform/db.ts';
import type { Db } from '../../platform/db.ts';
import { normalizeName } from './matching.ts';
import { parseUnConsolidatedList } from './un-parser.ts';
import type { ParsedList } from './un-parser.ts';
import { parseUaeLocalList } from './uae-parser.ts';
import { parseEuList, parseOfacSdn, parseUkList } from './more-parsers.ts';

/**
 * Official sources, both checked every hour.
 *  - UN: the Security Council publishes the consolidated list as XML at this address (it redirects to a short-lived
 *    signed file location, which fetch follows).
 *  - UAE Local Terrorist List: the Executive Office for Control and Non-Proliferation (EOCN) publishes an Excel (.xls)
 *    file. Its download address carries an id that can change, so the page below is read each time to find the
 *    current "Download Excel File" link; the last known link is used only if the page cannot be read.
 */
export const LIST_SOURCES = {
  UN: {
    name: 'UN Security Council Consolidated List',
    url: 'https://scsanctions.un.org/resources/xml/en/consolidated.xml',
    automatic: true,
  },
  UAE: {
    name: 'UAE Local Terrorist List (EOCN)',
    url: 'https://www.uaeiec.gov.ae/en-us/un-page?p=1',
    automatic: true,
  },
  OFAC: {
    name: 'US OFAC Specially Designated Nationals (SDN) List',
    url: 'https://www.treasury.gov/ofac/downloads/sdn.csv',
    automatic: true,
  },
  EU: {
    name: 'EU Consolidated Financial Sanctions List',
    url: 'https://webgate.ec.europa.eu/fsd/fsf/public/files/xmlFullSanctionsList_1_1/content?token=dG9rZW4tMjAxNw',
    automatic: true,
  },
  UK: {
    name: 'UK Sanctions List (FCDO / OFSI)',
    url: 'https://sanctionslist.fcdo.gov.uk/docs/UK-Sanctions-List.xml',
    automatic: true,
  },
} as const;
const OFAC_ALT_URL = 'https://www.treasury.gov/ofac/downloads/alt.csv';
export type ListSource = keyof typeof LIST_SOURCES;

/** Last known direct link, used only when the page cannot be read. Found on the official page on 22 Nov 2026. */
const UAE_FALLBACK_FILE = 'https://www.uaeiec.gov.ae/API/Upload/DownloadFile?FileID=0433bfdb-8a3d-44db-9015-90cbbf48f6f6';
const UAE_HOST = 'www.uaeiec.gov.ae';

const MAX_BYTES = 40 * 1024 * 1024;
/** Plausibility floors: far fewer entries than a genuine list holds means a truncated or wrong file. */
const MIN_ENTRIES: Record<ListSource, number> = { UN: 300, UAE: 100, OFAC: 5000, EU: 1500, UK: 1500 };

export type Fetcher = (url: string) => Promise<{ status: number; body: Buffer }>;
export type RefreshResult = { outcome: 'CHANGED' | 'UNCHANGED' | 'FAILED'; message: string };

/**
 * Downloads one file, following redirects by hand and keeping the cookies a site sets on the way. The EU list answers its
 * first request with a redirect to the same address plus a session cookie; fetch's own redirect handling sends no cookie
 * back, so it looped until it gave up ("redirect count exceeded") and the EU list never loaded.
 */
export const defaultFetch: Fetcher = async (startUrl) => {
  const jar = new Map<string, string>();
  const signal = AbortSignal.timeout(120_000);
  let url = startUrl;
  for (let hop = 0; hop < 10; hop++) {
    const headers: Record<string, string> = { 'user-agent': 'AML-in-a-Box-prototype', accept: 'application/xml,text/xml,text/csv,*/*' };
    if (jar.size) headers.cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
    const res = await fetch(url, { redirect: 'manual', signal, headers });
    for (const c of res.headers.getSetCookie?.() ?? []) {
      const [pair] = c.split(';');
      const i = pair.indexOf('=');
      if (i > 0) jar.set(pair.slice(0, i).trim(), pair.slice(i + 1).trim());
    }
    if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
      await res.arrayBuffer().catch(() => undefined);
      url = new URL(res.headers.get('location')!, url).toString();
      continue;
    }
    const body = Buffer.from(await res.arrayBuffer());
    if (body.length > MAX_BYTES) throw new Error('Downloaded file is larger than the allowed size');
    return { status: res.status, body };
  }
  throw new Error('Too many redirects');
};

export function latestVersion(db: Db, source: ListSource) {
  return one(db, 'SELECT * FROM m02_list_versions WHERE source = ? ORDER BY fetched_at DESC, rowid DESC LIMIT 1', source);
}

function log(db: Db, source: string, startedAt: string, outcome: 'CHANGED' | 'UNCHANGED' | 'FAILED', versionId: string | null, message: string) {
  run(db, 'INSERT INTO m02_refresh_log (id, source, started_at, finished_at, outcome, version_id, message) VALUES (?, ?, ?, ?, ?, ?, ?)',
    newId(), source, startedAt, now(), outcome, versionId, message.slice(0, 500));
}

/**
 * Stores a downloaded list as a new version only when its content changed. A failed or implausible download is
 * logged and leaves the previous version in force.
 */
async function refreshList(db: Db, source: ListSource, fileUrl: () => Promise<string>, label: string, parse: (body: Buffer, extra: Buffer | null) => ParsedList, fetcher: Fetcher, extraUrl: string | null = null): Promise<RefreshResult> {
  const startedAt = now();
  try {
    const url = await fileUrl();
    const { status, body } = await fetcher(url);
    if (status !== 200) throw new Error(`The ${label} site answered HTTP ${status}`);
    let extra: Buffer | null = null;
    if (extraUrl) {
      const x = await fetcher(extraUrl);
      if (x.status !== 200) throw new Error(`The ${label} site answered HTTP ${x.status} for the alias file`);
      extra = x.body;
    }
    const sum = crypto.createHash('sha256').update(body);
    if (extra) sum.update(extra);
    const checksum = sum.digest('hex');
    const prev = latestVersion(db, source);
    if (prev?.checksum === checksum) {
      log(db, source, startedAt, 'UNCHANGED', prev.id, 'Content identical to the stored version');
      return { outcome: 'UNCHANGED', message: 'No change since the last version' };
    }
    const parsed = parse(body, extra);
    if (parsed.entries.length < MIN_ENTRIES[source]) throw new Error(`Only ${parsed.entries.length} entries found; refusing to replace the stored list`);
    const id = newId();
    tx(db, () => {
      run(db, `INSERT INTO m02_list_versions (id, source, fetched_at, source_generated_at, checksum, entry_count, origin, source_url)
               VALUES (?, ?, ?, ?, ?, ?, 'AUTO_DOWNLOAD', ?)`, id, source, now(), parsed.generatedAt, checksum, parsed.entries.length, url);
      for (const e of parsed.entries) {
        run(db, `INSERT OR IGNORE INTO m02_list_entries (id, version_id, source, ref, entry_type, primary_name, names, birth_years, birth_text, nationalities, committee, listed_on, comments, content_hash)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          newId(), id, source, e.ref, e.entryType, e.primaryName, JSON.stringify(e.names), JSON.stringify(e.birthYears), JSON.stringify(e.birthText),
          JSON.stringify(e.nationalities), e.committee, e.listedOn, e.comments, e.contentHash);
      }
      log(db, source, startedAt, 'CHANGED', id, `New version with ${parsed.entries.length} entries`);
    });
    return { outcome: 'CHANGED', message: `New version with ${parsed.entries.length} entries` };
  } catch (e: any) {
    const message = String(e?.message ?? e).slice(0, 300);
    log(db, source, startedAt, 'FAILED', null, message);
    return { outcome: 'FAILED', message };
  }
}

export const refreshUnList = (db: Db, fetcher: Fetcher = defaultFetch): Promise<RefreshResult> =>
  refreshList(db, 'UN', async () => LIST_SOURCES.UN.url, 'UN', (b) => parseUnConsolidatedList(b.toString('utf8')), fetcher);

export const refreshOfacList = (db: Db, fetcher: Fetcher = defaultFetch): Promise<RefreshResult> =>
  refreshList(db, 'OFAC', async () => LIST_SOURCES.OFAC.url, 'OFAC', (b, x) => parseOfacSdn(b.toString('latin1'), (x ?? Buffer.alloc(0)).toString('latin1')), fetcher, OFAC_ALT_URL);
/**
 * The EU publishes its list through the Financial Sanctions Files (FSF) site. The shared public link used to work without
 * an account; in December 2026 it started redirecting every request to the "EU Login" page. A free EU Login account can
 * create its own download link (it carries a personal token). Set it as EU_SANCTIONS_URL and the list loads again.
 */
export const EU_LOGIN_MESSAGE = 'The EU site now asks for an EU Login. Create a free EU Login account, make your own download link on the EU Financial Sanctions Files page and set it as EU_SANCTIONS_URL. Until then the EU list is not screened.';
export const refreshEuList = (db: Db, fetcher: Fetcher = defaultFetch): Promise<RefreshResult> =>
  refreshList(db, 'EU', async () => process.env.EU_SANCTIONS_URL?.trim() || LIST_SOURCES.EU.url, 'EU', (b) => {
    const text = b.toString('utf8');
    if (!text.includes('<sanctionEntity') && /EU Login|ecas\.ec\.europa\.eu/i.test(text.slice(0, 20000))) throw new Error(EU_LOGIN_MESSAGE);
    return parseEuList(text);
  }, fetcher);
export const refreshUkList = (db: Db, fetcher: Fetcher = defaultFetch): Promise<RefreshResult> =>
  refreshList(db, 'UK', async () => LIST_SOURCES.UK.url, 'UK', (b) => parseUkList(b.toString('utf8')), fetcher);

/**
 * Finds the "Download Excel File" link of the Local Terrorist List on the EOCN page. Only a link on the EOCN's own
 * host is ever followed. Returns the fallback address when the page cannot be read or shows no such link.
 */
export async function discoverUaeFileUrl(fetcher: Fetcher): Promise<string> {
  try {
    const { status, body } = await fetcher(LIST_SOURCES.UAE.url);
    if (status === 200) {
      const html = body.toString('utf8');
      const found = new Set<string>();
      for (const m of html.matchAll(/<a\b[^>]*\bhref="([^"]*\/API\/Upload\/DownloadFile\?FileID=[0-9a-f-]{36})"/gi)) {
        const before = html.slice(Math.max(0, m.index! - 160), m.index!).replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
        if (/Download Excel File$/i.test(before)) {
          const abs = new URL(m[1], LIST_SOURCES.UAE.url);
          if (abs.protocol === 'https:' && abs.host === UAE_HOST) found.add(abs.toString());
        }
      }
      if (found.size === 1) return [...found][0];
    }
  } catch {
    // fall through to the last known link
  }
  return UAE_FALLBACK_FILE;
}

export const refreshUaeList = (db: Db, fetcher: Fetcher = defaultFetch): Promise<RefreshResult> =>
  refreshList(db, 'UAE', () => discoverUaeFileUrl(fetcher), 'UAE EOCN', parseUaeLocalList, fetcher);

/** Refreshes every official list. One list failing never stops the other. */
export async function refreshAllLists(db: Db, fetcher: Fetcher = defaultFetch): Promise<Record<ListSource, RefreshResult>> {
  return {
    UN: await refreshUnList(db, fetcher), UAE: await refreshUaeList(db, fetcher), OFAC: await refreshOfacList(db, fetcher),
    EU: await refreshEuList(db, fetcher), UK: await refreshUkList(db, fetcher),
  };
}

// ---- in-memory index of the active versions (names normalised once) ---------------------------

export interface IndexedName { tokens: string[]; name: string; kind: string }
export interface IndexedEntry {
  id: string; source: ListSource; ref: string; entryType: 'INDIVIDUAL' | 'ENTITY'; primaryName: string; names: IndexedName[];
  birthYears: number[]; birthText: string[]; nationalities: string[]; committee: string | null; listedOn: string | null; comments: string | null; contentHash: string;
}
const cache = new Map<string, IndexedEntry[]>();

export function entriesOfVersion(db: Db, versionId: string): IndexedEntry[] {
  const hit = cache.get(versionId);
  if (hit) return hit;
  const rows = all(db, 'SELECT * FROM m02_list_entries WHERE version_id = ?', versionId).map((r): IndexedEntry => ({
    id: r.id, source: r.source, ref: r.ref, entryType: r.entry_type, primaryName: r.primary_name,
    names: (JSON.parse(r.names) as { name: string; kind: string }[]).map((n) => ({ name: n.name, kind: n.kind, tokens: normalizeName(n.name) })).filter((n) => n.tokens.length > 0),
    birthYears: JSON.parse(r.birth_years), birthText: JSON.parse(r.birth_text), nationalities: JSON.parse(r.nationalities),
    committee: r.committee, listedOn: r.listed_on, comments: r.comments, contentHash: r.content_hash,
  }));
  for (const key of cache.keys()) if (key !== versionId && cache.size > 4) cache.delete(key);
  cache.set(versionId, rows);
  return rows;
}

/** Status of each official list, for screens and for screening records. */
export function listStatus(db: Db) {
  return (Object.keys(LIST_SOURCES) as ListSource[]).map((source) => {
    const v = latestVersion(db, source);
    const last = one(db, 'SELECT * FROM m02_refresh_log WHERE source = ? ORDER BY started_at DESC, rowid DESC LIMIT 1', source);
    const lastOk = one(db, "SELECT started_at FROM m02_refresh_log WHERE source = ? AND outcome <> 'FAILED' ORDER BY started_at DESC, rowid DESC LIMIT 1", source);
    return {
      source, name: LIST_SOURCES[source].name, officialUrl: LIST_SOURCES[source].url, automaticRefresh: LIST_SOURCES[source].automatic,
      loaded: !!v, versionId: v?.id ?? null, entryCount: v?.entry_count ?? 0, fetchedAt: v?.fetched_at ?? null, sourceGeneratedAt: v?.source_generated_at ?? null,
      checksum: v?.checksum ?? null, origin: v?.origin ?? null,
      lastCheckAt: last?.started_at ?? null, lastCheckOutcome: last?.outcome ?? null, lastCheckMessage: last?.message ?? null, lastSuccessfulCheckAt: lastOk?.started_at ?? null,
    };
  });
}

export function recentRefreshLog(db: Db, limit = 30) {
  return all(db, 'SELECT * FROM m02_refresh_log ORDER BY started_at DESC, rowid DESC LIMIT ?', limit).map((r) => ({
    source: r.source as string, startedAt: r.started_at as string, finishedAt: r.finished_at as string, outcome: r.outcome as string, message: r.message as string,
  }));
}
