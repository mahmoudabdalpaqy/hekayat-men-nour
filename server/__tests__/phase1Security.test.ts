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
import { TenantRegistryStore } from '../tenantRegistry.ts';

function signTestJwt(params: {
  privateKey: crypto.KeyObject;
  kid: string;
  sub: string;
  email: string;
  emailVerified?: boolean;
  name?: string;
  aud?: string;
  iss?: string;
  expOffsetSec?: number;
}): string {
  const nowSec = Math.floor(Date.now() / 1000);
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: params.kid })).toString('base64url');
  const payload = Buffer.from(
    JSON.stringify({
      aud: params.aud ?? firebaseConfig.projectId,
      iss: params.iss ?? `https://securetoken.google.com/${firebaseConfig.projectId}`,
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
let privateKey: crypto.KeyObject;
let publicKeyPem = '';
const testKid = 'test-key-1';

let adminToken = '';
let tenantAToken = '';
let tenantBToken = '';
let reviewerToken = '';
let unverifiedToken = '';
let expiredToken = '';
let wrongAudToken = '';

const createdBookIds: string[] = [];
const createdMediaFiles: string[] = [];

before(async () => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hekayat-sec-test-'));
  const pair = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  privateKey = pair.privateKey;
  publicKeyPem = pair.publicKey.export({ type: 'spki', format: 'pem' }).toString();

  const testRegistry = new TenantRegistryStore(tempDir);
  const app = createApiApp({
    imageScanner: passingScanner,
    trustedFirestore: createMemoryFirestore({ 'stories/story_1': verifiedStory('story_1', 'uid_tenant_a') }),
    // Stand-in for the Firestore admins/{uid} directory (the real lookup is tested against the emulator).
    adminLookup: async (uid) => uid === 'uid_admin_main',
    registry: testRegistry,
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
    sub: 'uid_admin_main',
    email: 'platform.admin@example.test',
    name: 'Admin User',
  });
  tenantAToken = signTestJwt({
    privateKey,
    kid: testKid,
    sub: 'uid_tenant_a',
    email: 'tenant.a@example.com',
    name: 'Tenant A',
  });
  tenantBToken = signTestJwt({
    privateKey,
    kid: testKid,
    sub: 'uid_tenant_b',
    email: 'tenant.b@example.com',
    name: 'Tenant B',
  });
  reviewerToken = signTestJwt({
    privateKey,
    kid: testKid,
    sub: 'uid_reviewer_1',
    email: 'reviewer@example.com',
    name: 'Reviewer One',
  });
  unverifiedToken = signTestJwt({
    privateKey,
    kid: testKid,
    sub: 'uid_unverified',
    email: 'unverified@example.com',
    emailVerified: false,
  });
  expiredToken = signTestJwt({
    privateKey,
    kid: testKid,
    sub: 'uid_expired',
    email: 'expired@example.com',
    expOffsetSec: -120,
  });
  wrongAudToken = signTestJwt({
    privateKey,
    kid: testKid,
    sub: 'uid_wrong_aud',
    email: 'wrong@example.com',
    aud: 'other-firebase-project',
  });
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  fs.rmSync(tempDir, { recursive: true, force: true });
});

test('1. Rejects unauthenticated, forged, expired, unverified, and wrong-audience tokens on API routes', async () => {
  const noAuth = await fetch(`${baseUrl}/api/storage/stats`);
  assert.equal(noAuth.status, 401);

  const forged = await fetch(`${baseUrl}/api/storage/stats`, {
    headers: { Authorization: 'Bearer not.a.real.jwt' },
  });
  assert.equal(forged.status, 401);

  const tampered = await fetch(`${baseUrl}/api/storage/stats`, {
    headers: { Authorization: `Bearer ${tenantAToken.slice(0, -4)}AAAA` },
  });
  assert.equal(tampered.status, 401);

  const expired = await fetch(`${baseUrl}/api/storage/stats`, {
    headers: { Authorization: `Bearer ${expiredToken}` },
  });
  assert.equal(expired.status, 401);

  const unverified = await fetch(`${baseUrl}/api/storage/stats`, {
    headers: { Authorization: `Bearer ${unverifiedToken}` },
  });
  assert.equal(unverified.status, 401);

  const wrongAud = await fetch(`${baseUrl}/api/storage/stats`, {
    headers: { Authorization: `Bearer ${wrongAudToken}` },
  });
  assert.equal(wrongAud.status, 401);

  const unauthSearch = await fetch(`${baseUrl}/api/library/search`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ query: 'عدل عمر' }),
  });
  assert.equal(unauthSearch.status, 401);

  const health = await fetch(`${baseUrl}/api/health`);
  assert.equal(health.status, 200);
  const healthJson = (await health.json()) as Record<string, unknown>;
  assert.equal(healthJson.ok, true);
  assert.equal('storage' in healthJson, false);
});

