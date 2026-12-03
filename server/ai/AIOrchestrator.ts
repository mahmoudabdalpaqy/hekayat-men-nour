import os from 'node:os';
import * as g from '../gemini.ts';
import { checkExternal } from '../costPolicy.ts';
import { PublicError } from '../publicError.ts';
import { AiJobQueue } from './jobQueue.ts';
import { concurrencyLimit as deviceLimit } from './localAi.ts';

/**
 * The one door to AI providers (mandate 7.1). THIN on purpose: it does not change what any provider does.
 * It (1) names every AI operation and the provider that runs it, (2) checks the zero-cost policy before the call and says why
 * a call is refused, (3) records where each operation ran and how it ended, (4) reports what the machine can do.
 * Application code imports AI functions from here, never from gemini.ts or groq.ts (a test enforces that).
 * NOT here yet: model downloads, Ollama, scheduling or memory management, per-device model choice (mandate 7.2 to 7.3).
 */
export type AiProvider = 'gemini' | 'none';
export interface AiOperation { id: string; provider: AiProvider; label: string }

export const AI_OPERATIONS: Record<string, AiOperation> = {
  'story.generate': { id: 'story.generate', provider: 'gemini', label: 'تأليف قصة من المصادر' },
  'story.split': { id: 'story.split', provider: 'gemini', label: 'تقسيم القصة إلى أحداث' },
  'story.verify': { id: 'story.verify', provider: 'gemini', label: 'التحقق من أحداث القصة' },
  'library.rag': { id: 'library.rag', provider: 'gemini', label: 'إجابة مبنية على نصوص المكتبة' },
  'library.summarize': { id: 'library.summarize', provider: 'gemini', label: 'تلخيص كتاب' },
  'library.ocr': { id: 'library.ocr', provider: 'gemini', label: 'قراءة كتاب ممسوح ضوئيا (OCR)' },
  'library.embed': { id: 'library.embed', provider: 'gemini', label: 'تضمين النصوص للبحث الدلالي' },
  'studio.scenes': { id: 'studio.scenes', provider: 'gemini', label: 'توليد مشاهد الفيديو' },
  'studio.tts': { id: 'studio.tts', provider: 'gemini', label: 'تعليق صوتي' },
  'raw.client': { id: 'raw.client', provider: 'gemini', label: 'طلب مخصص (الخط الزمني، المصادر العامة)' },
};

export interface AiRecord { op: string; provider: AiProvider; outcome: 'ok' | 'blocked' | 'error'; at: string; ms: number; reason?: string }
const LOG_MAX = 200;
/** Every AI operation goes through this queue. Limit: AI_MAX_CONCURRENCY if set, else from this device's RAM and cores. */
export const aiQueue = new AiJobQueue((() => { const e = Number(process.env.AI_MAX_CONCURRENCY); return Number.isInteger(e) && e >= 1 ? e : deviceLimit(Math.round(os.totalmem() / 1048576), os.cpus().length); })());
const log: AiRecord[] = [];
const counts: Record<string, { ok: number; blocked: number; error: number }> = {};
function record(r: AiRecord): void {
  log.push(r); if (log.length > LOG_MAX) log.shift();
  const c = (counts[r.op] ??= { ok: 0, blocked: 0, error: 0 }); c[r.outcome]++;
}
export function resetAiLogForTests(): void { log.length = 0; for (const k of Object.keys(counts)) delete counts[k]; }

/** Would this operation be allowed right now, and if not, why. No side effects. */
export function checkAiOperation(op: string, env?: NodeJS.ProcessEnv): { ok: true; provider: AiProvider } | { ok: false; provider: AiProvider; reason: string } {
  const def = AI_OPERATIONS[op];
  if (!def) return { ok: false, provider: 'none', reason: `عملية ذكاء اصطناعي غير معروفة: ${op}` };
  if (def.provider === 'none') return { ok: true, provider: 'none' };
  const d = checkExternal(def.provider, env ? { env } : undefined);
  return d.ok ? { ok: true, provider: def.provider } : { ok: false, provider: def.provider, reason: d.message };
}

