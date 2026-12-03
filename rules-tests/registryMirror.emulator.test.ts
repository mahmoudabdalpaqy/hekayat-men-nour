/** Registry mirror through the REAL Firestore emulator and the real REST client (encode/decode, increment, compare). */
import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createTrustedFirestore } from '../server/firestoreServer.ts';
import { compareCounters, compareTenants, migrateTenantsToFirestore, seedCounters, TenantMirror } from '../server/registryMirror.ts';
import { TenantRegistryStore } from '../server/tenantRegistry.ts';

const PROJECT = 'demo-hekayat';
const host = (process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8181').replace(/^https?:\/\//, '');
const trusted = createTrustedFirestore({ projectId: PROJECT, databaseId: '(default)', env: { FIRESTORE_EMULATOR_HOST: host } });
let env: RulesTestEnvironment;
before(async () => { env = await initializeTestEnvironment({ projectId: PROJECT, firestore: { host: host.split(':')[0], port: Number(host.split(':')[1]) } }); await env.clearFirestore(); });
after(async () => { await env.cleanup(); });
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'mirror-emu-'));

describe('registry mirror on the real Firestore emulator', () => {
  it('dual-write, migrate and compare agree, including nested maps', async () => {
    const reg = new TenantRegistryStore(tmp());
    const mirror = new TenantMirror(trusted, () => {});
    reg.setMirror(mirror);
    reg.resolveOrCreateTenant({ uid: 'emu-a', email: 'a@x.test', emailVerified: true, displayName: 'A' });
    reg.resolveOrCreateTenant({ uid: 'emu-b', email: 'b@x.test', emailVerified: true, displayName: 'B' });
    await mirror.flush();
    assert.equal(mirror.stats.failed, 0, mirror.stats.lastError);
    const list = reg.listTenants();
    assert.deepEqual(await compareTenants(list, trusted), []);
    const m = await migrateTenantsToFirestore(list, trusted);
    assert.equal(m.failed.length, 0);
    assert.deepEqual(await compareTenants(list, trusted), []);
  });
  it('two instances increment the same shared counter atomically; drift check sees the truth', async () => {
    const reg = new TenantRegistryStore(tmp());
    reg.resolveOrCreateTenant({ uid: 'emu-c', email: 'c@x.test', emailVerified: true });
    await seedCounters(reg.listTenants(), trusted);
    const m1 = new TenantMirror(trusted, () => {});
    const m2 = new TenantMirror(trusted, () => {});
    for (let i = 0; i < 10; i++) (i % 2 ? m1 : m2).increment('emu-c', 'storiesCount', 1);
    await Promise.all([m1.flush(), m2.flush()]);
    assert.equal(m1.stats.failed + m2.stats.failed, 0, m1.stats.lastError ?? m2.stats.lastError);
    const doc = (await trusted.getDoc('tenants/emu-c/counters/usage')) as { storiesCount: number };
    assert.equal(doc.storiesCount, 10);
    const drift = await compareCounters(reg.listTenants(), trusted);
    assert.deepEqual(drift, [{ uid: 'emu-c', field: 'storiesCount', json: 0, firestore: 10 }]);
  });
});
