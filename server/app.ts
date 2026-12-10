import { publicMessage } from './publicError.ts';
import { LocalStepMissingError, localMissingMessage, probeLocalRender, renderLocalVideo } from './localRender.ts';
import { SpeechNotInstalledError, isSpeechVoice, speakPage, speechPaths, type SpeechVoice } from './speech.ts';
import { writeFileAtomic } from './atomicFile.ts';
import { buildAccountExport, deleteAccountData, DELETE_CONFIRM_PHRASE } from './accountData.ts';
import { isDemoMode } from './demoMode.ts';
import { buildDemoStory } from './demoStory.ts';
import { checkAudioName, checkBookName, inspectAudioFile, inspectBookFile, UploadRejected } from './uploadInspect.ts';
import express, { type Express } from 'express';
import { ReaderStore, ReaderError } from './readerStore.ts';
import { findInBook } from './bookFind.ts';
import { lookupModelSize, pullModel, deleteModel, freeDiskBytes, ollamaModelsDir, ModelError, MAX_MODEL_BYTES } from './ai/localModels.ts';
import { aiStatus, deviceCapabilities, detectOllama, recommendTier, concurrencyLimit, AI_TIERS } from './ai/AIOrchestrator.ts';
import { SharingStore, ShareError, cleanBookMeta, SHARE_STATES, type ShareRecord, type ShareState } from './sharingStore.ts';
import fs from 'fs';
import { spawnSync } from 'child_process';
import multer from 'multer';
import { partDiskStorage } from './partStorage.ts';
import path from 'path';
import { importCommonsImage, searchCommons } from './commons.ts';
import { discoverBooks } from './bookDiscovery.ts';
import { extractGroundedTimeline } from './timeline.ts';
import { listStarterBooks } from './starterLibrary.ts';
import {
  createFirestoreAdminLookup,
  createSecurityMiddleware,
  type AdminLookupFn,
  isValidSafeId,
  streamMediaFileWithRange,
  type TokenVerifierFn,
} from './authMiddleware.ts';
import {
  generateArabicSpeechWav,
  generateGroundedStory,
  generateStoryboardScenes,
  splitStoryIntoEvents,
  summarizeBookGrounded,
  synthesizeRagAnswer,
  verifyEventsAgainstEvidence,
} from './ai/AIOrchestrator.ts';
import {
  deleteIndexedBook,
  getBookIndex,
  embedTenantBooksInBackground,
  STARTER_OWNER_ID,
  getBookPageContent,
  getStorageStats,
  hybridSearchLibrary,
  indexUploadedBook,
  loadTenantIndexedBooks,
} from './libraryStore.ts';
import { summariseExtractive, summaryLevel } from './extractiveSummary.ts';
import { scenesFromSummaryLines } from './videoScenesFromSource.ts';
import { srtFromScenes } from './captions.ts';
import { VideoPipelineStore, PipelineError, STAGES, progressOf, type StageId } from './videoPipeline.ts';
import { applyOrder, reorderWithLocalModel } from './localSummary.ts';
import { migrateLegacyDataToTenants } from './migration.ts';
import { DraftError, DraftStore } from './draftStore.ts';
import { zeroCostStatus, isZeroCostLocked } from './costPolicy.ts';
import { createRateLimiter, createSharedRateLimiter, createUserRateLimiter, rateLimitHealth, securityHeaders, stripUrlSecrets } from './rateLimit.ts';
import {
  computeQuotaPercentages,
  defaultTenantRegistry,
  QuotaExceededError,
  ensureTenantDirectories,
  type AccountStatus,
  type MediaCategory,
  type PlanTier,
  type QuotaReservation,
  type TenantQuotaLimits,
  type TenantRegistryStore,
  type TenantRole,
} from './tenantRegistry.ts';
import { registerQuranRoutes } from './quran.ts';
import { parseTrustProxy } from './runtimeConfig.ts';
import { createTrustedFirestore, FirestoreUnavailableError, type TrustedFirestore } from './firestoreServer.ts';
import { ApprovalError, applyReviewDecision, loadStoryForVerification, saveVerificationResult } from './storyApproval.ts';
import { createScanGuard, ScanGuardError, type ScanGuard } from './scanGuard.ts';
import { ImageApprovalError, inspectImageDataUrl, issueAttestedApproval, ownerAttestationEnabled, scanAndApprove, verifyApproval, DEPICTION_SCAN_UNAVAILABLE_MESSAGE, type ImageScanner, type OwnerAttestation } from './imageApproval.ts';
import { EncyclopediaStore, EncyclopediaError, ENTRY_KINDS, applyReview, draftEntryFromBookPage, newEntryId, type EncyclopediaEntry, type EntryKind } from './encyclopedia.ts';
import { AcademyStore, AcademyError, applyCourseEdit, cardIsDue, approveQuestion, gradeAttempt, learnerView, newAcademyId, type Course, type Question, type Lesson } from './academy.ts';
import { buildContentSummary } from './contentSummary.ts';
import { TenantMirror } from './registryMirror.ts';
import { exportScenesToMp4, sweepStaleRenderDirs, validateExportParams, withExportSlot } from './videoExporter.ts';

export interface CreateApiAppOptions {
  registry?: TenantRegistryStore;
  verifyToken?: TokenVerifierFn;
  skipAutoMigration?: boolean;
  adminLookup?: AdminLookupFn;
  /** Trusted server-side Firestore access (story verification/approval writes). Defaults to env-configured. */
  trustedFirestore?: TrustedFirestore;
  /** Image depiction scanner. Defaults to the Gemini vision check (fail closed). Tests of other flows may inject one. */
  imageScanner?: ImageScanner;
  scanGuard?: ScanGuard;
  /** Override of the TRUST_PROXY environment setting (tests). */
  trustProxy?: number | false;
}

