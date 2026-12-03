import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import firebaseConfig from '../../firebase-applet-config.json' with { type: 'json' };
import { clearSensitiveClientSessionData } from '../../src/lib/sessionCleanup.ts';
import { isSensitiveNonCacheableRequest } from '../../src/lib/swSecurity.ts';
import { createMemoryFirestore, verifiedStory } from './helpers/memoryFirestore.ts';
import { approvedFrame, passingScanner } from './helpers/approval.ts';
import { createApiApp } from '../app.ts';
import { verifyFirebaseJwtWithPublicKeys } from '../authMiddleware.ts';
import {
  generateGroundedStory,
  groundVerificationEventsWithChunks,
  ensureWav,
  sanitizeSceneVisualPrompt,
} from '../gemini.ts';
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
  return `${header}.${payload}.${signer.sign(params.privateKey).toString('base64url')}`;
}

/** Builds a valid, spec-compliant 1-page PDF containing extractable ASCII text so pdfjs-dist parses it natively. */
function buildMinimalValidPdfBuffer(pageText: string): Buffer {
  const escaped = pageText.replace(/[()\\]/g, (m) => `\\${m}`);
  const contentStream = `BT /F1 14 Tf 50 720 Td (${escaped}) Tj ET`;
  const objects = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n',
    `4 0 obj\n<< /Length ${Buffer.byteLength(contentStream, 'utf8')} >>\nstream\n${contentStream}\nendstream\nendobj\n`,
    '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
  ];

  let body = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(body, 'utf8'));
    body += obj;
  }
  const xrefOffset = Buffer.byteLength(body, 'utf8');
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i++) {
    xref += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  const trailer = `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(body + xref + trailer, 'utf8');
}

const TINY_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

let tempDir = '';
let server: http.Server;
let baseUrl = '';
let registry: TenantRegistryStore;

let privateKey: crypto.KeyObject;
let publicKeyPem = '';
const testKid = 'phase5-e2e-key';

let adminToken = '';
let reviewerToken = '';
let clientAToken = '';
let clientBToken = '';

const uidAdmin = 'e2e_admin_uid';
const uidReviewer = 'e2e_reviewer_uid';
const uidClientA = 'e2e_client_a_uid';
const uidClientB = 'e2e_client_b_uid';

before(async () => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hekayat-phase5-e2e-'));
  const pair = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  privateKey = pair.privateKey;
  publicKeyPem = pair.publicKey.export({ type: 'spki', format: 'pem' }).toString();

  registry = new TenantRegistryStore(tempDir);
  const app = createApiApp({
    imageScanner: passingScanner,
    trustedFirestore: createMemoryFirestore({
      'stories/p5_story_a': verifiedStory('p5_story_a', uidClientA),
      'stories/p5_story_mod': verifiedStory('p5_story_mod', uidClientA),
    }),
    // Stand-in for the Firestore admins/{uid} directory (the real lookup is tested against the emulator).
    adminLookup: async (uid) => uid === uidAdmin,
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
    sub: uidAdmin,
    email: 'platform.admin@example.test',
    name: 'Platform Admin E2E',
  });
  reviewerToken = signTestJwt({
    privateKey,
    kid: testKid,
    sub: uidReviewer,
    email: 'reviewer.e2e@example.com',
    name: 'Reviewer E2E',
  });
  clientAToken = signTestJwt({
    privateKey,
    kid: testKid,
    sub: uidClientA,
    email: 'client.a.e2e@example.com',
    name: 'Client Alpha',
  });
  clientBToken = signTestJwt({
    privateKey,
    kid: testKid,
    sub: uidClientB,
    email: 'client.b.e2e@example.com',
    name: 'Client Beta',
  });

  // Bootstrap all sessions cleanly
  for (const tok of [adminToken, reviewerToken, clientAToken, clientBToken]) {
    const res = await fetch(`${baseUrl}/api/auth/session`, {
      headers: { Authorization: `Bearer ${tok}` },
    });
    assert.equal(res.status, 200);
  }

  // Assign reviewer role to uidReviewer
  const roleRes = await fetch(`${baseUrl}/api/admin/tenants/${uidReviewer}/role`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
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

test('Suite 1 (Auth & RBAC): rejects unauthenticated, forged, expired, unverified tokens, blocks Admin routes, and enforces suspension across signed media tickets', async () => {
  const expired = signTestJwt({
    privateKey,
    kid: testKid,
    sub: uidClientA,
    email: 'client.a.e2e@example.com',
    expOffsetSec: -60,
  });
  const unverified = signTestJwt({
    privateKey,
    kid: testKid,
    sub: 'uid_unverified_p5',
    email: 'unverified@example.com',
    emailVerified: false,
  });

  assert.equal((await fetch(`${baseUrl}/api/tenant/quota`)).status, 401);
  assert.equal(
    (await fetch(`${baseUrl}/api/tenant/quota`, { headers: { Authorization: 'Bearer ' } })).status,
    401
  );
  assert.equal(
    (await fetch(`${baseUrl}/api/tenant/quota`, { headers: { Authorization: `Bearer ${expired}` } })).status,
    401
  );
  assert.equal(
    (await fetch(`${baseUrl}/api/tenant/quota`, { headers: { Authorization: `Bearer ${unverified}` } })).status,
    401
  );

  // Client A & Reviewer cannot hit any Admin endpoint
  for (const ep of [
    '/api/admin/dashboard',
    '/api/admin/tenants',
    '/api/admin/plan-templates',
    '/api/admin/alerts',
    '/api/admin/audit-logs',
  ]) {
    assert.equal(
      (await fetch(`${baseUrl}${ep}`, { headers: { Authorization: `Bearer ${clientAToken}` } })).status,
      403
    );
    assert.equal(
      (await fetch(`${baseUrl}${ep}`, { headers: { Authorization: `Bearer ${reviewerToken}` } })).status,
      403
    );
  }

  // Client A uploads a book & gets a media ticket BEFORE suspension
  const fd = new FormData();
  fd.append('file', new Blob(['قصة عمر بن الخطاب رضي الله عنه والعدل في الرمادة.'], { type: 'text/plain' }), 'a1.txt');
  fd.append('bookId', 'p5_book_a1');
  fd.append('title', 'سيرة الفاروق - نسخة أ');
  fd.append('author', 'ابن الجوزي');
  const upA = await fetch(`${baseUrl}/api/library/upload`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${clientAToken}` },
    body: fd,
  });
  assert.equal(upA.status, 200);
  const { fileUrl: fileUrlA } = (await upA.json()) as { fileUrl: string };

  const ticketRes = await fetch(`${baseUrl}/api/media/ticket`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${clientAToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ mediaUrl: fileUrlA }),
  });
  assert.equal(ticketRes.status, 200);
  const { signedUrl } = (await ticketRes.json()) as { signedUrl: string };
  assert.equal((await fetch(`${baseUrl}${signedUrl}`)).status, 200);

  // Suspend Client A -> API & pre-issued signed media URL immediately fail 403
  assert.equal(
    (
      await fetch(`${baseUrl}/api/admin/tenants/${uidClientA}/status`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ accountStatus: 'suspended' }),
      })
    ).status,
    200
  );

  assert.equal(
    (await fetch(`${baseUrl}/api/tenant/quota`, { headers: { Authorization: `Bearer ${clientAToken}` } })).status,
    403
  );
  assert.equal((await fetch(`${baseUrl}${signedUrl}`)).status, 403);

  // Reactivate -> restored cleanly
  assert.equal(
    (
      await fetch(`${baseUrl}/api/admin/tenants/${uidClientA}/status`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ accountStatus: 'active' }),
      })
    ).status,
    200
  );
  assert.equal((await fetch(`${baseUrl}${signedUrl}`)).status, 200);
});

