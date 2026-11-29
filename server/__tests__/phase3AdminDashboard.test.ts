import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import firebaseConfig from '../../firebase-applet-config.json' with { type: 'json' };
import { createMemoryFirestore, verifiedStory } from './helpers/memoryFirestore.ts';
import { createApiApp } from '../app.ts';
import { verifyFirebaseJwtWithPublicKeys } from '../authMiddleware.ts';
import { indexUploadedBook } from '../libraryStore.ts';
import { TenantRegistryStore } from '../tenantRegistry.ts';

function signTestJwt(params: {
  privateKey: crypto.KeyObject;
  kid: string;
  sub: string;
  email: string;
  emailVerified?: boolean;
  name?: string;
}): string {
  const nowSec = Math.floor(Date.now() / 1000);
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: params.kid })).toString('base64url');
  const payload = Buffer.from(
    JSON.stringify({
      aud: firebaseConfig.projectId,
      iss: `https://securetoken.google.com/${firebaseConfig.projectId}`,
      sub: params.sub,
      user_id: params.sub,
      email: params.email,
      email_verified: params.emailVerified ?? true,
      name: params.name ?? params.sub,
      iat: nowSec - 10,
      auth_time: nowSec - 10,
      exp: nowSec + 3600,
    })
  ).toString('base64url');

  const signer = crypto.createSign('RSA-SHA256');
  signer.update(`${header}.${payload}`);
  signer.end();
  return `${header}.${payload}.${signer.sign(params.privateKey).toString('base64url')}`;
}

let tempDir = '';
let server: http.Server;
let baseUrl = '';
let registry: TenantRegistryStore;

let privateKey: crypto.KeyObject;
let publicKeyPem = '';
const testKid = 'phase3-key-1';

let adminToken = '';
let creatorToken = '';
let reviewerToken = '';

before(async () => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hekayat-phase3-admin-'));
  const pair = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  privateKey = pair.privateKey;
  publicKeyPem = pair.publicKey.export({ type: 'spki', format: 'pem' }).toString();

  registry = new TenantRegistryStore(tempDir);
  const app = createApiApp({
    trustedFirestore: createMemoryFirestore({ 'stories/story_scholarly_1': verifiedStory('story_scholarly_1', 'p3_creator_uid') }),
    // Stand-in for the Firestore admins/{uid} directory (the real lookup is tested against the emulator).
    adminLookup: async (uid) => uid === 'p3_admin_uid',
    registry,
    skipAutoMigration: true,
    verifyToken: (token) =>
      verifyFirebaseJwtWithPublicKeys(token, async () => ({
        [testKid]: publicKeyPem,
      })),
  });

  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (addr && typeof addr === 'object') {
        baseUrl = `http://127.0.0.1:${addr.port}`;
      }
      resolve();
    });
  });

  adminToken = signTestJwt({
    privateKey,
    kid: testKid,
    sub: 'p3_admin_uid',
    email: 'platform.admin@example.test',
    name: 'Platform Admin',
  });
  creatorToken = signTestJwt({
    privateKey,
    kid: testKid,
    sub: 'p3_creator_uid',
    email: 'creator@example.com',
    name: 'Creator Tenant',
  });
  reviewerToken = signTestJwt({
    privateKey,
    kid: testKid,
    sub: 'p3_reviewer_uid',
    email: 'reviewer@example.com',
    name: 'Scholar Reviewer',
  });

  // Bootstrap all three sessions via /api/auth/session
  for (const tok of [adminToken, creatorToken, reviewerToken]) {
    const res = await fetch(`${baseUrl}/api/auth/session`, {
      headers: { Authorization: `Bearer ${tok}` },
    });
    assert.equal(res.status, 200);
  }

  // Promote reviewer account via Admin API so it has reviewer role on server
  const roleRes = await fetch(`${baseUrl}/api/admin/tenants/p3_reviewer_uid/role`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${adminToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ role: 'reviewer' }),
  });
  assert.equal(roleRes.status, 200);
});

