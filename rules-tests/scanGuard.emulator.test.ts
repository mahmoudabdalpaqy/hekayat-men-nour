/** Scan guard limits shared across two guard instances through the REAL Firestore emulator (real incrementDoc / docs). */
import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { doc, getDoc, setDoc } from 'firebase/firestore';
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { createTrustedFirestore } from '../server/firestoreServer.ts';
import { createScanGuard, ScanGuardError } from '../server/scanGuard.ts';

const PROJECT = 'demo-hekayat';
const host = (process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8181').replace(/^https?:\/\//, '');
const trusted = createTrustedFirestore({ projectId: PROJECT, databaseId: '(default)', env: { FIRESTORE_EMULATOR_HOST: host } });
let env: RulesTestEnvironment;
const img = Buffer.from('x');
before(async () => { env = await initializeTestEnvironment({ projectId: PROJECT, firestore: { host: host.split(':')[0], port: Number(host.split(':')[1]) } }); await env.clearFirestore(); });
after(async () => { await env.cleanup(); });

describe('scan guard on the real Firestore emulator', () => {
  it('two instances, 12 parallel distinct scans, daily limit 5 -> exactly 5 reach the scanner', async () => {
    const mk = () => createScanGuard({ store: trusted, limits: { dailyPerUid: 5, maxConcurrentPerUid: 50, maxConcurrentGlobal: 50 }, record: () => {} });
    const guards = [mk(), mk()];
    let calls = 0;
    const scanner = async () => { calls++; return { ok: true, reason: 'no figures detected' }; };
    const rs = await Promise.allSettled(Array.from({ length: 12 }, (_, i) => guards[i % 2].run('emu-alice', `emu-h${i}`, img, 'image/png', scanner)));
    const ok = rs.filter((r) => r.status === 'fulfilled').length;
    const refused = rs.filter((r) => r.status === 'rejected' && (r.reason as ScanGuardError).code === 'SCAN_DAILY_QUOTA').length;
    assert.equal(ok, 5, JSON.stringify(rs.map((r) => r.status)));
    assert.equal(refused, 7);
    assert.equal(calls, 5);
  });
  it('a verdict written by instance A is served by instance B without a scan', async () => {
    const mk = () => createScanGuard({ store: trusted, limits: {}, record: () => {} });
    const A = mk(); const B = mk();
    let calls = 0;
    const sc = async () => { calls++; return { ok: false, reason: 'figure, face or animal detected or answer unclear' }; };
    await A.run('emu-bob', 'emu-shared', img, 'image/png', sc);
    const r = await B.run('emu-bob', 'emu-shared', img, 'image/png', sc);
    assert.equal(r.cached, true);
    assert.equal(r.ok, false);
    assert.equal(calls, 1);
  });
  it('rules: clients cannot read or write scanGuard / scanCache', async () => {
    const ctx = env.authenticatedContext('emu-alice', { email_verified: true });
    const db = ctx.firestore();
    for (const p of ['scanGuard/x', 'scanCache/emu-shared']) {
      await assert.rejects(getDoc(doc(db, p)));
      await assert.rejects(setDoc(doc(db, p), { ok: true }));
    }
  });
});