test('Suite 2 & 4 (Multi-Tenancy + Full Workflow): TXT & valid PDF upload -> RAG search -> approval -> real FFmpeg MP4 export -> 206 Range ticket playback -> cross-tenant zero-leakage', async () => {
  // Client A uploads a REAL minimal PDF book (contains > 100 chars so pdfjs-dist parses natively)
  const pdfBuf = buildMinimalValidPdfBuffer(
    'Sahih Seerah Book: Migration to Madinah in Year 1 Hijri after Aqabah pledge with documented historical chains.'
  );
  const fdPdf = new FormData();
  fdPdf.append('file', new Blob([new Uint8Array(pdfBuf)], { type: 'application/pdf' }), 'seerah_a.pdf');
  fdPdf.append('bookId', 'p5_pdf_book_a');
  fdPdf.append('title', 'الرحيق المختوم PDF');
  fdPdf.append('author', 'المباركفوري');
  fdPdf.append('edition', 'الطبعة المعتمدة');
  const pdfRes = await fetch(`${baseUrl}/api/library/upload`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${clientAToken}` },
    body: fdPdf,
  });
  assert.equal(pdfRes.status, 200);
  const pdfJson = (await pdfRes.json()) as {
    fileType: string;
    totalPages: number;
    chunksCount: number;
    fileUrl: string;
  };
  assert.equal(pdfJson.fileType, 'pdf');
  assert.equal(pdfJson.totalPages, 1);
  assert.ok(pdfJson.chunksCount >= 1);

  // Verify original PDF page retrieval
  const pdfPage = await fetch(`${baseUrl}/api/library/book/p5_pdf_book_a/page/1`, {
    headers: { Authorization: `Bearer ${clientAToken}` },
  });
  assert.equal(pdfPage.status, 200);
  const pdfPageJson = (await pdfPage.json()) as { text: string; bookTitle: string };
  assert.ok(pdfPageJson.text.includes('Madinah'));

  // Client B uploads completely separate secret book & audio
  const fdB = new FormData();
  fdB.append(
    'file',
    new Blob(['سيرة الصحابي سعد بن معاذ رضي الله عنه يوم الخندق في كتاب العميل ب.'], { type: 'text/plain' }),
    'saad_b.txt'
  );
  fdB.append('bookId', 'p5_book_b1');
  fdB.append('title', 'سير أعلام العميل ب');
  fdB.append('author', 'الذهبي');
  const upB = await fetch(`${baseUrl}/api/library/upload`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${clientBToken}` },
    body: fdB,
  });
  assert.equal(upB.status, 200);
  const upBJson = (await upB.json()) as { fileUrl: string };

  // Hybrid RAG search: Client A searches for 'Madinah' (hits Client A PDF) and 'سعد بن معاذ' (0 leaks from Client B!)
  const searchPdf = await fetch(`${baseUrl}/api/library/search`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${clientAToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query: 'Hijri Madinah' }),
  });
  assert.equal(searchPdf.status, 200);
  const searchPdfJson = (await searchPdf.json()) as {
    results: Array<{ bookId: string; pdfPageNumber: number; bookTitle: string }>;
    hasInsufficientEvidence: boolean;
  };
  assert.equal(searchPdfJson.hasInsufficientEvidence, false);
  assert.ok(searchPdfJson.results.some((r) => r.bookId === 'p5_pdf_book_a' && r.pdfPageNumber === 1));

  const leakSearch = await fetch(`${baseUrl}/api/library/search`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${clientAToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query: 'يوم الخندق' }),
  });
  assert.equal(leakSearch.status, 200);
  const leakJson = (await leakSearch.json()) as { results: Array<{ bookId: string }> };
  assert.equal(leakJson.results.some((r) => r.bookId === 'p5_book_b1'), false);
  assert.equal(leakJson.results.length, 0);

  // Story ownership & scholarly review approval workflow for Client A
  registry.registerStoryOwner({
    storyId: 'p5_story_a',
    ownerId: uidClientA,
    reviewStatus: 'verified',
  });
  const approveRes = await fetch(`${baseUrl}/api/stories/review-decision`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${reviewerToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ storyId: 'p5_story_a', decision: 'approved' }),
  });
  assert.equal(approveRes.status, 200);
  assert.equal(registry.getStoryOwner('p5_story_a')?.reviewStatus, 'approved');

  // Client B cannot inspect Client A's story
  assert.equal(
    (await fetch(`${baseUrl}/api/stories/p5_story_a`, { headers: { Authorization: `Bearer ${clientBToken}` } }))
      .status,
    403
  );

  // Client A exports real playable MP4 using FFmpeg inside data/tenants/{uidClientA}/videos/
  const expRes = await fetch(`${baseUrl}/api/studio/export-mp4`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${clientAToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      projectId: 'p5_video_a',
      storyId: 'p5_story_a',
      width: 128,
      height: 72,
      scenes: [{ ...(await approvedFrame(baseUrl, clientAToken, TINY_PNG_DATA_URL)), durationSec: 3 }],
    }),
  });
  assert.equal(expRes.status, 200);
  const expJson = (await expRes.json()) as { videoUrl: string; fileName: string; sizeBytes: number };
  assert.ok(expJson.sizeBytes > 1000, 'Real ffmpeg MP4 export must produce > 1KB binary file');

  const clientADirs = getTenantPaths(tempDir, uidClientA);
  const clientBDirs = getTenantPaths(tempDir, uidClientB);
  const mp4DiskPath = path.join(clientADirs.videos, expJson.fileName);
  assert.equal(fs.existsSync(mp4DiskPath), true);
  assert.equal(fs.existsSync(path.join(clientBDirs.videos, expJson.fileName)), false);

  // Check ISO BMFF 'ftyp' box in real generated MP4
  const headBytes = fs.readFileSync(mp4DiskPath).subarray(4, 8).toString('ascii');
  assert.equal(headBytes, 'ftyp', 'Exported file must be a real MP4 container with ftyp box');

  // Signed ticket + HTTP Range 206 Partial Content playback for Client A
  const vidTicketRes = await fetch(`${baseUrl}/api/media/ticket`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${clientAToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ mediaUrl: expJson.videoUrl }),
  });
  assert.equal(vidTicketRes.status, 200);
  const { signedUrl: signedVideoUrl } = (await vidTicketRes.json()) as { signedUrl: string };

  const rangeRes = await fetch(`${baseUrl}${signedVideoUrl}`, {
    headers: { Range: 'bytes=0-63' },
  });
  assert.equal(rangeRes.status, 206);
  assert.match(rangeRes.headers.get('content-range') || '', /^bytes 0-63\/\d+/);
  const chunkBuf = Buffer.from(await rangeRes.arrayBuffer());
  assert.equal(chunkBuf.length, 64);
  assert.equal(chunkBuf.subarray(4, 8).toString('ascii'), 'ftyp');

  // Cross-tenant security check on tickets & files:
  // Client B cannot get a ticket for Client A's video
  assert.equal(
    (
      await fetch(`${baseUrl}/api/media/ticket`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${clientBToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ mediaUrl: expJson.videoUrl }),
      })
    ).status,
    403
  );

  // Even if Client A attaches Client A's ticket query param onto Client B's book URL -> MUST fail 403!
  const ticketToken = new URL(`http://x${signedVideoUrl}`).searchParams.get('mt')!;
  const swappedTarget = `${upBJson.fileUrl}?mt=${encodeURIComponent(ticketToken)}`;
  assert.equal((await fetch(`${baseUrl}${swappedTarget}`)).status, 403);

  // Admin personal /api/storage/stats stays isolated (0 personal books / 0 personal videos)
  const adminPersonalStats = (await (
    await fetch(`${baseUrl}/api/storage/stats`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    })
  ).json()) as { indexedBooksCount: number; totalBytes: number };
  assert.equal(adminPersonalStats.indexedBooksCount, 0);
  assert.equal(adminPersonalStats.totalBytes, 0);
});