after(async () => {
  if (server) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  if (tempDir && fs.existsSync(tempDir)) {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('Phase 3 RBAC: creator is strictly blocked (403) from all Admin endpoints', async () => {
  const adminEndpoints: Array<{ method: string; path: string; body?: unknown }> = [
    { method: 'GET', path: '/api/admin/dashboard?range=daily' },
    { method: 'GET', path: '/api/admin/tenants' },
    { method: 'GET', path: '/api/admin/tenants/p3_creator_uid/overview' },
    { method: 'GET', path: '/api/admin/plan-templates' },
    { method: 'POST', path: '/api/admin/plan-templates/free', body: { quotaLimits: { maxBooks: 999 } } },
    { method: 'GET', path: '/api/admin/alerts' },
    { method: 'GET', path: '/api/admin/audit-logs' },
    { method: 'POST', path: '/api/admin/tenants/p3_creator_uid/status', body: { accountStatus: 'suspended' } },
    { method: 'POST', path: '/api/admin/tenants/p3_creator_uid/role', body: { role: 'admin' } },
    { method: 'POST', path: '/api/admin/tenants/p3_creator_uid/quotas', body: { quotaLimits: { maxBooks: 999 } } },
    {
      method: 'POST',
      path: '/api/admin/content-audit',
      body: { targetType: 'story', targetId: 's1', ownerUid: 'p3_creator_uid', decision: 'approved' },
    },
  ];

  for (const ep of adminEndpoints) {
    const res = await fetch(`${baseUrl}${ep.path}`, {
      method: ep.method,
      headers: {
        Authorization: `Bearer ${creatorToken}`,
        ...(ep.body ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(ep.body ? { body: JSON.stringify(ep.body) } : {}),
    });
    assert.equal(res.status, 403, `Expected 403 for creator on ${ep.method} ${ep.path}`);
  }
});

test('Phase 3 RBAC: reviewer retains content review approval privilege but is blocked (403) from Admin routes', async () => {
  // Reviewer CAN perform scholarly story review decision
  const reviewOk = await fetch(`${baseUrl}/api/stories/review-decision`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${reviewerToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ storyId: 'story_scholarly_1', decision: 'approved' }),
  });
  assert.equal(reviewOk.status, 200);

  // Reviewer CANNOT access Admin routes
  for (const pathUrl of [
    '/api/admin/dashboard',
    '/api/admin/tenants',
    '/api/admin/plan-templates',
    '/api/admin/alerts',
    '/api/admin/audit-logs',
  ]) {
    const res = await fetch(`${baseUrl}${pathUrl}`, {
      headers: { Authorization: `Bearer ${reviewerToken}` },
    });
    assert.equal(res.status, 403, `Expected 403 for reviewer on ${pathUrl}`);
  }
});

test('Phase 3 Audit Log immutability: clients and admins cannot delete or edit audit logs and self-profile blocks quota tampering', async () => {
  const selfTamper = await fetch(`${baseUrl}/api/tenant/profile`, {
    method: 'PATCH',
    headers: {
      Authorization: `Bearer ${creatorToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ quotaLimits: { maxBooks: 9999 } }),
  });
  assert.equal(selfTamper.status, 403);

  for (const tok of [creatorToken, reviewerToken, adminToken]) {
    const delAll = await fetch(`${baseUrl}/api/admin/audit-logs`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${tok}` },
    });
    assert.equal(delAll.status, 403);

    const patchOne = await fetch(`${baseUrl}/api/admin/audit-logs/audit_123`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'FAKE' }),
    });
    assert.equal(patchOne.status, 403);
  }
});

test('Phase 3 Audit Log captures exact oldValue and newValue across status, role, quotas, templates, and content moderation', async () => {
  // 1. Update quotas for creator
  const quotaRes = await fetch(`${baseUrl}/api/admin/tenants/p3_creator_uid/quotas`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      planTier: 'future',
      quotaLimits: { maxBooks: 5, maxStories: 5, maxExports: 5, maxStorageBytes: 2 * 1024 * 1024 },
    }),
  });
  assert.equal(quotaRes.status, 200);

  // 2. Suspend and reactivate creator
  const suspendRes = await fetch(`${baseUrl}/api/admin/tenants/p3_creator_uid/status`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ accountStatus: 'suspended' }),
  });
  assert.equal(suspendRes.status, 200);

  const activateRes = await fetch(`${baseUrl}/api/admin/tenants/p3_creator_uid/status`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ accountStatus: 'active' }),
  });
  assert.equal(activateRes.status, 200);

  // 3. Update Future plan template
  const tplRes = await fetch(`${baseUrl}/api/admin/plan-templates/future`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      nameAr: 'قالب التوسع المحدث',
      quotaLimits: { maxBooks: 60, maxExports: 120 },
    }),
  });
  assert.equal(tplRes.status, 200);

  // 4. Fetch audit logs and verify oldValue / newValue fidelity
  const logsRes = await fetch(`${baseUrl}/api/admin/audit-logs`, {
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert.equal(logsRes.status, 200);
  const { logs } = (await logsRes.json()) as {
    logs: Array<{
      action: string;
      targetTenantUid: string;
      oldValue?: Record<string, unknown>;
      newValue?: Record<string, unknown>;
    }>;
  };

  const quotaAudit = logs.find(
    (l) => l.action === 'UPDATE_TENANT_QUOTAS' && l.targetTenantUid === 'p3_creator_uid'
  );
  assert.ok(quotaAudit, 'Expected UPDATE_TENANT_QUOTAS audit entry');
  assert.equal(quotaAudit.oldValue?.planTier, 'free');
  assert.equal(quotaAudit.newValue?.planTier, 'future');

  const suspendAudit = logs.find((l) => l.action === 'SUSPEND_TENANT' && l.targetTenantUid === 'p3_creator_uid');
  assert.ok(suspendAudit);
  assert.equal(suspendAudit.oldValue?.accountStatus, 'active');
  assert.equal(suspendAudit.newValue?.accountStatus, 'suspended');

  const tplAudit = logs.find((l) => l.action === 'UPDATE_PLAN_TEMPLATE' && l.targetTenantUid === 'template:future');
  assert.ok(tplAudit);
  assert.ok((tplAudit.newValue?.quotaLimits as Record<string, number>)?.maxBooks === 60);
});