test('2. Enforces verified token identity (ignores spoofed ownerId) and isolates books across tenants', async () => {
  const bookId = `book_sec_${Date.now()}`;
  createdBookIds.push(bookId);

  const fd = new FormData();
  fd.append(
    'file',
    new Blob(['حدثنا التاريخ عن عدل عمر بن الخطاب رضي الله عنه في الرمادة وموقفه مع المرأة.'], {
      type: 'text/plain',
    }),
    'omar_justice.txt'
  );
  fd.append('bookId', bookId);
  // Spoofed ownerId attempting to inject book into Tenant B or impersonate Tenant B
  fd.append('ownerId', 'uid_tenant_b');
  fd.append('title', 'تاريخ الخلفاء - نسخة أ');
  fd.append('author', 'مؤرخ');

  const uploadRes = await fetch(`${baseUrl}/api/library/upload`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${tenantAToken}` },
    body: fd,
  });
  assert.equal(uploadRes.status, 200);
  const uploadJson = (await uploadRes.json()) as { ownerId: string; fileUrl: string; bookId: string };
  assert.equal(uploadJson.ownerId, 'uid_tenant_a');

  // Tenant A can read book page
  const pageOk = await fetch(`${baseUrl}/api/library/book/${bookId}/page/1`, {
    headers: { Authorization: `Bearer ${tenantAToken}` },
  });
  assert.equal(pageOk.status, 200);

  // Tenant B CANNOT read Tenant A's book page
  const pageForbidden = await fetch(`${baseUrl}/api/library/book/${bookId}/page/1`, {
    headers: { Authorization: `Bearer ${tenantBToken}` },
  });
  assert.equal(pageForbidden.status, 403);

  // Tenant B CANNOT delete Tenant A's book
  const delForbidden = await fetch(`${baseUrl}/api/library/book/${bookId}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${tenantBToken}` },
  });
  assert.equal(delForbidden.status, 403);

  // Tenant B CANNOT overwrite Tenant A's bookId
  const fdOverwrite = new FormData();
  fdOverwrite.append('file', new Blob(['اختراق'], { type: 'text/plain' }), 'hack.txt');
  fdOverwrite.append('bookId', bookId);
  fdOverwrite.append('title', 'اختراق');
  fdOverwrite.append('author', 'مهاجم');
  const overwriteRes = await fetch(`${baseUrl}/api/library/upload`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${tenantBToken}` },
    body: fdOverwrite,
  });
  assert.equal(overwriteRes.status, 403);

  // Tenant B spoofing ownerId='uid_tenant_a' in /api/library/search gets 0 results from Tenant A
  const spoofSearch = await fetch(`${baseUrl}/api/library/search`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${tenantBToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ query: 'الرمادة', ownerId: 'uid_tenant_a' }),
  });
  assert.equal(spoofSearch.status, 200);
  const spoofJson = (await spoofSearch.json()) as { results: unknown[] };
  assert.equal(spoofJson.results.length, 0);

  // Media protection tests on uploaded fileUrl
  const bareMedia = await fetch(`${baseUrl}${uploadJson.fileUrl}`);
  assert.equal(bareMedia.status, 401);

  const foreignBearerMedia = await fetch(`${baseUrl}${uploadJson.fileUrl}`, {
    headers: { Authorization: `Bearer ${tenantBToken}` },
  });
  assert.equal(foreignBearerMedia.status, 403);

  const foreignTicketReq = await fetch(`${baseUrl}/api/media/ticket`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${tenantBToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ mediaUrl: uploadJson.fileUrl }),
  });
  assert.equal(foreignTicketReq.status, 403);

  const ownerTicketReq = await fetch(`${baseUrl}/api/media/ticket`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${tenantAToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ mediaUrl: uploadJson.fileUrl }),
  });
  assert.equal(ownerTicketReq.status, 200);
  const { signedUrl } = (await ownerTicketReq.json()) as { signedUrl: string };

  const ownerMediaRes = await fetch(`${baseUrl}${signedUrl}`);
  assert.equal(ownerMediaRes.status, 200);
  const bodyText = await ownerMediaRes.text();
  assert.ok(bodyText.includes('عمر بن الخطاب'));

  // Path traversal blocked
  const traversalRes = await fetch(`${baseUrl}/media/books/..%2F..%2Fpackage.json`, {
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert.equal(traversalRes.status, 400);
});