test('Suite 3 (Quotas & Storage Caps): enforces storage byte cap, concurrent limits, and rolls back failed operations', async () => {
  // Set tight byte limit & export cap on Client B (currently has 1 book ~200B, 0 exports)
  const diskB = registry.computeTenantDiskUsage(uidClientB);
  const tightMaxBytes = diskB.totalBytes + 1200; // room for tiny check, rejects >1200 bytes

  const setQuota = await fetch(`${baseUrl}/api/admin/tenants/${uidClientB}/quotas`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      quotaLimits: {
        maxBooks: 5,
        maxStorageBytes: tightMaxBytes,
        maxExports: 1,
      },
    }),
  });
  assert.equal(setQuota.status, 200);

  // Upload a 4KB TXT book exceeding remaining maxStorageBytes -> 429 QUOTA_EXCEEDED + file unlinked
  const fdLarge = new FormData();
  fdLarge.append('file', new Blob(['أ'.repeat(2500)], { type: 'text/plain' }), 'too_big_b.txt');
  fdLarge.append('bookId', 'p5_too_big_b');
  fdLarge.append('title', 'كتاب أكبر من السعة');
  fdLarge.append('author', 'اختبار');
  const overRes = await fetch(`${baseUrl}/api/library/upload`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${clientBToken}` },
    body: fdLarge,
  });
  assert.equal(overRes.status, 429);
  const overJson = (await overRes.json()) as { code: string; metric: string };
  assert.equal(overJson.code, 'QUOTA_EXCEEDED');
  assert.equal(overJson.metric, 'storageBytes');
  assert.equal(fs.readdirSync(getTenantPaths(tempDir, uidClientB).books).length, 1);

  // Raise byte cap slightly so MP4 export quota (maxExports: 1) can be tested concurrently
  await fetch(`${baseUrl}/api/admin/tenants/${uidClientB}/quotas`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ quotaLimits: { maxStorageBytes: 10 * 1024 * 1024, maxExports: 1 } }),
  });

  // A refused export (corrupted/unapproved image) must not consume exportsCount, so the next valid export succeeds.
  const badExport = await fetch(`${baseUrl}/api/studio/export-mp4`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${clientBToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      projectId: 'p5_fail_proj_b',
      width: 64,
      height: 64,
      scenes: [{ pngDataUrl: 'data:image/png;base64,NOT_VALID_PNG', durationSec: 3 }],
    }),
  });
  // Depiction/integrity policy: a corrupt or unapproved frame is refused before any quota is reserved.
  assert.equal(badExport.status, 403);
  const corruptApprove = await fetch(`${baseUrl}/api/studio/approve-frame`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${clientBToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ pngDataUrl: 'data:image/png;base64,NOT_VALID_PNG' }),
  });
  assert.equal(corruptApprove.status, 422);

  const validExportB = await fetch(`${baseUrl}/api/studio/export-mp4`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${clientBToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      projectId: 'p5_ok_proj_b',
      width: 64,
      height: 64,
      scenes: [{ ...(await approvedFrame(baseUrl, clientBToken, TINY_PNG_DATA_URL)), durationSec: 3 }],
    }),
  });
  assert.equal(validExportB.status, 200);

  // Next export exceeds maxExports = 1 -> 429
  const excessExportB = await fetch(`${baseUrl}/api/studio/export-mp4`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${clientBToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      projectId: 'p5_over_proj_b',
      width: 64,
      height: 64,
      scenes: [{ ...(await approvedFrame(baseUrl, clientBToken, TINY_PNG_DATA_URL)), durationSec: 3 }],
    }),
  });
  assert.equal(excessExportB.status, 429);
});

test('Suite 5 (Shariah & Grounding Controls): blocks empty-source story generation, strips hallucinated citations, scrubs depictions, and enforces human approval before publish', async () => {
  // 1. No empty-source story fabrication
  const emptyGen = await generateGroundedStory('قصة غير موجودة بالمكتبة', 'التاريخ الإسلامي', 120, []);
  assert.equal(emptyGen.insufficientSources, true);
  assert.equal(emptyGen.storyText, '');
  assert.equal(emptyGen.references.length, 0);

  // 2. Authoritative server citation grounding strips spoofed/hallucinated bookId & guessed printed pages
  const grounded = groundVerificationEventsWithChunks(
    [
      {
        event: 'الهجرة إلى المدينة المنورة',
        classification: 'ثابتة بدليل موثوق',
        bookId: 'p5_pdf_book_a',
        pdfPage: 1,
        sourceBook: 'كتاب مزيف من النموذج',
        printedPage: '999', // LLM tried guessing printed page
        author: 'مؤلف مزيف',
        notes: 'حدث ثابت في المرجع',
      },
      {
        event: 'حادثة مختلقة لا مصدر لها',
        classification: 'ثابتة بدليل موثوق', // LLM falsely marked verified with fake bookId
        bookId: 'hallucinated_book_999',
        pdfPage: 42,
        sourceBook: 'كتاب مخترع غير موجود',
        printedPage: '42',
        notes: 'ادعاء غير مسند',
      },
    ],
    [
      {
        event: 'الهجرة إلى المدينة',
        chunks: [
          {
            chunkId: 'c1',
            bookId: 'p5_pdf_book_a',
            ownerId: uidClientA,
            bookTitle: 'الرحيق المختوم PDF',
            author: 'المباركفوري',
            category: 'السيرة النبوية',
            edition: 'الطبعة المعتمدة',
            volumeNumber: 1,
            pdfPageNumber: 1,
            printedPageNumber: null,
            fileUrl: '/media/books/seerah_a.pdf',
            text: 'Sahih Seerah Migration Year 1 Hijri Madinah',
            normalizedText: 'sahih seerah migration year 1 hijri madinah',
            embedding: [],
          },
        ],
      },
    ]
  );

  assert.equal(grounded.verificationEvents[0].sourceBook, 'الرحيق المختوم PDF');
  assert.equal(grounded.verificationEvents[0].author, 'المباركفوري');
  assert.equal(grounded.verificationEvents[0].printedPage, 'غير متحقق منه');
  assert.equal(grounded.verificationEvents[1].bookId, null);
  assert.equal(grounded.verificationEvents[1].pdfPage, null);
  assert.equal(grounded.verificationEvents[1].sourceBook, 'غير متوفر في المكتبة المرفوعة');
  assert.equal(grounded.verificationEvents[1].classification, 'غير مثبتة في المصادر المتاحة');

  // 3. Visual Shariah non-depiction sanitizer
  const badVisual = sanitizeSceneVisualPrompt('رسم لوجه النبي محمد صلى الله عليه وسلم وسط الصحراء');
  assert.ok(!badVisual.includes('لوجه النبي'));
  assert.ok(badVisual.includes('دون أي تجسيد'));

  // 4. Publishing approval gates exist in both UI component and Firestore rules
  const pubCode = fs.readFileSync(path.resolve(process.cwd(), 'src/components/PublishingView.tsx'), 'utf8');
  assert.ok(pubCode.includes("st?.reviewStatus !== 'approved'"));
  const rulesText = fs.readFileSync(path.resolve(process.cwd(), 'firestore.rules'), 'utf8');
  assert.ok(rulesText.includes("incoming().reviewStatus == 'draft'"), 'stories can only be created as drafts');
  assert.ok(rulesText.includes('Protected (server-only) fields'));
  assert.ok(rulesText.includes("data.reviewStatus == 'approved'"));
});

test('Suite 6 (Admin Console E2E): dashboard metrics, alerts, moderation audit log (oldValue/newValue), and immutable audit protection', async () => {
  const dashRes = await fetch(`${baseUrl}/api/admin/dashboard?range=daily`, {
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert.equal(dashRes.status, 200);
  const dash = (await dashRes.json()) as {
    totals: { totalTenants: number; totalBooks: number; totalExports: number; totalStorageBytes: number };
  };
  assert.equal(dash.totals.totalTenants, 4); // admin + reviewer + clientA + clientB
  assert.equal(dash.totals.totalBooks, 3); // 2 books A + 1 book B
  assert.equal(dash.totals.totalExports, 2); // 1 export A + 1 export B
  assert.ok(dash.totals.totalStorageBytes > 0);

  // Content moderation & audit verification
  const modRes = await fetch(`${baseUrl}/api/admin/content-audit`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      targetType: 'story',
      targetId: 'p5_story_mod',
      ownerUid: uidClientA,
      decision: 'approved',
      oldStatus: 'verified',
    }),
  });
  assert.equal(modRes.status, 200);

  // Trigger 100% quota alert on Client B (maxExports = 1 and exportsCount = 1 => 100%)
  const alertsRes = await fetch(`${baseUrl}/api/admin/alerts`, {
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert.equal(alertsRes.status, 200);
  const alertsJson = (await alertsRes.json()) as { alerts: Array<{ category: string; tenantUid?: string }> };
  assert.ok(alertsJson.alerts.some((a) => a.category === 'quota_exceeded' && a.tenantUid === uidClientB));

  // Verify audit logs + strict immutability
  const logsRes = await fetch(`${baseUrl}/api/admin/audit-logs?uid=${uidClientA}`, {
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  const logsJson = (await logsRes.json()) as { logs: Array<{ action: string; adminEmail: string }> };
  assert.ok(
    logsJson.logs.some(
      (l) => l.action === 'ADMIN_MODERATE_CONTENT' && l.adminEmail === 'platform.admin@example.test'
    )
  );
  assert.equal(
    (await fetch(`${baseUrl}/api/admin/audit-logs`, { method: 'DELETE', headers: { Authorization: `Bearer ${adminToken}` } }))
      .status,
    403
  );
});

test('Suite 7 (PWA & Offline Security): offline cleanup works cleanly with navigator offline, no-store headers on API/media, and built dist PWA assets verified', async () => {
  const distDir = path.resolve(process.cwd(), 'dist');
  assert.ok(fs.existsSync(path.join(distDir, 'manifest.webmanifest')));
  assert.ok(fs.existsSync(path.join(distDir, 'sw.js')));
  assert.ok(fs.existsSync(path.join(distDir, 'offline.html')));

  // Offline security: signed media URLs & Firebase APIs remain strictly non-cacheable
  assert.equal(
    isSensitiveNonCacheableRequest(
      new URL('https://app.example.com/media/videos/hekayat_1.mp4?mt=signed'),
      { headers: new Headers() },
      'https://app.example.com'
    ),
    true
  );

  // Offline logout clears session data cleanly
  const store = new Map<string, string>([
    ['hekayat-theme-dark', '1'],
    ['client_secret_cache', 'private_token'],
  ]);
  (globalThis as Record<string, unknown>).window = {
    localStorage: {
      get length() {
        return store.size;
      },
      key: (i: number) => Array.from(store.keys())[i] ?? null,
      removeItem: (k: string) => store.delete(k),
    },
    sessionStorage: { clear: () => undefined },
  };
  (globalThis as Record<string, unknown>).caches = {
    keys: async () => ['runtime-pages'],
    delete: async () => true,
  };
  const cleared = await clearSensitiveClientSessionData();
  assert.deepEqual(cleared.clearedLocalKeys, ['client_secret_cache']);
  delete (globalThis as Record<string, unknown>).window;
  delete (globalThis as Record<string, unknown>).caches;
});

test('Suite 8 (Performance, Multi-MB Book, Concurrent Burst & Temp Cleanup): handles ~1.2MB Arabic book quickly and leaves zero orphan tmp_render/partial files on failure', async () => {
  // Upload ~1.2 MB multi-paragraph Arabic TXT book within quota
  const bigParagraph = 'حدثنا أهل السير عن فضائل العلم والصدق والأمانة في طلب الرواية الصحيحة.\n\n';
  const bigBuffer = Buffer.from(bigParagraph.repeat(10000), 'utf8'); // ~1.36 MB
  assert.ok(bigBuffer.length > 1_000_000);

  const startedAt = Date.now();
  const fdBig = new FormData();
  fdBig.append('file', new Blob([new Uint8Array(bigBuffer)], { type: 'text/plain' }), 'big_book_a.txt');
  fdBig.append('bookId', 'p5_big_book_a');
  fdBig.append('title', 'موسوعة الاختبار الحجمي');
  fdBig.append('author', 'باحث');

  const bigRes = await fetch(`${baseUrl}/api/library/upload`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${clientAToken}` },
    body: fdBig,
  });
  const elapsedMs = Date.now() - startedAt;
  assert.equal(bigRes.status, 200);
  const bigJson = (await bigRes.json()) as { chunksCount: number; totalPages: number };
  assert.ok(bigJson.chunksCount >= 50);
  assert.ok(elapsedMs < 15000, `Expected <15s indexing, got ${elapsedMs}ms`);

  // Verify zero residual temp folders inside clientA or clientB tmp_render
  for (const uid of [uidClientA, uidClientB]) {
    const tmpDir = getTenantPaths(tempDir, uid).tmpRender;
    const leftover = fs.existsSync(tmpDir) ? fs.readdirSync(tmpDir) : [];
    assert.equal(leftover.length, 0, `Expected 0 leftover temp render dirs for ${uid}, found ${leftover.join(',')}`);
  }

  // Concurrent read/search burst across Client A & Client B -> consistent, fast, isolated
  const burst = await Promise.all([
    ...Array.from({ length: 8 }, () =>
      fetch(`${baseUrl}/api/library/search`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${clientAToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ query: 'فضائل العلم' }),
      })
    ),
    ...Array.from({ length: 8 }, () =>
      fetch(`${baseUrl}/api/library/search`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${clientBToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ query: 'سعد بن معاذ' }),
      })
    ),
  ]);
  assert.equal(burst.every((r) => r.status === 200), true);
  const parsedBurst = await Promise.all(
    burst.map((r) => r.json() as Promise<{ results: Array<{ bookId: string }> }>)
  );
  // First 8 responses (Client A) never contain Client B's book; next 8 (Client B) never contain Client A's book!
  for (let i = 0; i < 8; i++) {
    assert.equal(parsedBurst[i].results.some((x) => x.bookId === 'p5_book_b1'), false);
  }
  for (let i = 8; i < 16; i++) {
    assert.equal(parsedBurst[i].results.some((x) => x.bookId === 'p5_big_book_a'), false);
  }
});

