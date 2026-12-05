/**
 * Optional local-model pass over an extractive summary (mandate 10, stage 2).
 *
 * The owner's rule: a summary may never contain a sentence that is not in the book. So the local model is never
 * asked to write. It is asked to pick and order numbered sentences that are already there, and it answers with
 * numbers. Anything outside the list, repeated, or non-numeric is dropped, so the worst a bad model can do is
 * change the order. Any failure returns null and the plain extractive summary stands.
 *
 * Off by default: it runs only when LOCAL_AI_SUMMARY=1, and only against this machine
 * (ai/localAi.resolveOllamaUrl refuses a remote address). No key, no paid service, nothing leaves the device.
 */
import { detectOllama, resolveOllamaUrl } from './ai/localAi.ts';

export interface LocalModelResult {
  order: number[];
  model: string;
}

/** Which sentence numbers the model chose, in its order. Out-of-range, repeated and non-integer numbers are dropped. */
export function parseOrder(raw: string, count: number): number[] {
  const seen = new Set<number>();
  const order: number[] = [];
  for (const token of raw.match(/\d+/g) ?? []) {
    const n = Number(token);
    if (!Number.isInteger(n) || n < 1 || n > count || seen.has(n)) continue;
    seen.add(n);
    order.push(n - 1);
  }
  return order;
}

/** Apply a verified order; sentences the model left out stay out, and nothing new can come in. */
export function applyOrder<T>(lines: T[], order: number[]): T[] {
  const picked = order.map((i) => lines[i]).filter((l): l is T => l !== undefined);
  return picked.length > 0 ? picked : lines;
}

export interface LocalSummaryOptions {
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  totalMemoryMB?: number;
}

/** Is the local summary pass switched on, and is the address one we are allowed to talk to? */
export function localSummaryEnabled(env: NodeJS.ProcessEnv = process.env): { enabled: boolean; baseUrl: string; why?: string } {
  const on = env.LOCAL_AI_SUMMARY === '1';
  const resolved = resolveOllamaUrl(env);
  if (!on) return { enabled: false, baseUrl: resolved.url, why: 'المسار المحلي غير مُفعّل (LOCAL_AI_SUMMARY)' };
  if (!resolved.allowed) return { enabled: false, baseUrl: resolved.url, why: 'عنوان Ollama ليس على هذا الجهاز؛ رُفض.' };
  return { enabled: true, baseUrl: resolved.url };
}

/**
 * Ask the local model which sentences to keep and in what order, then return only that order.
 * Null on any failure (no model installed, no answer, empty choice) so the caller keeps the extractive summary.
 */
export async function reorderWithLocalModel(sentences: string[], options: LocalSummaryOptions = {}): Promise<LocalModelResult | null> {
  if (sentences.length === 0) return null;
  const env = options.env ?? process.env;
  const gate = localSummaryEnabled(env);
  if (!gate.enabled) return null;
  const fetchImpl = options.fetchImpl ?? fetch;
  const report = await detectOllama({ env, totalMemoryMB: options.totalMemoryMB ?? 8192, fetchImpl, timeoutMs: options.timeoutMs ?? 1500 });
  const model = report.models.find((m) => m.fit !== 'too-large')?.name;
  if (!model) return null;
  const numbered = sentences.map((s, i) => `${i + 1}. ${s}`).join('\n');
  const prompt = [
    'أمامك جمل مأخوذة حرفيًا من كتاب. اختر أهمها ورتبها بترتيب منطقي.',
    'ممنوع تمامًا كتابة أي كلمة من عندك. أعد أرقام الجمل فقط، مفصولة بفواصل.',
    '',
    numbered,
  ].join('\n');
  try {
    const res = await fetchImpl(`${gate.baseUrl}/api/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, prompt, stream: false, options: { temperature: 0 } }),
      signal: AbortSignal.timeout(options.timeoutMs ?? 20000),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { response?: unknown };
    const order = parseOrder(String(data.response ?? ''), sentences.length);
    if (order.length === 0) return null;
    return { order, model };
  } catch {
    return null;
  }
}
