import { all, newId, now, one, run, tx } from '../../platform/db.ts';
import type { Db } from '../../platform/db.ts';
import { audit } from '../../platform/audit.ts';
import { conflict } from '../../platform/http.ts';
import type { AuthUser } from '../../platform/http.ts';
import { aiStatus, askModel, parseJsonAnswer } from '../../platform/ai.ts';

/**
 * Public-domain adverse media screening for financial crime and sanctions. The model searches the public web for the
 * name and reports what it found WITH the address of every source. The result is a lead for a person to read, not a
 * verdict: a Compliance Officer records whether it is a true or false match. When AI is not configured the record says
 * NOT_CONFIGURED, so an empty result can never be mistaken for "clean".
 */
export type AdverseStatus = 'NOT_CONFIGURED' | 'CLEAR' | 'POTENTIAL_ADVERSE' | 'FAILED';
export interface AdverseFinding { headline: string; source: string; url: string; date: string; topic: string; excerpt: string }

const TOPICS = ['financial crime', 'money laundering', 'fraud', 'bribery and corruption', 'sanctions evasion or sanctions designation', 'terrorist financing', 'organised crime', 'tax evasion'];

const SYSTEM = `You are an adverse-media researcher supporting an anti-money-laundering compliance team.
Search the public web for negative news about the named person or company, limited to: ${TOPICS.join('; ')}.
Rules:
- Report ONLY what a source you actually found says. Never invent a source, a URL, a date or a quote.
- Every finding needs the real URL of the page. If you cannot give a URL, leave the finding out.
- Names are often shared by different people. Say in the excerpt what ties the article to this subject; if it is doubtful, say so.
- If you find nothing relevant, say so. Do not pad the answer.
Answer with ONE JSON object and nothing else:
{"summary": string, "findings": [{"headline": string, "source": string, "url": string, "date": string, "topic": string, "excerpt": string}]}
"date" is the article date (YYYY-MM-DD) or "" when unknown. "excerpt" is at most 300 characters in your own words.`;

const clip = (v: unknown, n: number) => (typeof v === 'string' ? v.trim().slice(0, n) : '');

/** Keeps only findings that carry a real http(s) address; anything else is dropped rather than shown as evidence. */
export function cleanFindings(raw: unknown): AdverseFinding[] {
  if (!Array.isArray(raw)) return [];
  const out: AdverseFinding[] = [];
  for (const f of raw.slice(0, 15)) {
    const url = clip(f?.url, 500);
    if (!/^https?:\/\/[^\s]+$/i.test(url)) continue;
    const headline = clip(f?.headline, 300);
    if (!headline) continue;
    out.push({ headline, source: clip(f?.source, 120), url, date: /^\d{4}-\d{2}-\d{2}$/.test(clip(f?.date, 10)) ? clip(f?.date, 10) : '', topic: clip(f?.topic, 80), excerpt: clip(f?.excerpt, 400) });
  }
  return out;
}

