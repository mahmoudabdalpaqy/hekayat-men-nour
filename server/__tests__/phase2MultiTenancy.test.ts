import { realWavBuffer } from './helpers/realAudio.ts';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import firebaseConfig from '../../firebase-applet-config.json' with { type: 'json' };
import { createMemoryFirestore, verifiedStory } from './helpers/memoryFirestore.ts';
import { approvedFrame, passingScanner } from './helpers/approval.ts';
import { createApiApp } from '../app.ts';
import { verifyFirebaseJwtWithPublicKeys } from '../authMiddleware.ts';
import { indexUploadedBook } from '../libraryStore.ts';
import { migrateLegacyDataToTenants } from '../migration.ts';
import {
  getTenantPaths,
  TenantRegistryStore,
} from '../tenantRegistry.ts';

function signTestJwt(params: {
  privateKey: crypto.KeyObject;
  kid: string;
  sub: string;
  email: string;
  emailVerified?: boolean;
  name?: string;
  expOffsetSec?: number;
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
      exp: nowSec + (params.expOffsetSec ?? 3600),
    })
  ).toString('base64url');

  const signer = crypto.createSign('RSA-SHA256');
  signer.update(`${header}.${payload}`);
  signer.end();
  const signature = signer.sign(params.privateKey).toString('base64url');
  return `${header}.${payload}.${signature}`;
}

let tempDir = '';
let server: http.Server;
let baseUrl = '';
let registry: TenantRegistryStore;

let privateKey: crypto.KeyObject;
let publicKeyPem = '';
const testKid = 'phase2-key-1';

let adminToken = '';
let tenantAToken = '';
let tenantBToken = '';
let tenantCToken = '';

const tinyPngDataUrl =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

before(async () => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hekayat-phase2-mt-'));
  const pair = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  privateKey = pair.privateKey;
  publicKeyPem = pair.publicKey.export({ type: 'spki', format: 'pem' }).toString();

  registry = new TenantRegistryStore(tempDir);
  const app = createApiApp({
    imageScanner: passingScanner,
    trustedFirestore: createMemoryFirestore({ 'stories/story_b_verified_1': verifiedStory('story_b_verified_1', 'uid_client_b') }),
    // Stand-in for the Firestore admins/{uid} directory (the real lookup is tested against the emulator).
    adminLookup: async (uid) => uid === 'uid_admin_p2',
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
    sub: 'uid_admin_p2',
    email: 'platform.admin@example.test',
    name: 'Platform Admin',
  });
  tenantAToken = signTestJwt({
    privateKey,
    kid: testKid,
    sub: 'uid_client_a',
    email: 'client.a@example.com',
    name: 'Client A',
  });
  tenantBToken = signTestJwt({
    privateKey,
    kid: testKid,
    sub: 'uid_client_b',
    email: 'client.b@example.com',
    name: 'Client B',
  });
  tenantCToken = signTestJwt({
    privateKey,
    kid: testKid,
    sub: 'uid_client_c',
    email: 'client.c@example.com',
    name: 'Client C',
  });
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  fs.rmSync(tempDir, { recursive: true, force: true });
});

