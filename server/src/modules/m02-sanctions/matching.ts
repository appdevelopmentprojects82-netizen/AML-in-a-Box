/**
 * Name matching for sanctions screening.
 *
 * A score is a SIMILARITY percentage between two names. It is NOT a probability that a person is sanctioned.
 * The same normalisation is applied to the searched name and to every listed name, so results are symmetric.
 * Known limits (also in KNOWN_LIMITATIONS.md): no Arabic <-> Latin transliteration; the variant table is small;
 * the algorithm has been checked on the examples in the test file and against the real UN list, not validated
 * for accuracy. A firm must validate the thresholds before relying on them.
 */

/** Common transliteration variants folded to one spelling. Applied to whole tokens after lower-casing. */
const CANONICAL: Record<string, string> = Object.create(null);
const groups: string[][] = [
  ['muhammad', 'mohammed', 'mohamed', 'mohammad', 'muhammed', 'mohamad', 'muhamad', 'mohd', 'muhd', 'mahmed'],
  ['ahmad', 'ahmed'], ['husayn', 'hussein', 'hussain', 'husain', 'hosein', 'hossein', 'hosain'],
  ['umar', 'omar'], ['usama', 'osama', 'oussama'], ['abdallah', 'abdullah', 'abdulla', 'abdalla', 'abdulah'],
  ['ibrahim', 'ebrahim', 'ibraheem'], ['yusuf', 'yousef', 'yusef', 'yousuf', 'youssef', 'yosef'], ['khalid', 'khaled'],
  ['hasan', 'hassan'], ['mustafa', 'mostafa', 'moustafa'], ['salih', 'saleh', 'salah'], ['abd', 'abdul', 'abdel', 'abdal', 'abdol'],
  ['ali', 'aly'], ['bin', 'ben', 'ibn'],
];
for (const g of groups) for (const v of g) CANONICAL[v] = g[0];

const ARTICLES = new Set(['al', 'el', 'ul', 'ad', 'ar', 'as', 'at', 'an']);

/** Turns a name into comparable tokens: no case, accents, punctuation or Arabic letter variants. */
export function normalizeName(raw: string): string[] {
  let s = String(raw ?? '')
    // "AlFalasi" / "ElSayed" (camel case) -> separate the article before lower-casing
    .replace(/\b(Al|El)(?=[A-Z])/g, '$1 ')
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')                    // accents and Arabic vowel marks
    .toLowerCase()
    .replace(/[أإآٱ]/g, 'ا') // alef variants
    .replace(/ى/g, 'ي').replace(/ة/g, 'ه').replace(/ؤ/g, 'و').replace(/ئ/g, 'ي')
    .replace(/ـ/g, '')                      // tatweel
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
  if (!s) return [];
  const out: string[] = [];
  for (let t of s.split(' ')) {
    if (!t) continue;
    // glued prefixes: abdulrahman -> abd rahman
    const glued = /^(abdul|abdel|abdal|abdol)(\p{L}{3,})$/u.exec(t);
    if (glued) { out.push('abd'); t = glued[2]; }
    if (ARTICLES.has(t)) continue;
    if (/^[a-z]+$/.test(t)) t = foldLatin(CANONICAL[t] ?? t);
    out.push(t);
  }
  return out;
}

/** Light phonetic folding for Latin spellings of Arabic names. */
function foldLatin(t: string): string {
  return t
    .replace(/ph/g, 'f').replace(/ck/g, 'k').replace(/q/g, 'k')
    .replace(/ei|ai|ay|ey/g, 'i').replace(/ee/g, 'i').replace(/oo|ou/g, 'u')
    .replace(/o/g, 'u').replace(/e/g, 'i')
    .replace(/(.)\1+/g, '$1');                   // double letters
}

/** Jaro-Winkler similarity, 0..1. */
export function jaroWinkler(a: string, b: string): number {
  if (a === b) return 1;
  if (!a || !b) return 0;
  const range = Math.max(0, Math.floor(Math.max(a.length, b.length) / 2) - 1);
  const am = new Array<boolean>(a.length).fill(false);
  const bm = new Array<boolean>(b.length).fill(false);
  let matches = 0;
  for (let i = 0; i < a.length; i++) {
    for (let j = Math.max(0, i - range); j < Math.min(b.length, i + range + 1); j++) {
      if (!bm[j] && a[i] === b[j]) { am[i] = bm[j] = true; matches++; break; }
    }
  }
  if (matches === 0) return 0;
  let t = 0;
  for (let i = 0, k = 0; i < a.length; i++) {
    if (!am[i]) continue;
    while (!bm[k]) k++;
    if (a[i] !== b[k]) t++;
    k++;
  }
  const jaro = (matches / a.length + matches / b.length + (matches - t / 2) / matches) / 3;
  let prefix = 0;
  while (prefix < Math.min(4, a.length, b.length) && a[prefix] === b[prefix]) prefix++;
  return jaro + prefix * 0.1 * (1 - jaro);
}

/**
 * Similarity (0..100, integer) between two token lists. Each token of the shorter-or-equal name is paired with
 * its closest unused token of the other name; pairs below 0.85 count as no match, and unpaired tokens lower
 * the score, so "Ahmad Khan" scores well against "Ahmad Khan" and lower against "Ahmad Abdul Khan".
 */
export function scoreTokens(q: string[], c: string[]): number {
  if (q.length === 0 || c.length === 0) return 0;
  const used = new Array<boolean>(c.length).fill(false);
  let sum = 0;
  // longest query tokens first: they carry the most information
  for (const qt of [...q].sort((x, y) => y.length - x.length)) {
    let best = -1, bestSim = 0;
    for (let j = 0; j < c.length; j++) {
      if (used[j]) continue;
      const sim = qt === c[j] ? 1 : jaroWinkler(qt, c[j]);
      if (sim > bestSim) { bestSim = sim; best = j; }
    }
    if (best >= 0 && bestSim >= 0.85) { used[best] = true; sum += bestSim; }
  }
  return Math.round((2 * sum) / (q.length + c.length) * 100);
}

export const SCRIPT = (s: string) => (/[؀-ۿ]/.test(s) ? 'ARABIC' : 'LATIN');