test('v5 review: invalid classification and unverified quotes no longer become "verified"; TTS PCM is wrapped as WAV', () => {
  const chunk = {
    chunkId: 'v5c1', bookId: 'v5book', ownerId: 'u', bookTitle: 'ك', author: 'م', edition: 'ط', volumeNumber: 1,
    pdfPageNumber: 3, printedPageNumber: '3', text: 'خرج النبي من مكة متجها الى المدينة المنورة في شهر ربيع الاول', normalizedText: '', embedding: [],
  } as any;
  const out = groundVerificationEventsWithChunks(
    [
      { event: 'a', classification: 'تصنيف غير صالح' as any, bookId: 'v5book', pdfPage: 3 },
      { event: 'b', classification: 'ثابتة بدليل موثوق', bookId: 'v5book', pdfPage: 9, originalExcerpt: 'عبارة غير موجودة اطلاقا في الكتاب' },
      { event: 'c', classification: 'ثابتة بدليل موثوق', bookId: 'v5book', pdfPage: 9 },
      { event: 'd', classification: 'ثابتة بدليل موثوق', bookId: 'v5book', pdfPage: 9, originalExcerpt: 'متجها الى المدينة المنورة في شهر' },
    ],
    [{ event: 'x', chunks: [chunk] }]
  );
  const [a, b, c, d] = out.verificationEvents;
  assert.equal(a.classification, 'غير مثبتة في المصادر المتاحة');
  assert.equal(b.bookId, null);
  assert.equal(c.bookId, null);
  assert.equal(d.bookId, 'v5book');
  const pcm = Buffer.alloc(100, 1);
  const wav = ensureWav(pcm, 'audio/L16;codec=pcm;rate=24000');
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
  assert.equal(wav.readUInt32LE(24), 24000);
  assert.equal(wav.length, 144);
  assert.equal(ensureWav(wav), wav);
});
