import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { spawn } from 'node:child_process';
import { writeFileAtomic } from '../atomicFile.ts';

test('writeFileAtomic: replaces, creates folders, leaves no temp file', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'af-'));
  const f = path.join(d, 'a', 'b.json');
  writeFileAtomic(f, 'one'); writeFileAtomic(f, Buffer.from('two'));
  assert.equal(fs.readFileSync(f, 'utf8'), 'two');
  assert.deepEqual(fs.readdirSync(path.dirname(f)), ['b.json']);
});

test('writeFileAtomic: a writer killed at random moments never leaves a torn file', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'af-'));
  const f = path.join(d, 'idx.json');
  writeFileAtomic(f, JSON.stringify({ seed: 1 }));
  const child = path.join(import.meta.dirname, 'helpers', 'atomicWriterChild.ts');
  for (let i = 0; i < 6; i++) {
    const p = spawn(process.execPath, ['--import', 'tsx', child, f], { stdio: 'ignore' });
    await new Promise((r) => setTimeout(r, 150 + i * 41));
    p.kill('SIGKILL'); await new Promise((r) => p.on('exit', r));
    assert.ok(JSON.parse(fs.readFileSync(f, 'utf8')), `valid after kill #${i}`);
  }
});
