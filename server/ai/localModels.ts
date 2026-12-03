/**
 * Owner-pressed model download and removal for a local Ollama (mandate 7.2). Nothing here runs by itself:
 * only the admin routes call it, after the owner confirmed a size they were shown.
 * Assumes CPU only (no GPU check). Refuses models above MAX_MODEL_BYTES so inference stays near 4 GB of RAM on an 8 GB PC.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveOllamaUrl } from './localAi.ts';

export const MAX_MODEL_BYTES = 3 * 1024 ** 3; // x ~1.3 working memory = ~4 GB

export class ModelError extends Error { constructor(message: string, readonly status = 400) { super(message); } }

export function ollamaModelsDir(env: NodeJS.ProcessEnv = process.env): string { return env.OLLAMA_MODELS || path.join(os.homedir(), '.ollama'); }

export function freeDiskBytes(dir: string): number | null {
  let d = dir;
  for (let i = 0; i < 6 && !fs.existsSync(d); i++) d = path.dirname(d);
  try { const s = fs.statfsSync(d); return Number(s.bavail) * Number(s.bsize); } catch { return null; }
}

const NAME_RE = /^[a-z0-9][a-z0-9._-]*(\/[a-z0-9][a-z0-9._-]*)?(:[A-Za-z0-9._-]+)?$/;
export function parseModelName(name: string): { repo: string; tag: string } {
  if (typeof name !== 'string' || !NAME_RE.test(name)) throw new ModelError('اسم النموذج غير صالح');
  const [repo, tag = 'latest'] = name.split(':');
  return { repo: repo.includes('/') ? repo : `library/${repo}`, tag };
}

/** Size from the Ollama registry manifest (sum of layers). Sends the model name only, no user data. */
export async function lookupModelSize(name: string, opts: { env?: NodeJS.ProcessEnv; fetchImpl?: typeof fetch } = {}): Promise<number> {
  const { repo, tag } = parseModelName(name);
  const base = ((opts.env ?? process.env).OLLAMA_REGISTRY || 'https://registry.ollama.ai').replace(/\/+$/, '');
  const f = opts.fetchImpl ?? fetch;
  let res: Response;
  try { res = await f(`${base}/v2/${repo}/manifests/${tag}`, { headers: { accept: 'application/vnd.docker.distribution.manifest.v2+json' }, signal: AbortSignal.timeout(8000) }); }
  catch { throw new ModelError('تعذّر الوصول إلى سجل النماذج لمعرفة الحجم', 502); }
  if (res.status === 404) throw new ModelError('النموذج غير موجود في السجل', 404);
  if (!res.ok) throw new ModelError(`السجل ردّ بالحالة ${res.status}`, 502);
  const m = (await res.json()) as { layers?: Array<{ size?: number }>; config?: { size?: number } };
  const total = (m.layers ?? []).reduce((a, l) => a + (typeof l.size === 'number' ? l.size : 0), 0) + (m.config?.size ?? 0);
  if (!(total > 0)) throw new ModelError('لم يُعرف حجم النموذج من السجل', 502);
  return total;
}

function localBase(env?: NodeJS.ProcessEnv): string {
  const r = resolveOllamaUrl(env);
  if (!r.allowed) throw new ModelError('Ollama ليس على هذا الجهاز؛ رُفض.', 400);
  return r.url;
}

/** Download. Needs the size the owner was shown to match the registry now, enough free disk, and a model small enough for 8 GB. */
export async function pullModel(args: { name: string; confirmedSizeBytes: number; env?: NodeJS.ProcessEnv; fetchImpl?: typeof fetch }): Promise<{ name: string; sizeBytes: number; freeBefore: number | null; freeAfter: number | null }> {
  const env = args.env ?? process.env; const f = args.fetchImpl ?? fetch;
  const base = localBase(env);
  const size = await lookupModelSize(args.name, { env, fetchImpl: f });
  if (args.confirmedSizeBytes !== size) throw new ModelError('الحجم المؤكَّد لا يطابق حجم السجل الآن؛ اعرض الحجم من جديد ثم أكّد.', 409);
  if (size > MAX_MODEL_BYTES) throw new ModelError(`النموذج أكبر من الحد المسموح (${Math.round(MAX_MODEL_BYTES / 1024 ** 3)} جيجا) لجهاز بذاكرة 8 جيجا.`, 422);
  const dir = ollamaModelsDir(env); const freeBefore = freeDiskBytes(dir);
  if (freeBefore !== null && size * 1.1 > freeBefore) throw new ModelError('المساحة الفارغة لا تكفي لهذا النموذج.', 422);
  let res: Response;
  try { res = await f(`${base}/api/pull`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: args.name, stream: false }), signal: AbortSignal.timeout(60 * 60 * 1000) }); }
  catch { throw new ModelError('تعذّر الاتصال بـ Ollama للتنزيل', 502); }
  if (!res.ok) throw new ModelError(`Ollama رفض التنزيل (${res.status})`, 502);
  return { name: args.name, sizeBytes: size, freeBefore, freeAfter: freeDiskBytes(dir) };
}

/** Removal. Reports what Ollama said the model took and what the disk actually gained, which may differ if layers are shared. */
export async function deleteModel(args: { name: string; env?: NodeJS.ProcessEnv; fetchImpl?: typeof fetch }): Promise<{ name: string; sizeBytes: number | null; freeBefore: number | null; freeAfter: number | null; freedBytes: number | null }> {
  parseModelName(args.name);
  const env = args.env ?? process.env; const f = args.fetchImpl ?? fetch; const base = localBase(env);
  let sizeBytes: number | null = null;
  try { const t = await f(`${base}/api/tags`, { signal: AbortSignal.timeout(3000) }); const j = (await t.json()) as { models?: Array<{ name?: string; size?: number }> }; sizeBytes = j.models?.find((m) => m.name === args.name)?.size ?? null; } catch { /* size stays unknown */ }
  if (sizeBytes === null) throw new ModelError('النموذج غير موجود محلياً', 404);
  const dir = ollamaModelsDir(env); const freeBefore = freeDiskBytes(dir);
  let res: Response;
  try { res = await f(`${base}/api/delete`, { method: 'DELETE', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: args.name }), signal: AbortSignal.timeout(30000) }); }
  catch { throw new ModelError('تعذّر الاتصال بـ Ollama للحذف', 502); }
  if (!res.ok) throw new ModelError(`Ollama رفض الحذف (${res.status})`, 502);
  const freeAfter = freeDiskBytes(dir);
  return { name: args.name, sizeBytes, freeBefore, freeAfter, freedBytes: freeBefore !== null && freeAfter !== null ? freeAfter - freeBefore : null };
}
