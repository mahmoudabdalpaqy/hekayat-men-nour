/**
 * Local AI discovery (mandate 7.2 / 7.3). Read-only: it asks a local Ollama what it has and says
 * which of those models the device can plausibly hold. It does NOT download, delete, or run any model,
 * and no user text is sent anywhere by this file.
 */
export type AiTier = 0 | 1 | 2;
export const AI_TIERS: Record<AiTier, { label: string; covers: string }> = {
  0: { label: 'بدون ذكاء اصطناعي', covers: 'استخراج النص، البحث النصي، التقسيم، الفهرسة، الكلمات المفتاحية، الإحصاءات' },
  1: { label: 'ذكاء اصطناعي محلي خفيف', covers: 'تلخيص، تصنيف، استخراج معلومات، مساعدة في السيناريو (نماذج صغيرة)' },
  2: { label: 'ذكاء اصطناعي محلي متقدم', covers: 'نصوص طويلة، مراجعة معرفية، سيناريوهات معقدة (نماذج كبيرة)' },
};

export interface LocalModel { name: string; sizeBytes: number; fit: 'fits' | 'tight' | 'too-large'; }
export interface OllamaReport {
  available: boolean; baseUrl: string; models: LocalModel[]; error?: string; refusedRemote?: boolean;
}

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

/** Ollama's address. Anything but this machine is refused unless the owner sets OLLAMA_ALLOW_REMOTE=1: no user data leaves the device unasked. */
export function resolveOllamaUrl(env: NodeJS.ProcessEnv = process.env): { url: string; remote: boolean; allowed: boolean } {
  const raw = (env.OLLAMA_HOST || 'http://127.0.0.1:11434').trim();
  const url = /^https?:\/\//.test(raw) ? raw : `http://${raw}`;
  let host = '';
  try { host = new URL(url).hostname; } catch { return { url, remote: true, allowed: false }; }
  const remote = !LOOPBACK.has(host);
  return { url: url.replace(/\/+$/, ''), remote, allowed: !remote || env.OLLAMA_ALLOW_REMOTE === '1' };
}

/** Rule-of-thumb only: a model file needs about its size in RAM plus headroom. Estimate, not a measurement; GPU is not considered. */
export function modelFit(sizeBytes: number, totalMemoryMB: number): LocalModel['fit'] {
  const needMB = (sizeBytes / 1048576) * 1.3;
  if (needMB <= totalMemoryMB * 0.5) return 'fits';
  if (needMB <= totalMemoryMB * 0.8) return 'tight';
  return 'too-large';
}

/** Highest tier the device can plausibly hold, from RAM alone (estimate; 8 GB / no GPU stays at light models). */
export function recommendTier(totalMemoryMB: number): { tier: AiTier; why: string } {
  if (totalMemoryMB < 4096) return { tier: 0, why: 'ذاكرة أقل من 4 جيجا: الأنسب بدون نموذج محلي' };
  if (totalMemoryMB < 16384) return { tier: 1, why: 'ذاكرة بين 4 و16 جيجا: نماذج صغيرة فقط (تقدير، لم يُقِس الجهاز فعلياً)' };
  return { tier: 2, why: 'ذاكرة 16 جيجا فأكثر: نماذج أكبر ممكنة (تقدير؛ البطاقة الرسومية لم تُفحص)' };
}

export async function detectOllama(opts: { env?: NodeJS.ProcessEnv; totalMemoryMB: number; fetchImpl?: typeof fetch; timeoutMs?: number }): Promise<OllamaReport> {
  const r = resolveOllamaUrl(opts.env);
  if (!r.allowed) return { available: false, baseUrl: r.url, models: [], refusedRemote: true, error: 'عنوان Ollama ليس على هذا الجهاز؛ رُفض لأن بياناتك لن تُرسل لجهاز آخر دون موافقتك (OLLAMA_ALLOW_REMOTE).' };
  const f = opts.fetchImpl ?? fetch;
  try {
    const res = await f(`${r.url}/api/tags`, { signal: AbortSignal.timeout(opts.timeoutMs ?? 1500) });
    if (!res.ok) return { available: false, baseUrl: r.url, models: [], error: `Ollama ردّ بالحالة ${res.status}` };
    const j = (await res.json()) as { models?: Array<{ name?: unknown; size?: unknown }> };
    const models = (j.models ?? []).filter((m) => typeof m.name === 'string').map((m) => {
      const sizeBytes = typeof m.size === 'number' ? m.size : 0;
      return { name: String(m.name), sizeBytes, fit: modelFit(sizeBytes, opts.totalMemoryMB) };
    });
    return { available: true, baseUrl: r.url, models };
  } catch (e) {
    return { available: false, baseUrl: r.url, models: [], error: e instanceof Error && e.name === 'TimeoutError' ? 'انتهت المهلة: Ollama لا يردّ' : 'Ollama غير مشغّل على هذا الجهاز (ليس شرطاً لتشغيل التطبيق)' };
  }
}

/** How many AI jobs may run at once for this device. Not yet enforced by any caller: nothing local runs yet. */
export function concurrencyLimit(totalMemoryMB: number, cpuCores: number): number {
  if (totalMemoryMB < 4096) return 1;
  return Math.max(1, Math.min(2, Math.floor(cpuCores / 2)));
}
