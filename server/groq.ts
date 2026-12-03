// Groq (OpenAI-compatible API) as a second TEXT provider after Gemini. Never used for audio/images/PDF input.
const GROQ_URL = 'https://api.groq.com/openai/v1/chat/completions';

import { authorizeExternal, externalAllowed } from './costPolicy.ts';

export function groqEnabled(): boolean {
  return Boolean(process.env.GROQ_API_KEY?.trim()) && externalAllowed('groq');
}

export function groqModels(): string[] {
  return (process.env.GROQ_MODELS || 'openai/gpt-oss-120b,openai/gpt-oss-20b')
    .split(',')
    .map((m) => m.trim())
    .filter(Boolean);
}

/** True only for plain text requests (no inline files, no audio/image output). */
export function isGroqCompatible(params: any): boolean {
  if (params?.config?.responseModalities) return false;
  const parts = collectParts(params?.contents);
  if (parts.length === 0) return false;
  return parts.every((p) => typeof p === 'string' || (p && typeof p.text === 'string' && !p.inlineData && !p.fileData));
}

function collectParts(contents: any): any[] {
  if (contents == null) return [];
  if (typeof contents === 'string') return [contents];
  if (Array.isArray(contents)) return contents.flatMap((c) => (typeof c === 'string' ? [c] : collectParts(c)));
  if (Array.isArray(contents.parts)) return contents.parts;
  return [];
}

export function buildGroqMessages(params: any): Array<{ role: 'system' | 'user'; content: string }> {
  const text = collectParts(params.contents)
    .map((p) => (typeof p === 'string' ? p : p.text))
    .join('\n\n');
  const messages: Array<{ role: 'system' | 'user'; content: string }> = [];
  const sys = params.config?.systemInstruction;
  const sysText =
    typeof sys === 'string' ? sys : collectParts(sys).map((p) => (typeof p === 'string' ? p : p.text)).join('\n');
  const wantsJson = params.config?.responseMimeType === 'application/json';
  const schemaNote =
    wantsJson && params.config?.responseSchema
      ? `\n\nأعد الناتج JSON صالحاً فقط (بدون أي نص خارجه) يطابق هذا المخطط حرفياً:\n${JSON.stringify(params.config.responseSchema)}`
      : wantsJson
        ? '\n\nأعد الناتج JSON صالحاً فقط، بدون أي نص خارجه.'
        : '';
  if (sysText) messages.push({ role: 'system', content: sysText });
  messages.push({ role: 'user', content: text + schemaNote });
  return messages;
}

export async function callGroq(
  params: any,
  fetchImpl: typeof fetch = fetch
): Promise<{ text: string; usageMetadata: { totalTokenCount: number }; provider: 'groq'; model: string }> {
  const key = process.env.GROQ_API_KEY?.trim();
  if (!key) throw new Error('GROQ_API_KEY غير مهيأ.');
  authorizeExternal('groq');
  const wantsJson = params.config?.responseMimeType === 'application/json';
  let lastErr: unknown;
  for (const model of groqModels()) {
    try {
      const res = await fetchImpl(GROQ_URL, {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model,
          messages: buildGroqMessages(params),
          temperature: params.config?.temperature ?? 0.3,
          ...(wantsJson ? { response_format: { type: 'json_object' } } : {}),
        }),
      });
      if (!res.ok) throw new Error(`Groq ${res.status}: ${(await res.text()).slice(0, 200)}`);
      const data = (await res.json()) as any;
      const text = data?.choices?.[0]?.message?.content;
      if (typeof text !== 'string' || !text.trim()) throw new Error('Groq returned empty text');
      return { text, usageMetadata: { totalTokenCount: data?.usage?.total_tokens ?? 0 }, provider: 'groq', model };
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr;
}
