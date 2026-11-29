import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import { createFirestoreAdminLookup, createSecurityMiddleware } from '../authMiddleware.ts';

test('no hardcoded admin email anywhere in server code or rules', () => {
  for (const f of ['server/tenantRegistry.ts', 'server/authMiddleware.ts', 'server/app.ts', 'firestore.rules']) {
    assert.ok(!fs.readFileSync(f, 'utf8').includes(['arabian', 'recruitment0'].join('')), `${f} still has the hardcoded email`);
  }
});

test('admin lookup reads admins/{uid} as the caller, caches, and fails closed', async () => {
  const calls: Array<{ url: string; auth: string }> = [];
  let status = 200;
  let throws = false;
  let t = 1000;
  const lookup = createFirestoreAdminLookup({
    projectId: 'proj', databaseId: 'db1', now: () => t,
    fetchImpl: (async (url: string, init: { headers: { Authorization: string } }) => {
      calls.push({ url, auth: init.headers.Authorization });
      if (throws) throw new Error('network');
      return { status } as Response;
    }) as unknown as typeof fetch,
  });
  assert.equal(await lookup('u1', 'tok'), true);
  assert.equal(calls[0].url, 'https://firestore.googleapis.com/v1/projects/proj/databases/db1/documents/admins/u1');
  assert.equal(calls[0].auth, 'Bearer tok');
  assert.equal(await lookup('u1', 'tok'), true);
  assert.equal(calls.length, 1, 'positive answer is cached');
  status = 404;
  assert.equal(await lookup('u2', 'tok'), false);
  throws = true;
  assert.equal(await lookup('u3', 'tok'), false, 'network error means not admin');
  assert.equal(await lookup('../etc', 'tok'), false, 'unsafe uid is refused without a request');
  t += 10 * 60_000;
  throws = false;
  status = 200;
  assert.equal(await lookup('u2', 'tok'), true, 'negative answers expire');
});

test('local registry role never grants admin; admin comes only from the admins directory', async () => {
  const { TenantRegistryStore } = await import('../tenantRegistry.ts');
  const fs2 = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const dir = fs2.mkdtempSync(path.join(os.tmpdir(), 'reg-'));
  const registry = new TenantRegistryStore(dir);
  registry.resolveOrCreateTenant({ uid: 'u1', email: 'a@x.test', emailVerified: true });
  assert.throws(() => registry.setTenantRole('u1', 'admin'), /admins/);
  const claims = { aud: 'p', iss: 'i', sub: 'u1', exp: 9e9, iat: 1, email: 'a@x.test', email_verified: true };
  const roleFor = async (lookup?: (uid: string, t: string) => Promise<boolean>) => {
    const mw = createSecurityMiddleware({ registry, verifyToken: async () => claims, adminLookup: lookup });
    const req = { headers: { authorization: 'Bearer t' } } as never;
    let role = '';
    await new Promise<void>((resolve) => {
      mw.requireAuth()(req, { status: () => ({ json: () => resolve() }) } as never, () => { role = (req as { auth: { role: string } }).auth.role; resolve(); });
    });
    return role;
  };
  assert.equal(await roleFor(async () => true), 'admin', 'admins doc grants admin even though local role is creator');
  assert.equal(await roleFor(async () => false), 'creator');
  assert.equal(await roleFor(undefined), 'creator', 'no lookup configured means nobody is admin');
});

test('endpoint audit: every /api/admin route requires auth and the admin role; every route is behind requireAuth or is on the public allowlist', () => {
  const src = fs.readFileSync('server/app.ts', 'utf8');
  const routeRe = /app\.(get|post|put|patch|delete)\(\s*'([^']+)'([\s\S]*?)(?=\n  app\.(?:get|post|put|patch|delete|use)\(|\n  \/\/ |\n  const |\n  return app)/g;
  const found: Array<{ method: string; path: string; head: string }> = [];
  let m: RegExpExecArray | null;
  while ((m = routeRe.exec(src))) found.push({ method: m[1], path: m[2], head: m[3].slice(0, 200) });
  assert.ok(found.length > 30, `expected to find many routes, found ${found.length}`);
  // /api/csp-report is public on purpose: browsers send violation reports without credentials. It is rate limited, capped at 8kb and logs only URLs with query strings stripped.
  const publicAllowlist = new Set(['/api/health', '/api/csp-report']);
  for (const r of found) {
    if (r.path.startsWith('/api/admin')) {
      assert.match(r.head, /requireAuth\(/, `${r.method} ${r.path} must call requireAuth`);
      // rejectAuditMutation answers 405/403 to everyone (audit logs are append-only), so it is safe without a role check.
      assert.match(r.head, /requireRole\('admin'\)|rejectAuditMutation/, `${r.method} ${r.path} must require the admin role`);
    } else if (r.path.startsWith('/api/') && !publicAllowlist.has(r.path)) {
      assert.match(r.head, /requireAuth\(/, `${r.method} ${r.path} must call requireAuth`);
    }
  }
});
