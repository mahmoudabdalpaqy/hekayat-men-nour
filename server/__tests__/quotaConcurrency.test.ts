import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { TenantRegistryStore, QuotaExceededError } from '../tenantRegistry.ts';

const mk = () => fs.mkdtempSync(path.join(os.tmpdir(), 'quota-'));

test('6.2: 40 simultaneous reservations against a limit of 10 books: exactly 10 win, the rest get QuotaExceeded, counters end at 10', async () => {
  const reg = new TenantRegistryStore(mk());
  reg.resolveOrCreateTenant({ uid: 'q_user', email: 'q@x.com', emailVerified: true });
  const limit = reg.getTenant('q_user')!.quotaLimits.maxBooks;
  const results = await Promise.allSettled(Array.from({ length: 40 }, async () => {
    const r = await reg.acquireQuotaReservation('q_user', { countField: 'booksCount', countDelta: 1, bytesDelta: 0 });
    await new Promise((res) => setTimeout(res, Math.random() * 5));
    return reg.commitQuotaReservation(r);
  }));
  const ok = results.filter((r) => r.status === 'fulfilled').length;
  const refused = results.filter((r) => r.status === 'rejected' && (r as PromiseRejectedResult).reason instanceof QuotaExceededError).length;
  assert.equal(ok, limit);
  assert.equal(ok + refused, 40, 'every loser is a QuotaExceededError, nothing else failed');
  assert.equal(reg.getTenant('q_user')!.usageCounters.booksCount, limit);
});

test('6.2: a released (failed upload) reservation frees its slot; counters survive a restart of the registry', async () => {
  const dir = mk();
  const reg = new TenantRegistryStore(dir);
  reg.resolveOrCreateTenant({ uid: 'q2', email: 'q2@x.com', emailVerified: true });
  const limit = reg.getTenant('q2')!.quotaLimits.maxBooks;
  for (let i = 0; i < limit; i++) await reg.commitQuotaReservation(await reg.acquireQuotaReservation('q2', { countField: 'booksCount', countDelta: 1 }));
  await assert.rejects(() => reg.acquireQuotaReservation('q2', { countField: 'booksCount', countDelta: 1 }), QuotaExceededError);
  const reopened = new TenantRegistryStore(dir);
  assert.equal(reopened.getTenant('q2')!.usageCounters.booksCount, limit, 'counters persisted');
  await assert.rejects(() => reopened.acquireQuotaReservation('q2', { countField: 'booksCount', countDelta: 1 }), QuotaExceededError);
  const fresh = new TenantRegistryStore(mk());
  fresh.resolveOrCreateTenant({ uid: 'q3', email: 'q3@x.com', emailVerified: true });
  const r = await fresh.acquireQuotaReservation('q3', { countField: 'booksCount', countDelta: 1 });
  await fresh.releaseQuotaReservation(r);
  assert.equal(fresh.getTenant('q3')!.usageCounters.booksCount, 0, 'release does not count');
});

test('6.2: the registry file is never torn: a writer killed at random moments always leaves valid JSON', async () => {
  const { spawn } = await import('node:child_process');
  const dir = mk();
  const file = path.join(dir, 'tenants.json');
  fs.writeFileSync(file, JSON.stringify({ seed: true }));
  const child = path.join(import.meta.dirname, 'helpers', 'registryWriterChild.ts');
  for (let i = 0; i < 6; i++) {
    const p = spawn(process.execPath, ['--import', 'tsx', child, file], { stdio: 'ignore' });
    await new Promise((r) => setTimeout(r, 150 + i * 37));
    p.kill('SIGKILL');
    await new Promise((r) => p.on('exit', r));
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.ok(parsed && typeof parsed === 'object', `valid JSON after kill #${i}`);
  }
});