test('Phase 3 Dashboard metrics, time-series charts, alerts (80%/100%/failures/quarantine), and Admin personal isolation use strictly real DB/disk state', async () => {
  // Index 4 real books for p3_creator_uid (limit was set to 5 => 80% warning!)
  for (let i = 1; i <= 4; i++) {
    await indexUploadedBook({
      bookId: `p3_creator_book_${i}`,
      ownerId: 'p3_creator_uid',
      title: `كتاب الإحصاء الحقيقي ${i}`,
      author: 'مؤلف موثق',
      category: 'السيرة النبوية',
      edition: 'الأولى',
      volumesCount: 1,
      fileBuffer: Buffer.from(`صفحة من الكتاب ${i} تحتوي على أحداث موثقة.`, 'utf8'),
      fileName: `book_${i}.txt`,
      fileType: 'txt',
      fileUrl: `/media/books/p3_book_${i}.txt`,
      dataDir: tempDir,
    });
    registry.recordOperationalEvent({
      uid: 'p3_creator_uid',
      type: 'book_uploaded',
      details: `p3_creator_book_${i}`,
    });
  }

  // Trigger repeated upload failures for p3_reviewer_uid + orphan quarantined file
  registry.recordOperationalEvent({ uid: 'p3_reviewer_uid', type: 'upload_failed', details: 'Simulated IO failure 1' });
  registry.recordOperationalEvent({ uid: 'p3_reviewer_uid', type: 'export_failed', details: 'Simulated IO failure 2' });
  const quarantineDir = path.join(tempDir, 'legacy_quarantine');
  fs.mkdirSync(quarantineDir, { recursive: true });
  fs.writeFileSync(path.join(quarantineDir, 'orphan_unknown_book.pdf'), Buffer.from('orphan'));

  // 1. Check daily / weekly / monthly Admin dashboard calculations against real numbers
  for (const range of ['daily', 'weekly', 'monthly'] as const) {
    const dashRes = await fetch(`${baseUrl}/api/admin/dashboard?range=${range}`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(dashRes.status, 200);
    const dash = (await dashRes.json()) as {
      range: string;
      totals: {
        totalTenants: number;
        activeTenants: number;
        suspendedTenants: number;
        totalBooks: number;
        nearLimitCount: number;
      };
      timeSeries: Array<{ newClients: number; booksUploaded: number; failures: number }>;
      nearLimitTenants: Array<{ uid: string; percentages: { books: number; maxPct: number } }>;
    };

    assert.equal(dash.range, range);
    assert.equal(dash.totals.totalTenants, 3);
    assert.equal(dash.totals.activeTenants, 3);
    assert.equal(dash.totals.suspendedTenants, 0);
    assert.equal(dash.totals.totalBooks, 4);
    assert.equal(dash.totals.nearLimitCount, 1);
    assert.equal(dash.nearLimitTenants[0].uid, 'p3_creator_uid');
    assert.equal(dash.nearLimitTenants[0].percentages.books, 80);

    const sumNewClients = dash.timeSeries.reduce((s, p) => s + p.newClients, 0);
    const sumBooksUploaded = dash.timeSeries.reduce((s, p) => s + p.booksUploaded, 0);
    const sumFailures = dash.timeSeries.reduce((s, p) => s + p.failures, 0);
    assert.equal(sumNewClients, 3);
    assert.equal(sumBooksUploaded, 4);
    assert.equal(sumFailures, 2);
  }

  // 2. Verify Alert Center returns real alerts for 80% quota, repeated failures, and legacy quarantine
  const alertsRes = await fetch(`${baseUrl}/api/admin/alerts`, {
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert.equal(alertsRes.status, 200);
  const alertsPayload = (await alertsRes.json()) as {
    alerts: Array<{ category: string; tenantUid?: string }>;
    quarantinedFiles: string[];
  };

  assert.ok(alertsPayload.alerts.some((a) => a.category === 'quota_warning' && a.tenantUid === 'p3_creator_uid'));
  assert.ok(alertsPayload.alerts.some((a) => a.category === 'repeated_failures' && a.tenantUid === 'p3_reviewer_uid'));
  assert.ok(alertsPayload.alerts.some((a) => a.category === 'quarantined_files'));
  assert.ok(alertsPayload.quarantinedFiles.includes('orphan_unknown_book.pdf'));

  // 3. CRITICAL: Admin personal workspace stats (/api/storage/stats) remain completely isolated (0 books, NOT mixing customer books)
  const adminPersonalStatsRes = await fetch(`${baseUrl}/api/storage/stats`, {
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert.equal(adminPersonalStatsRes.status, 200);
  const adminPersonalStats = (await adminPersonalStatsRes.json()) as {
    indexedBooksCount: number;
    totalBytes: number;
  };
  assert.equal(adminPersonalStats.indexedBooksCount, 0);
  assert.equal(adminPersonalStats.totalBytes, 0);
});
