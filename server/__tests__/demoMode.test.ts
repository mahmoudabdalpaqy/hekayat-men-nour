import assert from 'node:assert/strict';
import test from 'node:test';
import { demoAdminLookup, demoVerifier, isDemoMode } from '../demoMode.ts';

test('demo: off by default, on only with DEMO_MODE=1', () => {
  assert.equal(isDemoMode({} as NodeJS.ProcessEnv), false);
  assert.equal(isDemoMode({ DEMO_MODE: '0' } as NodeJS.ProcessEnv), false);
  assert.equal(isDemoMode({ DEMO_MODE: '1' } as NodeJS.ProcessEnv), true);
});

test('demo: refused in production', () => {
  assert.throws(() => isDemoMode({ DEMO_MODE: '1', NODE_ENV: 'production' } as NodeJS.ProcessEnv), /refused/);
  assert.equal(isDemoMode({ NODE_ENV: 'production' } as NodeJS.ProcessEnv), false);
});

test('demo verifier accepts only the exact demo token', async () => {
  const v = demoVerifier();
  const claims = await v('demo.demo-user');
  assert.equal(claims.sub, 'demo-user');
  assert.equal(claims.email_verified, true);
  await assert.rejects(() => v('demo.someone-else'));
  await assert.rejects(() => v(''));
  await assert.rejects(() => v('a.b.c'));
});

test('demo admin lookup: only the demo user', async () => {
  assert.equal(await demoAdminLookup('demo-user'), true);
  assert.equal(await demoAdminLookup('real-uid'), false);
});

test('CSP lets Quran audio (mp3quran.net) play and the service worker cache fonts, without a wildcard', async () => {
  const { buildCsp } = await import('../rateLimit.ts');
  const csp = buildCsp('example-app.firebaseapp.com');
  const media = csp.split('; ').find((d) => d.startsWith('media-src')) ?? '';
  const connect = csp.split('; ').find((d) => d.startsWith('connect-src')) ?? '';
  assert.match(media, /https:\/\/\*\.mp3quran\.net/);
  assert.doesNotMatch(media, /(^| )https:( |$)/);
  assert.match(connect, /https:\/\/fonts\.gstatic\.com/);
});