function gate(op: string): AiProvider {
  const t0 = Date.now();
  const c = checkAiOperation(op);
  if (!c.ok) { record({ op, provider: c.provider, outcome: 'blocked', at: new Date().toISOString(), ms: Date.now() - t0, reason: c.reason }); throw new PublicError(c.reason); }
  return c.provider;
}
/**
 * Does not pre-gate: each provider function already has its own early returns (no chunks, no texts) that
 * involve no provider, and refuses through the zero-cost gate when it really needs one. The wrapper records
 * the outcome and tells a lock refusal ("blocked") from a provider failure ("error").
 */
function wrap<A extends unknown[], R>(op: string, fn: (...a: A) => Promise<R>): (...a: A) => Promise<R> {
  return async (...a: A): Promise<R> => {
    const provider = AI_OPERATIONS[op]?.provider ?? 'none'; const t0 = Date.now();
    try { const r = await aiQueue.run(() => fn(...a)); record({ op, provider, outcome: 'ok', at: new Date().toISOString(), ms: Date.now() - t0 }); return r; }
    catch (e) {
      const msg = e instanceof Error ? e.message : 'error';
      record({ op, provider, outcome: /قفل الصفر تكلفة/.test(msg) ? 'blocked' : 'error', at: new Date().toISOString(), ms: Date.now() - t0, reason: msg.slice(0, 200) });
      throw e;
    }
  };
}

export const generateGroundedStory = wrap('story.generate', g.generateGroundedStory);
export const splitStoryIntoEvents = wrap('story.split', g.splitStoryIntoEvents);
export const verifyEventsAgainstEvidence = wrap('story.verify', g.verifyEventsAgainstEvidence);
export const synthesizeRagAnswer = wrap('library.rag', g.synthesizeRagAnswer);
export const summarizeBookGrounded = wrap('library.summarize', g.summarizeBookGrounded);
export const ocrPdfWithGemini = wrap('library.ocr', g.ocrPdfWithGemini);
export const embedTexts = wrap('library.embed', g.embedTexts);
export const generateStoryboardScenes = wrap('studio.scenes', g.generateStoryboardScenes);
export const generateArabicSpeechWav = wrap('studio.tts', g.generateArabicSpeechWav);
/** For the few callers that build their own request (timeline, public sources): same gate and the same record. */
export function getGeminiClient(): ReturnType<typeof g.getGeminiClient> {
  const provider = gate('raw.client'); const t0 = Date.now();
  try { const c = g.getGeminiClient(); record({ op: 'raw.client', provider, outcome: 'ok', at: new Date().toISOString(), ms: Date.now() - t0 }); return c; }
  catch (e) { record({ op: 'raw.client', provider, outcome: 'error', at: new Date().toISOString(), ms: Date.now() - t0, reason: e instanceof Error ? e.message.slice(0, 200) : 'error' }); throw e; }
}
export type { UsageMetrics } from '../gemini.ts';
/** Response-schema type constants for callers that build their own request. A constant, not a call. */
export { Type } from '@google/genai';

/** What the machine offers, read from the operating system. Says nothing about which model would fit: that is not built. */
export function deviceCapabilities() {
  const cpus = os.cpus();
  return { platform: process.platform, arch: process.arch, cpuCores: cpus.length, cpuModel: cpus[0]?.model ?? 'unknown', totalMemoryMB: Math.round(os.totalmem() / 1048576), freeMemoryMB: Math.round(os.freemem() / 1048576), gpu: 'not detected (not checked)' };
}

/** For the admin screen and for support: every operation, who runs it, whether it may run now and why not, and what happened so far. */
export function aiStatus() {
  return {
    operations: Object.values(AI_OPERATIONS).map((o) => { const c = checkAiOperation(o.id); return { id: o.id, label: o.label, provider: o.provider, allowedNow: c.ok, ...(c.ok ? {} : { reason: c.reason }), counts: counts[o.id] ?? { ok: 0, blocked: 0, error: 0 } }; }),
    recent: log.slice(-20),
    device: deviceCapabilities(),
    queue: aiQueue.state,
    notBuilt: ['local model download and removal', 'running any local model (nothing local is wired to a feature)', 'downloading or removing models', 'GPU detection', 'queueing for any local model (the queue exists and is applied to every AI call)'],
  };
}

export { detectOllama, recommendTier, concurrencyLimit, AI_TIERS, resolveOllamaUrl } from './localAi.ts';
