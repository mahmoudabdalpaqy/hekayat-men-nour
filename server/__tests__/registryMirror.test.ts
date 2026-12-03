import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { FsDoc, FsValue, TrustedFirestore } from '../firestoreServer.ts';
import { canonicalJson, compareCounters, compareTenants, migrateTenantsToFirestore, seedCounters, TenantMirror } from '../registryMirror.ts';
import { TenantRegistryStore } from '../tenantRegistry.ts';

function fakeFs(opts?: { failSet?: boolean }) {
  const docs = new Map<string, FsDoc>();
  const impl = {
    isConfigured: () => true,
    getDoc: async (p: string) => docs.get(p) ?? null,
    incrementDoc: async (p: string, field: string, delta: number, extra?: Record<string, FsValue>) => {
      if (opts?.failSet) throw new Error('boom');
      const cur = (docs.get(p) ?? {}) as Record<string, unknown>;
      const next = ((cur[field] as number) ?? 0) + delta;
      docs.set(p, { ...cur, ...(extra ?? {}), [field]: next });
      return next;
    },
    setDoc: async (p: string, f: Record<string, FsValue>) => {
      if (opts?.failSet) throw new Error('boom');
      docs.set(p, { ...f });
    },
  } as unknown as TrustedFirestore;
  return { docs, impl };
}
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'mirror-'));

test('dual-write: new tenant and updates are mirrored, JSON stays the source', async () => {
  const { docs, impl } = fakeFs();
  const reg = new TenantRegistryStore(tmp());
  const mirror = new TenantMirror(impl, () => {});
  reg.setMirror(mirror);
  reg.resolveOrCreateTenant({ uid: 'u1', email: 'a@x.test', emailVerified: true, displayName: 'A' });
  await mirror.flush();
  assert.equal((docs.get('tenants/u1') as { email: string }).email, 'a@x.test');
  reg.setTenantStatus('u1', 'suspended');
  await mirror.flush();
  assert.equal((docs.get('tenants/u1') as { accountStatus: string }).accountStatus, 'suspended');
  assert.equal(reg.getTenant('u1')?.accountStatus, 'suspended');
});

test('dual-write: Firestore failure never breaks the registry and is counted', async () => {
  const { impl } = fakeFs({ failSet: true });
  const reg = new TenantRegistryStore(tmp());
  const mirror = new TenantMirror(impl, () => {});
  reg.setMirror(mirror);
  const t = reg.resolveOrCreateTenant({ uid: 'u2', email: 'b@x.test', emailVerified: true });
  await mirror.flush();
  assert.equal(t.uid, 'u2');
  assert.equal(reg.getTenant('u2')?.email, 'b@x.test');
  assert.equal(mirror.stats.failed, 1);
});

test('mirror writes no secrets or paths', async () => {
  const { docs, impl } = fakeFs();
  const reg = new TenantRegistryStore(tmp());
  const mirror = new TenantMirror(impl, () => {});
  reg.setMirror(mirror);
  reg.resolveOrCreateTenant({ uid: 'u3', email: 'c@x.test', emailVerified: true });
  await mirror.flush();
  const text = JSON.stringify(docs.get('tenants/u3'));
  assert.ok(!/secret|path|dataDir/i.test(text));
});

test('migration is idempotent and compare reports differences', async () => {
  const { docs, impl } = fakeFs();
  const reg = new TenantRegistryStore(tmp());
  reg.resolveOrCreateTenant({ uid: 'm1', email: 'm1@x.test', emailVerified: true });
  reg.resolveOrCreateTenant({ uid: 'm2', email: 'm2@x.test', emailVerified: true });
  const list = reg.listTenants();
  assert.equal((await compareTenants(list, impl)).length, 2);
  const first = await migrateTenantsToFirestore(list, impl);
  assert.deepEqual([first.copied, first.skippedUpToDate, first.failed.length], [2, 0, 0]);
  const second = await migrateTenantsToFirestore(list, impl);
  assert.deepEqual([second.copied, second.skippedUpToDate], [0, 2]);
  assert.equal((await compareTenants(list, impl)).length, 0);
  docs.set('tenants/m1', { ...(docs.get('tenants/m1') as FsDoc), role: 'reviewer' });
  const diffs = await compareTenants(list, impl);
  assert.deepEqual(diffs.map((d) => [d.uid, d.problem, d.fields]), [['m1', 'field_differs', ['role']]]);
});

test('quota commits increment the shared counter; seed and drift check work', async () => {
  const { docs, impl } = fakeFs();
  const reg = new TenantRegistryStore(tmp());
  reg.resolveOrCreateTenant({ uid: 'q1', email: 'q@x.test', emailVerified: true });
  await seedCounters(reg.listTenants(), impl);
  const mirror = new TenantMirror(impl, () => {});
  reg.setMirror(mirror);
  for (let i = 0; i < 3; i++) {
    const r = await reg.acquireQuotaReservation('q1', { countField: 'storiesCount', countDelta: 1 });
    await reg.commitQuotaReservation(r);
  }
  const released = await reg.acquireQuotaReservation('q1', { countField: 'storiesCount', countDelta: 1 });
  await reg.releaseQuotaReservation(released);
  await mirror.flush();
  assert.equal((docs.get('tenants/q1/counters/usage') as { storiesCount: number }).storiesCount, 3);
  assert.equal(reg.getTenant('q1')?.usageCounters.storiesCount, 3);
  assert.deepEqual(await compareCounters(reg.listTenants(), impl), []);
  docs.set('tenants/q1/counters/usage', { ...(docs.get('tenants/q1/counters/usage') as FsDoc), storiesCount: 5 });
  assert.deepEqual(await compareCounters(reg.listTenants(), impl), [{ uid: 'q1', field: 'storiesCount', json: 3, firestore: 5 }]);
  assert.deepEqual(await seedCounters(reg.listTenants(), impl), { seeded: 0, skipped: 1 });
});

test('counter increment failure never breaks quota commit', async () => {
  const { impl } = fakeFs({ failSet: true });
  const reg = new TenantRegistryStore(tmp());
  const mirror = new TenantMirror(impl, () => {});
  reg.setMirror(mirror);
  const r = await reg.acquireQuotaReservation('q2', { countField: 'storiesCount', countDelta: 1 });
  await reg.commitQuotaReservation(r);
  await mirror.flush();
  assert.equal(reg.getTenant('q2')?.usageCounters.storiesCount, 1);
  assert.ok(mirror.stats.failed >= 1);
});

test('compare ignores map key order (Firestore returns nested maps sorted)', async () => {
  const { docs, impl } = fakeFs();
  const reg = new TenantRegistryStore(tmp());
  reg.resolveOrCreateTenant({ uid: 'k1', email: 'k@x.test', emailVerified: true });
  const list = reg.listTenants();
  await migrateTenantsToFirestore(list, impl);
  const stored = docs.get('tenants/k1') as Record<string, Record<string, unknown>>;
  const sortMap = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : 1)));
  docs.set('tenants/k1', { ...stored, quotaLimits: sortMap(stored.quotaLimits), usageCounters: sortMap(stored.usageCounters) });
  assert.notEqual(JSON.stringify(stored.quotaLimits), JSON.stringify(sortMap(stored.quotaLimits)), 'test needs differing key order');
  assert.deepEqual(await compareTenants(list, impl), []);
  assert.equal(canonicalJson({ b: 1, a: { d: 1, c: 2 } }), canonicalJson({ a: { c: 2, d: 1 }, b: 1 }));
});