test('1 & 2 & 3. Physical disk isolation per tenant: Client A cannot read or delete Client B books or access Client B audio/video files', async () => {
  // Client B uploads a book
  const fdB = new FormData();
  fdB.append(
    'file',
    new Blob(['سيرة الصحابي الجليل أبي عبيدة بن الجراح أمين هذه الأمة رضي الله عنه.'], { type: 'text/plain' }),
    'abu_ubaidah_b.txt'
  );
  fdB.append('bookId', 'book_b_private');
  fdB.append('title', 'كتاب سري للعميل ب');
  fdB.append('author', 'مؤلف ب');

  const upB = await fetch(`${baseUrl}/api/library/upload`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${tenantBToken}` },
    body: fdB,
  });
  assert.equal(upB.status, 200);
  const upBJson = (await upB.json()) as { fileUrl: string };

  // Verify physical directory separation on disk under data/tenants/{uid}/
  const tenantBDirs = getTenantPaths(tempDir, 'uid_client_b');
  const tenantADirs = getTenantPaths(tempDir, 'uid_client_a');
  const uploadedBookName = path.basename(upBJson.fileUrl);
  assert.equal(fs.existsSync(path.join(tenantBDirs.books, uploadedBookName)), true);
  assert.equal(fs.existsSync(path.join(tenantBDirs.indexes, 'book_b_private.json')), true);
  assert.equal(fs.existsSync(path.join(tenantADirs.books, uploadedBookName)), false);
  assert.equal(fs.existsSync(path.join(tenantADirs.indexes, 'book_b_private.json')), false);

  // Client A cannot read Client B's book page
  const pageRes = await fetch(`${baseUrl}/api/library/book/book_b_private/page/1`, {
    headers: { Authorization: `Bearer ${tenantAToken}` },
  });
  assert.equal(pageRes.status, 403);

  // Chapter index (mandate 9.2): owner gets the section list; another tenant gets 403
  const secOwn = await fetch(`${baseUrl}/api/library/book/book_b_private/sections`, {
    headers: { Authorization: `Bearer ${tenantBToken}` },
  });
  assert.equal(secOwn.status, 200);
  const secOwnJson = (await secOwn.json()) as { bookId: string; totalPages: number; sections: Array<{ title: string; page: number }> };
  assert.equal(secOwnJson.bookId, 'book_b_private');
  assert.equal(Array.isArray(secOwnJson.sections), true);
  for (const s of secOwnJson.sections) {
    assert.equal(typeof s.title, 'string');
    assert.equal(Number.isInteger(s.page), true);
  }
  const secForeign = await fetch(`${baseUrl}/api/library/book/book_b_private/sections`, {
    headers: { Authorization: `Bearer ${tenantAToken}` },
  });
  assert.equal(secForeign.status, 403);

  // Client A cannot search Client B's book via RAG
  const searchRes = await fetch(`${baseUrl}/api/library/search`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${tenantAToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query: 'أبي عبيدة بن الجراح' }),
  });
  assert.equal(searchRes.status, 200);
  const searchJson = (await searchRes.json()) as { results: unknown[] };
  assert.equal(searchJson.results.length, 0);

  // Client A cannot delete Client B's book
  const delRes = await fetch(`${baseUrl}/api/library/book/book_b_private`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${tenantAToken}` },
  });
  assert.equal(delRes.status, 403);
  assert.equal(fs.existsSync(path.join(tenantBDirs.books, uploadedBookName)), true);

  // Client B uploads audio & exports MP4 video -> physically placed in uid_client_b/audio & videos
  const fdAudioB = new FormData();
  fdAudioB.append('audio', new Blob([realWavBuffer()], { type: 'audio/wav' }), 'secret_b.wav');
  const audioBRes = await fetch(`${baseUrl}/api/studio/upload-audio`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${tenantBToken}` },
    body: fdAudioB,
  });
  assert.equal(audioBRes.status, 200);
  const { audioUrl } = (await audioBRes.json()) as { audioUrl: string };
  assert.equal(fs.existsSync(path.join(tenantBDirs.audio, path.basename(audioUrl))), true);

  const exportBRes = await fetch(`${baseUrl}/api/studio/export-mp4`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${tenantBToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      projectId: 'proj_b_1',
      width: 64,
      height: 64,
      scenes: [{ ...(await approvedFrame(baseUrl, tenantBToken, tinyPngDataUrl)), durationSec: 3 }],
    }),
  });
  assert.equal(exportBRes.status, 200);
  const exportBJson = (await exportBRes.json()) as { videoUrl: string; fileName: string };
  assert.equal(fs.existsSync(path.join(tenantBDirs.videos, exportBJson.fileName)), true);

  // Client A cannot fetch Client B's audio or video via Bearer OR media ticket
  const getAudioA = await fetch(`${baseUrl}${audioUrl}`, {
    headers: { Authorization: `Bearer ${tenantAToken}` },
  });
  assert.equal(getAudioA.status, 403);

  const getVideoA = await fetch(`${baseUrl}${exportBJson.videoUrl}`, {
    headers: { Authorization: `Bearer ${tenantAToken}` },
  });
  assert.equal(getVideoA.status, 403);

  const ticketVideoA = await fetch(`${baseUrl}/api/media/ticket`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${tenantAToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ mediaUrl: exportBJson.videoUrl }),
  });
  assert.equal(ticketVideoA.status, 403);
});

test('4. Client A cannot view or tamper with Client B stories or verification reports', async () => {
  registry.registerStoryOwner({
    storyId: 'story_b_verified_1',
    ownerId: 'uid_client_b',
    reviewStatus: 'verified',
  });

  // Owner B can inspect story status
  const ownerGet = await fetch(`${baseUrl}/api/stories/story_b_verified_1`, {
    headers: { Authorization: `Bearer ${tenantBToken}` },
  });
  assert.equal(ownerGet.status, 200);

  // Client A is blocked (403) from reading or verifying Client B's storyId
  const foreignGet = await fetch(`${baseUrl}/api/stories/story_b_verified_1`, {
    headers: { Authorization: `Bearer ${tenantAToken}` },
  });
  assert.equal(foreignGet.status, 403);

  const foreignVerify = await fetch(`${baseUrl}/api/stories/verify`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${tenantAToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      storyId: 'story_b_verified_1',
      title: 'محاولة تلاعب',
      storyText: 'نص قصة',
    }),
  });
  assert.equal(foreignVerify.status, 403);

  // Verify Firestore rules file ALSO blocks cross-tenant story reads/writes for non-owners
  const rulesText = fs.readFileSync(path.resolve(process.cwd(), 'firestore.rules'), 'utf8');
  assert.ok(rulesText.includes('allow get: if isValidId(storyId) && isSignedIn() && (existing().ownerId == request.auth.uid || isAdmin());'));
});

test('5. Admin workspace stays strictly separated from customer books/storage/projects; Support overview audits every access', async () => {
  // Admin uploads Admin's own personal book
  const fdAdmin = new FormData();
  fdAdmin.append(
    'file',
    new Blob(['كتاب خاص بالمدير حول أصول البحث التاريخي.'], { type: 'text/plain' }),
    'admin_book.txt'
  );
  fdAdmin.append('bookId', 'book_admin_personal');
  fdAdmin.append('title', 'مكتبة المدير الشخصية');
  fdAdmin.append('author', 'المدير');

  const upAdmin = await fetch(`${baseUrl}/api/library/upload`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${adminToken}` },
    body: fdAdmin,
  });
  assert.equal(upAdmin.status, 200);

  // Admin personal /api/storage/stats reflects ONLY Admin's own 1 book, NOT Client B's books/videos!
  const adminStatsRes = await fetch(`${baseUrl}/api/storage/stats`, {
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert.equal(adminStatsRes.status, 200);
  const adminStats = (await adminStatsRes.json()) as { indexedBooksCount: number; videosBytes: number };
  assert.equal(adminStats.indexedBooksCount, 1);
  assert.equal(adminStats.videosBytes, 0); // Client B's MP4 is NOT counted in Admin's personal workspace!

  // Admin searching their personal library does NOT return Client B's private book ("أبي عبيدة")
  const adminPersonalSearch = await fetch(`${baseUrl}/api/library/search`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query: 'أبي عبيدة' }),
  });
  assert.equal(adminPersonalSearch.status, 200);
  const searchJson = (await adminPersonalSearch.json()) as { results: unknown[] };
  assert.equal(searchJson.results.length, 0);

  // Verify StudioDataContext queries use ownerId == uid for all users including admin
  const contextCode = fs.readFileSync(path.resolve(process.cwd(), 'src/contexts/StudioDataContext.tsx'), 'utf8');
  assert.ok(contextCode.includes("where('ownerId', '==', uid)"));
  assert.equal(contextCode.includes("isAdmin\n        ? query(collection(db, colName)"), false);

  // Admin intentionally inspects Client B via Support Inspection route -> allowed & logged to admin audit logs
  const inspectRes = await fetch(`${baseUrl}/api/admin/tenants/uid_client_b/overview`, {
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert.equal(inspectRes.status, 200);
  const inspectJson = (await inspectRes.json()) as { books: Array<{ bookId: string }>; projects: Array<{ projectId: string }> };
  assert.equal(inspectJson.books.some((b) => b.bookId === 'book_b_private'), true);
  assert.equal(inspectJson.projects.some((p) => p.projectId === 'proj_b_1'), true);

  const auditRes = await fetch(`${baseUrl}/api/admin/audit-logs?uid=uid_client_b`, {
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert.equal(auditRes.status, 200);
  const auditJson = (await auditRes.json()) as { logs: Array<{ action: string; targetTenantUid: string }> };
  assert.ok(
    auditJson.logs.some((l) => l.action === 'SUPPORT_INSPECT_TENANT' && l.targetTenantUid === 'uid_client_b')
  );
});

test('6. Client cannot self-modify role, accountStatus, planTier, quotaLimits, or usageCounters', async () => {
  // Attempt to tamper via /api/tenant/profile
  for (const forbiddenBody of [
    { role: 'admin' },
    { accountStatus: 'active' },
    { planTier: 'future' },
    { quotaLimits: { maxBooks: 9999 } },
    { usageCounters: { booksCount: 0 } },
  ]) {
    const res = await fetch(`${baseUrl}/api/tenant/profile`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${tenantAToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(forbiddenBody),
    });
    assert.equal(res.status, 403);
  }

  // Attempt to call admin quota update route as Client A
  const adminBypassRes = await fetch(`${baseUrl}/api/admin/tenants/uid_client_a/quotas`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${tenantAToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ quotaLimits: { maxBooks: 500 } }),
  });
  assert.equal(adminBypassRes.status, 403);

  // Verify Firestore rules block non-admin modifications to protected user profile fields
  const rulesText = fs.readFileSync(path.resolve(process.cwd(), 'firestore.rules'), 'utf8');
  assert.ok(rulesText.includes('incoming().quotaLimits == existing().quotaLimits'));
  assert.ok(rulesText.includes('incoming().usageCounters == existing().usageCounters'));
  assert.ok(rulesText.includes('incoming().accountStatus == existing().accountStatus'));
});

