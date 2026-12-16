/**
 * AI connector. One narrow door to the language model, used by the document reader, the auto-fill of CDD forms and the
 * adverse-media check. Today it calls the Anthropic Messages API with a key kept in the server environment
 * (ANTHROPIC_API_KEY). The key is never sent to the browser and never stored in the database.
 *
 * When the organisation moves to AWS the same interface can be served by Amazon Bedrock: only `callModel` changes.
 * Bedrock is NOT IMPLEMENTED here.
 *
 * Nothing in the application pretends the model answered: when no key is set, `aiStatus().configured` is false and the
 * features say so instead of returning invented results.
 */

export type AiBlock =
  | { type: 'text'; text: string }
  | { type: 'document'; source: { type: 'base64'; media_type: 'application/pdf'; data: string } }
  | { type: 'image'; source: { type: 'base64'; media_type: 'image/jpeg' | 'image/png'; data: string } };

export interface AiRequest {
  system: string;
  content: AiBlock[];
  maxTokens?: number;
  /** Let the model search the public web (used by adverse media). */
  webSearch?: { maxUses: number };
}
export interface AiResult { text: string; model: string; searched: boolean }

export type AiClient = (req: AiRequest) => Promise<AiResult>;

export const DEFAULT_MODEL = 'claude-sonnet-5-5';

export function aiStatus(): { configured: boolean; provider: string; model: string; note: string } {
  const configured = !!process.env.ANTHROPIC_API_KEY?.trim();
  return {
    configured, provider: 'Anthropic Claude API', model: process.env.AI_MODEL?.trim() || DEFAULT_MODEL,
    note: configured
      ? 'AI is connected. Everything it produces is a suggestion that a person must check.'
      : 'AI is NOT CONFIGURED: set ANTHROPIC_API_KEY in the server environment (.env). Until then document reading, auto-fill and adverse-media search are unavailable.',
  };
}

let override: AiClient | null = null;
/** Tests install a fake model here; production code never calls this. */
export function setAiClientForTests(c: AiClient | null): void { override = c; }

const callModel: AiClient = async (req) => {
  const key = process.env.ANTHROPIC_API_KEY?.trim();
  if (!key) throw new Error('AI_NOT_CONFIGURED');
  const model = process.env.AI_MODEL?.trim() || DEFAULT_MODEL;
  const body: Record<string, unknown> = {
    model, max_tokens: req.maxTokens ?? 4000, system: req.system, messages: [{ role: 'user', content: req.content }],
  };
  if (req.webSearch) body.tools = [{ type: 'web_search_20250305', name: 'web_search', max_uses: req.webSearch.maxUses }];
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST', signal: AbortSignal.timeout(120_000),
    headers: { 'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01' },
    body: JSON.stringify(body),
  });
  const json: any = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`AI service answered HTTP ${res.status}${json?.error?.message ? `: ${String(json.error.message).slice(0, 200)}` : ''}`);
  const blocks: any[] = Array.isArray(json?.content) ? json.content : [];
  const text = blocks.filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim();
  return { text, model: json?.model ?? model, searched: blocks.some((b) => b.type === 'server_tool_use' || b.type === 'web_search_tool_result') };
};

export const askModel: AiClient = (req) => (override ?? callModel)(req);

/** Pulls the first JSON object out of a model answer (it may be wrapped in a code fence or prose). */
export function parseJsonAnswer(text: string): any {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(text);
  const candidate = fenced ? fenced[1] : text;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('The AI answer did not contain a result that could be read');
  return JSON.parse(candidate.slice(start, end + 1));
}
