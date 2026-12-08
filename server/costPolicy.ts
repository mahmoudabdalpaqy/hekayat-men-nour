import fs from 'node:fs';
import path from 'node:path';
import { PublicError } from './publicError.ts';
import { writeFileAtomic } from './atomicFile.ts';

/**
 * ZERO_COST_LOCKED: the one central gate every external AI / paid-capable service must pass (mandate 3.2).
 * Locked is the DEFAULT. Locked means: a provider that could ever bill the owner (billable !== 'none') is refused
 * unless the owner explicitly listed it in ZERO_COST_ALLOW_EXTERNAL (a deliberate, logged opt-in that says "this key is
 * a free-tier key with billing disabled"). Free public data sources with no billing (Quran.com, mp3quran, Wikimedia
 * Commons) and local execution are always allowed. A free key does NOT prove zero cost, so having a key is never enough.
 * `termsVerifiedAt` is null until a human/agent has read the current terms and recorded the date: unverified stays visible.
 */
export type Billable = 'none' | 'possible' | 'yes';
export interface ProviderPolicy {
  id: string;
  label: string;
  kind: 'ai' | 'storage' | 'data' | 'local';
  execution: 'local' | 'external';
  billable: Billable;
  /** Where the current terms/quota are documented (to be verified before relying on them). */
  termsUrl: string | null;
  termsVerifiedAt: string | null;
  /** Calls per UTC day for the whole platform. null = no cap needed (local or no-cost public data). */
  defaultDailyCap: number | null;
  privacyNote: string;
}

export const PROVIDERS: Record<string, ProviderPolicy> = {
  gemini: { id: 'gemini', label: 'Google Gemini API', kind: 'ai', execution: 'external', billable: 'possible', termsUrl: 'https://ai.google.dev/gemini-api/docs/pricing', termsVerifiedAt: null, defaultDailyCap: 300, privacyNote: 'Text sent to Google. Free-tier data may be used to improve Google products. Never send private user uploads without consent.' },
  groq: { id: 'groq', label: 'Groq API', kind: 'ai', execution: 'external', billable: 'possible', termsUrl: 'https://console.groq.com/docs/rate-limits', termsVerifiedAt: null, defaultDailyCap: 300, privacyNote: 'Text sent to Groq.' },
  gcs: { id: 'gcs', label: 'Google Cloud Storage / Firebase Storage', kind: 'storage', execution: 'external', billable: 'yes', termsUrl: null, termsVerifiedAt: null, defaultDailyCap: null, privacyNote: 'Needs a billing plan on the owner account. Refused while locked.' },
  quran_com: { id: 'quran_com', label: 'Quran.com text API', kind: 'data', execution: 'external', billable: 'none', termsUrl: null, termsVerifiedAt: null, defaultDailyCap: null, privacyNote: 'Public text; only the surah number is sent. Terms and app registration still to be confirmed before public launch.' },
  mp3quran: { id: 'mp3quran', label: 'mp3quran audio streaming', kind: 'data', execution: 'external', billable: 'none', termsUrl: null, termsVerifiedAt: null, defaultDailyCap: null, privacyNote: 'Public audio stream.' },
  wikimedia_commons: { id: 'wikimedia_commons', label: 'Wikimedia Commons', kind: 'data', execution: 'external', billable: 'none', termsUrl: 'https://commons.wikimedia.org/wiki/Commons:Reusing_content_outside_Wikimedia', termsVerifiedAt: null, defaultDailyCap: null, privacyNote: 'Only search terms are sent. CC0, CC BY and public-domain images only.' },
  local_embeddings: { id: 'local_embeddings', label: 'Local multilingual-e5 embeddings', kind: 'local', execution: 'local', billable: 'none', termsUrl: null, termsVerifiedAt: null, defaultDailyCap: null, privacyNote: 'Runs on the server CPU. First use downloads the model.' },
  whisper_cpp: { id: 'whisper_cpp', label: 'whisper.cpp (local)', kind: 'local', execution: 'local', billable: 'none', termsUrl: null, termsVerifiedAt: null, defaultDailyCap: null, privacyNote: 'Runs locally.' },
};

