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
import crypto from 'node:crypto';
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
  /** Checked BEFORE anything is touched; any problem returned stops the whole run and nothing is changed. */
  verifyBefore?: (ctx: { dataDir: string }) => string[] | Promise<string[]>;
  /** Checked AFTER run(). A write that did not throw is not proof the data is sound: problems here roll the step back. */
  verifyAfter?: (ctx: { dataDir: string }) => string[] | Promise<string[]>;
  /** Files or folders (relative to the data folder) this step may change. They are copied and hash-checked first. */
  backupPaths?: string[];
  /** A step that deletes or rewrites user data in place. It is refused unless it names its backupPaths. */
  destructive?: boolean;
}

export interface MigrationLogEntry {
  version: number;
  outcome: 'applied' | 'failed_rolled_back' | 'failed_rollback_incomplete' | 'precheck_failed' | 'refused_no_backup';
  at: string;
  detail?: string;
  backup?: string;
}

export interface SchemaState {
  version: number;
  history: Array<{ version: number; description: string; at: string }>;
}

export class SchemaError extends Error {
  constructor(message: string, readonly code: 'DOWNGRADE' | 'GAP' | 'FAILED' | 'PRECHECK' | 'NO_BACKUP') { super(message); }
}

export const SCHEMA_FILE = 'schema-state.json';
export const MIGRATION_LOG_FILE = 'migration-log.json';

export function readMigrationLog(dataDir: string): MigrationLogEntry[] {
  try { const j = JSON.parse(fs.readFileSync(path.join(dataDir, MIGRATION_LOG_FILE), 'utf8')); return Array.isArray(j) ? j : []; } catch { return []; }
}
function appendLog(dataDir: string, e: MigrationLogEntry) {
  fs.mkdirSync(dataDir, { recursive: true });
  writeFileAtomic(path.join(dataDir, MIGRATION_LOG_FILE), JSON.stringify([...readMigrationLog(dataDir), e], null, 2));
}

function safeRel(dataDir: string, rel: string): string {
  const abs = path.resolve(dataDir, rel);
  const root = path.resolve(dataDir);
  if (abs !== root && !abs.startsWith(root + path.sep)) throw new Error(`مسار نسخة احتياطية خارج مجلد البيانات: ${rel}`);
  if (abs === root) throw new Error('لا يجوز نسخ مجلد البيانات كله كمسار هجرة.');
  return abs;
}
function listFiles(abs: string): string[] {
  if (!fs.existsSync(abs)) return [];
  const st = fs.statSync(abs);
  if (st.isFile()) return [abs];
  return fs.readdirSync(abs).flatMap((n) => listFiles(path.join(abs, n)));
}
const sha = (f: string) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');

/** Copies the listed paths to <dataDir>/backups/ and proves each copy by hash. Throws if any copy differs. */
export function makeVerifiedBackup(dataDir: string, rels: string[], label: string): string {
  const dest = path.join(dataDir, 'backups', label);
  fs.mkdirSync(dest, { recursive: true });
  const manifest: Record<string, string | null> = {};
  for (const rel of rels) {
    const src = safeRel(dataDir, rel);
    if (!fs.existsSync(src)) { manifest[rel] = null; continue; }
    fs.cpSync(src, path.join(dest, rel), { recursive: true });
    const a = listFiles(src).map((f) => [path.relative(src, f), sha(f)] as const).sort();
    const b = listFiles(path.join(dest, rel)).map((f) => [path.relative(path.join(dest, rel), f), sha(f)] as const).sort();
    if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`النسخة الاحتياطية لا تطابق الأصل: ${rel}`);
    manifest[rel] = 'ok';
  }
  fs.writeFileSync(path.join(dest, 'manifest.json'), JSON.stringify(manifest, null, 2));
  return dest;
}

