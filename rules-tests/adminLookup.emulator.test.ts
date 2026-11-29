/**
 * The real server admin lookup (createFirestoreAdminLookup) against the Firestore Emulator with the real
 * firestore.rules enforced. The caller's own (emulator-style) ID token is used, exactly as in production.
 */
import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { deleteDoc, doc, setDoc } from 'firebase/firestore';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { after, before, describe, it } from 'node:test';
import { createFirestoreAdminLookup } from '../server/authMiddleware.ts';

let env: RulesTestEnvironment;
const PROJECT = 'demo-hekayat';
const host = (process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8181').replace(/^https?:\/\//, '');
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
const emulatorToken = (uid: string, verified = true) =>
  `${b64({ alg: 'none', typ: 'JWT' })}.${b64({ user_id: uid, sub: uid, email: `${uid}@example.test`, email_verified: verified, firebase: { sign_in_provider: 'google.com' } })}.`;

before(async () => {
  env = await initializeTestEnvironment({ projectId: PROJECT, firestore: { rules: fs.readFileSync('firestore.rules', 'utf8') } });
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (ctx) => { await setDoc(doc(ctx.firestore(), 'admins', 'adm'), { uid: 'adm' }); });
});
after(async () => { await env.cleanup(); });

const mk = (now: () => number) => createFirestoreAdminLookup({ baseUrl: `http://${host}`, projectId: PROJECT, databaseId: '(default)', now });

describe('server admin lookup against the real emulator + rules', () => {
  it('admin uid with an admins document is confirmed; a normal user is not', async () => {
    const lookup = mk(Date.now);
    assert.equal(await lookup('adm', emulatorToken('adm')), true);
    assert.equal(await lookup('usr', emulatorToken('usr')), false);
  });
  it('a user cannot be confirmed as admin by presenting someone else\'s uid with their own token', async () => {
    const lookup = mk(Date.now);
    assert.equal(await lookup('adm', emulatorToken('mallory')), false);
  });
  it('unverified email token is not confirmed', async () => {
    assert.equal(await mk(Date.now)('adm', emulatorToken('adm', false)), false);
  });
  it('deleting admins/{uid} withdraws the right once the short cache expires', async () => {
    let t = 1_000_000;
    const lookup = mk(() => t);
    assert.equal(await lookup('adm', emulatorToken('adm')), true);
    await env.withSecurityRulesDisabled(async (ctx) => { await deleteDoc(doc(ctx.firestore(), 'admins', 'adm')); });
    assert.equal(await lookup('adm', emulatorToken('adm')), true, 'still cached inside the 60s window');
    t += 61_000;
    assert.equal(await lookup('adm', emulatorToken('adm')), false);
  });
});