export function createApiApp(options?: CreateApiAppOptions): Express {
  const app = express();
  const registry = options?.registry ?? defaultTenantRegistry;
  const dataDir = registry.getDataDir();
  const trustedFs = options?.trustedFirestore ?? createTrustedFirestore();
  // Phase 1 of the registry migration: best-effort dual-write of tenant profiles. JSON stays the source of truth.
  if (process.env.REGISTRY_DUAL_WRITE === '1') {
    if (trustedFs.isConfigured()) registry.setMirror(new TenantMirror(trustedFs));
    else console.warn('REGISTRY_DUAL_WRITE=1 ignored: trusted Firestore has no credentials.');
  }
  const respondApprovalError = (res: express.Response, err: unknown): boolean => {
    if (err instanceof ApprovalError) {
      res.status(err.status).json({ error: err.message, code: err.code });
      return true;
    }
    if (err instanceof FirestoreUnavailableError) {
      res.status(503).json({ error: err.message, code: 'APPROVAL_BACKEND_NOT_CONFIGURED' });
      return true;
    }
    return false;
  };

  if (!options?.skipAutoMigration) {
    try {
      const swept = sweepStaleRenderDirs(dataDir);
      if (swept > 0) console.log(`Removed ${swept} stale render folder(s).`);
    } catch (sweepErr) {
      console.warn('Stale render sweep failed:', sweepErr);
    }
    try {
      const migReport = migrateLegacyDataToTenants({ dataDir, registry });
      if (migReport.migratedBooks > 0 || migReport.migratedMedia > 0 || migReport.quarantinedFiles.length > 0) {
        console.info('Tenant storage migration report:', migReport);
      }
    } catch (err) {
      console.error('Legacy data migration warning:', err);
    }
  }

  // Proxy headers (X-Forwarded-For) are ignored unless TRUST_PROXY is a hop count of 1 to 5. Off by default.
  const trustProxySetting = options?.trustProxy !== undefined ? options.trustProxy : parseTrustProxy();
  app.set('trust proxy', trustProxySetting);
  // Remember whether a forwarding header ever arrived while proxy headers are NOT trusted: that means a proxy sits in
  // front of the app and every user is being rate-limited under the proxy's single IP. /readyz reports it.
  let sawForwardedHeaderUntrusted = false;
  app.use((req, _res, next) => {
    if (trustProxySetting === false && req.headers['x-forwarded-for']) sawForwardedHeaderUntrusted = true;
    next();
  });
  app.use(securityHeaders);

  // Liveness: the process is up (no dependencies). Readiness: it can serve (data folder writable, built UI present
  // in production). Neither leaks configuration; both are cheap and unauthenticated for host health checks.
  app.get('/healthz', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ status: 'ok' });
  });
  app.get('/readyz', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const checks: Record<string, boolean> = { dataDirWritable: false, uiBuilt: true };
    try {
      const probe = path.join(dataDir, `.ready-${process.pid}`);
      fs.mkdirSync(dataDir, { recursive: true });
      fs.writeFileSync(probe, 'ok');
      fs.rmSync(probe, { force: true });
      checks.dataDirWritable = true;
    } catch {
      checks.dataDirWritable = false;
    }
    if (process.env.NODE_ENV === 'production') {
      checks.uiBuilt = fs.existsSync(path.resolve(process.cwd(), 'dist', 'index.html'));
    }
    const ready = Object.values(checks).every(Boolean);
    // Warnings never fail readiness (the app still serves) but tell the operator what to fix.
    const warnings: string[] = [];
    const hostedBehindProxy = !!(process.env.RENDER || process.env.K_SERVICE || process.env.FLY_APP_NAME);
    if (trustProxySetting === false && (sawForwardedHeaderUntrusted || (process.env.NODE_ENV === 'production' && hostedBehindProxy))) {
      warnings.push('TRUST_PROXY_NOT_SET: a reverse proxy is in front of this app but TRUST_PROXY is not set, so all users share one rate-limit bucket (the proxy IP). Set TRUST_PROXY to the number of proxies in front of the app (1 on Render and Cloud Run). See docs/V5_1_RELEASE_CHECKLIST.md.');
    }
    if (rateLimitHealth.degraded) {
      warnings.push('RATE_LIMIT_SHARED_STORE_DEGRADED: the shared rate-limit store (Firestore) is unreachable since ' + new Date(rateLimitHealth.since).toISOString() + '. Expensive routes run on a strict per-process limit. ' + rateLimitHealth.lastError);
    }
    res.status(ready ? 200 : 503).json({ status: ready ? 'ready' : 'not_ready', checks, ...(warnings.length ? { warnings } : {}) });
  });
  // Browser CSP violation reports: small, rate-limited, unauthenticated by design (browsers send them without
  // credentials). Only directive and source host are logged; query strings (media tickets) are stripped.
  app.post(
    '/api/csp-report',
    createRateLimiter({ windowMs: 60_000, max: 30 }),
    express.json({ type: ['application/csp-report', 'application/reports+json', 'application/json'], limit: '8kb' }),
    (req, res) => {
      const raw = req.body as Record<string, unknown> | Array<Record<string, unknown>> | undefined;
      const first = Array.isArray(raw) ? raw[0]?.body : (raw?.['csp-report'] ?? raw);
      const r = (first ?? {}) as Record<string, unknown>;
      console.warn(
        'CSP violation:',
        stripUrlSecrets(r['violated-directive'] ?? r.effectiveDirective),
        'blocked:',
        stripUrlSecrets(r['blocked-uri'] ?? r.blockedURL),
        'page:',
        stripUrlSecrets(r['document-uri'] ?? r.documentURL)
      );
      res.status(204).end();
    }
  );
  // General API ceiling per client, plus a tighter one on the routes that call Gemini or run ffmpeg.
  app.use('/api', createRateLimiter({ windowMs: 60_000, max: 600 }));
  const heavyLimit = createSharedRateLimiter({ windowMs: 60_000, max: 30, fallbackMax: 10, scope: 'heavy', store: trustedFs });
  const heavyUserLimit = createUserRateLimiter({ windowMs: 60_000, max: 30 });
  const HEAVY_ROUTES: Array<string | RegExp> = ['/api/account/export', '/api/library/search', '/api/stories/generate', '/api/studio/scenes', '/api/studio/tts', '/api/studio/export-mp4', '/api/library/timeline', '/api/commons/search', '/api/commons/import', '/api/discovery/search', '/api/library/upload', '/api/studio/upload-audio', '/api/stories/verify', /^\/api\/library\/book\/[^/]+\/summarize$/];
  for (const route of HEAVY_ROUTES) {
    app.use(route, heavyLimit);
  }

  app.use('/api/studio/approve-frame', createRateLimiter({ windowMs: 60_000, max: 120 }));

  const security = createSecurityMiddleware({
    registry,
    verifyToken: options?.verifyToken,
    // Admins are confirmed against Firestore admins/{uid}, the same source as firestore.rules. Fails closed.
    adminLookup: options?.adminLookup ?? createFirestoreAdminLookup(),
  });
  // Per-account ceiling on the same expensive routes: changing IP or opening several sessions does not reset it.
  for (const route of HEAVY_ROUTES) app.use(route, security.requireAuth(), heavyUserLimit);

  // Small default body limit; only the MP4 export route (base64 scene frames) needs a large one.
  const smallJson = express.json({ limit: '5mb' });
  const largeJson = express.json({ limit: '50mb' });
  const frameJson = express.json({ limit: '12mb' });
  app.use((req, res, next) =>
    (req.path === '/api/studio/export-mp4' ? largeJson : req.path === '/api/studio/approve-frame' ? frameJson : smallJson)(req, res, next)
  );
  app.use(express.urlencoded({ extended: true, limit: '1mb' }));

  // Defense-in-depth: never cache authenticated API payloads or tenant-isolated media files
  app.use('/api', (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Vary', 'Authorization');
    next();
  });

  app.use('/media', (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store, private');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Vary', 'Authorization');
    next();
  });

  const bookUpload = multer({
    storage: partDiskStorage({
      destination: (req, _file, cb) => {
        try {
          const dirs = registry.getTenantDirs(req.auth!.uid);
          cb(null, dirs.books);
        } catch (err) {
          cb(err as Error, '');
        }
      },
      filename: (_req, file, cb) => {
        // The extension was already validated by fileFilter; never store a name chosen by the client.
        const ext = checkBookName(file.originalname);
        cb(null, `book_${Date.now()}_${Math.random().toString(36).slice(2, 8)}${ext}`);
      },
    }),
    fileFilter: (_req, file, cb) => {
      try {
        checkBookName(file.originalname);
        cb(null, true);
      } catch (e) {
        cb(e as Error);
      }
    },
    limits: { fileSize: 50 * 1024 * 1024, files: 1 },
  });

  const audioUpload = multer({
    storage: partDiskStorage({
      destination: (req, _file, cb) => {
        try {
          const dirs = registry.getTenantDirs(req.auth!.uid);
          cb(null, dirs.audio);
        } catch (err) {
          cb(err as Error, '');
        }
      },
      filename: (_req, file, cb) => {
        const ext = checkAudioName(file.originalname);
        cb(null, `custom_audio_${Date.now()}_${Math.random().toString(36).slice(2, 8)}${ext}`);
      },
    }),
    fileFilter: (_req, file, cb) => {
      try {
        checkAudioName(file.originalname);
        cb(null, true);
      } catch (e) {
        cb(e as Error);
      }
    },
    limits: { fileSize: 30 * 1024 * 1024, files: 1 },
  });

  /**
   * Runs before multer, so an oversize or over-quota upload is refused from the Content-Length header without
   * writing the body to disk. (The atomic quota reservation after the upload stays the authority.)
   */
  const uploadPreflight = (maxBytes: number): express.RequestHandler => (req, res, next) => {
    const len = Number(req.headers['content-length']);
    if (Number.isFinite(len) && len > maxBytes + 1024 * 1024) {
      res.status(413).json({ error: `حجم الملف أكبر من المسموح (${Math.round(maxBytes / (1024 * 1024))} MB).`, code: 'FILE_TOO_LARGE' });
      return;
    }
    try {
      if (req.auth?.uid && Number.isFinite(len)) registry.checkStorageHeadroom(req.auth.uid, len);
    } catch (e) {
      if (e instanceof QuotaExceededError) {
        res.status(429).json({ error: e.message, code: e.code, metric: e.metric, limit: e.limit, current: e.current });
        return;
      }
      console.error('Upload preflight error:', e);
    }
    next();
  };
  /** Turns multer and name-check errors into clear 4xx answers instead of a 500. */
  const runUpload = (mw: express.RequestHandler): express.RequestHandler => (req, res, next) => {
    mw(req, res, (err?: unknown) => {
      if (!err) return next();
      if (err instanceof UploadRejected) {
        res.status(err.status).json({ error: err.message, code: err.code });
        return;
      }
      const code = (err as { code?: string }).code;
      if (code === 'LIMIT_FILE_SIZE') {
        res.status(413).json({ error: 'حجم الملف أكبر من المسموح.', code: 'FILE_TOO_LARGE' });
        return;
      }
      if (typeof code === 'string' && code.startsWith('LIMIT_')) {
        res.status(400).json({ error: 'طلب الرفع غير صالح.', code });
        return;
      }
      console.error('Upload error:', err);
      res.status(500).json({ error: 'تعذر رفع الملف.' });
    });
  };

  // Public minimal liveness probe
  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      status: rateLimitHealth.degraded ? 'degraded' : 'healthy',
      ...(rateLimitHealth.degraded ? { degraded: ['rate_limit_shared_store'] } : {}),
      zeroCostLocked: isZeroCostLocked(),
    });
  });

  // Authenticated session probe (includes tenant quotas & usage counters; allows suspended callers to read status)
  app.get('/api/auth/session', security.requireAuth(true), (req, res) => {
    const auth = req.auth!;
    const tenant = registry.reconcileTenantUsage(auth.uid) ?? registry.getTenant(auth.uid);
    res.json({
      uid: auth.uid,
      email: auth.email,
      displayName: auth.displayName,
      role: auth.role,
      accountStatus: auth.accountStatus,
      planTier: tenant?.planTier || 'free',
      quotaLimits: tenant?.quotaLimits,
      usageCounters: tenant?.usageCounters,
      createdAt: tenant?.createdAt,
      lastActivityAt: tenant?.lastActivityAt,
    });
  });

  // Authenticated tenant quota & storage probe
  // ---- Drafts (V6.3): per-account, versioned, atomic. See docs/DRAFTS_POLICY.md. Nothing here deletes a draft except the explicit DELETE. ----
  const drafts = new DraftStore(dataDir);
  const reader = new ReaderStore(dataDir);
  const sharing = new SharingStore(dataDir);
  const videoPipelines = new VideoPipelineStore(dataDir, {
    loadBook: async (uid, bookId) => {
      const book = await getBookIndex(bookId, uid, dataDir) ?? await getBookIndex(bookId, STARTER_OWNER_ID, dataDir);
      if (!book || (book.ownerId !== uid && book.ownerId !== STARTER_OWNER_ID)) return null;
      return {
        bookTitle: book.bookTitle,
        chunks: book.chunks.map((c) => ({ chunkId: c.chunkId, text: c.text, pdfPageNumber: c.pdfPageNumber, printedPageNumber: c.printedPageNumber, section: c.section, headings: c.headings })),
      };
    },
  });
  const encyclopedia = new EncyclopediaStore(dataDir);
  const academy = new AcademyStore(dataDir);
  const draftError = (res: express.Response, err: unknown) => {
    if (err instanceof DraftError) {
      const status = { BAD_ID: 400, TOO_LARGE: 413, TOO_MANY: 409, CONFLICT: 409, NOT_FOUND: 404, CORRUPT: 500 }[err.code];
      res.status(status).json({ error: err.message, code: err.code, ...(err.extra ?? {}) });
      return;
    }
    console.error('Draft error:', err);
    res.status(500).json({ error: 'تعذّر حفظ المسودة.', code: 'DRAFT_FAILED' });
  };
  app.get('/api/drafts', security.requireAuth(), (req, res) => {
    res.json({ drafts: drafts.list(req.auth!.uid) });
  });
  app.get('/api/drafts/:id', security.requireAuth(), (req, res) => {
    try { res.json(drafts.get(req.auth!.uid, String(req.params.id))); } catch (e) { draftError(res, e); }
  });
  app.put('/api/drafts/:id', security.requireAuth(), async (req, res) => {
    try {
      const body = (req.body ?? {}) as { content?: unknown; baseRevision?: unknown };
      const base = body.baseRevision === null || body.baseRevision === undefined ? null : Number(body.baseRevision);
      if (base !== null && !Number.isInteger(base)) { res.status(400).json({ error: 'baseRevision must be an integer or null.', code: 'BAD_REQUEST' }); return; }
      res.json(await drafts.save(req.auth!.uid, String(req.params.id), body.content, base));
    } catch (e) {
      if (e instanceof DraftError && e.code === 'CONFLICT') {
        try { const cur = drafts.get(req.auth!.uid, String(req.params.id)); res.status(409).json({ error: e.message, code: 'CONFLICT', currentRevision: e.extra?.currentRevision, current: cur }); return; } catch { /* fall through */ }
      }
      draftError(res, e);
    }
  });
  app.delete('/api/drafts/:id', security.requireAuth(), async (req, res) => {
    try {
      if (req.query.confirm !== 'yes') { res.status(400).json({ error: 'Deleting a draft needs explicit confirmation (?confirm=yes).', code: 'CONFIRM_REQUIRED' }); return; }
      await drafts.remove(req.auth!.uid, String(req.params.id));
      console.warn(`DRAFT_DELETED by user uid=${req.auth!.uid} id=${String(req.params.id)}`);
      res.status(204).end();
    } catch (e) { draftError(res, e); }
  });

  // ---- Account export and deletion (mandate 17.9). Server-side only; the account must confirm in words. ----
  app.get('/api/account/export', security.requireAuth(), async (req, res) => {
    try {
      const out = await buildAccountExport({ registry, drafts, firestore: trustedFs, uid: req.auth!.uid, reader: reader.get(req.auth!.uid), videoPipeline: videoPipelines.list(req.auth!.uid).map((r) => videoPipelines.get(req.auth!.uid, r.id)), academy: { attempts: academy.progress(req.auth!.uid), cards: academy.cardStates(req.auth!.uid) }, shares: sharing.listForOwner(req.auth!.uid).map((r) => ({ ...r, reports: r.reports.map((p) => ({ id: p.id, reason: p.reason, at: p.at, status: p.status })) })) });
      res.setHeader('Content-Disposition', 'attachment; filename="hekayat-account-export.json"');
      res.json(out);
    } catch (e) { console.error('Account export failed:', e instanceof Error ? e.message : 'unknown'); res.status(500).json({ error: 'تعذّر تجهيز نسخة بياناتك.' }); }
  });
  app.delete('/api/account', security.requireAuth(), async (req, res) => {
    const auth = req.auth!;
    const body = (req.body ?? {}) as { confirm?: unknown; email?: unknown };
    if (body.confirm !== DELETE_CONFIRM_PHRASE || typeof body.email !== 'string' || !auth.email || body.email.trim().toLowerCase() !== auth.email.toLowerCase()) {
      res.status(400).json({ error: 'حذف الحساب يحتاج تأكيدا صريحا: أرسل العبارة المطلوبة وبريدك.', code: 'CONFIRM_REQUIRED' });
      return;
    }
    if (auth.role === 'admin') { res.status(403).json({ error: 'حساب المدير لا يُحذف من هنا.', code: 'ADMIN_NOT_DELETABLE' }); return; }
    try {
      academy.removeUser(auth.uid);
      await sharing.removeOwner(auth.uid); // shared copies go first: nobody keeps reading a deleted account's story
      const report = await deleteAccountData({ registry, firestore: trustedFs, uid: auth.uid });
      console.warn(`ACCOUNT_DELETED by user uid=${auth.uid} stories=${report.storiesDeleted} failures=${report.storyDeleteFailures.length}`);
      if (report.storyDeleteFailures.length) { res.status(502).json({ error: 'لم تكتمل الإزالة. لم يُحذف شيء آخر. أعد المحاولة.', code: 'PARTIAL', report }); return; }
      res.json({ deleted: true, report, note: 'حساب الدخول نفسه (جوجل/Firebase) لا يحذفه هذا الخادم.' });
    } catch (e) { console.error('Account delete failed:', e instanceof Error ? e.message : 'unknown'); res.status(500).json({ error: 'تعذّر حذف الحساب. أعد المحاولة.' }); }
  });

  app.get('/api/tenant/quota', security.requireAuth(), (req, res) => {
    const auth = req.auth!;
    const tenant = registry.reconcileTenantUsage(auth.uid) ?? registry.getTenant(auth.uid)!;
    const diskUsage = registry.computeTenantDiskUsage(auth.uid);
    res.json({
      uid: auth.uid,
      planTier: tenant.planTier,
      accountStatus: tenant.accountStatus,
      quotaLimits: tenant.quotaLimits,
      usageCounters: tenant.usageCounters,
      diskUsage,
    });
  });

  // Protected self-profile endpoint: rejects attempts to self-modify role, accountStatus, planTier, quotaLimits, or usageCounters
  app.patch('/api/tenant/profile', security.requireAuth(), (req, res) => {
    const auth = req.auth!;
    const body = (req.body || {}) as Record<string, unknown>;
    const forbiddenFields = ['role', 'accountStatus', 'planTier', 'quotaLimits', 'usageCounters', 'uid'];
    const attemptedForbidden = forbiddenFields.filter((f) => f in body);
    if (attemptedForbidden.length > 0) {
      res.status(403).json({
        error: 'ممنوع تعديل الصلاحيات أو حالة الحساب أو حدود الاستخدام من حساب العميل.',
        forbiddenFields: attemptedForbidden,
      });
      return;
    }

    const displayName = typeof body.displayName === 'string' ? body.displayName.trim() : '';
    if (!displayName || displayName.length > 120) {
      res.status(400).json({ error: 'الاسم المعروض غير صالح.' });
      return;
    }

    const updated = registry.resolveOrCreateTenant({
      uid: auth.uid,
      email: auth.email,
      emailVerified: auth.emailVerified,
      displayName,
    });
    res.json({ ok: true, displayName: updated.displayName });
  });

  // Storage stats (ALWAYS scoped strictly to authenticated caller's own workspace — even for admin!)
  app.get('/api/storage/stats', security.requireAuth(), async (req, res) => {
    const auth = req.auth!;
    registry.reconcileTenantUsage(auth.uid);
    res.json(await getStorageStats(auth.uid, dataDir));
  });

  // Issue short-lived HMAC-signed bound ticket for protected media streaming
  app.post('/api/media/ticket', security.requireAuth(), (req, res) => {
    const auth = req.auth!;
    const { mediaUrl } = req.body as { mediaUrl?: string };
    if (!mediaUrl || typeof mediaUrl !== 'string') {
      res.status(400).json({ error: 'مسار الملف مطلوب.' });
      return;
    }
    const parsed = security.parseMediaUrlParts(mediaUrl);
    if (!parsed) {
      res.status(400).json({ error: 'صيغة مسار الوسائط غير صالحة.' });
      return;
    }
    if (!security.assertMediaOwnership(parsed.mediaType, parsed.fileName, auth)) {
      res.status(403).json({ error: 'لا تملك صلاحية الوصول إلى ملفات عميل آخر.' });
      return;
    }
    const ticket = security.signTicketForCaller(auth, parsed.mediaType, parsed.fileName);
    res.json({
      signedUrl: `/media/${parsed.mediaType}/${encodeURIComponent(parsed.fileName)}?mt=${encodeURIComponent(ticket)}`,
    });
  });

  // Protected media delivery resolved strictly inside `data/tenants/{ownerId}/{mediaType}/`
  // Media URLs may carry a short-lived ticket in ?mt=. Keep it out of Referer headers and shared caches.
  app.use('/media', (_req, res, next) => {
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Vary', 'Authorization');
    next();
  });
  app.get('/media/:mediaType/:fileName', async (req, res) => {
    try {
      const { mediaType, fileName } = req.params;
      if (
        mediaType !== 'books' &&
        mediaType !== 'audio' &&
        mediaType !== 'videos' &&
        mediaType !== 'images' &&
        mediaType !== 'exports'
      ) {
        res.status(404).json({ error: 'نوع الوسائط غير معروف.' });
        return;
      }

      if (
        !fileName ||
        fileName.includes('..') ||
        fileName.includes('/') ||
        fileName.includes('\\') ||
        fileName.includes('\0')
      ) {
        res.status(400).json({ error: 'اسم الملف غير صالح.' });
        return;
      }

      const category = mediaType as MediaCategory;
      const caller = await security.resolveMediaCaller(req, category, fileName);
      const asset = registry.getMediaAsset(category, fileName);
      if (!asset) {
        res.status(caller.role === 'admin' ? 404 : 403).json({ error: 'غير مصرح بالوصول إلى الملف المطلوب.' });
        return;
      }

      if (!security.assertMediaOwnership(category, fileName, caller)) {
        res.status(403).json({ error: 'ممنوع الوصول إلى ملفات عميل آخر.' });
        return;
      }

      const resolvedPath = security.resolveTenantMediaFilePath(category, fileName, asset.ownerId);
      if (!resolvedPath) {
        res.status(400).json({ error: 'مسار ملف غير صالح.' });
        return;
      }

      streamMediaFileWithRange(req, res, resolvedPath);
    } catch (err) {
      const e = err as Error & { status?: number; code?: string };
      res.status(e.status || 401).json({
        error: e.message || 'غير مصرح بالوصول إلى الملف.',
        ...(e.code ? { code: e.code } : {}),
      });
    }
  });

  // Upload & index Islamic book (strictly bound to verified token uid + atomic quota check)
  app.post(
    '/api/library/upload',
    security.requireAuth(),
    security.requireRole('admin', 'reviewer', 'creator'),
    uploadPreflight(50 * 1024 * 1024),
    runUpload(bookUpload.single('file')),
    async (req, res) => {
      const file = req.file;
      let reservation: QuotaReservation | null = null;
      const cleanupUploadedFile = () => {
        if (file?.path && fs.existsSync(file.path)) {
          fs.unlinkSync(file.path);
        }
      };

      try {
        const auth = req.auth!;
        if (!file) {
          res.status(400).json({ error: 'يرجى إرفاق ملف الكتاب (PDF أو Word أو TXT).' });
          return;
        }

        const body = req.body as Record<string, string>;
        const rawBookId = body.bookId?.trim();
        const bookId = rawBookId || `book_${Date.now()}`;
        if (!isValidSafeId(bookId)) {
          cleanupUploadedFile();
          res.status(400).json({ error: 'معرّف الكتاب غير صالح.' });
          return;
        }

        const existingBook = await getBookIndex(bookId, undefined, dataDir);
        if (existingBook && existingBook.ownerId !== auth.uid) {
          cleanupUploadedFile();
          res.status(403).json({ error: 'لا يمكنك الكتابة فوق كتاب مملوك لعميل آخر.' });
          return;
        }

        const ownerId = auth.uid;
        const title = body.title?.trim();
        const author = body.author?.trim();
        const category = body.category?.trim() || 'كتب أخرى';
        const edition = body.edition?.trim() || 'الطبعة الأولى';
        const volumesCount = Math.max(1, parseInt(body.volumesCount || '1', 10) || 1);
        const forceOcr = body.forceOcr === 'true';

        if (!title || !author) {
          cleanupUploadedFile();
          res.status(400).json({ error: 'اسم الكتاب واسم المؤلف مطلوبان.' });
          return;
        }

        // Real content check (magic bytes, declared MIME, legacy .doc), on the stored file, before anything is indexed.
        let fileType: 'pdf' | 'docx' | 'txt';
        try {
          fileType = inspectBookFile(file.path, path.extname(file.filename).toLowerCase(), file.mimetype);
        } catch (e) {
          cleanupUploadedFile();
          if (e instanceof UploadRejected) {
            res.status(e.status).json({ error: e.message, code: e.code });
            return;
          }
          throw e;
        }

        // Atomic quota reservation (concurrent-safe)
        reservation = await registry.acquireQuotaReservation(ownerId, {
          countField: existingBook ? undefined : 'booksCount',
          countDelta: existingBook ? 0 : 1,
          bytesDelta: file.size,
          bytesAlreadyOnDisk: true,
        });

        const fileBuffer = fs.readFileSync(file.path);
        const fileUrl = `/media/books/${file.filename}`;

        const indexed = await indexUploadedBook({
          bookId,
          ownerId,
          title,
          author,
          category,
          edition,
          volumesCount,
          fileBuffer,
          fileName: file.originalname,
          fileType,
          fileUrl,
          forceOcr,
          dataDir,
        });

        registry.registerMediaAsset({
          mediaType: 'books',
          fileName: file.filename,
          ownerId,
          bookId,
          sizeBytes: file.size,
        });

        await registry.commitQuotaReservation(reservation);
        registry.recordOperationalEvent({
          uid: ownerId,
          type: 'book_uploaded',
          details: `${title} (${file.size} bytes)`,
        });

        embedTenantBooksInBackground(ownerId, dataDir);
        res.json({
          bookId,
          ownerId,
          fileUrl,
          fileType,
          totalPages: indexed.totalPages,
          chunksCount: indexed.chunksCount,
          ocrUsed: indexed.ocrUsed,
          usage: indexed.usage,
        });
      } catch (err) {
        cleanupUploadedFile();
        if (reservation) {
          await registry.releaseQuotaReservation(reservation);
        }
        if (err instanceof QuotaExceededError) {
          if (req.auth?.uid) {
            registry.recordOperationalEvent({
              uid: req.auth.uid,
              type: 'upload_failed',
              details: `Quota exceeded (${err.metric})`,
            });
          }
          res.status(429).json({
            error: err.message,
            code: err.code,
            metric: err.metric,
            limit: err.limit,
            current: err.current,
          });
          return;
        }
        if (req.auth?.uid) {
          registry.recordOperationalEvent({
            uid: req.auth.uid,
            type: 'upload_failed',
            details: 'Library upload error',
          });
        }
        console.error('Library upload error:', err);
        res.status(500).json({
          error: publicMessage(err, 'حدث خطأ أثناء فهرسة الكتاب.'),
        });
      }
    }
  );

  // Delete indexed book artifacts (strictly owner only inside their own tenant dir)
  app.delete('/api/library/book/:bookId', security.requireAuth(), async (req, res) => {
    try {
      const auth = req.auth!;
      const { bookId } = req.params;
      if (!isValidSafeId(bookId)) {
        res.status(400).json({ error: 'معرّف الكتاب غير صالح.' });
        return;
      }

      const existing = await getBookIndex(bookId, undefined, dataDir);
      if (!existing) {
        res.status(404).json({ error: 'الكتاب غير موجود في الفهرس.' });
        return;
      }
      if (existing.ownerId !== auth.uid) {
        res.status(403).json({ error: 'لا تملك صلاحية حذف كتب عميل آخر.' });
        return;
      }

      const deleted = await deleteIndexedBook(bookId, auth.uid, dataDir);
      if (deleted?.fileUrl) {
        registry.deleteMediaAsset('books', path.basename(deleted.fileUrl.split('?')[0]));
      }
      registry.reconcileTenantUsage(auth.uid);
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: publicMessage(err, 'تعذر حذف فهرس الكتاب.') });
    }
  });

  // Get exact page content for original source viewer (owner or audited admin support)
  app.get('/api/library/book/:bookId/page/:pageNum', security.requireAuth(), async (req, res) => {
    const auth = req.auth!;
    const { bookId, pageNum } = req.params;
    if (!isValidSafeId(bookId)) {
      res.status(400).json({ error: 'معرّف الكتاب غير صالح.' });
      return;
    }

    const parsedPage = Math.max(1, parseInt(pageNum, 10) || 1);
    const content = await getBookPageContent(bookId, parsedPage, undefined, dataDir);
    if (!content) {
      res.status(404).json({ error: 'لم يتم العثور على الصفحة المطلوبة في الفهرس.' });
      return;
    }

    if (content.ownerId !== auth.uid && content.ownerId !== STARTER_OWNER_ID) {
      if (auth.role === 'admin' && req.query.support === '1') {
        registry.logAdminAccess({
          adminUid: auth.uid,
          adminEmail: auth.email,
          action: 'SUPPORT_READ_BOOK_PAGE',
          targetTenantUid: content.ownerId,
          details: `book:${bookId},page:${parsedPage}`,
        });
      } else {
        res.status(403).json({ error: 'لا تملك صلاحية قراءة كتب عميل آخر.' });
        return;
      }
    }

    res.json({
      bookTitle: content.bookTitle,
      author: content.author,
      edition: content.edition,
      fileUrl: content.fileUrl,
      fileType: content.fileType,
      totalPages: content.totalPages,
      pdfPageNumber: content.pdfPageNumber,
      printedPageNumber: content.printedPageNumber,
      text: content.text,
    });
  });

  // Read a book page aloud with the local Egyptian voice (free, offline, CPU only, no key).
  // One page at a time on purpose: a long book is listened to page by page, and nothing is rendered
  // until he reaches it. The audio is cached per owner, so listening again is instant.
  app.post('/api/library/book/:bookId/speech', security.requireAuth(), async (req, res) => {
    const auth = req.auth!;
    const { bookId } = req.params;
    if (!isValidSafeId(bookId)) {
      res.status(400).json({ error: 'معرّف الكتاب غير صالح.' });
      return;
    }
    const page = Math.max(1, parseInt(String((req.body as { page?: unknown })?.page ?? '1'), 10) || 1);
    const requested = (req.body as { voice?: unknown })?.voice;
    const voice: SpeechVoice = isSpeechVoice(requested) ? requested : 'arzcs_male';
    const content = await getBookPageContent(bookId, page, undefined, dataDir);
    if (!content) {
      res.status(404).json({ error: 'لم يتم العثور على الصفحة المطلوبة في الفهرس.' });
      return;
    }
    if (content.ownerId !== auth.uid && content.ownerId !== STARTER_OWNER_ID) {
      res.status(403).json({ error: 'لا تملك صلاحية قراءة كتب عميل آخر.' });
      return;
    }
    if (!content.text || !content.text.trim()) {
      res.status(422).json({ error: 'هذه الصفحة ليس فيها نص مقروء (صورة أو صفحة فارغة).' });
      return;
    }
    try {
      const spoken = await speakPage({
        ownerId: auth.uid,
        bookId,
        page,
        text: content.text,
        voice,
        dataDir,
      });
      res.json({
        ...spoken,
        audioUrl: `/api/library/book/${encodeURIComponent(bookId)}/speech/${page}.mp3?voice=${voice}`,
        totalPages: content.totalPages,
      });
    } catch (err) {
      if (err instanceof SpeechNotInstalledError) {
        res.status(503).json({ error: err.message, missing: ['egyptian-voice'] });
        return;
      }
      res.status(500).json({ error: publicMessage(err, 'تعذر تجهيز الصوت لهذه الصفحة.') });
    }
  });

  // The audio itself. Path is resolved inside the caller's own tenant only, so one owner can never
  // reach another owner's files, and no book id from the URL is trusted as a path.
  app.get('/api/library/book/:bookId/speech/:file', security.requireAuth(), async (req, res) => {
    const auth = req.auth!;
    const { bookId, file } = req.params;
    if (!isValidSafeId(bookId)) {
      res.status(400).json({ error: 'معرّف الكتاب غير صالح.' });
      return;
    }
    const match = /^(\d+)\.mp3$/.exec(file);
    if (!match) {
      res.status(404).json({ error: 'ملف الصوت غير موجود.' });
      return;
    }
    const requested = req.query.voice;
    const voice: SpeechVoice = isSpeechVoice(requested) ? requested : 'arzcs_male';
    const { mp3 } = speechPaths(dataDir, auth.uid, bookId, parseInt(match[1], 10), voice);
    if (!fs.existsSync(mp3)) {
      res.status(404).json({ error: 'الصوت لسه متجهزش لهذه الصفحة.' });
      return;
    }
    res.setHeader('Content-Type', 'audio/mpeg');
    res.setHeader('Cache-Control', 'private, max-age=3600');
    res.sendFile(mp3);
  });

  // Chapter index of one book (mandate 9.2): the detected sections in page order, first page of each.
  // Owner or starter books only - the same rule as reading a page.
  app.get('/api/library/book/:bookId/sections', security.requireAuth(), async (req, res) => {
    const auth = req.auth!;
    const { bookId } = req.params;
    if (!isValidSafeId(bookId)) {
      res.status(400).json({ error: 'معرّف الكتاب غير صالح.' });
      return;
    }
    const book = await getBookIndex(bookId, undefined, dataDir);
    if (!book) {
      res.status(404).json({ error: 'الكتاب غير موجود في الفهرس.' });
      return;
    }
    if (book.ownerId !== auth.uid && book.ownerId !== STARTER_OWNER_ID) {
      res.status(403).json({ error: 'لا تملك صلاحية قراءة كتب عميل آخر.' });
      return;
    }
    const seen = new Set<string>();
    const sections: Array<{ title: string; page: number }> = [];
    for (const c of [...book.chunks].sort((a, b) => a.pdfPageNumber - b.pdfPageNumber)) {
      const title = c.section?.trim();
      if (!title || seen.has(title)) continue;
      seen.add(title);
      sections.push({ title, page: c.pdfPageNumber });
    }
    const custom = reader.get(auth.uid).customSections?.[bookId];
    if (custom) { res.json({ bookId, totalPages: book.totalPages, sections: custom, custom: true, detected: sections }); return; }
    res.json({ bookId, totalPages: book.totalPages, sections, custom: false });
  });
  // Search inside this one book (mandate 9): pages with a count and the book's own text around the first match.
  app.get('/api/library/book/:bookId/find', security.requireAuth(), async (req, res) => {
    try {
      const b = await readableBook(req.auth!.uid, req.params.bookId);
      res.json(findInBook(b.chunks, String(req.query.q ?? '')));
    } catch (e) { readerFail(res, e); }
  });
  // The reader's own correction of the chapter index (mandate 9.2). Replaces the detected index for this user only.
  app.put('/api/reader/sections', security.requireAuth(), async (req, res) => {
    try {
      const b = await readableBook(req.auth!.uid, rd(req).bookId);
      res.json({ sections: await reader.setCustomSections(req.auth!.uid, b.bookId, rd(req).sections, b.totalPages) });
    } catch (e) { readerFail(res, e); }
  });
  app.delete('/api/reader/sections/:bookId', security.requireAuth(), async (req, res) => {
    try { const b = await readableBook(req.auth!.uid, req.params.bookId); await reader.clearCustomSections(req.auth!.uid, b.bookId); res.status(204).end(); } catch (e) { readerFail(res, e); }
  });

  // ---- Reader and personal library data: last position, bookmarks, notes, folders, book export. Per user, server-side. ----
  const readerFail = (res: express.Response, e: unknown) => {
    if (e instanceof ReaderError) { res.status(e.code === 'NOT_FOUND' ? 404 : e.code === 'LIMIT' ? 409 : 400).json({ error: e.message, code: e.code }); return; }
    console.error('reader store failed', e instanceof Error ? e.message : String(e));
    res.status(500).json({ error: 'تعذّر حفظ بيانات القراءة.', code: 'READER_FAILED' });
  };
  /** The caller may only attach reading data to a book they can read: their own or a starter book. */
  const readableBook = async (uid: string, bookId: unknown) => {
    if (typeof bookId !== 'string' || !isValidSafeId(bookId)) throw new ReaderError('bookId is not valid.', 'BAD_INPUT');
    const b = await getBookIndex(bookId, undefined, dataDir);
    if (!b || (b.ownerId !== uid && b.ownerId !== STARTER_OWNER_ID)) throw new ReaderError('Book not found.', 'NOT_FOUND');
    return b;
  };
  const rd = (req: express.Request) => (req.body ?? {}) as Record<string, unknown>;
  app.get('/api/reader/state', security.requireAuth(), (req, res) => { try { res.json(reader.get(req.auth!.uid)); } catch (e) { readerFail(res, e); } });
  app.put('/api/reader/progress', security.requireAuth(), async (req, res) => {
    try { const b = await readableBook(req.auth!.uid, rd(req).bookId); res.json(await reader.setProgress(req.auth!.uid, b.bookId, rd(req).page)); } catch (e) { readerFail(res, e); }
  });
  app.post('/api/reader/bookmarks', security.requireAuth(), async (req, res) => {
    try { const b = await readableBook(req.auth!.uid, rd(req).bookId); res.status(201).json(await reader.addBookmark(req.auth!.uid, b.bookId, rd(req).page, rd(req).label)); } catch (e) { readerFail(res, e); }
  });
  app.delete('/api/reader/bookmarks/:id', security.requireAuth(), async (req, res) => {
    try { await reader.removeBookmark(req.auth!.uid, String(req.params.id)); res.status(204).end(); } catch (e) { readerFail(res, e); }
  });
  app.post('/api/reader/notes', security.requireAuth(), async (req, res) => {
    try { const b = await readableBook(req.auth!.uid, rd(req).bookId); res.status(201).json(await reader.addNote(req.auth!.uid, b.bookId, rd(req).page, rd(req).quote, rd(req).text)); } catch (e) { readerFail(res, e); }
  });
  app.patch('/api/reader/notes/:id', security.requireAuth(), async (req, res) => {
    try { res.json(await reader.editNote(req.auth!.uid, String(req.params.id), rd(req).text)); } catch (e) { readerFail(res, e); }
  });
  app.delete('/api/reader/notes/:id', security.requireAuth(), async (req, res) => {
    try { await reader.removeNote(req.auth!.uid, String(req.params.id)); res.status(204).end(); } catch (e) { readerFail(res, e); }
  });
  app.post('/api/reader/folders', security.requireAuth(), async (req, res) => {
    try { res.status(201).json(await reader.addFolder(req.auth!.uid, rd(req).name)); } catch (e) { readerFail(res, e); }
  });
  app.delete('/api/reader/folders/:id', security.requireAuth(), async (req, res) => {
    try { await reader.removeFolder(req.auth!.uid, String(req.params.id)); res.status(204).end(); } catch (e) { readerFail(res, e); }
  });
  app.put('/api/reader/book-folder', security.requireAuth(), async (req, res) => {
    try { const b = await readableBook(req.auth!.uid, rd(req).bookId); await reader.setBookFolder(req.auth!.uid, b.bookId, rd(req).folderId ?? null); res.json({ ok: true }); } catch (e) { readerFail(res, e); }
  });
  /** Export one book: its details, the extracted text page by page, and this user's own bookmarks and notes for it. JSON, or plain text with ?format=txt. */
  app.get('/api/library/book/:bookId/export', security.requireAuth(), async (req, res) => {
    try {
      const uid = req.auth!.uid;
      const b = await readableBook(uid, req.params.bookId);
      const byPage = new Map<number, string[]>();
      for (const c of b.chunks) { const a = byPage.get(c.pdfPageNumber) ?? []; a.push(c.text); byPage.set(c.pdfPageNumber, a); }
      const pages = [...byPage.entries()].sort((x, y) => x[0] - y[0]).map(([page, t]) => ({ page, text: t.join('\n\n') }));
      const st = reader.get(uid);
      const bookmarks = st.bookmarks.filter((x) => x.bookId === b.bookId);
      const notes = st.notes.filter((x) => x.bookId === b.bookId);
      const safeName = b.bookId.replace(/[^A-Za-z0-9_-]/g, '');
      if (req.query.format === 'txt') {
        const lines = [`${b.bookTitle}`, `${b.author}`, `${b.edition}`, ''];
        for (const p of pages) lines.push(`--- صفحة ${p.page} ---`, p.text, '');
        if (bookmarks.length) { lines.push('=== العلامات المرجعية ==='); for (const m of bookmarks) lines.push(`ص ${m.page}${m.label ? ': ' + m.label : ''}`); lines.push(''); }
        if (notes.length) { lines.push('=== ملاحظاتي ==='); for (const n of notes) lines.push(`ص ${n.page}${n.quote ? ' «' + n.quote + '»' : ''}: ${n.text}`); }
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="book-${safeName}.txt"`);
        res.send(lines.join('\n'));
        return;
      }
      res.setHeader('Content-Disposition', `attachment; filename="book-${safeName}.json"`);
      res.json({
        format: 'hekayat-book-export-v1', exportedAt: new Date().toISOString(),
        book: { bookId: b.bookId, title: b.bookTitle, author: b.author, category: b.category, edition: b.edition, fileType: b.fileType, totalPages: b.totalPages, licence: b.licence ?? null, sourceName: b.sourceName ?? null, sourceUrl: b.sourceUrl ?? null },
        pages, bookmarks, notes,
        notIncluded: ['The original uploaded file itself: download it from the library before deleting.'],
      });
    } catch (e) { readerFail(res, e); }
  });

  // ---- Sharing workflow (mandate 14): owner consent, admin review, decision log, withdrawal, reports. Story text only. ----
  const shareFail = (res: express.Response, e: unknown) => {
    if (e instanceof ShareError) { res.status(e.status).json({ error: e.message, code: e.code }); return; }
    console.error('sharing failed', e instanceof Error ? e.message : String(e));
    res.status(500).json({ error: 'تعذّر تنفيذ العملية.', code: 'SHARE_FAILED' });
  };
  /** Owner view: the reviewer's reasons are shown; who reported is not. */
  const ownerView = (r: ShareRecord) => ({ id: r.id, kind: r.kind ?? 'story', book: r.snapshot.book, ...(r.kind === 'book' ? { description: r.snapshot.text } : {}), storyId: r.storyId, state: r.state, title: r.snapshot.title, verification: r.snapshot.verification, history: r.history.map((h) => ({ at: h.at, from: h.from, to: h.to, by: h.actorRole, reason: h.reason })), openReports: r.reports.filter((p) => p.status === 'open').length, updatedAt: r.updatedAt });
  const reviewView = (r: ShareRecord) => ({ ...ownerView(r), ownerUid: r.ownerUid, snapshot: r.snapshot, ownerConfirmedRights: r.ownerConfirmedRights, copyrightChecked: r.copyrightChecked, reports: r.reports });
  /**
   * The owner sends the text they want to share. The server does NOT read the story from Firestore: in the local demo the stories
   * live in the browser, and either way the text is the owner's own. Because the server cannot vouch for it, the share is always
   * labelled "unverified"; the reviewer reads the text and decides.
   */
  const sharedText = (body: Record<string, unknown>) => {
    const refs = Array.isArray(body.references) ? (body.references as Array<Record<string, unknown>>).slice(0, 50).map((x) => ({ bookTitle: String(x?.bookTitle ?? '').slice(0, 300), author: String(x?.author ?? '').slice(0, 300), ...(typeof x?.volume === 'number' ? { volume: x.volume } : {}) })) : [];
    if (typeof body.title !== 'string' || typeof body.text !== 'string') throw new ShareError('title and text are required.', 400, 'BAD_INPUT');
    return { title: body.title, text: body.text, references: refs, verification: 'unverified', ...(body.kind === 'book' ? { book: cleanBookMeta(body.book) } : {}) };
  };
  const shareId = (req: express.Request) => String(req.params.id);
  app.get('/api/sharing/mine', security.requireAuth(), (req, res) => { res.json({ shares: sharing.listForOwner(req.auth!.uid).map(ownerView) }); });
  app.post('/api/sharing', security.requireAuth(), async (req, res) => {
    try { const sid = rd(req).storyId; if (typeof sid !== 'string' || !isValidSafeId(sid)) throw new ShareError('Story id is not valid.', 400, 'BAD_INPUT'); res.status(201).json(ownerView(await sharing.create(req.auth!.uid, sid, sharedText(rd(req)), rd(req).kind === 'book' ? 'book' : 'story'))); } catch (e) { shareFail(res, e); }
  });
  app.post('/api/sharing/:id/request-review', security.requireAuth(), async (req, res) => {
    try { res.json(ownerView(await sharing.requestReview(req.auth!.uid, shareId(req), { consent: rd(req).consent, ownsRights: rd(req).ownsRights }, sharedText(rd(req))))); } catch (e) { shareFail(res, e); }
  });
  app.post('/api/sharing/:id/publish', security.requireAuth(), async (req, res) => { try { res.json(ownerView(await sharing.publish(req.auth!.uid, shareId(req), rd(req).consent))); } catch (e) { shareFail(res, e); } });
  app.post('/api/sharing/:id/withdraw', security.requireAuth(), async (req, res) => { try { res.json(ownerView(await sharing.withdraw(req.auth!.uid, shareId(req), rd(req).reason))); } catch (e) { shareFail(res, e); } });
  // What other signed-in users can read: published story text and its references only, no owner identity, nothing from any library.
  app.get('/api/shelf', security.requireAuth(), (_req, res) => { res.json({ books: sharing.listPublishedBooks() }); });
  app.post('/api/shelf/:id/report', security.requireAuth(), async (req, res) => { try { res.status(201).json(await sharing.report(req.auth!.uid, shareId(req), rd(req).reason)); } catch (e) { shareFail(res, e); } });
  app.get('/api/shared/stories', security.requireAuth(), (_req, res) => { res.json({ stories: sharing.listPublished() }); });
  app.post('/api/shared/stories/:id/report', security.requireAuth(), async (req, res) => { try { res.status(201).json(await sharing.report(req.auth!.uid, shareId(req), rd(req).reason)); } catch (e) { shareFail(res, e); } });
  app.get('/api/admin/sharing', security.requireAuth(), security.requireRole('admin'), (req, res) => {
    const st = typeof req.query.state === 'string' ? req.query.state : undefined;
    if (st && !SHARE_STATES.includes(st as ShareState)) { res.status(400).json({ error: 'حالة غير معروفة.', code: 'BAD_INPUT' }); return; }
    res.json({ shares: sharing.listForReview(st as ShareState | undefined).map(reviewView) });
  });
  app.post('/api/admin/sharing/:id/decision', security.requireAuth(), security.requireRole('admin'), async (req, res) => {
    try { res.json(reviewView(await sharing.decide(req.auth!.uid, 'admin', shareId(req), { decision: rd(req).decision, reason: rd(req).reason, copyrightChecked: rd(req).copyrightChecked }))); } catch (e) { shareFail(res, e); }
  });
  app.post('/api/admin/sharing/:id/takedown', security.requireAuth(), security.requireRole('admin'), async (req, res) => {
    try { res.json(reviewView(await sharing.takedown(req.auth!.uid, 'admin', shareId(req), rd(req).reason))); } catch (e) { shareFail(res, e); }
  });
  app.post('/api/admin/sharing/:id/reports/:rid/dismiss', security.requireAuth(), security.requireRole('admin'), async (req, res) => { try { await sharing.dismissReport(shareId(req), String(req.params.rid)); res.json({ ok: true }); } catch (e) { shareFail(res, e); } });


  // Knowledge encyclopedia (mandate 11). Readers only ever see verified entries; drafting and review are admin work,
  // an AI-origin entry needs an independent human reviewer, and every route refuses what validateEntry refuses.
  const encFail = (res: express.Response, e: unknown) => {
    if (e instanceof EncyclopediaError) { res.status(e.status).json({ error: e.message, code: 'ENCYCLOPEDIA' }); return; }
    res.status(500).json({ error: publicMessage(e, 'تعذر تنفيذ الطلب.') });
  };
  const encKind = (v: unknown): EntryKind | undefined => (ENTRY_KINDS as readonly string[]).includes(String(v)) ? (v as EntryKind) : undefined;
  app.get('/api/encyclopedia', security.requireAuth(), (req, res) => {
    res.json({ entries: encyclopedia.list({ kind: encKind(req.query.kind), q: typeof req.query.q === 'string' ? req.query.q.slice(0, 100) : undefined, verifiedOnly: true }) });
  });
  app.get('/api/encyclopedia/:id', security.requireAuth(), (req, res) => {
    const e = encyclopedia.get(String(req.params.id));
    if (!e || e.verification !== 'verified') { res.status(404).json({ error: 'العنصر غير موجود.' }); return; }
    res.json(e);
  });
  app.get('/api/admin/encyclopedia', security.requireAuth(), security.requireRole('admin'), (req, res) => {
    res.json({ entries: encyclopedia.list({ kind: encKind(req.query.kind), q: typeof req.query.q === 'string' ? req.query.q.slice(0, 100) : undefined }) });
  });
  app.post('/api/admin/encyclopedia/draft', security.requireAuth(), security.requireRole('admin'), async (req, res) => {
    try {
      const b = rd(req);
      const bookId = String(b.bookId ?? '');
      const kind = encKind(b.kind);
      if (!bookId || !kind || typeof b.title !== 'string' || !Number.isFinite(Number(b.page))) throw new EncyclopediaError('أدخل الكتاب والصفحة والنوع والعنوان.', 400);
      const auth = req.auth!;
      const draft = await draftEntryFromBookPage({ bookId, ownerId: auth.uid, page: Number(b.page), kind, title: b.title, createdBy: auth.uid, dataDir });
      res.status(201).json(encyclopedia.save(draft));
    } catch (e) { encFail(res, e); }
  });
  app.put('/api/admin/encyclopedia/:id', security.requireAuth(), security.requireRole('admin'), (req, res) => {
    try {
      const old = encyclopedia.get(String(req.params.id));
      if (!old) throw new EncyclopediaError('العنصر غير موجود.', 404);
      const b = rd(req);
      const now = new Date().toISOString();
      // Any edit drops the entry back to draft: a changed text is not what the reviewer verified.
      const next: EncyclopediaEntry = {
        ...old,
        kind: encKind(b.kind) ?? old.kind,
        title: typeof b.title === 'string' ? b.title : old.title,
        aliases: Array.isArray(b.aliases) ? b.aliases.map(String).slice(0, 20) : old.aliases,
        summary: typeof b.summary === 'string' ? b.summary : old.summary,
        claims: Array.isArray(b.claims) ? (b.claims as EncyclopediaEntry['claims']) : old.claims,
        dates: Array.isArray(b.dates) ? (b.dates as EncyclopediaEntry['dates']) : old.dates,
        relations: Array.isArray(b.relations) ? (b.relations as EncyclopediaEntry['relations']) : old.relations,
        verification: 'draft',
        origin: old.origin === 'ai' ? 'ai' : 'human',
        editedBy: req.auth!.uid,
        updatedAt: now,
      };
      res.json(encyclopedia.save(next));
    } catch (e) { encFail(res, e); }
  });
  app.post('/api/admin/encyclopedia', security.requireAuth(), security.requireRole('admin'), (req, res) => {
    try {
      const b = rd(req);
      const now = new Date().toISOString();
      const entry: EncyclopediaEntry = {
        id: newEntryId(), kind: encKind(b.kind) ?? ('term' as EntryKind), title: String(b.title ?? ''), aliases: Array.isArray(b.aliases) ? b.aliases.map(String).slice(0, 20) : [],
        summary: String(b.summary ?? ''), claims: Array.isArray(b.claims) ? (b.claims as EncyclopediaEntry['claims']) : [], dates: Array.isArray(b.dates) ? (b.dates as EncyclopediaEntry['dates']) : [],
        relations: Array.isArray(b.relations) ? (b.relations as EncyclopediaEntry['relations']) : [], verification: 'draft', reviewNotes: [], origin: 'human', createdBy: req.auth!.uid, createdAt: now, updatedAt: now,
      };
      res.status(201).json(encyclopedia.save(entry));
    } catch (e) { encFail(res, e); }
  });
  app.post('/api/admin/encyclopedia/:id/review', security.requireAuth(), security.requireRole('admin'), (req, res) => {
    try {
      const old = encyclopedia.get(String(req.params.id));
      if (!old) throw new EncyclopediaError('العنصر غير موجود.', 404);
      const b = rd(req);
      res.json(encyclopedia.save(applyReview(old, { uid: req.auth!.uid }, b.decision as 'verified', String(b.note ?? ''))));
    } catch (e) { encFail(res, e); }
  });
  app.delete('/api/admin/encyclopedia/:id', security.requireAuth(), security.requireRole('admin'), (req, res) => {
    res.json({ ok: encyclopedia.remove(String(req.params.id)) });
  });


  // Learning academy (mandate 15). Learners get lessons and approved questions only, never the answer key; quizzes
  // are graded here; essays are never auto-graded. Questions are approved by a named human who is not the author.
  const acadFail = (res: express.Response, e: unknown) => {
    if (e instanceof AcademyError) { res.status(e.status).json({ error: e.message, code: 'ACADEMY' }); return; }
    res.status(500).json({ error: publicMessage(e, 'تعذر تنفيذ الطلب.') });
  };
  app.get('/api/academy/courses', security.requireAuth(), (_req, res) => { res.json({ courses: academy.courses().map(learnerView) }); });
  app.get('/api/academy/progress', security.requireAuth(), (req, res) => { res.json({ attempts: academy.progress(req.auth!.uid) }); });
  app.get('/api/academy/flashcards', security.requireAuth(), (req, res) => {
    const states = academy.cardStates(req.auth!.uid);
    const all = encyclopedia.list({ verifiedOnly: true }).map((e) => ({ id: e.id, front: e.title, back: e.summary, sources: e.claims.flatMap((c) => c.sources).slice(0, 3), state: states[e.id] ?? null }));
    res.json({ cards: all.filter((c) => cardIsDue(states[c.id])), scheduled: all.length - all.filter((c) => cardIsDue(states[c.id])).length });
  });
  app.post('/api/academy/flashcards/:id/review', security.requireAuth(), (req, res) => {
    try {
      const id = String(req.params.id);
      if (!encyclopedia.list({ verifiedOnly: true }).some((e) => e.id === id)) throw new AcademyError('البطاقة غير موجودة.', 404);
      res.json(academy.reviewCard(req.auth!.uid, id, rd(req).remembered === true));
    } catch (e) { acadFail(res, e); }
  });
  app.post('/api/academy/courses/:id/attempt', security.requireAuth(), (req, res) => {
    try {
      const c = academy.course(String(req.params.id));
      if (!c) throw new AcademyError('المسار غير موجود.', 404);
      const out = gradeAttempt(c, (rd(req).answers ?? {}) as Record<string, unknown>);
      academy.record(req.auth!.uid, out.attempt);
      res.json(out);
    } catch (e) { acadFail(res, e); }
  });
  app.get('/api/admin/academy/courses', security.requireAuth(), security.requireRole('admin'), (_req, res) => { res.json({ courses: academy.courses() }); });
  app.post('/api/admin/academy/courses', security.requireAuth(), security.requireRole('admin'), (req, res) => {
    try {
      const b = rd(req); const uid = req.auth!.uid;
      const lessons = (Array.isArray(b.lessons) ? b.lessons : []).map((l: Partial<Lesson>) => ({ id: newAcademyId('les'), title: String(l.title ?? ''), body: String(l.body ?? ''), sources: Array.isArray(l.sources) ? l.sources : [] })) as Lesson[];
      const questions = (Array.isArray(b.questions) ? b.questions : []).map((q: Partial<Question>) => ({
        id: newAcademyId('q'), kind: q.kind === 'essay' ? 'essay' : 'mcq', prompt: String(q.prompt ?? ''), choices: q.choices, answerIndex: q.answerIndex, modelAnswer: q.modelAnswer,
        sources: Array.isArray(q.sources) ? q.sources : [], origin: q.origin === 'ai' ? 'ai' : 'human', createdBy: uid, status: 'draft',
      })) as Question[];
      const course: Course = { id: newAcademyId('crs'), title: String(b.title ?? ''), description: String(b.description ?? ''), lessons, questions, createdBy: uid, updatedAt: new Date().toISOString() };
      res.status(201).json(academy.putCourse(course));
    } catch (e) { acadFail(res, e); }
  });
  app.post('/api/admin/academy/courses/:id/questions/:qid/approve', security.requireAuth(), security.requireRole('admin'), (req, res) => {
    try {
      const c = academy.course(String(req.params.id));
      if (!c) throw new AcademyError('المسار غير موجود.', 404);
      res.json(academy.putCourse(approveQuestion(c, String(req.params.qid), req.auth!.uid)));
    } catch (e) { acadFail(res, e); }
  });
  app.post('/api/admin/academy/courses/:id/edit', security.requireAuth(), security.requireRole('admin'), (req, res) => {
    try {
      const c = academy.course(String(req.params.id));
      if (!c) throw new AcademyError('المسار غير موجود.', 404);
      res.json(academy.putCourse(applyCourseEdit(c, rd(req) as unknown as Parameters<typeof applyCourseEdit>[1], req.auth!.uid)));
    } catch (e) { acadFail(res, e); }
  });
  app.delete('/api/admin/academy/courses/:id', security.requireAuth(), security.requireRole('admin'), (req, res) => { res.json({ ok: academy.removeCourse(String(req.params.id)) }); });

  // Grounded summary of one of the caller's own indexed books (page-cited, tenant-isolated)
  app.post('/api/library/book/:bookId/summarize', security.requireAuth(), async (req, res) => {
    try {
      const auth = req.auth!;
      const { bookId } = req.params;
      if (!isValidSafeId(bookId)) {
        res.status(400).json({ error: 'معرّف الكتاب غير صالح.' });
        return;
      }
      const book = await getBookIndex(bookId, auth.uid, dataDir) ?? await getBookIndex(bookId, STARTER_OWNER_ID, dataDir);
      if (!book || (book.ownerId !== auth.uid && book.ownerId !== STARTER_OWNER_ID)) {
        res.status(404).json({ error: 'الكتاب غير موجود في مكتبتك.' });
        return;
      }

      // While the zero-cost lock is on there is no model, so the summary is extractive: sentences copied from the
      // book, each carrying its page and chunk. Nothing is generated, so nothing can be invented, and it costs
      // nothing to run. The model path below stays for the day a free local model is wired in.
      if (isZeroCostLocked()) {
        const body = (req.body ?? {}) as { fromPage?: unknown; toPage?: unknown; topic?: unknown; maxSentences?: unknown; maxChars?: unknown; level?: unknown };
        const asCount = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.floor(v) : undefined);
        const chosenLevel = summaryLevel(asCount(body.level));
        const extractive = summariseExtractive(
          book.chunks.map((c) => ({
            chunkId: c.chunkId,
            text: c.text,
            pdfPageNumber: c.pdfPageNumber,
            printedPageNumber: c.printedPageNumber,
            section: c.section,
            headings: c.headings,
          })),
          {
            fromPage: asCount(body.fromPage),
            toPage: asCount(body.toPage),
            topic: typeof body.topic === 'string' && body.topic.trim() ? body.topic.trim() : undefined,
            maxSentences: asCount(body.maxSentences) ?? chosenLevel.maxSentences,
            maxChars: asCount(body.maxChars) ?? chosenLevel.maxChars,
          },
        );
        // Optional second stage: a model running on this computer may reorder the extracted sentences. It is
        // never allowed to write one, so the "every line has a page" promise holds either way, and any failure
        // silently keeps the plain extractive order. Off unless LOCAL_AI_SUMMARY=1.
        let lines = extractive.lines;
        let method: string = extractive.method;
        let localModel: string | null = null;
        if (lines.length > 1) {
          const reordered = await reorderWithLocalModel(lines.map((l) => l.text));
          if (reordered) {
            lines = applyOrder(lines, reordered.order);
            method = 'extractive+local-order';
            localModel = reordered.model;
          }
        }
        registry.touchActivity(auth.uid);
        res.json({
          bookId,
          bookTitle: book.bookTitle,
          method,
          localModel,
          level: chosenLevel.level,
          lines,
          pagesUsed: extractive.pagesUsed,
          truncated: extractive.truncated,
          considered: extractive.considered,
          aiGenerated: false,
          usage: { tokensUsed: 0, estimatedCostUsd: 0 },
        });
        return;
      }

      const result = await summarizeBookGrounded({
        bookTitle: book.bookTitle,
        author: book.author,
        chunks: book.chunks,
      });
      registry.touchActivity(auth.uid);
      res.json({ bookId, bookTitle: book.bookTitle, ...result });
    } catch (err) {
      console.error('Book summary error:', err);
      res.status(500).json({ error: publicMessage(err, 'تعذر تلخيص الكتاب.') });
    }
  });

  // Video scenes straight from one of the caller's books, a chapter (page range) or a topic: no model, every scene
  // is a sentence copied from the book with its page, so the video can always answer "where is this from?".
  app.post('/api/library/book/:bookId/video-scenes', security.requireAuth(), async (req, res) => {
    try {
      const auth = req.auth!;
      const { bookId } = req.params;
      if (!isValidSafeId(bookId)) {
        res.status(400).json({ error: 'معرّف الكتاب غير صالح.' });
        return;
      }
      const book = await getBookIndex(bookId, auth.uid, dataDir) ?? await getBookIndex(bookId, STARTER_OWNER_ID, dataDir);
      if (!book || (book.ownerId !== auth.uid && book.ownerId !== STARTER_OWNER_ID)) {
        res.status(404).json({ error: 'الكتاب غير موجود في مكتبتك.' });
        return;
      }

      const body = (req.body ?? {}) as {
        fromPage?: unknown;
        toPage?: unknown;
        topic?: unknown;
        level?: unknown;
        durationSec?: unknown;
        maxScenes?: unknown;
        mode?: unknown;
      };
      const asCount = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.floor(v) : undefined);
      const chosenLevel = summaryLevel(asCount(body.level));
      const mode = body.mode === 'infographic' || body.mode === 'storytelling' ? body.mode : 'whiteboard';

      const extractive = summariseExtractive(
        book.chunks.map((c) => ({
          chunkId: c.chunkId,
          text: c.text,
          pdfPageNumber: c.pdfPageNumber,
          printedPageNumber: c.printedPageNumber,
          section: c.section,
          headings: c.headings,
        })),
        {
          fromPage: asCount(body.fromPage),
          toPage: asCount(body.toPage),
          topic: typeof body.topic === 'string' && body.topic.trim() ? body.topic.trim() : undefined,
          maxSentences: chosenLevel.maxSentences,
          maxChars: chosenLevel.maxChars,
        },
      );

      const built = scenesFromSummaryLines({
        bookId,
        bookTitle: book.bookTitle,
        lines: extractive.lines,
        mode,
        durationSec: asCount(body.durationSec),
        maxScenes: asCount(body.maxScenes),
      });

      if (built.scenes.length === 0) {
        res.status(422).json({
          error: 'لم أجد في هذا النطاق جملة صالحة لبناء مشهد. جرّب نطاق صفحات أوسع أو موضوعاً آخر.',
          bookId,
          considered: extractive.considered,
        });
        return;
      }

      registry.touchActivity(auth.uid);
      res.json({
        bookId,
        bookTitle: book.bookTitle,
        mode,
        level: chosenLevel.level,
        method: built.method,
        aiGenerated: built.aiGenerated,
        scenes: built.scenes,
        pagesUsed: built.pagesUsed,
        droppedLines: built.droppedLines,
        totalDurationSec: built.totalDurationSec,
        considered: extractive.considered,
        usage: { tokensUsed: 0, estimatedCostUsd: 0 },
      });
    } catch (err) {
      console.error('Video scenes from book error:', err);
      res.status(500).json({ error: publicMessage(err, 'تعذر بناء مشاهد الفيديو من الكتاب.') });
    }
  });

  // The 12-stage video pipeline (mandate 13.2): saved on the server, resumable after the browser closes.
  const pipelineFail = (res: express.Response, err: unknown, fallback: string) => {
    if (err instanceof PipelineError) { res.status(err.status).json({ error: err.message, code: err.code }); return; }
    console.error('Video pipeline error:', err);
    res.status(500).json({ error: publicMessage(err, fallback) });
  };
  const stageParam = (v: unknown): StageId => {
    if (typeof v !== 'string' || !(STAGES as readonly string[]).includes(v)) throw new PipelineError('Unknown stage.', 400, 'BAD_INPUT');
    return v as StageId;
  };
  const pipelineView = (rec: ReturnType<typeof videoPipelines.get>) => ({ ...rec, progress: progressOf(rec) });
  app.get('/api/video-pipeline', security.requireAuth(), (req, res) => {
    try { res.json({ projects: videoPipelines.list(req.auth!.uid).map((r) => ({ ...r, progress: progressOf(r) })), stages: STAGES }); } catch (err) { pipelineFail(res, err, 'تعذر قراءة مشاريع الفيديو.'); }
  });
  app.get('/api/video-pipeline/:id', security.requireAuth(), (req, res) => {
    try { res.json(pipelineView(videoPipelines.get(req.auth!.uid, req.params.id))); } catch (err) { pipelineFail(res, err, 'تعذر قراءة مشروع الفيديو.'); }
  });
  app.post('/api/video-pipeline', security.requireAuth(), async (req, res) => {
    try {
      const auth = req.auth!;
      const body = (req.body ?? {}) as Record<string, unknown>;
      let rec = await videoPipelines.create(auth.uid, { title: body.title, mode: body.mode, source: body.source, settings: body.settings });
      if (body.run !== false) rec = await videoPipelines.run(auth.uid, rec.id);
      registry.touchActivity(auth.uid);
      res.status(201).json(pipelineView(rec));
    } catch (err) { pipelineFail(res, err, 'تعذر إنشاء مشروع الفيديو.'); }
  });
  app.post('/api/video-pipeline/:id/run', security.requireAuth(), async (req, res) => {
    try { res.json(pipelineView(await videoPipelines.run(req.auth!.uid, req.params.id))); } catch (err) { pipelineFail(res, err, 'تعذر تشغيل مراحل الفيديو.'); }
  });
  app.post('/api/video-pipeline/:id/stages/:stage/:action', security.requireAuth(), async (req, res) => {
    try {
      const uid = req.auth!.uid; const stage = stageParam(req.params.stage); const { id, action } = req.params;
      const body = (req.body ?? {}) as Record<string, unknown>;
      let rec;
      if (action === 'approve') rec = await videoPipelines.approve(uid, id, stage);
      else if (action === 'skip') rec = await videoPipelines.skip(uid, id, stage);
      else if (action === 'redo') rec = await videoPipelines.redo(uid, id, stage);
      else if (action === 'complete') rec = await videoPipelines.complete(uid, id, stage, body.videoUrl);
      else throw new PipelineError('Unknown action.', 400, 'BAD_INPUT');
      res.json(pipelineView(rec));
    } catch (err) { pipelineFail(res, err, 'تعذر تحديث المرحلة.'); }
  });
  app.put('/api/video-pipeline/:id/scenes', security.requireAuth(), async (req, res) => {
    try { res.json(pipelineView(await videoPipelines.editScenes(req.auth!.uid, req.params.id, (req.body ?? {}).scenes))); } catch (err) { pipelineFail(res, err, 'تعذر حفظ تعديل المشاهد.'); }
  });
  app.delete('/api/video-pipeline/:id', security.requireAuth(), async (req, res) => {
    try { await videoPipelines.remove(req.auth!.uid, req.params.id); res.json({ deleted: true }); } catch (err) { pipelineFail(res, err, 'تعذر حذف مشروع الفيديو.'); }
  });

  // Subtitle file (.srt) for a set of scenes: the words are the scenes' own words, timed across each scene.
  // Free and local, so a video can be published with proper subtitles without any service.
  app.post('/api/studio/srt', security.requireAuth(), async (req, res) => {
    try {
      const auth = req.auth!;
      const body = (req.body ?? {}) as { scenes?: unknown; fileName?: unknown };
      if (!Array.isArray(body.scenes) || body.scenes.length === 0) {
        res.status(400).json({ error: 'مشاهد الفيديو مطلوبة لبناء ملف الترجمة.' });
        return;
      }
      if (body.scenes.length > 200) {
        res.status(400).json({ error: 'عدد المشاهد أكبر من الحد المسموح لملف ترجمة واحد.' });
        return;
      }
      const scenes = body.scenes.map((raw) => {
        const s = (raw ?? {}) as { text?: unknown; durationSec?: unknown };
        const text = typeof s.text === 'string' ? s.text.slice(0, 2000) : '';
        const durationSec = typeof s.durationSec === 'number' && Number.isFinite(s.durationSec) ? s.durationSec : 5;
        return { text, durationSec };
      });
      if (!scenes.some((s) => s.text.trim())) {
        res.status(400).json({ error: 'لا يوجد نص في المشاهد لبناء الترجمة.' });
        return;
      }
      const result = srtFromScenes(scenes);
      const requested = typeof body.fileName === 'string' ? body.fileName.replace(/[^\w.-]+/g, '_').slice(0, 60) : '';
      registry.touchActivity(auth.uid);
      res.json({
        srt: result.srt,
        fileName: `${requested || 'subtitles'}.srt`,
        segments: result.segments.length,
        totalSec: result.totalSec,
        aiGenerated: false,
        usage: { tokensUsed: 0, estimatedCostUsd: 0 },
      });
    } catch (err) {
      console.error('SRT build error:', err);
      res.status(500).json({ error: publicMessage(err, 'تعذر بناء ملف الترجمة.') });
    }
  });

  // Wikimedia Commons images: CC0 / CC BY only, no figures (metadata filter + vision check + user's explicit pick)
  app.get('/api/commons/search', security.requireAuth(), async (req, res) => {
    try {
      const q = typeof req.query.q === 'string' ? req.query.q : '';
      if (!q.trim()) {
        res.status(400).json({ error: 'اكتب كلمة بحث للصور.' });
        return;
      }
      res.json({ results: await searchCommons(q) });
    } catch (err) {
      res.status(502).json({ error: publicMessage(err, 'تعذر البحث في Wikimedia Commons.') });
    }
  });

  // Book discovery (mandate 8.3): free legal sources only, every result carrying its licence and what it allows.
  // The adapters fetch through the URL guard (https, host allowlist, public DNS only, manual redirects), so a
  // search can never be turned into a request to a local or private address.
  app.get('/api/discovery/search', security.requireAuth(), async (req, res) => {
    try {
      const q = (k: string) => (typeof req.query[k] === 'string' ? String(req.query[k]).slice(0, 120) : undefined);
      const query = { title: q('title'), author: q('author'), subject: q('subject'), language: q('language'), limit: Math.min(Number(req.query.limit) || 10, 20) };
      if (!query.title && !query.author && !query.subject) {
        res.status(400).json({ error: 'اكتب عنواناً أو مؤلفاً أو موضوعاً للبحث.' });
        return;
      }
      const out = await discoverBooks(query);
      res.json(out);
    } catch (err) {
      res.status(502).json({ error: publicMessage(err, 'تعذر البحث في مصادر الكتب.') });
    }
  });

  app.post('/api/commons/import', security.requireAuth(), async (req, res) => {
    try {
      const auth = req.auth!;
      const { title } = req.body as { title?: string };
      if (!title || typeof title !== 'string') {
        res.status(400).json({ error: 'عنوان الصورة مطلوب.' });
        return;
      }
      const dirs = ensureTenantDirectories(dataDir, auth.uid);
      const img = await importCommonsImage({ title, imagesDir: dirs.images });
      registry.registerMediaAsset({
        mediaType: 'images',
        fileName: img.fileName,
        ownerId: auth.uid,
        sizeBytes: fs.statSync(path.join(dirs.images, img.fileName)).size,
      });
      registry.recordOperationalEvent({ uid: auth.uid, type: 'commons_image_imported', details: `${title} (${img.license})` });
      res.json({ imageUrl: `/media/images/${img.fileName}`, ...img });
    } catch (err) {
      res.status(422).json({ error: publicMessage(err, 'تعذر استيراد الصورة.') });
    }
  });

  // Timeline of dated events extracted from the indexed books (quote + page verified in code)
  app.post('/api/library/timeline', security.requireAuth(), async (req, res) => {
    try {
      const auth = req.auth!;
      const { topic, category } = req.body as { topic?: string; category?: string };
      if (!topic || !topic.trim() || topic.length > 200) {
        res.status(400).json({ error: 'اكتب موضوع الخط الزمني (حتى 200 حرف).' });
        return;
      }
      const result = await extractGroundedTimeline({ topic: topic.trim(), ownerId: auth.uid, category, dataDir });
      registry.touchActivity(auth.uid);
      res.json(result);
    } catch (err) {
      console.error('Timeline error:', err);
      res.status(500).json({ error: publicMessage(err, 'تعذر استخراج الخط الزمني.') });
    }
  });

  // Starter library (open classic texts) with per-book licence + attribution
  // The user's own uploaded books, read from the local index on disk. The files and their indexes are the truth on
  // this machine; without this the library list came only from the Firestore mirror, so after a restart a book the
  // owner had uploaded was still on disk but missing from the screen.
  app.get('/api/library/books', security.requireAuth(), async (req, res) => {
    try {
      const list = await loadTenantIndexedBooks(req.auth!.uid, dataDir);
      res.json({
        books: list.map((b) => ({
          id: b.bookId,
          ownerId: b.ownerId,
          title: b.bookTitle,
          author: b.author,
          category: b.category,
          edition: b.edition,
          fileType: b.fileType,
          totalPages: b.totalPages,
          chunksCount: b.chunks.length,
          ocrUsed: b.ocrUsed,
          licence: b.licence,
          sourceUrl: b.sourceUrl,
          sourceName: b.sourceName,
        })),
      });
    } catch (e) {
      console.error('library books list failed:', e);
      res.status(500).json({ error: 'تعذر قراءة قائمة كتبك.' });
    }
  });

  app.get('/api/library/starter', security.requireAuth(), async (_req, res) => {
    res.json({ books: await listStarterBooks(dataDir) });
  });

  // Hybrid RAG search across strictly caller's own tenant directory
  app.post('/api/library/search', security.requireAuth(), async (req, res) => {
    try {
      const auth = req.auth!;
      const { query, category } = req.body as {
        query?: string;
        category?: string;
      };
      if (!query || !query.trim()) {
        res.status(400).json({ error: 'يرجى كتابة سؤال أو موضوع البحث.' });
        return;
      }

      // Strictly use verified uid; ignores any spoofed ownerId and reads ONLY data/tenants/{uid}/indexes
      const scopedOwnerId = auth.uid;
      const indexedCount =
        (await loadTenantIndexedBooks(scopedOwnerId, dataDir)).length +
        (await loadTenantIndexedBooks(STARTER_OWNER_ID, dataDir)).length;
      if (indexedCount === 0) {
        res.json({
          results: [],
          summary: 'مكتبتك المفهرسة فارغة حالياً. ارفع كتاباً واحداً على الأقل لتفعيل البحث الدلالي والتحقق.',
          hasInsufficientEvidence: true,
          usage: { tokensUsed: 0, estimatedCostUsd: 0 },
        });
        return;
      }

      const matches = await hybridSearchLibrary({
        query: query.trim(),
        ownerId: scopedOwnerId,
        category,
        topK: 6,
        dataDir,
      });

      const synthesis = await synthesizeRagAnswer(query.trim(), matches);
      registry.touchActivity(scopedOwnerId);

      res.json({
        results: matches.map((m) => ({
          chunkId: m.chunkId,
          bookId: m.bookId,
          bookTitle: m.bookTitle,
          author: m.author,
          category: m.category,
          edition: m.edition,
          volumeNumber: m.volumeNumber,
          pdfPageNumber: m.pdfPageNumber,
          printedPageNumber: m.printedPageNumber,
          fileUrl: m.fileUrl,
          originalText: m.text,
          matchedHeading: m.matchedHeading ?? null,
          section: m.section ?? null,
          score: Number(m.score.toFixed(3)),
        })),
        summary: synthesis.summary,
        hasInsufficientEvidence: synthesis.hasInsufficientEvidence,
        usage: synthesis.usage,
        // false = the summary line is only a list of matches built by the server, no AI wrote it
        aiGenerated: synthesis.usage.tokensUsed > 0,
      });
    } catch (err) {
      console.error('RAG search error:', err);
      res.status(500).json({
        error: publicMessage(err, 'حدث خطأ أثناء البحث في المكتبة.'),
      });
    }
  });

  // Get story status/ownership check endpoint (strictly tenant-isolated)
  app.get('/api/stories/:storyId', security.requireAuth(), (req, res) => {
    const auth = req.auth!;
    const { storyId } = req.params;
    if (!isValidSafeId(storyId)) {
      res.status(400).json({ error: 'معرّف القصة غير صالح.' });
      return;
    }
    const existing = registry.getStoryOwner(storyId);
    if (!existing) {
      res.status(404).json({ error: 'سجل القصة غير موجود.' });
      return;
    }
    if (existing.ownerId !== auth.uid) {
      res.status(403).json({ error: 'لا تملك صلاحية الاطلاع على قصة أو تقرير عميل آخر.' });
      return;
    }
    res.json({ story: existing });
  });

  // 5-Phase Story Verification against caller's own Islamic Library + Quota check
  app.post('/api/stories/verify', security.requireAuth(), async (req, res) => {
    let reservation: QuotaReservation | null = null;
    try {
      const auth = req.auth!;
      const { title, storyText, storyId } = req.body as {
        title?: string;
        storyText?: unknown;
        storyId?: unknown;
      };
      if (storyId !== undefined && (typeof storyId !== 'string' || !isValidSafeId(storyId))) {
        res.status(400).json({ error: 'معرّف القصة غير صالح.' });
        return;
      }
      if (storyText !== undefined && typeof storyText !== 'string') {
        res.status(400).json({ error: 'نص القصة غير صالح.' });
        return;
      }
      if (!storyId && (!storyText || !storyText.trim())) {
        res.status(400).json({ error: 'يرجى إدخال نص القصة للتحقق منها.' });
        return;
      }

      if (storyId) {
        const existingStory = registry.getStoryOwner(storyId);
        if (
          existingStory &&
          existingStory.ownerId !== auth.uid &&
          auth.role !== 'admin' &&
          auth.role !== 'reviewer'
        ) {
          res.status(403).json({ error: 'لا تملك صلاحية مراجعة أو تعديل قصة عميل آخر.' });
          return;
        }
      }

      // With a storyId the text verified is ALWAYS the stored one; a different client text is refused.
      let verifyText = (storyText ?? '').trim();
      let verifyTitle = typeof title === 'string' ? title.trim() : '';
      let sourceHash = '';
      if (storyId) {
        if (!trustedFs.isConfigured()) throw new FirestoreUnavailableError();
        const loaded = await loadStoryForVerification(trustedFs, auth.uid, storyId, storyText);
        verifyText = loaded.text.trim();
        verifyTitle = loaded.title.trim() || verifyTitle;
        sourceHash = loaded.sourceHash;
      }

      reservation = await registry.acquireQuotaReservation(auth.uid, {
        countField: 'verificationsCount',
        countDelta: 1,
      });

      const scopedOwnerId = auth.uid;
      const safeTitle = verifyTitle || 'قصة للمراجعة والتحقيق';
      const splitRes = await splitStoryIntoEvents(safeTitle, verifyText);

      const eventsWithChunks = await Promise.all(
        splitRes.events.map(async (event) => {
          const chunks = await hybridSearchLibrary({
            query: event,
            ownerId: scopedOwnerId,
            topK: 3,
            dataDir,
          });
          return { event, chunks };
        })
      );

      const verification = await verifyEventsAgainstEvidence(safeTitle, verifyText, eventsWithChunks);
      const totalTokens = splitRes.usage.tokensUsed + verification.usage.tokensUsed;
      const totalCost = Number((splitRes.usage.estimatedCostUsd + verification.usage.estimatedCostUsd).toFixed(6));

      if (storyId) {
        await saveVerificationResult(trustedFs, auth.uid, storyId, sourceHash, verification as never);
        registry.registerStoryOwner({
          storyId,
          ownerId: registry.getStoryOwner(storyId)?.ownerId || auth.uid,
          reviewStatus: 'verified',
        });
      }

      await registry.commitQuotaReservation(reservation);
      registry.recordOperationalEvent({
        uid: auth.uid,
        type: 'story_verified',
        details: safeTitle,
      });

      res.json({
        ...verification,
        usage: { tokensUsed: totalTokens, estimatedCostUsd: totalCost },
      });
    } catch (err) {
      if (reservation) {
        await registry.releaseQuotaReservation(reservation);
      }
      if (respondApprovalError(res, err)) return;
      if (err instanceof QuotaExceededError) {
        res.status(429).json({
          error: err.message,
          code: err.code,
          metric: err.metric,
          limit: err.limit,
          current: err.current,
        });
        return;
      }
      if (req.auth?.uid) {
        registry.recordOperationalEvent({
          uid: req.auth.uid,
          type: 'operation_error',
          details: 'Story verification error',
        });
      }
      console.error('Story verification error:', err);
      res.status(500).json({
        error: publicMessage(err, 'حدث خطأ أثناء مراجعة القصة والتحقق من مصادرها.'),
      });
    }
  });

  // Reviewer/Admin scholarly approval audit endpoint
  app.post(
    '/api/stories/review-decision',
    security.requireAuth(),
    security.requireRole('admin', 'reviewer'),
    async (req, res) => {
      const auth = req.auth!;
      const { storyId, decision, note } = req.body as {
        storyId?: string;
        decision?: 'approved' | 'rejected';
        note?: string;
      };

      if (!isValidSafeId(storyId)) {
        res.status(400).json({ error: 'معرّف القصة غير صالح.' });
        return;
      }
      if (decision !== 'approved' && decision !== 'rejected') {
        res.status(400).json({ error: 'قرار المراجعة غير صالح.' });
        return;
      }
      try {
        const result = await applyReviewDecision(
          trustedFs,
          { uid: auth.uid, role: auth.role, email: auth.email },
          storyId,
          decision,
          typeof note === 'string' ? note : undefined
        );
        registry.registerStoryOwner({
          storyId,
          ownerId: result.ownerId,
          reviewStatus: decision,
          approvedBy: auth.uid,
        });
        res.json({ ok: true, approvalId: result.approvalId });
      } catch (err) {
        if (respondApprovalError(res, err)) return;
        console.error('Review decision error:', err);
        res.status(500).json({ error: 'تعذر تسجيل قرار المراجعة.' });
      }
    }
  );

  // Grounded Story Generation from caller's own uploaded books + Quota check
  app.post('/api/stories/generate', security.requireAuth(), async (req, res) => {
    let reservation: QuotaReservation | null = null;
    try {
      const auth = req.auth!;
      const { prompt, category, targetDurationSec } = req.body as {
        prompt?: string;
        category?: string;
        targetDurationSec?: number;
      };

      if (!prompt || !prompt.trim()) {
        res.status(400).json({ error: 'يرجى كتابة موضوع القصة المطلوبة.' });
        return;
      }

      reservation = await registry.acquireQuotaReservation(auth.uid, {
        countField: 'storiesCount',
        countDelta: 1,
      });

      const matches = await hybridSearchLibrary({
        query: prompt.trim(),
        ownerId: auth.uid,
        topK: 8,
        dataDir,
      });

      // Demo mode without a key only: real passages with real citations, no AI call. With a key, the real path runs.
      const demoStory = isDemoMode() && !process.env.GEMINI_API_KEY ? buildDemoStory(prompt.trim(), matches) : null;
      const result =
        demoStory ??
        (await generateGroundedStory(
          prompt.trim(),
          category || 'قصص الصحابة',
          Math.max(30, Math.min(600, Number(targetDurationSec) || 180)),
          matches
        ));

      await registry.commitQuotaReservation(reservation);
      registry.recordOperationalEvent({
        uid: auth.uid,
        type: 'story_created',
        details: prompt.trim().slice(0, 120),
      });
      res.json(result);
    } catch (err) {
      if (reservation) {
        await registry.releaseQuotaReservation(reservation);
      }
      if (err instanceof QuotaExceededError) {
        res.status(429).json({
          error: err.message,
          code: err.code,
          metric: err.metric,
          limit: err.limit,
          current: err.current,
        });
        return;
      }
      if (req.auth?.uid) {
        registry.recordOperationalEvent({
          uid: req.auth.uid,
          type: 'operation_error',
          details: 'Story generation error',
        });
      }
      console.error('Story generation error:', err);
      res.status(500).json({
        error: publicMessage(err, 'حدث خطأ أثناء إنشاء القصة من المصادر.'),
      });
    }
  });

  // Generate Storyboard Scenes for Video / Infographic Studio
  app.post('/api/studio/scenes', security.requireAuth(), async (req, res) => {
    let reservation: QuotaReservation | null = null;
    try {
      const auth = req.auth!;
      const { projectId, storyId, title, storyText, mode, durationSec, detailLevel, referencesText } = req.body as {
        projectId?: string;
        storyId?: string;
        title?: string;
        storyText?: string;
        mode?: 'whiteboard' | 'infographic' | 'storytelling';
        durationSec?: number;
        detailLevel?: 'concise' | 'balanced' | 'detailed';
        referencesText?: string;
      };

      if (!storyText || !storyText.trim()) {
        res.status(400).json({ error: 'نص القصة مطلوب لإنشاء المشاهد.' });
        return;
      }

      let isNewProject = true;
      if (projectId) {
        if (!isValidSafeId(projectId)) {
          res.status(400).json({ error: 'معرّف المشروع غير صالح.' });
          return;
        }
        const existingProj = registry.getProjectOwner(projectId);
        if (existingProj && existingProj.ownerId !== auth.uid) {
          res.status(403).json({ error: 'لا تملك صلاحية تعديل مشروع فيديو خاص بعميل آخر.' });
          return;
        }
        isNewProject = !existingProj;
      }

      reservation = await registry.acquireQuotaReservation(auth.uid, {
        countField: isNewProject ? 'videoProjectsCount' : undefined,
        countDelta: isNewProject ? 1 : 0,
      });

      const result = await generateStoryboardScenes({
        title: title?.trim() || 'حكاية من نور',
        storyText: storyText.trim(),
        mode: mode || 'whiteboard',
        durationSec: Math.max(30, Math.min(600, Number(durationSec) || 180)),
        detailLevel: detailLevel || 'balanced',
        referencesText: referencesText || '',
      });

      if (projectId) {
        registry.registerProjectOwner(projectId, auth.uid, isValidSafeId(storyId) ? storyId : undefined);
      }

      await registry.commitQuotaReservation(reservation);
      if (isNewProject) {
        registry.recordOperationalEvent({
          uid: auth.uid,
          type: 'video_project_created',
          details: title?.trim() || projectId || 'مشروع فيديو',
        });
      }
      res.json(result);
    } catch (err) {
      if (reservation) {
        await registry.releaseQuotaReservation(reservation);
      }
      if (err instanceof QuotaExceededError) {
        res.status(429).json({
          error: err.message,
          code: err.code,
          metric: err.metric,
          limit: err.limit,
          current: err.current,
        });
        return;
      }
      console.error('Storyboard error:', err);
      res.status(500).json({
        error: publicMessage(err, 'تعذر تقسيم القصة إلى مشاهد بصرية.'),
      });
    }
  });

  // Generate Arabic Fusha TTS Audio (WAV) bound to verified uid inside tenant/audio/
  app.post('/api/studio/tts', security.requireAuth(), async (req, res) => {
    let preReservation: QuotaReservation | null = null;
    try {
      const auth = req.auth!;
      const { text, voiceName, voiceSpeed } = req.body as {
        text?: string;
        voiceName?: string;
        voiceSpeed?: number;
      };

      if (!text || !text.trim()) {
        res.status(400).json({ error: 'النص الصوتي مطلوب.' });
        return;
      }

      preReservation = await registry.acquireQuotaReservation(auth.uid, {
        bytesDelta: 4096,
      });

      const speedNum = Number(voiceSpeed) || 1;
      const speedLabel = speedNum < 0.9 ? 'slow, measured' : speedNum > 1.1 ? 'slightly brisk' : 'natural steady';

      const wavBuffer = await generateArabicSpeechWav(text.trim(), voiceName || 'Charon', speedLabel);
      await registry.releaseQuotaReservation(preReservation);
      preReservation = await registry.acquireQuotaReservation(auth.uid, {
        bytesDelta: wavBuffer.length,
      });

      const tenantDirs = registry.getTenantDirs(auth.uid);
      const fileName = `tts_${Date.now()}_${Math.random().toString(36).slice(2, 7)}.wav`;
      const filePath = path.join(tenantDirs.audio, fileName);
      writeFileAtomic(filePath, wavBuffer);

      registry.registerMediaAsset({
        mediaType: 'audio',
        fileName,
        ownerId: auth.uid,
        sizeBytes: wavBuffer.length,
      });

      await registry.commitQuotaReservation(preReservation);

      res.json({
        audioUrl: `/media/audio/${fileName}`,
        sizeBytes: wavBuffer.length,
      });
    } catch (err) {
      if (preReservation) {
        await registry.releaseQuotaReservation(preReservation);
      }
      if (err instanceof QuotaExceededError) {
        res.status(429).json({
          error: err.message,
          code: err.code,
          metric: err.metric,
          limit: err.limit,
          current: err.current,
        });
        return;
      }
      console.error('TTS error:', err);
      res.status(500).json({
        error: publicMessage(err, 'تعذر توليد التعليق الصوتي.'),
      });
    }
  });

  // Upload external voiceover audio file bound to verified uid inside tenant/audio/
  app.post('/api/studio/upload-audio', security.requireAuth(), uploadPreflight(30 * 1024 * 1024), runUpload(audioUpload.single('audio')), async (req, res) => {
    const auth = req.auth!;
    if (!req.file) {
      res.status(400).json({ error: 'يرجى اختيار ملف صوتي صالح.' });
      return;
    }
    try {
      await inspectAudioFile(req.file.path);
    } catch (e) {
      if (fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);
      if (e instanceof UploadRejected) {
        res.status(e.status).json({ error: e.message, code: e.code });
        return;
      }
      res.status(500).json({ error: 'تعذر فحص الملف الصوتي.' });
      return;
    }

    let reservation: QuotaReservation | null = null;
    try {
      reservation = await registry.acquireQuotaReservation(auth.uid, {
        bytesDelta: req.file.size,
        bytesAlreadyOnDisk: true,
      });

      registry.registerMediaAsset({
        mediaType: 'audio',
        fileName: req.file.filename,
        ownerId: auth.uid,
        sizeBytes: req.file.size,
      });

      await registry.commitQuotaReservation(reservation);

      res.json({
        audioUrl: `/media/audio/${req.file.filename}`,
        fileName: req.file.originalname,
        sizeBytes: req.file.size,
      });
    } catch (err) {
      if (req.file?.path && fs.existsSync(req.file.path)) {
        fs.unlinkSync(req.file.path);
      }
      if (reservation) {
        await registry.releaseQuotaReservation(reservation);
      }
      if (err instanceof QuotaExceededError) {
        res.status(429).json({
          error: err.message,
          code: err.code,
          metric: err.metric,
          limit: err.limit,
          current: err.current,
        });
        return;
      }
      res.status(500).json({ error: 'تعذر حفظ الملف الصوتي.' });
    }
  });

  // Export real MP4 video using FFmpeg inside tenant/videos/ + atomic export quota check
  /** Most frames one approval request may carry: the export path caps scenes at 40, so a full review fits in two. */
  const APPROVE_FRAME_BATCH_MAX = 24;
  // Trusted image approval: the browser sends a rendered frame, the server inspects the real bytes, scans them for
  // figures (fail closed) and returns a signed approval bound to this user and these exact bytes.
  const scanGuard =
    options?.scanGuard ??
    createScanGuard({
      store: trustedFs,
      record: (uid, kind, details) => registry.recordOperationalEvent({ uid, type: kind, details }),
    });
  app.get('/api/studio/scan-usage', security.requireAuth(), async (req, res) => {
    res.json(await scanGuard.usage(req.auth!.uid));
  });

  app.post('/api/studio/approve-frame', security.requireAuth(), async (req, res) => {
    try {
      const auth = req.auth!;
      const body = req.body as {
        pngDataUrl?: unknown;
        attestation?: Partial<OwnerAttestation> & { hasImportedImage?: boolean };
        frames?: unknown;
      };
      // The studio draws every scene before it exports, so one review is one user action. The guard below counts
      // requests, not frames, and a per-frame loop spent a twenty-plate book's whole allowance and left nothing for a
      // retry. A batch request is charged once. The single-frame shape keeps working exactly as before.
      type FrameIn = { pngDataUrl?: unknown; attestation?: Partial<OwnerAttestation> & { hasImportedImage?: boolean } };
      const batch: FrameIn[] = Array.isArray(body.frames)
        ? (body.frames as unknown[]).filter((f): f is FrameIn => !!f && typeof f === 'object').slice(0, APPROVE_FRAME_BATCH_MAX)
        : [{ pngDataUrl: body.pngDataUrl, attestation: body.attestation }];
      if (batch.length === 0) throw new ImageApprovalError(400, 'لا توجد لوحات لاعتمادها.', 'NO_FRAMES');
      // Cheap per-UID request limit first, before decoding with ffmpeg: one unit per request, whatever it carries.
      await scanGuard.rate(auth.uid);

      const approveOne = async (frame: FrameIn) => {
        const img = await inspectImageDataUrl(frame.pngDataUrl);
        // A review covers only a frame that was actually rendered and looked at: the request must name this frame's
        // hash among the reviewed ones, carry the owner's delegation reference, and declare no imported image.
        const att: OwnerAttestation | null = (() => {
          const attestation = frame.attestation;
          if (!attestation || attestation.noImportedImage !== true || attestation.hasImportedImage === true) return null;
          const scenes = Array.isArray(attestation.sceneNumbers)
            ? attestation.sceneNumbers.filter((n): n is number => Number.isInteger(n) && n > 0).slice(0, 40)
            : [];
          const hashes = Array.isArray(attestation.reviewedFrameHashes)
            ? attestation.reviewedFrameHashes
                .filter((h): h is string => typeof h === 'string' && /^[0-9a-f]{64}$/.test(h))
                .slice(0, 200)
            : [];
          const ref = typeof attestation.ownerInstructionRef === 'string' ? attestation.ownerInstructionRef.trim() : '';
          if (scenes.length === 0 || hashes.length === 0 || ref.length < 12) return null;
          if (!hashes.includes(img.sha256)) return null;
          return { noImportedImage: true, sceneNumbers: scenes, reviewedFrameHashes: hashes, ownerInstructionRef: ref };
        })();
        try {
          const approved = await scanAndApprove(img, auth.uid, 'canvas-frame', options?.imageScanner, process.env, scanGuard);
          registry.recordOperationalEvent({ uid: auth.uid, type: 'image_approved', details: approved.sha256.slice(0, 16) });
          return { approvalToken: approved.token, expiresAt: approved.expiresAt, sha256: approved.sha256 };
        } catch (e) {
          // The scan could not run (no vision provider under the zero-cost lock). An owner attestation covers ONLY
          // frames drawn by the app with no imported image, is recorded, and is off unless the owner turned it on.
          const scanFailed = e instanceof ImageApprovalError && e.code === 'IMAGE_SCAN_FAILED';
          if (!scanFailed) throw e;
          if (!att) {
            // The scan cannot run and this frame carries no valid review record: refuse with the reason, never a bare 422.
            throw new ImageApprovalError(
              422,
              'هذه اللوحة لم تُراجع قبل التصدير. المشاهد التي يرسمها البرنامج (نص وأشكال بدون صورة مستوردة) تُراجع لوحة لوحة، ثم تُصدَّر؛ وأي مشهد فيه صورة مستوردة يظل محتاجاً فحص الرؤية.',
              'IMAGE_SCAN_FAILED'
            );
          }
          if (!ownerAttestationEnabled()) throw e;
          const attested = issueAttestedApproval(img, auth.uid, 'canvas-frame', att);
          registry.recordOperationalEvent({
            uid: auth.uid,
            type: 'image_attested',
            details: `review confirmed by user ${auth.uid} in the studio; rule from owner message ${att.ownerInstructionRef}; scenes ${att.sceneNumbers.join(',')}; frames ${att.reviewedFrameHashes.length}; sha ${img.sha256.slice(0, 16)}; at ${new Date().toISOString()}`,
          });
          return { approvalToken: attested.token, expiresAt: attested.expiresAt, sha256: img.sha256, attested: true, attestedScenes: att.sceneNumbers };
        }
      };

      const approvals: Array<Record<string, unknown>> = [];
      for (const [i, frame] of batch.entries()) {
        try {
          approvals.push(await approveOne(frame));
        } catch (e) {
          // Name the frame that failed, so a batch refusal says which plate to look at.
          if (batch.length > 1 && e instanceof ImageApprovalError) {
            throw new ImageApprovalError(e.status, `اللوحة رقم ${i + 1}: ${e.message}`, e.code, e.retryAfterSec);
          }
          throw e;
        }
      }
      if (Array.isArray(body.frames)) {
        res.json({ approvals });
        return;
      }
      res.json(approvals[0]);
    } catch (err) {
      if (err instanceof ImageApprovalError) {
        if (req.auth?.uid && err.code === 'IMAGE_SCAN_FAILED') {
          registry.recordOperationalEvent({ uid: req.auth.uid, type: 'image_rejected', details: err.code });
          // Say why export cannot run, in plain Arabic, instead of a bare scan refusal.
          res.status(422).json({ error: DEPICTION_SCAN_UNAVAILABLE_MESSAGE, code: err.code });
          return;
        }
        if (err.retryAfterSec) res.setHeader('Retry-After', String(err.retryAfterSec));
        res.status(err.status).json({ error: err.message, code: err.code });
        return;
      }
      if (err instanceof ScanGuardError) {
        if (err.retryAfterSec) res.setHeader('Retry-After', String(err.retryAfterSec));
        res.status(err.status).json({ error: err.message, code: err.code });
        return;
      }
      console.error('Frame approval error:', err);
      res.status(500).json({ error: 'تعذر فحص الصورة.' });
    }
  });

  // Local render: cards, voice, captions and assembly with free tools, no cloud and no key. The capability probe is
  // what the studio asks before it shows the button, and a missing piece is named in Arabic instead of falling back
  // to a locked service.
  app.get('/api/studio/local-render/capabilities', security.requireAuth(), async (_req, res) => {
    const caps = await probeLocalRender();
    res.json({ ...caps, message: caps.ok ? null : localMissingMessage(caps.missing) });
  });

  app.post('/api/studio/local-render', security.requireAuth(), async (req, res) => {
    try {
      const auth = req.auth!;
      const body = (req.body ?? {}) as { projectId?: unknown; width?: unknown; height?: unknown; fps?: unknown; voice?: unknown; scenes?: unknown };
      const scenes = Array.isArray(body.scenes) ? (body.scenes as Array<Record<string, unknown>>) : [];
      if (scenes.length === 0) {
        res.status(400).json({ error: 'لا توجد مشاهد للتوليد المحلي.' });
        return;
      }
      const num = (v: unknown, d: number, lo: number, hi: number) => {
        const n = typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : d;
        return Math.min(hi, Math.max(lo, n));
      };
      const result = await renderLocalVideo({
        ownerId: auth.uid,
        projectId: typeof body.projectId === 'string' && body.projectId.trim() ? body.projectId.trim() : `local_${Date.now()}`,
        scenes,
        width: num(body.width, 1280, 64, 1920),
        height: num(body.height, 720, 64, 1920),
        fps: num(body.fps, 24, 12, 60),
        voice: typeof body.voice === 'string' && body.voice.trim() ? body.voice.trim() : undefined,
      });
      res.json(result);
    } catch (e) {
      if (e instanceof LocalStepMissingError) {
        res.status(503).json({ error: e.message, code: 'LOCAL_STEP_MISSING', missing: e.missing });
        return;
      }
      console.error('local render failed:', e);
      res.status(500).json({ error: 'تعذر التوليد المحلي. تفاصيل الخطوة في سجل الخادم.' });
    }
  });

  app.post('/api/studio/export-mp4', security.requireAuth(), async (req, res) => {
    let reservation: QuotaReservation | null = null;
    try {
      const auth = req.auth!;
      const { projectId, storyId, width, height, scenes, customAudioUrl, burnCaptions, reveal, kenBurns, reviewSet } = req.body as {
        projectId?: string;
        storyId?: string;
        width?: number;
        height?: number;
        scenes?: Array<{
          pngDataUrl: string;
          durationSec: number;
          audioUrl?: string;
          captionText?: string;
          approvalToken?: string;
          hasImportedImage?: boolean;
        }>;
        customAudioUrl?: string;
        burnCaptions?: boolean;
        reveal?: boolean;
        kenBurns?: boolean;
        /** Digest of the review the client believes it approved; a token from another review set is refused. */
        reviewSet?: string;
      };

      const expectedReviewSet = typeof reviewSet === 'string' && /^[0-9a-f]{64}$/.test(reviewSet) ? reviewSet : undefined;

      if (!scenes || scenes.length === 0) {
        res.status(400).json({ error: 'لا توجد مشاهد للتصدير.' });
        return;
      }

      let dims: { width: number; height: number };
      try {
        dims = validateExportParams({ width, height, scenes });
      } catch (validationErr) {
        res.status(400).json({ error: (validationErr as Error).message });
        return;
      }

      // Depiction policy: every frame needs a server-issued approval for exactly these bytes and this user.
      for (const [i, sc] of scenes.entries()) {
        const body = Buffer.from(String(sc.pngDataUrl).replace(/^data:image\/\w+;base64,/, ''), 'base64');
        const check = verifyApproval(sc.approvalToken, body, auth.uid, process.env, Date.now(), expectedReviewSet);
        if (check.ok && sc.hasImportedImage === true) {
          // A reviewed frame never stands for a scene that carries an imported image: that one keeps the mandatory scan.
          res.status(403).json({
            error: `المشهد رقم ${i + 1} يحتوي صورة مستوردة، فلا يكفيه الإقرار: يحتاج فحص الرؤية.`,
            code: 'IMAGE_IMPORTED_NEEDS_SCAN',
          });
          return;
        }
        if (!check.ok) {
          res.status(403).json({
            error: `صورة المشهد رقم ${i + 1} غير معتمدة أو تغيّرت بعد اعتمادها. اعتمد الصور أولاً.`,
            code: 'IMAGE_NOT_APPROVED',
            reason: check.reason,
          });
          return;
        }
      }

      const safeProjectId = projectId?.trim() || `proj_${Date.now()}`;
      if (!isValidSafeId(safeProjectId)) {
        res.status(400).json({ error: 'معرّف مشروع الفيديو غير صالح.' });
        return;
      }

      const existingProj = registry.getProjectOwner(safeProjectId);
      if (existingProj && existingProj.ownerId !== auth.uid) {
        res.status(403).json({ error: 'لا تملك صلاحية التصدير على مشروع فيديو مملوك لعميل آخر.' });
        return;
      }

      if (customAudioUrl) {
        const parsed = security.parseMediaUrlParts(customAudioUrl);
        if (!parsed || parsed.mediaType !== 'audio' || !security.assertMediaOwnership('audio', parsed.fileName, auth)) {
          res.status(403).json({ error: 'لا تملك صلاحية استخدام هذا الملف الصوتي في التصدير.' });
          return;
        }
      }

      for (const sc of scenes) {
        if (sc.audioUrl) {
          const parsed = security.parseMediaUrlParts(sc.audioUrl);
          if (!parsed || parsed.mediaType !== 'audio' || !security.assertMediaOwnership('audio', parsed.fileName, auth)) {
            res.status(403).json({ error: 'أحد مقاطع الصوت المرفقة مملوك لعميل آخر أو غير مصرح به.' });
            return;
          }
        }
      }

      const ownerId = auth.uid;
      reservation = await registry.acquireQuotaReservation(ownerId, {
        countField: 'exportsCount',
        countDelta: 1,
        bytesDelta: 4096,
      });

      const abort = new AbortController();
      res.on('close', () => {
        if (!res.writableEnded) abort.abort();
      });
      const result = await withExportSlot(() =>
        exportScenesToMp4({
          signal: abort.signal,
          ownerId,
          projectId: safeProjectId,
          width: dims.width,
          height: dims.height,
          scenes,
          customAudioUrl,
          burnCaptions: burnCaptions === true,
          reveal: reveal === true,
          kenBurns: kenBurns === true,
          dataDir,
        })
      , ownerId);

      registry.registerProjectOwner(safeProjectId, ownerId, isValidSafeId(storyId) ? storyId : undefined);
      registry.registerMediaAsset({
        mediaType: 'videos',
        fileName: result.fileName,
        ownerId,
        projectId: safeProjectId,
        sizeBytes: result.sizeBytes,
      });

      await registry.commitQuotaReservation(reservation);
      registry.recordOperationalEvent({
        uid: ownerId,
        type: 'export_succeeded',
        details: `${safeProjectId} (${result.sizeBytes} bytes)`,
      });
      res.json(result);
    } catch (err) {
      if (reservation) {
        await registry.releaseQuotaReservation(reservation);
      }
      if (err instanceof QuotaExceededError) {
        if (req.auth?.uid) {
          registry.recordOperationalEvent({
            uid: req.auth.uid,
            type: 'export_failed',
            details: `Quota exceeded (${err.metric})`,
          });
        }
        res.status(429).json({
          error: err.message,
          code: err.code,
          metric: err.metric,
          limit: err.limit,
          current: err.current,
        });
        return;
      }
      if (req.auth?.uid) {
        registry.recordOperationalEvent({
          uid: req.auth.uid,
          type: 'export_failed',
          details: 'MP4 export error',
        });
      }
      console.error('MP4 export error:', err);
      const st = (err as { status?: number }).status;
      const errCode = (err as { code?: string }).code;
      res.status(st === 503 || st === 429 ? st : 500).json({
        error: publicMessage(err, 'تعذر تصدير الفيديو بصيغة MP4.'),
        ...(typeof errCode === 'string' ? { code: errCode } : {}),
      });
    }
  });

  // Admin endpoints (strictly protected by admin role on server; isolated from Admin's own personal workspace)
  app.get('/api/admin/dashboard', security.requireAuth(), security.requireRole('admin'), (req, res) => {
    const rawRange = req.query.range;
    const range: 'daily' | 'weekly' | 'monthly' =
      rawRange === 'weekly' || rawRange === 'monthly' ? rawRange : 'daily';
    const summary = registry.buildAdminDashboardSummary(range);
    res.json(summary);
  });

  app.get('/api/admin/ai-local', security.requireAuth(), security.requireRole('admin'), async (_req, res) => {
    const device = deviceCapabilities();
    res.json({ device, tiers: AI_TIERS, recommended: recommendTier(device.totalMemoryMB), concurrencyLimit: concurrencyLimit(device.totalMemoryMB, device.cpuCores), ollama: await detectOllama({ totalMemoryMB: device.totalMemoryMB }), disk: { modelsDir: ollamaModelsDir(), freeBytes: freeDiskBytes(ollamaModelsDir()) }, maxModelBytes: MAX_MODEL_BYTES, assumes: 'CPU فقط؛ لا يُفحص أي GPU' });
  });
  const modelErr = (res: express.Response, e: unknown) => {
    if (e instanceof ModelError) return res.status(e.status).json({ error: e.message });
    return res.status(500).json({ error: 'خطأ غير متوقع' });
  };
  // Owner-pressed only. Nothing here is called by any other code path.
  app.post('/api/admin/ai-local/size', security.requireAuth(), security.requireRole('admin'), async (req, res) => {
    try { const name = String(req.body?.name ?? ''); const sizeBytes = await lookupModelSize(name); res.json({ name, sizeBytes, freeBytes: freeDiskBytes(ollamaModelsDir()), tooLarge: sizeBytes > MAX_MODEL_BYTES }); } catch (e) { modelErr(res, e); }
  });
  app.post('/api/admin/ai-local/pull', security.requireAuth(), security.requireRole('admin'), async (req, res) => {
    try { res.json(await pullModel({ name: String(req.body?.name ?? ''), confirmedSizeBytes: Number(req.body?.confirmedSizeBytes) })); } catch (e) { modelErr(res, e); }
  });
  app.post('/api/admin/ai-local/delete', security.requireAuth(), security.requireRole('admin'), async (req, res) => {
    try { res.json(await deleteModel({ name: String(req.body?.name ?? '') })); } catch (e) { modelErr(res, e); }
  });
  app.get('/api/admin/ai-status', security.requireAuth(), security.requireRole('admin'), (_req, res) => { res.json(aiStatus()); });
  app.get('/api/admin/content-summary', security.requireAuth(), security.requireRole('admin'), (_req, res) => { res.json(buildContentSummary(sharing, encyclopedia, academy)); });
  // Services status for the admin dashboard (mandate 16): honest facts, display only; nothing here changes config.
  let ffmpegCache: { at: number; available: boolean } | null = null;
  app.get('/api/admin/services', security.requireAuth(), security.requireRole('admin'), async (_req, res) => {
    let dataDirWritable = false;
    try { fs.writeFileSync(path.join(dataDir, '.probe'), 'ok'); fs.rmSync(path.join(dataDir, '.probe'), { force: true }); dataDirWritable = true; } catch { dataDirWritable = false; }
    if (!ffmpegCache || Date.now() - ffmpegCache.at > 60_000) {
      let available = false;
      try { const r = spawnSync('ffmpeg', ['-version'], { timeout: 5000 }); available = r.status === 0; } catch { available = false; }
      ffmpegCache = { at: Date.now(), available };
    }
    let starterReady = 0, starterTotal = 0;
    try { const books = await listStarterBooks(dataDir); starterTotal = books.length; starterReady = books.filter((b) => b.ready).length; } catch { /* counts stay 0 */ }
    res.json({
      server: { uptimeSec: Math.round(process.uptime()), node: process.version, platform: process.platform, memoryRssMB: Math.round(process.memoryUsage().rss / 1024 / 1024) },
      dataDir: { writable: dataDirWritable, freeBytes: freeDiskBytes(dataDir) },
      registry: { mode: 'local-json', firestoreMirrorConfigured: trustedFs.isConfigured() },
      export: { zeroCostLocked: isZeroCostLocked(), ffmpegAvailable: ffmpegCache.available },
      indexing: { starterBooksReady: starterReady, starterBooksTotal: starterTotal },
    });
  });
  app.get('/api/admin/zero-cost', security.requireAuth(), security.requireRole('admin'), (_req, res) => {
    res.json(zeroCostStatus());
  });
  app.get('/api/admin/plan-templates', security.requireAuth(), security.requireRole('admin'), (_req, res) => {
    res.json({ templates: registry.listPlanTemplates() });
  });

  app.post('/api/admin/plan-templates/:tier', security.requireAuth(), security.requireRole('admin'), (req, res) => {
    const auth = req.auth!;
    const { tier } = req.params;
    if (tier !== 'free' && tier !== 'future') {
      res.status(400).json({ error: 'قالب الخطة يجب أن يكون free أو future.' });
      return;
    }

    const body = (req.body || {}) as {
      nameAr?: string;
      descriptionAr?: string;
      quotaLimits?: Partial<TenantQuotaLimits>;
      applyToExistingTierTenants?: boolean;
    };

    const result = registry.updatePlanTemplate(tier, {
      nameAr: body.nameAr,
      descriptionAr: body.descriptionAr,
      quotaLimits: body.quotaLimits,
      updatedBy: auth.email || auth.uid,
      applyToExistingTierTenants: Boolean(body.applyToExistingTierTenants),
    });

    registry.logAdminAccess({
      adminUid: auth.uid,
      adminEmail: auth.email,
      actorName: auth.displayName,
      action: 'UPDATE_PLAN_TEMPLATE',
      targetTenantUid: `template:${tier}`,
      oldValue: {
        nameAr: result.previous.nameAr,
        quotaLimits: result.previous.quotaLimits,
      },
      newValue: {
        nameAr: result.updated.nameAr,
        quotaLimits: result.updated.quotaLimits,
        appliedToTenants: result.updatedTenantsCount,
      },
      details: `tier=${tier}, synced=${result.updatedTenantsCount}`,
    });

    res.json({
      ok: true,
      template: result.updated,
      updatedTenantsCount: result.updatedTenantsCount,
    });
  });

  app.get('/api/admin/alerts', security.requireAuth(), security.requireRole('admin'), (_req, res) => {
    const alerts = registry.getAdminAlerts();
    const quarantinedFiles = registry.getQuarantinedLegacyFiles();
    res.json({
      alerts,
      quarantinedFiles,
      counts: {
        total: alerts.length,
        critical: alerts.filter((a) => a.severity === 'critical').length,
        warning: alerts.filter((a) => a.severity === 'warning').length,
        info: alerts.filter((a) => a.severity === 'info').length,
      },
    });
  });

  app.post('/api/admin/content-audit', security.requireAuth(), security.requireRole('admin'), async (req, res) => {
    const auth = req.auth!;
    const { targetType, targetId, ownerUid, decision, oldStatus } = req.body as {
      targetType?: 'story' | 'post' | 'video';
      targetId?: string;
      ownerUid?: string;
      decision?: string;
      oldStatus?: string;
    };
    if (!targetId || !isValidSafeId(targetId) || !ownerUid || !isValidSafeId(ownerUid) || !decision) {
      res.status(400).json({ error: 'بيانات تدقيق المحتوى غير مكتملة.' });
      return;
    }

    if (targetType === 'story' && (decision === 'approved' || decision === 'rejected')) {
      try {
        const result = await applyReviewDecision(
          trustedFs,
          { uid: auth.uid, role: auth.role, email: auth.email },
          targetId,
          decision
        );
        registry.registerStoryOwner({
          storyId: targetId,
          ownerId: result.ownerId,
          reviewStatus: decision,
          approvedBy: auth.uid,
        });
      } catch (err) {
        if (respondApprovalError(res, err)) return;
        console.error('Content audit decision error:', err);
        res.status(500).json({ error: 'تعذر تسجيل قرار المراجعة.' });
        return;
      }
    }

    const ownerTenant = registry.getTenant(ownerUid);
    const entry = registry.logAdminAccess({
      adminUid: auth.uid,
      adminEmail: auth.email,
      actorName: auth.displayName,
      action: 'ADMIN_MODERATE_CONTENT',
      targetTenantUid: ownerUid,
      targetTenantEmail: ownerTenant?.email,
      oldValue: { targetType: targetType || 'story', targetId, status: oldStatus || 'unknown' },
      newValue: { targetType: targetType || 'story', targetId, status: decision },
      details: `${targetType || 'story'}:${targetId} -> ${decision}`,
    });

    res.json({ ok: true, auditLog: entry });
  });

  app.get('/api/admin/tenants', security.requireAuth(), security.requireRole('admin'), (_req, res) => {
    const events = registry.listOperationalEvents({ limit: 500 });
    const recentCutoffMs = Date.now() - 7 * 24 * 60 * 60 * 1000;

    const tenants = registry.listTenants().map((t) => {
      const reconciled = registry.reconcileTenantUsage(t.uid) ?? t;
      const diskUsage = registry.computeTenantDiskUsage(t.uid);
      const quotaPercentages = computeQuotaPercentages(
        reconciled.quotaLimits,
        reconciled.usageCounters,
        diskUsage.totalBytes
      );
      const recentFailuresCount = events.filter(
        (e) =>
          e.uid === t.uid &&
          (e.type === 'upload_failed' || e.type === 'export_failed' || e.type === 'operation_error') &&
          Date.parse(e.createdAt) >= recentCutoffMs
      ).length;

      return {
        ...reconciled,
        diskUsage,
        quotaPercentages,
        recentFailuresCount,
      };
    });
    res.json({ tenants });
  });

  app.get(
    '/api/admin/tenants/:uid/overview',
    security.requireAuth(),
    security.requireRole('admin'),
    async (req, res) => {
      const auth = req.auth!;
      const { uid } = req.params;
      if (!isValidSafeId(uid)) {
        res.status(400).json({ error: 'معرّف العميل غير صالح.' });
        return;
      }
      const tenant = registry.reconcileTenantUsage(uid) ?? registry.getTenant(uid);
      if (!tenant) {
        res.status(404).json({ error: 'العميل غير مسجل.' });
        return;
      }

      registry.logAdminAccess({
        adminUid: auth.uid,
        adminEmail: auth.email,
        actorName: auth.displayName,
        action: 'SUPPORT_INSPECT_TENANT',
        targetTenantUid: uid,
        targetTenantEmail: tenant.email,
        details: `Admin inspected workspace overview for tenant ${uid}`,
      });

      const books = (await loadTenantIndexedBooks(uid, dataDir)).map((b) => ({
        bookId: b.bookId,
        title: b.bookTitle,
        author: b.author,
        category: b.category,
        totalPages: b.totalPages,
        chunksCount: b.chunks.length,
        fileUrl: b.fileUrl,
      }));
      const projects = registry.listProjectsForTenant(uid);
      const stories = registry.listStoriesForTenant(uid);
      const diskUsage = registry.computeTenantDiskUsage(uid);
      const quotaPercentages = computeQuotaPercentages(
        tenant.quotaLimits,
        tenant.usageCounters,
        diskUsage.totalBytes
      );
      const recentEvents = registry.listOperationalEvents({ uid, limit: 40 });

      res.json({
        tenant,
        diskUsage,
        quotaPercentages,
        recentEvents,
        books,
        projects,
        stories,
      });
    }
  );

  app.get('/api/admin/audit-logs', security.requireAuth(), security.requireRole('admin'), (req, res) => {
    const targetTenantUid = typeof req.query.uid === 'string' && isValidSafeId(req.query.uid) ? req.query.uid : undefined;
    const action = typeof req.query.action === 'string' && req.query.action.trim() ? req.query.action.trim() : undefined;
    res.json({ logs: registry.listAdminAuditLogs({ targetTenantUid, action }) });
  });

  // Strict immutability: nobody (not even clients or admins) can modify or delete audit logs via API
  const rejectAuditMutation = (_req: express.Request, res: express.Response) => {
    res.status(403).json({
      error: 'سجل التدقيق محمي وغير قابل للتعديل أو الحذف لضمان نزاهة المراجعة.',
    });
  };
  app.delete('/api/admin/audit-logs', security.requireAuth(), rejectAuditMutation);
  app.delete('/api/admin/audit-logs/:id', security.requireAuth(), rejectAuditMutation);
  app.patch('/api/admin/audit-logs/:id', security.requireAuth(), rejectAuditMutation);
  app.put('/api/admin/audit-logs/:id', security.requireAuth(), rejectAuditMutation);

  app.post(
    '/api/admin/tenants/:uid/status',
    security.requireAuth(),
    security.requireRole('admin'),
    (req, res) => {
      const auth = req.auth!;
      const { uid } = req.params;
      const { accountStatus } = req.body as { accountStatus?: AccountStatus };

      if (!isValidSafeId(uid)) {
        res.status(400).json({ error: 'معرّف العميل غير صالح.' });
        return;
      }
      if (accountStatus !== 'active' && accountStatus !== 'suspended') {
        res.status(400).json({ error: 'حالة الحساب يجب أن تكون active أو suspended.' });
        return;
      }
      if (uid === auth.uid && accountStatus === 'suspended') {
        res.status(400).json({ error: 'لا يمكنك تعطيل حسابك الإداري الحالي.' });
        return;
      }

      try {
        const before = registry.getTenant(uid);
        const updated = registry.setTenantStatus(uid, accountStatus);
        registry.logAdminAccess({
          adminUid: auth.uid,
          adminEmail: auth.email,
          actorName: auth.displayName,
          action: accountStatus === 'suspended' ? 'SUSPEND_TENANT' : 'ACTIVATE_TENANT',
          targetTenantUid: uid,
          targetTenantEmail: updated.email,
          oldValue: { accountStatus: before?.accountStatus ?? 'unknown' },
          newValue: { accountStatus: updated.accountStatus },
          details: `${before?.accountStatus ?? 'unknown'} -> ${updated.accountStatus}`,
        });
        res.json({ ok: true, tenant: updated });
      } catch (err) {
        res.status(400).json({ error: publicMessage(err, 'تعذر تحديث حالة الحساب.') });
      }
    }
  );

  app.post(
    '/api/admin/tenants/:uid/role',
    security.requireAuth(),
    security.requireRole('admin'),
    (req, res) => {
      const auth = req.auth!;
      const { uid } = req.params;
      const { role } = req.body as { role?: TenantRole };

      if (!isValidSafeId(uid)) {
        res.status(400).json({ error: 'معرّف العميل غير صالح.' });
        return;
      }
      if (role === 'admin') {
        res.status(400).json({ error: 'صلاحية المدير لا تُمنح من التطبيق. أنشئ مستند admins/<uid> من Firebase Console.', code: 'ADMIN_GRANT_CONSOLE_ONLY' });
        return;
      }
      if (role !== 'reviewer' && role !== 'creator') {
        res.status(400).json({ error: 'الصلاحية غير صالحة.' });
        return;
      }

      try {
        const before = registry.getTenant(uid);
        const updated = registry.setTenantRole(uid, role);
        registry.logAdminAccess({
          adminUid: auth.uid,
          adminEmail: auth.email,
          actorName: auth.displayName,
          action: 'UPDATE_TENANT_ROLE',
          targetTenantUid: uid,
          targetTenantEmail: updated.email,
          oldValue: { role: before?.role ?? 'unknown' },
          newValue: { role: updated.role },
          details: `role=${before?.role ?? 'unknown'} -> ${updated.role}`,
        });
        res.json({ ok: true, tenant: updated });
      } catch (err) {
        res.status(400).json({ error: publicMessage(err, 'تعذر تحديث صلاحية الحساب.') });
      }
    }
  );

  app.post(
    '/api/admin/tenants/:uid/quotas',
    security.requireAuth(),
    security.requireRole('admin'),
    (req, res) => {
      const auth = req.auth!;
      const { uid } = req.params;
      const { quotaLimits, planTier } = req.body as {
        quotaLimits?: Partial<TenantQuotaLimits>;
        planTier?: PlanTier;
      };

      if (!isValidSafeId(uid)) {
        res.status(400).json({ error: 'معرّف العميل غير صالح.' });
        return;
      }

      if (planTier && planTier !== 'free' && planTier !== 'future') {
        res.status(400).json({ error: 'نوع الخطة يجب أن يكون free أو future.' });
        return;
      }

      try {
        const before = registry.getTenant(uid);
        const updated = registry.setTenantQuotas(uid, { quotaLimits, planTier });
        registry.logAdminAccess({
          adminUid: auth.uid,
          adminEmail: auth.email,
          actorName: auth.displayName,
          action: 'UPDATE_TENANT_QUOTAS',
          targetTenantUid: uid,
          targetTenantEmail: updated.email,
          oldValue: {
            planTier: before?.planTier ?? 'free',
            quotaLimits: before?.quotaLimits ?? null,
          },
          newValue: {
            planTier: updated.planTier,
            quotaLimits: updated.quotaLimits,
          },
          details: `plan=${updated.planTier}, maxStorageMB=${Math.round(updated.quotaLimits.maxStorageBytes / (1024 * 1024))}, maxBooks=${updated.quotaLimits.maxBooks}`,
        });
        res.json({ ok: true, tenant: updated });
      } catch (err) {
        res.status(400).json({ error: publicMessage(err, 'تعذر تحديث حدود الاستخدام.') });
      }
    }
  );

  registerQuranRoutes(app, security.requireAuth());

  // Unknown /api paths get a JSON 404 (not the SPA page), and unexpected errors never leak server paths or stack details.
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'المسار غير موجود.' });
  });
  app.use((err: unknown, _req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (res.headersSent) return next(err);
    const e = err as { status?: number; statusCode?: number; type?: string };
    const status = e.status ?? e.statusCode;
    if (e.type === 'entity.too.large' || status === 413) {
      res.status(413).json({ error: 'حجم الطلب أكبر من المسموح.' });
    } else if (e.type === 'entity.parse.failed' || status === 400) {
      res.status(400).json({ error: 'صيغة الطلب غير صالحة.' });
    } else {
      console.error('Unhandled API error:', err instanceof Error ? err.message : err);
      res.status(500).json({ error: 'حدث خطأ غير متوقع في الخادم.' });
    }
  });

  return app;
}