export function isZeroCostLocked(env: NodeJS.ProcessEnv = process.env): boolean {
  // Only an explicit, exact "false" unlocks. Typos, empty, "0", "no" all stay LOCKED (fail safe).
  return (env.ZERO_COST_LOCKED ?? '').trim().toLowerCase() !== 'false';
}

export function allowedExternal(env: NodeJS.ProcessEnv = process.env): Set<string> {
  return new Set((env.ZERO_COST_ALLOW_EXTERNAL ?? '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean));
}

const usage = new Map<string, { day: string; count: number; refused: number }>();
/** Providers whose free quota ran out (HTTP 429 / RESOURCE_EXHAUSTED): no request is sent until `until` (next UTC midnight). */
const breakers = new Map<string, { until: number; reason: string }>();

// The counters and breakers survive a restart: a crash loop must not reset the day's cap.
const stateFile = (env: NodeJS.ProcessEnv = process.env) => path.join(env.ZERO_COST_STATE_DIR || path.resolve('data', 'registry'), 'cost-state.json');
let loadedFrom: string | null = null;
function loadState(env: NodeJS.ProcessEnv = process.env): void {
  const f = stateFile(env);
  if (loadedFrom === f) return;
  loadedFrom = f;
  try {
    const j = JSON.parse(fs.readFileSync(f, 'utf8')) as { usage?: Record<string, { day: string; count: number; refused: number }>; breakers?: Record<string, { until: number; reason: string }> };
    for (const [k, v] of Object.entries(j.usage ?? {})) if (!usage.has(k)) usage.set(k, v);
    for (const [k, v] of Object.entries(j.breakers ?? {})) if (!breakers.has(k)) breakers.set(k, v);
  } catch { /* no state yet, or unreadable: start empty (fail towards counting from zero only for a missing file) */ }
}
function saveState(env: NodeJS.ProcessEnv = process.env): void {
  try { writeFileAtomic(stateFile(env), JSON.stringify({ usage: Object.fromEntries(usage), breakers: Object.fromEntries(breakers) })); } catch (e) { console.warn('cost state not saved:', e instanceof Error ? e.message : e); }
}
const nextUtcMidnight = (t: number) => { const d = new Date(t); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1); };

/** Called when the provider answered 429 / RESOURCE_EXHAUSTED. Stops all requests to it until the next UTC day. */
export function recordQuotaExhausted(id: string, reason: string, opts?: { env?: NodeJS.ProcessEnv; now?: () => number }): void {
  const now = (opts?.now ?? Date.now)();
  loadState(opts?.env);
  breakers.set(id, { until: nextUtcMidnight(now), reason: reason.slice(0, 200) });
  saveState(opts?.env);
}

/** Models allowed for Gemini: ONLY the ones the owner listed in ZERO_COST_GEMINI_MODELS after checking they are free-tier. Empty list = none. */
export function geminiModelAllowed(model: string, env: NodeJS.ProcessEnv = process.env): boolean {
  const list = (env.ZERO_COST_GEMINI_MODELS ?? '').split(',').map((x) => x.trim()).filter(Boolean);
  return list.includes(model);
}
const utcDay = (t: number) => new Date(t).toISOString().slice(0, 10);

export type Decision = { ok: true } | { ok: false; code: 'UNKNOWN_PROVIDER' | 'ZERO_COST_LOCKED' | 'DAILY_CAP' | 'QUOTA_EXHAUSTED'; message: string };

/** Pure check, no side effects: would this provider be allowed right now? */
export function checkExternal(id: string, opts?: { env?: NodeJS.ProcessEnv; now?: () => number }): Decision {
  const env = opts?.env ?? process.env;
  const now = (opts?.now ?? Date.now)();
  const p = PROVIDERS[id];
  if (!p) return { ok: false, code: 'UNKNOWN_PROVIDER', message: `الخدمة غير معروفة للسياسة المركزية: ${id}` };
  if (p.execution === 'local') return { ok: true };
  if (isZeroCostLocked(env) && p.billable !== 'none' && !allowedExternal(env).has(id)) {
    return { ok: false, code: 'ZERO_COST_LOCKED', message: `قفل الصفر تكلفة مفعّل: الخدمة الخارجية "${p.label}" غير مسموح بها. لتفعيلها يجب أن يضيف صاحب التطبيق ${id} صراحةً إلى ZERO_COST_ALLOW_EXTERNAL بعد التأكد أن المفتاح مجاني وأن الفوترة غير مفعّلة.` };
  }
  loadState(env);
  const br = breakers.get(id);
  if (br && now < br.until) return { ok: false, code: 'QUOTA_EXHAUSTED', message: `نفدت الحصة المجانية لخدمة "${p.label}". أوقف التطبيق الطلبات إليها حتى بداية اليوم التالي بتوقيت UTC ولن يحاول مجدداً قبل ذلك. الميزات المحلية (البحث والقراءة والمسودات) تعمل كالمعتاد.` };
  const capRaw = env[`ZERO_COST_DAILY_CAP_${id.toUpperCase()}`];
  const cap = capRaw !== undefined && capRaw !== '' && Number.isFinite(Number(capRaw)) ? Number(capRaw) : p.defaultDailyCap;
  if (cap !== null) {
    const u = usage.get(id);
    const used = u && u.day === utcDay(now) ? u.count : 0;
    if (used >= cap) return { ok: false, code: 'DAILY_CAP', message: `تم الوصول إلى الحد اليومي لخدمة "${p.label}" (${cap} طلب). توقفت العملية لحماية الحصة المجانية، وتعود غداً بتوقيت UTC.` };
  }
  return { ok: true };
}

/** Gate + count one call. Throws a user-facing PublicError (never a silent fallback to another provider). */
export function authorizeExternal(id: string, opts?: { env?: NodeJS.ProcessEnv; now?: () => number }): void {
  const now = (opts?.now ?? Date.now)();
  const d = checkExternal(id, opts);
  const day = utcDay(now);
  let u = usage.get(id);
  if (!u || u.day !== day) { u = { day, count: 0, refused: 0 }; usage.set(id, u); }
  if (!d.ok) { u.refused += 1; saveState(opts?.env); throw new PublicError(d.message); }
  u.count += 1;
  saveState(opts?.env);
}

/** Gate WITHOUT counting (used before building a client). Throws the same user-facing error. */
export function assertExternalAllowed(id: string, opts?: { env?: NodeJS.ProcessEnv; now?: () => number }): void {
  const d = checkExternal(id, opts);
  if (!d.ok) throw new PublicError(d.message);
}

export function externalAllowed(id: string, opts?: { env?: NodeJS.ProcessEnv; now?: () => number }): boolean {
  return checkExternal(id, opts).ok;
}

export function zeroCostStatus(opts?: { env?: NodeJS.ProcessEnv; now?: () => number }) {
  const env = opts?.env ?? process.env;
  const day = utcDay((opts?.now ?? Date.now)());
  return {
    locked: isZeroCostLocked(env),
    allowExternal: [...allowedExternal(env)],
    day,
    providers: Object.values(PROVIDERS).map((p) => {
      const u = usage.get(p.id);
      const d = checkExternal(p.id, opts);
      return { id: p.id, label: p.label, execution: p.execution, billable: p.billable, allowedNow: d.ok, blockedBy: d.ok ? null : d.code, callsToday: u && u.day === day ? u.count : 0, refusedToday: u && u.day === day ? u.refused : 0, termsUrl: p.termsUrl, termsVerifiedAt: p.termsVerifiedAt, privacyNote: p.privacyNote };
    }),
  };
}

export function resetCostPolicyUsage(): void { usage.clear(); breakers.clear(); loadedFrom = null; }