test('7. Suspended account is immediately blocked across API & media endpoints and restored upon reactivation', async () => {
  const suspRes = await fetch(`${baseUrl}/api/admin/tenants/uid_client_b/status`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ accountStatus: 'suspended' }),
  });
  assert.equal(suspRes.status, 200);

  const blockedQuota = await fetch(`${baseUrl}/api/tenant/quota`, {
    headers: { Authorization: `Bearer ${tenantBToken}` },
  });
  assert.equal(blockedQuota.status, 403);

  const blockedPage = await fetch(`${baseUrl}/api/library/book/book_b_private/page/1`, {
    headers: { Authorization: `Bearer ${tenantBToken}` },
  });
  assert.equal(blockedPage.status, 403);

  // Reactivate and verify restored
  const actRes = await fetch(`${baseUrl}/api/admin/tenants/uid_client_b/status`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ accountStatus: 'active' }),
  });
  assert.equal(actRes.status, 200);

  const restoredPage = await fetch(`${baseUrl}/api/library/book/book_b_private/page/1`, {
    headers: { Authorization: `Bearer ${tenantBToken}` },
  });
  assert.equal(restoredPage.status, 200);
});

test('8. Quota limits & concurrent Promise.all lock: rejects excess concurrent uploads/exports and rolls back quota on failure', async () => {
  // Initialize Client C session then tighten limits via Admin API
  const initC = await fetch(`${baseUrl}/api/auth/session`, {
    headers: { Authorization: `Bearer ${tenantCToken}` },
  });
  assert.equal(initC.status, 200);

  const setQuotaRes = await fetch(`${baseUrl}/api/admin/tenants/uid_client_c/quotas`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      quotaLimits: {
        maxBooks: 1,
        maxExports: 1,
        maxStorageBytes: 5 * 1024 * 1024,
      },
    }),
  });
  assert.equal(setQuotaRes.status, 200);

  // Fire 3 concurrent MP4 exports when maxExports = 1
  const frameC = await approvedFrame(baseUrl, tenantCToken, tinyPngDataUrl);
  const exportPayload = (idx: number) =>
    fetch(`${baseUrl}/api/studio/export-mp4`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tenantCToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectId: `conc_proj_${idx}`,
        width: 64,
        height: 64,
        scenes: [{ ...frameC, durationSec: 3 }],
      }),
    });

  const exportResults = await Promise.all([exportPayload(1), exportPayload(2), exportPayload(3)]);
  const okExports = exportResults.filter((r) => r.status === 200).length;
  const rejectedExports = exportResults.filter((r) => r.status === 429).length;
  assert.equal(okExports, 1, `Expected strictly 1 succeeded export, got ${okExports}`);
  assert.equal(rejectedExports, 2, `Expected strictly 2 quota-rejected (429) exports, got ${rejectedExports}`);

  // Failed upload (unsupported extension) MUST NOT consume maxBooks quota (0 -> still allows 1 valid upload)
  const badFd = new FormData();
  badFd.append('file', new Blob(['bad'], { type: 'application/octet-stream' }), 'bad.exe');
  badFd.append('bookId', 'bad_book_c');
  badFd.append('title', 'ملف مرفوض');
  badFd.append('author', 'اختبار');
  const badUp = await fetch(`${baseUrl}/api/library/upload`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${tenantCToken}` },
    body: badFd,
  });
  assert.equal(badUp.status, 415); // unsupported type: 415 (was 400 before V5.1 upload hardening)

  // Fire 2 concurrent valid book uploads when maxBooks = 1 -> strictly 1 succeeds, 1 gets 429 QUOTA_EXCEEDED
  const makeBookUpload = (idx: number) => {
    const fd = new FormData();
    fd.append('file', new Blob([`محتوى كتاب رقم ${idx} عن الهجرة النبوية.`], { type: 'text/plain' }), `c_book_${idx}.txt`);
    fd.append('bookId', `book_c_${idx}`);
    fd.append('title', `كتاب ${idx}`);
    fd.append('author', 'مؤلف ج');
    return fetch(`${baseUrl}/api/library/upload`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tenantCToken}` },
      body: fd,
    });
  };

  const uploadResults = await Promise.all([makeBookUpload(1), makeBookUpload(2)]);
  const okUploads = uploadResults.filter((r) => r.status === 200).length;
  const quotaRejectedUploads = uploadResults.filter((r) => r.status === 429).length;
  assert.equal(okUploads, 1);
  assert.equal(quotaRejectedUploads, 1);

  const quotaAfter = await fetch(`${baseUrl}/api/tenant/quota`, {
    headers: { Authorization: `Bearer ${tenantCToken}` },
  });
  const qJson = (await quotaAfter.json()) as {
    usageCounters: { booksCount: number; exportsCount: number };
  };
  assert.equal(qJson.usageCounters.booksCount, 1);
  assert.equal(qJson.usageCounters.exportsCount, 1);
});

