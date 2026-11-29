import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { TenantRegistryStore } from '../tenantRegistry.ts';
import { lexicalArabicScore, normalizeArabic } from '../libraryStore.ts';

test('v5: 0-byte events.json/tenants.json is "no data yet": first login works and the file is repaired', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'v5-reg-'));
  fs.mkdirSync(path.join(dir, 'registry'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'registry', 'events.json'), '');
  fs.writeFileSync(path.join(dir, 'registry', 'tenants.json'), '');
  const reg = new TenantRegistryStore(dir);
  const t = reg.resolveOrCreateTenant({ uid: 'user_v5a', email: 'a@x.com', emailVerified: true });
  assert.equal(t.uid, 'user_v5a');
  assert.ok(reg.listOperationalEvents().some((e) => e.type === 'tenant_created'));
});

test('v5: a genuinely corrupt events.json never fails the user operation', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'v5-reg-'));
  const reg = new TenantRegistryStore(dir);
  reg.resolveOrCreateTenant({ uid: 'user_v5b', email: 'b@x.com', emailVerified: true });
  fs.writeFileSync(path.join(dir, 'registry', 'events.json'), '{ broken');
  const origErr = console.error;
  console.error = () => undefined;
  try {
    assert.doesNotThrow(() => reg.recordOperationalEvent({ uid: 'user_v5b', type: 'tenant_created' }));
  } finally {
    console.error = origErr;
  }
});

test('v5: an upload already on disk is counted once against the storage quota', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'v5-quota-'));
  const reg = new TenantRegistryStore(dir);
  reg.resolveOrCreateTenant({ uid: 'user_v5c', email: 'c@x.com', emailVerified: true });
  const dirs = reg.getTenantDirs('user_v5c');
  const size = 30 * 1024 * 1024; // 30 MB of the 50 MB free plan
  fs.writeFileSync(path.join(dirs.books, 'big.pdf'), Buffer.alloc(size));
  const ok = await reg.acquireQuotaReservation('user_v5c', { bytesDelta: size, bytesAlreadyOnDisk: true });
  assert.equal(ok.bytesDelta, 0);
  await reg.releaseQuotaReservation(ok);
  // a file that really exceeds the quota is still refused
  fs.writeFileSync(path.join(dirs.books, 'big2.pdf'), Buffer.alloc(size));
  await assert.rejects(() => reg.acquireQuotaReservation('user_v5c', { bytesDelta: size, bytesAlreadyOnDisk: true }), /مساحة التخزين/);
});

test('v5: lexical score ignores stopwords and substrings', () => {
  const doc = normalizeArabic('خرج النبي من مكة في شهر ربيع');
  assert.equal(lexicalArabicScore(normalizeArabic('في ما من'), doc), 0);
  assert.equal(lexicalArabicScore(normalizeArabic('جملة لا علاقة لها بشيء كامل'), normalizeArabic('كلمات اخرى تماما مختلفه')), 0);
  assert.ok(lexicalArabicScore(normalizeArabic('خروج مكة'), doc) < 0.6);
  assert.ok(lexicalArabicScore(normalizeArabic('شهر ربيع'), doc) >= 1);
  // "ما" must not match inside "اما"/"ماء"
  assert.equal(lexicalArabicScore(normalizeArabic('ما'), normalizeArabic('ماء واما')), 0);
});