test('3. Protects video project ownership and audio/video files across tenants', async () => {
  // Tenant A uploads custom audio
  const fdAudio = new FormData();
  fdAudio.append('audio', new Blob([realWavBuffer()], { type: 'audio/wav' }), 'voice_a.wav');
  const audioRes = await fetch(`${baseUrl}/api/studio/upload-audio`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${tenantAToken}` },
    body: fdAudio,
  });
  assert.equal(audioRes.status, 200);
  const { audioUrl } = (await audioRes.json()) as { audioUrl: string };
  createdMediaFiles.push(path.join(process.cwd(), 'data', 'audio', path.basename(audioUrl)));

  // Tenant B CANNOT access Tenant A's audio directly or via ticket
  const audioForbidden = await fetch(`${baseUrl}${audioUrl}`, {
    headers: { Authorization: `Bearer ${tenantBToken}` },
  });
  assert.equal(audioForbidden.status, 403);

  const tinyPngDataUrl =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

  // Tenant B CANNOT embed Tenant A's audio into Tenant B's MP4 export
  const foreignAudioExport = await fetch(`${baseUrl}/api/studio/export-mp4`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${tenantBToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      projectId: `vid_b_${Date.now()}`,
      width: 64,
      height: 64,
      scenes: [{ ...(await approvedFrame(baseUrl, tenantBToken, tinyPngDataUrl)), durationSec: 3, audioUrl }],
    }),
  });
  assert.equal(foreignAudioExport.status, 403);

  // Tenant A CAN export MP4 cleanly on their own project
  const projAId = `vid_a_${Date.now()}`;
  const ownExport = await fetch(`${baseUrl}/api/studio/export-mp4`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${tenantAToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      projectId: projAId,
      width: 64,
      height: 64,
      scenes: [{ ...(await approvedFrame(baseUrl, tenantAToken, tinyPngDataUrl)), durationSec: 3 }],
    }),
  });
  assert.equal(ownExport.status, 200);
  const exportJson = (await ownExport.json()) as { videoUrl: string; fileName: string };
  createdMediaFiles.push(path.join(process.cwd(), 'data', 'videos', exportJson.fileName));

  // Tenant B CANNOT re-export onto Tenant A's projectId or stream Tenant A's exported MP4
  const hijackProj = await fetch(`${baseUrl}/api/studio/export-mp4`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${tenantBToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      projectId: projAId,
      width: 64,
      height: 64,
      scenes: [{ ...(await approvedFrame(baseUrl, tenantBToken, tinyPngDataUrl)), durationSec: 3 }],
    }),
  });
  assert.equal(hijackProj.status, 403);

  const foreignVideoGet = await fetch(`${baseUrl}${exportJson.videoUrl}`, {
    headers: { Authorization: `Bearer ${tenantBToken}` },
  });
  assert.equal(foreignVideoGet.status, 403);

  const ownerVideoGet = await fetch(`${baseUrl}${exportJson.videoUrl}`, {
    headers: { Authorization: `Bearer ${tenantAToken}` },
  });
  assert.equal(ownerVideoGet.status, 200);
});

test('4. Blocks suspended accounts immediately across API and media tickets, and enforces Admin/Reviewer/Creator RBAC', async () => {
  // Creator (Tenant B) cannot call admin routes
  const listAsCreator = await fetch(`${baseUrl}/api/admin/tenants`, {
    headers: { Authorization: `Bearer ${tenantBToken}` },
  });
  assert.equal(listAsCreator.status, 403);

  // Creator (Tenant B) cannot call reviewer-only review-decision route
  const reviewAsCreator = await fetch(`${baseUrl}/api/stories/review-decision`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${tenantBToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ storyId: 'story_1', decision: 'approved' }),
  });
  assert.equal(reviewAsCreator.status, 403);

  // Register reviewer by hitting session once, then admin assigns 'reviewer' role
  const revSession = await fetch(`${baseUrl}/api/auth/session`, {
    headers: { Authorization: `Bearer ${reviewerToken}` },
  });
  assert.equal(revSession.status, 200);

  const setRoleRes = await fetch(`${baseUrl}/api/admin/tenants/uid_reviewer_1/role`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${adminToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ role: 'reviewer' }),
  });
  assert.equal(setRoleRes.status, 200);

  // Reviewer CAN call review-decision, CANNOT call admin tenant list
  const reviewAsReviewer = await fetch(`${baseUrl}/api/stories/review-decision`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${reviewerToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ storyId: 'story_1', decision: 'approved' }),
  });
  assert.equal(reviewAsReviewer.status, 200);

  const adminAsReviewer = await fetch(`${baseUrl}/api/admin/tenants`, {
    headers: { Authorization: `Bearer ${reviewerToken}` },
  });
  assert.equal(adminAsReviewer.status, 403);

  // Issue a valid media ticket for Tenant A BEFORE suspension
  const bookId = createdBookIds[0];
  const pageBefore = await fetch(`${baseUrl}/api/library/book/${bookId}/page/1`, {
    headers: { Authorization: `Bearer ${tenantAToken}` },
  });
  assert.equal(pageBefore.status, 200);
  const { fileUrl } = (await pageBefore.json()) as { fileUrl: string };
  const ticketBefore = await fetch(`${baseUrl}/api/media/ticket`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${tenantAToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ mediaUrl: fileUrl }),
  });
  assert.equal(ticketBefore.status, 200);
  const { signedUrl } = (await ticketBefore.json()) as { signedUrl: string };

  // Admin suspends Tenant A
  const suspendRes = await fetch(`${baseUrl}/api/admin/tenants/uid_tenant_a/status`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${adminToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ accountStatus: 'suspended' }),
  });
  assert.equal(suspendRes.status, 200);

  // Tenant A session endpoint reports suspended
  const sessSuspended = await fetch(`${baseUrl}/api/auth/session`, {
    headers: { Authorization: `Bearer ${tenantAToken}` },
  });
  assert.equal(sessSuspended.status, 200);
  const sessJson = (await sessSuspended.json()) as { accountStatus: string };
  assert.equal(sessJson.accountStatus, 'suspended');

  // Tenant A is blocked on operational APIs AND previously issued media tickets!
  const apiBlocked = await fetch(`${baseUrl}/api/library/book/${bookId}/page/1`, {
    headers: { Authorization: `Bearer ${tenantAToken}` },
  });
  assert.equal(apiBlocked.status, 403);

  const mediaTicketBlocked = await fetch(`${baseUrl}${signedUrl}`);
  assert.equal(mediaTicketBlocked.status, 403);

  // Admin reactivates Tenant A
  const reactivateRes = await fetch(`${baseUrl}/api/admin/tenants/uid_tenant_a/status`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${adminToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ accountStatus: 'active' }),
  });
  assert.equal(reactivateRes.status, 200);

  const apiRestored = await fetch(`${baseUrl}/api/library/book/${bookId}/page/1`, {
    headers: { Authorization: `Bearer ${tenantAToken}` },
  });
  assert.equal(apiRestored.status, 200);
});