/** Puts the backed-up paths back exactly as they were, and checks the result by hash against the backup. */
export function restoreFromBackup(dataDir: string, rels: string[], backupDir: string): void {
  for (const rel of rels) {
    const target = safeRel(dataDir, rel);
    const saved = path.join(backupDir, rel);
    fs.rmSync(target, { recursive: true, force: true });
    if (!fs.existsSync(saved)) continue; // it did not exist before the step: stay removed
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.cpSync(saved, target, { recursive: true });
    const a = listFiles(saved).map((f) => [path.relative(saved, f), sha(f)] as const).sort();
    const b = listFiles(target).map((f) => [path.relative(target, f), sha(f)] as const).sort();
    if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`الاستعادة لا تطابق النسخة: ${rel}`);
  }
}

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
  const pending = migrations.filter((m) => m.version > state.version);
  // Check everything that is about to run BEFORE the first one touches anything.
  for (const m of pending) {
    if (m.destructive && !(m.backupPaths && m.backupPaths.length)) {
      appendLog(dataDir, { version: m.version, outcome: 'refused_no_backup', at: now().toISOString(), detail: 'هجرة مدمّرة بلا مسارات نسخ احتياطي' });
      throw new SchemaError(`الهجرة ${m.version} مدمّرة ولا تذكر ما يجب نسخه احتياطياً، فلن تُنفّذ.`, 'NO_BACKUP');
    }
    const problems = m.verifyBefore ? await m.verifyBefore({ dataDir }) : [];
    if (problems.length) {
      appendLog(dataDir, { version: m.version, outcome: 'precheck_failed', at: now().toISOString(), detail: problems.join(' · ') });
      throw new SchemaError(`التحقق قبل الهجرة ${m.version} فشل ولم يتغيّر شيء: ${problems.join(' · ')}`, 'PRECHECK');
    }
  }
  for (const m of pending) {
    let backup: string | undefined;
    if (m.backupPaths?.length) {
      try { backup = makeVerifiedBackup(dataDir, m.backupPaths, `migration-${m.version}-${now().toISOString().replace(/[:.]/g, '-')}`); } catch (e) {
        const detail = e instanceof Error ? e.message : String(e);
        appendLog(dataDir, { version: m.version, outcome: 'refused_no_backup', at: now().toISOString(), detail });
        throw new SchemaError(`تعذّرت نسخة احتياطية موثّقة للهجرة ${m.version}: ${detail}`, 'NO_BACKUP');
      }
    }
    try {
      await m.run({ dataDir });
      const after = m.verifyAfter ? await m.verifyAfter({ dataDir }) : [];
      if (after.length) throw new Error(`فشل التحقق بعد التنفيذ: ${after.join(' · ')}`);
    } catch (e) {
      const detail = e instanceof Error ? e.message : String(e);
      let outcome: MigrationLogEntry['outcome'] = 'failed_rolled_back';
      let extra = '';
      if (backup && m.backupPaths) {
        try { restoreFromBackup(dataDir, m.backupPaths, backup); } catch (re) { outcome = 'failed_rollback_incomplete'; extra = ` · الاستعادة لم تكتمل: ${re instanceof Error ? re.message : String(re)} (النسخة في ${backup})`; }
      }
      appendLog(dataDir, { version: m.version, outcome, at: now().toISOString(), detail: detail + extra, backup });
      throw new SchemaError(`فشلت الهجرة ${m.version} (${m.description}): ${detail}${extra}`, 'FAILED');
    }
    state.version = m.version;
    state.history.push({ version: m.version, description: m.description, at: now().toISOString() });
    applied.push({ version: m.version, description: m.description });
    fs.mkdirSync(dataDir, { recursive: true });
    writeFileAtomic(path.join(dataDir, SCHEMA_FILE), JSON.stringify(state, null, 2));
    appendLog(dataDir, { version: m.version, outcome: 'applied', at: now().toISOString(), backup });
  }
  return { fromVersion: startVersion, toVersion: state.version, applied, state };
}
