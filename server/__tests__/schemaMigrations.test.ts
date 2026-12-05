// Mandate 21: numbered migrations, applied once, in order, recorded, and never run backwards on newer data.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MIGRATIONS, readSchemaState, runMigrations, SchemaError, type SchemaMigration } from '../schemaMigrations.ts';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'mig-'));
const mk = (version: number, description: string, run: () => void = () => undefined): SchemaMigration => ({ version, description, affects: ['test'], run });

test('21 the shipped list is numbered from 1 without gaps, and each step says what it touches', () => {
  MIGRATIONS.forEach((m, i) => {
    assert.equal(m.version, i + 1, `migration ${i} is numbered ${m.version}`);
    assert.ok(m.description.trim().length > 10, 'every migration describes itself');
    assert.ok(m.affects.length > 0, 'every migration names the data it touches');
  });
});

test('21 a fresh folder runs every migration once and records them in order', async () => {
  const dir = tmp();
  const seen: number[] = [];
  const list = [mk(1, 'الأولى', () => { seen.push(1); }), mk(2, 'الثانية', () => { seen.push(2); })];
  const r = await runMigrations({ dataDir: dir, migrations: list, now: () => new Date('2026-12-05T12:00:00Z') });
  assert.deepEqual(seen, [1, 2], 'in order');
  assert.equal(r.toVersion, 2);
  assert.equal(r.applied.length, 2);
  const state = readSchemaState(dir);
  assert.equal(state.version, 2);
  assert.deepEqual(state.history.map((h) => h.version), [1, 2]);
  assert.equal(state.history[0].at, '2026-12-05T12:00:00.000Z', 'the time is recorded');
});

test('21 running again changes nothing: no migration is applied twice', async () => {
  const dir = tmp();
  let runs = 0;
  const list = [mk(1, 'الأولى', () => { runs++; })];
  await runMigrations({ dataDir: dir, migrations: list });
  const second = await runMigrations({ dataDir: dir, migrations: list });
  assert.equal(runs, 1);
  assert.deepEqual(second.applied, []);
  assert.equal(second.toVersion, 1);
});

test('21 only the pending ones run when the code adds a new version later', async () => {
  const dir = tmp();
  await runMigrations({ dataDir: dir, migrations: [mk(1, 'الأولى')] });
  const seen: number[] = [];
  await runMigrations({ dataDir: dir, migrations: [mk(1, 'الأولى', () => { seen.push(1); }), mk(2, 'الثانية', () => { seen.push(2); })] });
  assert.deepEqual(seen, [2], 'the old one was not repeated');
  assert.equal(readSchemaState(dir).version, 2);
});

test('21 a newer data folder is refused, never downgraded', async () => {
  const dir = tmp();
  await runMigrations({ dataDir: dir, migrations: [mk(1, 'الأولى'), mk(2, 'الثانية')] });
  await assert.rejects(
    () => runMigrations({ dataDir: dir, migrations: [mk(1, 'الأولى')] }),
    (e: unknown) => e instanceof SchemaError && e.code === 'DOWNGRADE',
  );
  assert.equal(readSchemaState(dir).version, 2, 'the record was not rolled back');
});

test('21 a failing migration stops the run, is not recorded, and is retried next time', async () => {
  const dir = tmp();
  let fail = true;
  const list = [mk(1, 'الأولى'), mk(2, 'الثانية', () => { if (fail) throw new Error('القرص ممتلئ'); })];
  await assert.rejects(() => runMigrations({ dataDir: dir, migrations: list }), (e: unknown) => e instanceof SchemaError && e.code === 'FAILED');
  assert.equal(readSchemaState(dir).version, 1, 'the successful step stays recorded');
  fail = false;
  const retry = await runMigrations({ dataDir: dir, migrations: list });
  assert.deepEqual(retry.applied.map((a) => a.version), [2]);
});

test('21 a gap in the numbering is refused instead of skipping a step', async () => {
  const dir = tmp();
  await assert.rejects(() => runMigrations({ dataDir: dir, migrations: [mk(1, 'الأولى'), mk(3, 'الثالثة')] }), (e: unknown) => e instanceof SchemaError && e.code === 'GAP');
  assert.equal(readSchemaState(dir).version, 0);
});
