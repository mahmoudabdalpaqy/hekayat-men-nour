/**
 * Schema versions (mandate 21): every change to stored data gets a number, a description and the data it touches,
 * and the app records which ones it has applied so nothing is ever applied twice.
 *
 * Rules kept here:
 *  - apply in order, only once, never silently skip a gap;
 *  - a data folder written by a NEWER build is refused, not downgraded (an old app must not rewrite new files);
 *  - a migration that throws stops the run and is not recorded, so the next start retries it;
 *  - every step is recorded with its time in `schema-state.json`, which is the audit trail.
 */
import fs from 'node:fs';
import path from 'node:path';
import { writeFileAtomic } from './atomicFile.ts';

export interface SchemaMigration {
  /** Starts at 1 and increases by one; the order of this list is the order of application. */
  version: number;
  description: string;
  /** The data this touches, in words, so a reader knows what to back up before running it. */
  affects: string[];
  run: (ctx: { dataDir: string }) => void | Promise<void>;
}

export interface SchemaState {
  version: number;
  history: Array<{ version: number; description: string; at: string }>;
}

export class SchemaError extends Error {
  constructor(message: string, readonly code: 'DOWNGRADE' | 'GAP' | 'FAILED') { super(message); }
}

export const SCHEMA_FILE = 'schema-state.json';

/**
 * The shipped migrations. Version 1 records the layout the app already uses (one folder per tenant under
 * `tenants/<uid>/`, plus the registry): it changes no bytes, it exists so the number means something and so a
 * later migration can be added without ambiguity about what "1" was.
 */
export const MIGRATIONS: SchemaMigration[] = [
  {
    version: 1,
    description: 'تثبيت تخطيط البيانات الحالي: مجلد لكل مستخدم تحت tenants/<uid>/ مع السجل في registry/',
    affects: ['data/tenants/*', 'data/registry/*'],
    run: () => { /* no data change: this version names the layout the app already writes */ },
  },
];

export function readSchemaState(dataDir: string): SchemaState {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(dataDir, SCHEMA_FILE), 'utf8')) as Partial<SchemaState>;
    const version = typeof raw.version === 'number' && Number.isInteger(raw.version) && raw.version >= 0 ? raw.version : 0;
    const history = Array.isArray(raw.history) ? raw.history.filter((h) => h && typeof h.version === 'number' && typeof h.at === 'string') : [];
    return { version, history: history.map((h) => ({ version: h.version, description: String(h.description ?? ''), at: h.at })) };
  } catch {
    return { version: 0, history: [] };
  }
}

export interface MigrationResult {
  fromVersion: number;
  toVersion: number;
  applied: Array<{ version: number; description: string }>;
  state: SchemaState;
}

/** Applies every pending migration in order. Safe to call on every start: a fully migrated folder does nothing. */
export async function runMigrations(options: { dataDir: string; migrations?: SchemaMigration[]; now?: () => Date }): Promise<MigrationResult> {
  const dataDir = options.dataDir;
  const migrations = [...(options.migrations ?? MIGRATIONS)].sort((a, b) => a.version - b.version);
  const now = options.now ?? (() => new Date());
  for (let i = 0; i < migrations.length; i++) {
    if (migrations[i].version !== i + 1) throw new SchemaError(`ترقيم الهجرات غير متصل: المتوقع ${i + 1} ووجد ${migrations[i].version}`, 'GAP');
  }
  const state = readSchemaState(dataDir);
  const known = migrations.length ? migrations[migrations.length - 1].version : 0;
  if (state.version > known) {
    throw new SchemaError(`مجلد البيانات هذا أُنشئ بنسخة أحدث (مخطط ${state.version}) من هذه النسخة (${known}). لن يعيد تطبيق نسخة أقدم على بيانات أحدث.`, 'DOWNGRADE');
  }
  const startVersion = state.version;
  const applied: Array<{ version: number; description: string }> = [];
  for (const m of migrations) {
    if (m.version <= state.version) continue;
    try {
      await m.run({ dataDir });
    } catch (e) {
      throw new SchemaError(`فشلت الهجرة ${m.version} (${m.description}): ${e instanceof Error ? e.message : String(e)}`, 'FAILED');
    }
    state.version = m.version;
    state.history.push({ version: m.version, description: m.description, at: now().toISOString() });
    applied.push({ version: m.version, description: m.description });
    fs.mkdirSync(dataDir, { recursive: true });
    writeFileAtomic(path.join(dataDir, SCHEMA_FILE), JSON.stringify(state, null, 2));
  }
  return { fromVersion: startVersion, toVersion: state.version, applied, state };
}
