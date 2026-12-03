import assert from 'node:assert/strict';
import test from 'node:test';
import { createRateLimiter, securityHeaders } from '../rateLimit.ts';

function fakeRes() {
  const headers: Record<string, string> = {};
  let status = 200;
  let body: unknown;
  return {
    headers,
    get status() {
      return status;
    },
    get body() {
      return body;
    },
    setHeader(k: string, v: string) {
      headers[k] = v;
    },
    res: {
      setHeader(k: string, v: string) {
        headers[k] = v;
      },
      status(c: number) {
        status = c;
        return this;
      },
      json(b: unknown) {
        body = b;
      },
    },
  };
}

test('rate limiter: allows up to max, then 429 with Retry-After, then resets after the window', () => {
  let t = 1000;
  const lim = createRateLimiter({ windowMs: 60_000, max: 3, now: () => t });
  const req = { ip: '1.2.3.4' } as never;
  let passed = 0;
  for (let i = 0; i < 3; i++) lim(req, fakeRes().res as never, () => passed++);
  assert.equal(passed, 3);
  const blocked = fakeRes();
  lim(req, blocked.res as never, () => passed++);
  assert.equal(passed, 3);
  assert.equal(blocked.status, 429);
  assert.ok(Number(blocked.headers['Retry-After']) >= 1);
  t += 61_000;
  lim(req, fakeRes().res as never, () => passed++);
  assert.equal(passed, 4);
});

test('rate limiter: buckets are per key', () => {
  const lim = createRateLimiter({ windowMs: 60_000, max: 1 });
  let passed = 0;
  lim({ ip: 'a' } as never, fakeRes().res as never, () => passed++);
  lim({ ip: 'b' } as never, fakeRes().res as never, () => passed++);
  assert.equal(passed, 2);
});

test('security headers are set', () => {
  const r = fakeRes();
  let called = false;
  securityHeaders({} as never, r.res as never, () => (called = true));
  assert.ok(called);
  assert.equal(r.headers['X-Content-Type-Options'], 'nosniff');
});