test('9. Safe idempotent legacy migration moves shared files into data/tenants/{uid}/ with SHA-256 verification and quarantines unowned files', async () => {
  const migBase = fs.mkdtempSync(path.join(os.tmpdir(), 'hekayat-mig-test-'));
  try {
    const migRegistry = new TenantRegistryStore(migBase);
    const legacyBooksDir = path.join(migBase, 'uploads', 'books');
    const legacyIndexDir = path.join(migBase, 'index');
    const legacyAudioDir = path.join(migBase, 'audio');
    fs.mkdirSync(legacyBooksDir, { recursive: true });
    fs.mkdirSync(legacyIndexDir, { recursive: true });
    fs.mkdirSync(legacyAudioDir, { recursive: true });

    const sampleContent = 'نص كتاب تراثي قديم قبل الترحيل.';
    const rawBookName = 'legacy_book_1.txt';
    fs.writeFileSync(path.join(legacyBooksDir, rawBookName), sampleContent, 'utf8');
    fs.writeFileSync(
      path.join(legacyIndexDir, 'book_legacy_1.json'),
      JSON.stringify({
        bookId: 'book_legacy_1',
        ownerId: 'uid_legacy_owner',
        bookTitle: 'الكتاب القديم',
        author: 'المؤلف',
        category: 'التاريخ الإسلامي',
        edition: 'الأولى',
        fileUrl: `/media/books/${rawBookName}`,
        fileType: 'txt',
        totalPages: 1,
        ocrUsed: false,
        chunks: [],
      }),
      'utf8'
    );

    // Owned legacy audio
    fs.writeFileSync(path.join(legacyAudioDir, 'owned_legacy.wav'), 'RIFF_OWNED', 'utf8');
    migRegistry.registerMediaAsset({
      mediaType: 'audio',
      fileName: 'owned_legacy.wav',
      ownerId: 'uid_legacy_owner',
    });

    // Unowned orphan file -> should be safely quarantined, NOT lost or exposed!
    fs.writeFileSync(path.join(legacyAudioDir, 'orphan.wav'), 'ORPHAN_AUDIO', 'utf8');

    const report1 = migrateLegacyDataToTenants({ dataDir: migBase, registry: migRegistry });
    assert.equal(report1.errors.length, 0);
    assert.equal(report1.migratedBooks, 1);
    assert.equal(report1.migratedMedia, 2); // raw book + owned wav
    assert.equal(report1.quarantinedFiles.length, 1);

    const ownerDirs = getTenantPaths(migBase, 'uid_legacy_owner');
    assert.equal(fs.readFileSync(path.join(ownerDirs.books, rawBookName), 'utf8'), sampleContent);
    assert.equal(fs.existsSync(path.join(ownerDirs.indexes, 'book_legacy_1.json')), true);
    assert.equal(fs.readFileSync(path.join(ownerDirs.audio, 'owned_legacy.wav'), 'utf8'), 'RIFF_OWNED');
    assert.equal(fs.existsSync(path.join(legacyBooksDir, rawBookName)), false);
    assert.equal(fs.existsSync(path.join(legacyIndexDir, 'book_legacy_1.json')), false);
    assert.equal(fs.existsSync(path.join(migBase, 'legacy_quarantine', 'audio', 'orphan.wav')), true);

    // Second run must be 100% idempotent with 0 errors
    const report2 = migrateLegacyDataToTenants({ dataDir: migBase, registry: migRegistry });
    assert.equal(report2.errors.length, 0);
    assert.equal(report2.migratedBooks, 0);
    assert.equal(report2.migratedMedia, 0);
  } finally {
    fs.rmSync(migBase, { recursive: true, force: true });
  }
});

