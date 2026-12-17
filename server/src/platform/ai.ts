/**
 * AI connector. One narrow door to the language model, used by the document reader, the auto-fill of CDD forms and the
 * adverse-media check. Today it calls the Anthropic Messages API with a key kept in the server environment
 * (ANTHROPIC_API_KEY), or Google Gemini with GEMINI_API_KEY (AI_PROVIDER=gemini; has a free tier, for testing with synthetic data). The key is never sent to the browser and never stored in the database.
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
export interface AiResult { text: string; model: string; searched: boolean; /** Pages the answer was grounded on, when the provider reports them (Gemini). */ sources?: { uri: string; title: string }[] }

export type AiClient = (req: AiRequest) => Promise<AiResult>;

export const DEFAULT_MODEL = 'claude-sonnet-5-5';
export const DEFAULT_GEMINI_MODEL = 'gemini-2.5-flash';

export type AiProvider = 'anthropic' | 'gemini';

/** AI_PROVIDER wins when set; otherwise whichever key is present (Anthropic first). */
export function aiProvider(): AiProvider {
  const p = process.env.AI_PROVIDER?.trim().toLowerCase();
  if (p === 'gemini' || p === 'anthropic') return p;
  if (!process.env.ANTHROPIC_API_KEY?.trim() && process.env.GEMINI_API_KEY?.trim()) return 'gemini';
  return 'anthropic';
}

export function aiStatus(): { configured: boolean; provider: string; model: string; note: string } {
  const p = aiProvider();
  const configured = !!(p === 'gemini' ? process.env.GEMINI_API_KEY : process.env.ANTHROPIC_API_KEY)?.trim();
  const model = process.env.AI_MODEL?.trim() || (p === 'gemini' ? DEFAULT_GEMINI_MODEL : DEFAULT_MODEL);
  return {
    configured, provider: p === 'gemini' ? 'Google Gemini API' : 'Anthropic Claude API', model,
    note: configured
      ? (p === 'gemini'
          ? 'AI is connected (Google Gemini). Everything it produces is a suggestion that a person must check. Use synthetic test data only: free-tier inputs may be used by Google to improve its products.'
          : 'AI is connected. Everything it produces is a suggestion that a person must check.')
      : `AI is NOT CONFIGURED: set ${p === 'gemini' ? 'GEMINI_API_KEY' : 'ANTHROPIC_API_KEY'} in the server environment (.env). Until then document reading, auto-fill and adverse-media search are unavailable.`,
  };
}

let override: AiClient | null = null;
/** Tests install a fake model here; production code never calls this. */
export function setAiClientForTests(c: AiClient | null): void { override = c; }

const callAnthropic: AiClient = async (req) => {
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

/** Google Gemini (generateContent). Web search uses Google Search grounding; `sources` lists the pages it grounded on. */
const callGemini: AiClient = async (req) => {
  const key = process.env.GEMINI_API_KEY?.trim();
  if (!key) throw new Error('AI_NOT_CONFIGURED');
  const model = process.env.AI_MODEL?.trim() || DEFAULT_GEMINI_MODEL;
  const parts = req.content.map((b) => b.type === 'text' ? { text: b.text } : { inlineData: { mimeType: b.source.media_type, data: b.source.data } });
  const body: Record<string, unknown> = {
    systemInstruction: { parts: [{ text: req.system }] },
    contents: [{ role: 'user', parts }],
    generationConfig: { maxOutputTokens: req.maxTokens ?? 4000, temperature: 0 },
  };
  if (req.webSearch) body.tools = [{ google_search: {} }];
  let res!: Response;
  let json: any = null;
  // Gemini answers 503 when a model is busy; that is temporary, so try again a few times before giving up.
  for (let attempt = 0; attempt < 4; attempt++) {
    res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
      method: 'POST', signal: AbortSignal.timeout(120_000),
      headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify(body),
    });
    json = await res.json().catch(() => null);
    if (res.status !== 503 || attempt === 3) break;
    await new Promise((r) => setTimeout(r, 2000 * (attempt + 1)));
  }
  if (!res.ok) throw new Error(`AI service answered HTTP ${res.status}${json?.error?.message ? `: ${String(json.error.message).slice(0, 200)}` : ''}`);
  const cand = json?.candidates?.[0];
  const text = (cand?.content?.parts ?? []).map((p: any) => p.text ?? '').join('\n').trim();
  if (!text) throw new Error(`The AI returned no answer${cand?.finishReason ? ` (${cand.finishReason})` : json?.promptFeedback?.blockReason ? ` (${json.promptFeedback.blockReason})` : ''}`);
  const gm = cand?.groundingMetadata;
  const sources = (gm?.groundingChunks ?? []).map((c: any) => ({ uri: String(c?.web?.uri ?? ''), title: String(c?.web?.title ?? '') })).filter((s: any) => s.uri);
  return { text, model: json?.modelVersion ?? model, searched: !!(gm?.webSearchQueries?.length || sources.length), sources };
};

const callModel: AiClient = (req) => (aiProvider() === 'gemini' ? callGemini(req) : callAnthropic(req));

export const askModel: AiClient = (req) => (override ?? callModel)(req);

/** Pulls the first JSON object out of a model answer (it may be wrapped in a code fence or prose). */
export function parseJsonAnswer(text: string): any {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(text);
  const candidate = fenced ? fenced[1] : text;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('The AI answer did not contain a result that could be read');
  const body = candidate.slice(start, end + 1);
  try { return JSON.parse(body); }
  // Models sometimes put a raw line break inside a text value, which JSON forbids; read it as a space.
  catch { return JSON.parse(body.replace(/[\u0000-\u001f]/g, ' ')); }
}