export async function runAdverseMedia(db: Db, input: { orgId: string; screeningId: string; name: string; subjectType: 'INDIVIDUAL' | 'ENTITY'; actor: AuthUser | null }): Promise<string> {
  const existing = one(db, 'SELECT id FROM m02_adverse_media WHERE screening_id = ?', input.screeningId);
  if (existing) return existing.id;
  const status = aiStatus();
  let result: { status: AdverseStatus; summary: string; findings: AdverseFinding[]; model: string | null; provider: string };
  if (!status.configured) {
    result = { status: 'NOT_CONFIGURED', summary: 'Adverse-media search was NOT performed: the AI connection is not configured on this server.', findings: [], model: null, provider: status.provider };
  } else {
    try {
      const answer = await askModel({
        system: SYSTEM, maxTokens: 3000, webSearch: { maxUses: 6 },
        content: [{ type: 'text', text: `Subject: ${input.name}\nType: ${input.subjectType === 'ENTITY' ? 'company / organisation' : 'individual'}\nToday: ${now().slice(0, 10)}` }],
      });
      const parsed = parseJsonAnswer(answer.text);
      if (!answer.searched) throw new Error('The AI did not search the web, so its answer cannot be used');
      const findings = cleanFindings(parsed.findings);
      result = {
        status: findings.length ? 'POTENTIAL_ADVERSE' : 'CLEAR',
        summary: clip(parsed.summary, 1500) || (findings.length ? 'Possible adverse media found.' : 'No adverse media found in the sources searched.'),
        findings, model: answer.model, provider: status.provider,
      };
    } catch (e: any) {
      result = { status: 'FAILED', summary: `Adverse-media search failed: ${String(e?.message ?? e).slice(0, 300)}`, findings: [], model: status.model, provider: status.provider };
    }
  }
  const id = newId();
  tx(db, () => {
    run(db, `INSERT INTO m02_adverse_media (id, org_id, screening_id, subject_name, status, summary, findings, provider, model, run_by, run_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id, input.orgId, input.screeningId, input.name, result.status, result.summary, JSON.stringify(result.findings), result.provider, result.model, input.actor?.id ?? null, now());
    audit(db, { orgId: input.orgId, actor: input.actor, category: 'CDD', action: 'ADVERSE_MEDIA_RUN', objectType: 'SCREENING', objectId: input.screeningId,
      details: { mediaId: id, status: result.status, findings: result.findings.length } });
  });
  return id;
}

export function adverseMediaOf(db: Db, screeningId: string) {
  const m = one(db, `SELECT a.*, d.decision, d.reason, d.actor_id, d.decided_at, u.display_name AS decider
                       FROM m02_adverse_media a LEFT JOIN m02_adverse_decisions d ON d.media_id = a.id LEFT JOIN users u ON u.id = d.actor_id
                      WHERE a.screening_id = ?`, screeningId);
  if (!m) return null;
  return {
    id: m.id as string, status: m.status as AdverseStatus, summary: m.summary as string, findings: JSON.parse(m.findings) as AdverseFinding[],
    provider: m.provider as string, model: m.model as string | null, runAt: m.run_at as string,
    decision: m.decision ? { decision: m.decision as 'TRUE_MATCH' | 'FALSE_MATCH', reason: m.reason as string, by: (m.decider as string) ?? 'user', at: m.decided_at as string } : null,
    /** Outcome for people: pending when there are findings nobody has decided yet. */
    outcome: (m.status === 'POTENTIAL_ADVERSE' ? (m.decision ?? 'PENDING_REVIEW') : m.status === 'CLEAR' ? 'NO_MATCH' : m.status) as string,
  };
}

export function decideAdverseMedia(db: Db, actor: AuthUser, mediaId: string, decision: 'TRUE_MATCH' | 'FALSE_MATCH', reason: string): string | null {
  return tx(db, () => {
    const m = one(db, 'SELECT * FROM m02_adverse_media WHERE id = ? AND org_id = ?', mediaId, actor.orgId);
    if (!m) return null;
    if (m.status !== 'POTENTIAL_ADVERSE') throw conflict('NOTHING_TO_DECIDE', 'There are no findings to decide on');
    if (one(db, 'SELECT 1 AS x FROM m02_adverse_decisions WHERE media_id = ?', mediaId)) throw conflict('ALREADY_DECIDED', 'This result already has a decision');
    run(db, 'INSERT INTO m02_adverse_decisions (id, org_id, media_id, decision, reason, actor_id, decided_at) VALUES (?, ?, ?, ?, ?, ?, ?)', newId(), m.org_id, mediaId, decision, reason, actor.id, now());
    audit(db, { orgId: m.org_id, actor, category: 'CDD', action: 'ADVERSE_MEDIA_DECISION', objectType: 'SCREENING', objectId: m.screening_id, details: { mediaId, decision } });
    return m.screening_id as string;
  });
}

/** Contract used by the risk module: does this customer have an adverse-media TRUE match recorded? Latest screening that ran adverse media decides. */
export function adverseTrueFor(db: Db, orgId: string, customerId: string): boolean {
  const row = one(db, `SELECT a.id, d.decision FROM m02_adverse_media a JOIN m02_screenings s ON s.id = a.screening_id
                         LEFT JOIN m02_adverse_decisions d ON d.media_id = a.id
                        WHERE a.org_id = ? AND s.customer_id = ? AND a.status = 'POTENTIAL_ADVERSE' ORDER BY a.run_at DESC LIMIT 1`, orgId, customerId);
  return row?.decision === 'TRUE_MATCH';
}

export function allAdverseOutcomes(db: Db, orgId: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const r of all(db, `SELECT s.customer_id, a.status, d.decision FROM m02_adverse_media a JOIN m02_screenings s ON s.id = a.screening_id
                            LEFT JOIN m02_adverse_decisions d ON d.media_id = a.id WHERE a.org_id = ? AND s.customer_id IS NOT NULL ORDER BY a.run_at`, orgId)) {
    out.set(r.customer_id, r.status === 'POTENTIAL_ADVERSE' ? (r.decision ?? 'PENDING_REVIEW') : r.status === 'CLEAR' ? 'NO_MATCH' : r.status);
  }
  return out;
}