test('10. Existing library RAG indexing/search, range streaming, and book deletion work seamlessly inside tenant folders', async () => {
  const indexed = await indexUploadedBook({
    bookId: 'book_a_preserved',
    ownerId: 'uid_client_a',
    title: 'الرحيق المختوم',
    author: 'المباركفوري',
    category: 'السيرة النبوية',
    edition: 'الأولى',
    volumesCount: 1,
    fileBuffer: Buffer.from('بدأت الهجرة إلى المدينة المنورة بعد بيعة العقبة الثانية.', 'utf8'),
    fileName: 'raheeq.txt',
    fileType: 'txt',
    fileUrl: '/media/books/raheeq.txt',
    dataDir: tempDir,
  });
  assert.equal(indexed.totalPages, 1);
  assert.ok(indexed.chunksCount >= 1);

  const ragSearch = await fetch(`${baseUrl}/api/library/search`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${tenantAToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query: 'بيعة العقبة' }),
  });
  assert.equal(ragSearch.status, 200);
  const ragJson = (await ragSearch.json()) as { results: Array<{ bookId: string }> };
  assert.ok(ragJson.results.some((r) => r.bookId === 'book_a_preserved'));

  // Delete Client A's book & verify cleanup
  const delA = await fetch(`${baseUrl}/api/library/book/book_a_preserved`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${tenantAToken}` },
  });
  assert.equal(delA.status, 200);
  const tenantADirs = getTenantPaths(tempDir, 'uid_client_a');
  assert.equal(fs.existsSync(path.join(tenantADirs.indexes, 'book_a_preserved.json')), false);
});
