import { writeFileAtomic } from './atomicFile.ts';
import { PublicError } from './publicError.ts';
import { sweepPartFiles } from './partStorage.ts';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type { BookIndexFile } from './libraryStore.ts';

export type TenantRole = 'admin' | 'reviewer' | 'creator';
export type AccountStatus = 'active' | 'suspended';
export type PlanTier = 'free' | 'future';

// Admin rights are NOT stored here. The only source of truth is the Firestore document admins/{uid}
// (checked by firestore.rules and, after token verification, by the server). The local role below is
// only 'reviewer' or 'creator'; a stored 'admin' value from older data is never trusted.
const VALID_SAFE_ID_REGEX = /^[a-zA-Z0-9_-]{1,128}$/;

export function isValidSafeTenantId(uid: unknown): uid is string {
  return typeof uid === 'string' && VALID_SAFE_ID_REGEX.test(uid);
}

export interface TenantQuotaLimits {
  maxBooks: number;
  maxStorageBytes: number;
  maxStories: number;
  maxVerifications: number;
  maxVideoProjects: number;
  maxExports: number;
}

export interface TenantUsageCounters {
  booksCount: number;
  storageBytes: number;
  storiesCount: number;
  verificationsCount: number;
  videoProjectsCount: number;
  exportsCount: number;
}

export const DEFAULT_FREE_QUOTA_LIMITS: TenantQuotaLimits = {
  maxBooks: 10,
  maxStorageBytes: 50 * 1024 * 1024, // 50 MB
  maxStories: 25,
  maxVerifications: 50,
  maxVideoProjects: 15,
  maxExports: 20,
};

export interface TenantRecord {
  uid: string;
  email: string;
  displayName: string;
  role: TenantRole;
  accountStatus: AccountStatus;
  planTier: PlanTier;
  quotaLimits: TenantQuotaLimits;
  usageCounters: TenantUsageCounters;
  createdAt: string;
  updatedAt: string;
  lastSeenAt: string;
  lastActivityAt: string;
}

export type MediaCategory = 'books' | 'audio' | 'videos' | 'images' | 'exports';

export interface MediaAssetRecord {
  relativePath: string; // e.g. books/abc.pdf
  mediaType: MediaCategory;
  fileName: string;
  ownerId: string;
  bookId?: string;
  projectId?: string;
  sizeBytes?: number;
  createdAt: string;
}

export interface ProjectOwnerRecord {
  projectId: string;
  ownerId: string;
  storyId?: string;
  createdAt: string;
  updatedAt: string;
}

export interface StoryOwnerRecord {
  storyId: string;
  ownerId: string;
  reviewStatus: 'draft' | 'under_review' | 'verified' | 'approved' | 'rejected';
  approvedBy?: string;
  updatedAt: string;
}

export interface AdminAuditRecord {
  id: string;
  adminUid: string;
  adminEmail: string;
  actorName?: string;
  action: string;
  targetTenantUid: string;
  targetTenantEmail?: string;
  oldValue?: unknown;
  newValue?: unknown;
  details?: string;
  createdAt: string;
}

export interface PlanTemplateRecord {
  tier: PlanTier;
  nameAr: string;
  descriptionAr: string;
  quotaLimits: TenantQuotaLimits;
  updatedAt: string;
  updatedBy?: string;
}

export type OperationalEventType =
  | 'tenant_created'
  | 'book_uploaded'
  | 'story_created'
  | 'story_verified'
  | 'video_project_created'
  | 'export_succeeded'
  | 'upload_failed'
  | 'export_failed'
  | 'operation_error'
  | 'commons_image_imported'
  | 'image_approved'
  | 'image_rejected'
  | 'image_scan'
  | 'image_scan_cached'
  | 'image_scan_blocked'
  | 'image_attested';

export interface OperationalEventRecord {
  id: string;
  uid: string;
  type: OperationalEventType;
  details?: string;
  createdAt: string;
}

export interface QuotaPercentages {
  books: number;
  storage: number;
  stories: number;
  verifications: number;
  videoProjects: number;
  exports: number;
  maxPct: number;
  statusLevel: 'normal' | 'warning80' | 'critical90' | 'exceeded100';
}

export interface AdminAlertItem {
  id: string;
  severity: 'critical' | 'warning' | 'info';
  category:
    | 'quota_exceeded'
    | 'quota_warning'
    | 'repeated_failures'
    | 'high_storage'
    | 'quarantined_files'
    | 'operational_error';
  title: string;
  description: string;
  tenantUid?: string;
  tenantName?: string;
  tenantEmail?: string;
  metricValue?: string;
  createdAt: string;
}

export interface DashboardTimeSeriesPoint {
  key: string;
  label: string;
  newClients: number;
  booksUploaded: number;
  storiesCreated: number;
  verificationsRun: number;
  exportsCompleted: number;
  failures: number;
}

export interface AdminDashboardSummary {
  range: 'daily' | 'weekly' | 'monthly';
  totals: {
    totalTenants: number;
    activeTenants: number;
    suspendedTenants: number;
    newTenantsLast7Days: number;
    newTenantsLast30Days: number;
    totalBooks: number;
    totalStories: number;
    totalVerifications: number;
    totalVideoProjects: number;
    totalExports: number;
    totalStorageBytes: number;
    nearLimitCount: number;
    atLimitCount: number;
  };
  nearLimitTenants: Array<{
    uid: string;
    displayName: string;
    email: string;
    planTier: PlanTier;
    accountStatus: AccountStatus;
    percentages: QuotaPercentages;
  }>;
  timeSeries: DashboardTimeSeriesPoint[];
}

export interface TenantFolderPaths {
  root: string;
  books: string;
  audio: string;
  videos: string;
  images: string;
  indexes: string;
  exports: string;
  tmpRender: string;
}

export function getTenantPaths(baseDataDir: string, uid: string): TenantFolderPaths {
  if (!isValidSafeTenantId(uid)) {
    throw new PublicError('معرّف العميل غير صالح لعزل الملفات.');
  }
  const resolvedBase = path.resolve(baseDataDir);
  const tenantsRoot = path.join(resolvedBase, 'tenants');
  const root = path.resolve(tenantsRoot, uid);
  if (!root.startsWith(tenantsRoot + path.sep)) {
    throw new PublicError('محاولة تجاوز مسار مجلد العميل.');
  }
  return {
    root,
    books: path.join(root, 'books'),
    audio: path.join(root, 'audio'),
    videos: path.join(root, 'videos'),
    images: path.join(root, 'images'),
    indexes: path.join(root, 'indexes'),
    exports: path.join(root, 'exports'),
    tmpRender: path.join(root, 'tmp_render'),
  };
}

export function ensureTenantDirectories(baseDataDir: string, uid: string): TenantFolderPaths {
  const paths = getTenantPaths(baseDataDir, uid);
  for (const dir of [
    paths.root,
    paths.books,
    paths.audio,
    paths.videos,
    paths.images,
    paths.indexes,
    paths.exports,
  ]) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return paths;
}

const defaultDataDir = () => (process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.resolve(process.cwd(), 'data'));

export function getRegistryDir(baseDataDir = defaultDataDir()): string {
  const dir = path.join(baseDataDir, 'registry');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/**
 * Reads a JSON registry file. A missing file is a normal empty state; a corrupt file is NOT:
 * silently returning {} would let the next atomic write wipe every tenant record.
 * Corrupt files are copied aside for recovery and the error is surfaced.
 */
function readJsonFile<T>(filePath: string, fallback: T, isExpectedShape: (v: unknown) => boolean): T {
  let raw: string;
  try {
    raw = fs.readFileSync(filePath, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return fallback;
    throw err;
  }
  if (raw.trim() === '') return fallback; // a 0-byte registry file is "no data yet", not corruption
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!isExpectedShape(parsed)) throw new Error('unexpected JSON shape');
    return parsed as T;
  } catch (err) {
    const backup = `${filePath}.corrupt-${Date.now()}`;
    try {
      fs.copyFileSync(filePath, backup);
    } catch {
      // best effort
    }
    throw new Error(`Registry file is corrupted (${path.basename(filePath)}); copy saved to ${path.basename(backup)}: ${(err as Error).message}`);
  }
}

function readJsonMap<T>(filePath: string): Record<string, T> {
  return readJsonFile<Record<string, T>>(
    filePath,
    {},
    (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
  );
}

function readJsonArray<T>(filePath: string): T[] {
  return readJsonFile<T[]>(filePath, [], (v) => Array.isArray(v));
}

/**
 * Crash-safe write: the new content goes to a unique temp file in the same folder, is flushed to disk (fsync), and
 * only then renamed over the real file (atomic on POSIX), and the folder entry is flushed too. A reader or a crash
 * therefore sees either the complete old file or the complete new one, never a torn file. The temp file is removed
 * if anything fails. This does NOT make concurrent writers from different processes merge (see single-instance policy
 * in docs/V5_1_RELEASE_CHECKLIST.md); it guarantees the file is never corrupted by them.
 */
export function writeJsonAtomic(filePath: string, data: unknown, opts?: { compact?: boolean }): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 6)}.tmp`;
  let fd: number | undefined;
  try {
    fd = fs.openSync(tmpPath, 'w', 0o600);
    fs.writeSync(fd, opts?.compact ? JSON.stringify(data) : JSON.stringify(data, null, 2), undefined, 'utf8');
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch { /* ignore */ }
    }
    try { fs.rmSync(tmpPath, { force: true }); } catch { /* ignore */ }
    throw err;
  }
  try {
    const dfd = fs.openSync(dir, 'r');
    try { fs.fsyncSync(dfd); } finally { fs.closeSync(dfd); }
  } catch {
    // directory fsync is not supported on every platform/filesystem; the file itself is already flushed
  }
}

const TOUCH_THROTTLE_MS = 60_000;

function sumDirectoryBytes(dirPath: string): number {
  if (!fs.existsSync(dirPath)) return 0;
  let total = 0;
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, entry.name);
    if (entry.isFile()) {
      total += fs.statSync(full).size;
    }
  }
  return total;
}

function normalizeQuotaLimits(raw?: Partial<TenantQuotaLimits> | null): TenantQuotaLimits {
  return {
    maxBooks: Math.max(1, Math.round(raw?.maxBooks ?? DEFAULT_FREE_QUOTA_LIMITS.maxBooks)),
    maxStorageBytes: Math.max(1024, Math.round(raw?.maxStorageBytes ?? DEFAULT_FREE_QUOTA_LIMITS.maxStorageBytes)),
    maxStories: Math.max(1, Math.round(raw?.maxStories ?? DEFAULT_FREE_QUOTA_LIMITS.maxStories)),
    maxVerifications: Math.max(1, Math.round(raw?.maxVerifications ?? DEFAULT_FREE_QUOTA_LIMITS.maxVerifications)),
    maxVideoProjects: Math.max(1, Math.round(raw?.maxVideoProjects ?? DEFAULT_FREE_QUOTA_LIMITS.maxVideoProjects)),
    maxExports: Math.max(1, Math.round(raw?.maxExports ?? DEFAULT_FREE_QUOTA_LIMITS.maxExports)),
  };
}

function normalizeUsageCounters(raw?: Partial<TenantUsageCounters> | null): TenantUsageCounters {
  return {
    booksCount: Math.max(0, Math.round(raw?.booksCount ?? 0)),
    storageBytes: Math.max(0, Math.round(raw?.storageBytes ?? 0)),
    storiesCount: Math.max(0, Math.round(raw?.storiesCount ?? 0)),
    verificationsCount: Math.max(0, Math.round(raw?.verificationsCount ?? 0)),
    videoProjectsCount: Math.max(0, Math.round(raw?.videoProjectsCount ?? 0)),
    exportsCount: Math.max(0, Math.round(raw?.exportsCount ?? 0)),
  };
}

function normalizePlanTier(raw?: string): PlanTier {
  if (raw === 'future' || raw === 'pro' || raw === 'enterprise') return 'future';
  return 'free';
}

export type QuotaMetricField =
  | 'booksCount'
  | 'storiesCount'
  | 'verificationsCount'
  | 'videoProjectsCount'
  | 'exportsCount';

export interface QuotaReservation {
  id: string;
  uid: string;
  countField?: QuotaMetricField;
  countDelta: number;
  bytesDelta: number;
  released: boolean;
  committed: boolean;
}

export class QuotaExceededError extends Error {
  status = 429;
  code = 'QUOTA_EXCEEDED';
  metric: string;
  limit: number;
  current: number;

  constructor(message: string, metric: string, limit: number, current: number) {
    super(message);
    this.metric = metric;
    this.limit = limit;
    this.current = current;
  }
}

export const DEFAULT_FUTURE_QUOTA_LIMITS: TenantQuotaLimits = {
  maxBooks: 50,
  maxStorageBytes: 250 * 1024 * 1024, // 250 MB
  maxStories: 150,
  maxVerifications: 300,
  maxVideoProjects: 80,
  maxExports: 100,
};

export function computeQuotaPercentages(
  quotaLimits: TenantQuotaLimits,
  usageCounters: TenantUsageCounters,
  diskTotalBytes?: number
): QuotaPercentages {
  const effectiveStorage = Math.max(diskTotalBytes ?? 0, usageCounters.storageBytes);
  const pct = (used: number, max: number) => Math.round((used / Math.max(1, max)) * 100);
  const books = pct(usageCounters.booksCount, quotaLimits.maxBooks);
  const storage = pct(effectiveStorage, quotaLimits.maxStorageBytes);
  const stories = pct(usageCounters.storiesCount, quotaLimits.maxStories);
  const verifications = pct(usageCounters.verificationsCount, quotaLimits.maxVerifications);
  const videoProjects = pct(usageCounters.videoProjectsCount, quotaLimits.maxVideoProjects);
  const exports = pct(usageCounters.exportsCount, quotaLimits.maxExports);
  const maxPct = Math.max(books, storage, stories, verifications, videoProjects, exports);

  let statusLevel: QuotaPercentages['statusLevel'] = 'normal';
  if (maxPct >= 100) statusLevel = 'exceeded100';
  else if (maxPct >= 90) statusLevel = 'critical90';
  else if (maxPct >= 80) statusLevel = 'warning80';

  return {
    books,
    storage,
    stories,
    verifications,
    videoProjects,
    exports,
    maxPct,
    statusLevel,
  };
}

export class TenantRegistryStore {
  private readonly dataDir: string;
  private readonly registryDir: string;
  private readonly tenantsFile: string;
  private readonly mediaFile: string;
  private readonly projectsFile: string;
  private readonly storiesFile: string;
  private readonly auditFile: string;
  private readonly templatesFile: string;
  private readonly eventsFile: string;
  private readonly secretFile: string;
  private cachedMediaSecret: string | null = null;

  // Per-UID async serialization chain & pending reservations to eliminate TOCTOU race conditions
  private readonly tenantLocks = new Map<string, Promise<void>>();
  private readonly pendingCounts = new Map<string, Partial<Record<QuotaMetricField, number>>>();
  private readonly pendingBytes = new Map<string, number>();

  constructor(dataDir = defaultDataDir()) {
    this.dataDir = path.resolve(dataDir);
    this.registryDir = getRegistryDir(this.dataDir);
    this.tenantsFile = path.join(this.registryDir, 'tenants.json');
    this.mediaFile = path.join(this.registryDir, 'media.json');
    this.projectsFile = path.join(this.registryDir, 'projects.json');
    this.storiesFile = path.join(this.registryDir, 'stories.json');
    this.auditFile = path.join(this.registryDir, 'admin_audit.json');
    this.templatesFile = path.join(this.registryDir, 'plan_templates.json');
    this.eventsFile = path.join(this.registryDir, 'events.json');
    this.secretFile = path.join(this.registryDir, '.media_secret');
  }

  getDataDir(): string {
    return this.dataDir;
  }

  private mirror: { sync(tenants: Record<string, TenantRecord>): void; increment?(uid: string, field: string, delta: number): void } | null = null;

  /** Optional best-effort Firestore dual-write (docs/REGISTRY_FIRESTORE_MIGRATION_DESIGN.md, phase 1). */
  setMirror(mirror: { sync(tenants: Record<string, TenantRecord>): void; increment?(uid: string, field: string, delta: number): void } | null): void {
    this.mirror = mirror;
  }

  /** The one place the tenants file is written. JSON first (source of truth), then the optional mirror. */
  private saveTenants(tenants: Record<string, TenantRecord>): void {
    writeJsonAtomic(this.tenantsFile, tenants);
    try {
      this.mirror?.sync(tenants);
    } catch {
      // the mirror must never break a request
    }
  }

  private sweptTenants = new Set<string>();

  getTenantDirs(uid: string): TenantFolderPaths {
    const dirs = ensureTenantDirectories(this.dataDir, uid);
    if (!this.sweptTenants.has(uid)) {
      // First touch in this process (single instance): remove *.part left by a kill during an upload.
      this.sweptTenants.add(uid);
      sweepPartFiles(dirs.books);
      sweepPartFiles(dirs.audio);
    }
    return dirs;
  }

  private async withTenantLock<T>(uid: string, fn: () => Promise<T> | T): Promise<T> {
    const previous = this.tenantLocks.get(uid) ?? Promise.resolve();
    let releaseLock!: () => void;
    const current = new Promise<void>((resolve) => {
      releaseLock = resolve;
    });
    const tail = previous.then(() => current, () => current);
    this.tenantLocks.set(uid, tail);

    await previous;
    try {
      return await fn();
    } finally {
      releaseLock();
      if (this.tenantLocks.get(uid) === tail) {
        this.tenantLocks.delete(uid);
      }
    }
  }

  getMediaTicketSecret(): string {
    if (process.env.MEDIA_TICKET_SECRET && process.env.MEDIA_TICKET_SECRET.length >= 16) {
      return process.env.MEDIA_TICKET_SECRET;
    }
    if (this.cachedMediaSecret) return this.cachedMediaSecret;
    if (fs.existsSync(this.secretFile)) {
      const val = fs.readFileSync(this.secretFile, 'utf8').trim();
      if (/^[0-9a-f]{64}$/.test(val)) { // exactly what we generate; a torn or edited file is replaced, never trusted
        this.cachedMediaSecret = val;
        return val;
      }
    }
    const generated = crypto.randomBytes(32).toString('hex');
    writeFileAtomic(this.secretFile, generated); // temp file + fsync + rename, mode 0600: a kill leaves no half-written secret
    this.cachedMediaSecret = generated;
    return generated;
  }

  private hydrateTenantRecord(raw: Partial<TenantRecord> & { uid: string }): TenantRecord {
    const now = new Date().toISOString();
    return {
      uid: raw.uid,
      email: raw.email || '',
      displayName: (raw.displayName || 'مستخدم').slice(0, 120),
      role: raw.role || 'creator',
      accountStatus: raw.accountStatus === 'suspended' ? 'suspended' : 'active',
      planTier: normalizePlanTier(raw.planTier),
      quotaLimits: normalizeQuotaLimits(raw.quotaLimits),
      usageCounters: normalizeUsageCounters(raw.usageCounters),
      createdAt: raw.createdAt || now,
      updatedAt: raw.updatedAt || now,
      lastSeenAt: raw.lastSeenAt || now,
      lastActivityAt: raw.lastActivityAt || raw.lastSeenAt || now,
    };
  }

  resolveOrCreateTenant(params: {
    uid: string;
    email: string;
    emailVerified: boolean;
    displayName?: string;
  }): TenantRecord {
    if (!isValidSafeTenantId(params.uid)) {
      throw new PublicError('معرّف المستخدم غير صالح.');
    }
    ensureTenantDirectories(this.dataDir, params.uid);

    const tenants = readJsonMap<TenantRecord>(this.tenantsFile);
    const now = new Date().toISOString();

    const rawExisting = tenants[params.uid];
    if (rawExisting) {
      const existing = this.hydrateTenantRecord(rawExisting);
      const nextRole: TenantRole = existing.role === 'admin' ? 'creator' : existing.role;
      const nextEmail = params.email || existing.email;
      const nextName = (params.displayName || existing.displayName || 'مستخدم').slice(0, 120);
      const unchanged =
        nextRole === existing.role && nextEmail === existing.email && nextName === existing.displayName;
      const seenRecently = Date.now() - Date.parse(existing.lastSeenAt) < TOUCH_THROTTLE_MS;
      if (unchanged && seenRecently) {
        // Avoid rewriting the whole tenants file on every authenticated request.
        return existing;
      }
      const updated: TenantRecord = {
        ...existing,
        email: params.email || existing.email,
        displayName: (params.displayName || existing.displayName || 'مستخدم').slice(0, 120),
        role: nextRole,
        lastSeenAt: now,
        lastActivityAt: now,
        updatedAt: now,
      };
      tenants[params.uid] = updated;
      this.saveTenants(tenants);
      return updated;
    }

    const freeTemplate = this.getPlanTemplate('free');
    const created = this.hydrateTenantRecord({
      uid: params.uid,
      email: params.email,
      displayName: (params.displayName || params.email.split('@')[0] || 'مستخدم').slice(0, 120),
      role: 'creator',
      accountStatus: 'active',
      planTier: 'free',
      quotaLimits: freeTemplate.quotaLimits,
      createdAt: now,
      updatedAt: now,
      lastSeenAt: now,
      lastActivityAt: now,
    });
    tenants[params.uid] = created;
    this.saveTenants(tenants);
    this.recordOperationalEvent({
      uid: params.uid,
      type: 'tenant_created',
      details: params.email || params.uid,
    });
    return created;
  }

  getTenant(uid: string): TenantRecord | null {
    if (!isValidSafeTenantId(uid)) return null;
    const tenants = readJsonMap<TenantRecord>(this.tenantsFile);
    return tenants[uid] ? this.hydrateTenantRecord(tenants[uid]) : null;
  }

  listTenants(): TenantRecord[] {
    const tenants = readJsonMap<TenantRecord>(this.tenantsFile);
    return Object.values(tenants)
      .map((t) => this.hydrateTenantRecord(t))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  touchActivity(uid: string): void {
    if (!isValidSafeTenantId(uid)) return;
    const tenants = readJsonMap<TenantRecord>(this.tenantsFile);
    if (!tenants[uid]) return;
    const existing = this.hydrateTenantRecord(tenants[uid]);
    const now = new Date().toISOString();
    tenants[uid] = {
      ...existing,
      lastActivityAt: now,
      lastSeenAt: now,
      updatedAt: now,
    };
    this.saveTenants(tenants);
  }

  setTenantStatus(uid: string, accountStatus: AccountStatus): TenantRecord {
    const tenants = readJsonMap<TenantRecord>(this.tenantsFile);
    const now = new Date().toISOString();
    const rawExisting = tenants[uid];
    if (!rawExisting) {
      const created = this.hydrateTenantRecord({
        uid,
        email: '',
        displayName: uid,
        role: 'creator',
        accountStatus,
        planTier: 'free',
        createdAt: now,
        updatedAt: now,
        lastSeenAt: now,
        lastActivityAt: now,
      });
      tenants[uid] = created;
      this.saveTenants(tenants);
      return created;
    }

    const existing = this.hydrateTenantRecord(rawExisting);

    const updated: TenantRecord = {
      ...existing,
      accountStatus,
      updatedAt: now,
    };
    tenants[uid] = updated;
    this.saveTenants(tenants);
    return updated;
  }

  setTenantRole(uid: string, role: TenantRole): TenantRecord {
    const tenants = readJsonMap<TenantRecord>(this.tenantsFile);
    const now = new Date().toISOString();
    const rawExisting = tenants[uid];
    if (!rawExisting) {
      const created = this.hydrateTenantRecord({
        uid,
        email: '',
        displayName: uid,
        role,
        accountStatus: 'active',
        planTier: 'free',
        createdAt: now,
        updatedAt: now,
        lastSeenAt: now,
        lastActivityAt: now,
      });
      tenants[uid] = created;
      this.saveTenants(tenants);
      return created;
    }

    const existing = this.hydrateTenantRecord(rawExisting);
    if (role === 'admin') {
      throw new PublicError('صلاحية المدير لا تُمنح من هنا. تُمنح فقط بإنشاء مستند admins/<uid> من Firebase Console.');
    }

    const updated: TenantRecord = {
      ...existing,
      role,
      updatedAt: now,
    };
    tenants[uid] = updated;
    this.saveTenants(tenants);
    return updated;
  }

  setTenantQuotas(
    uid: string,
    patch: { quotaLimits?: Partial<TenantQuotaLimits>; planTier?: PlanTier }
  ): TenantRecord {
    if (!isValidSafeTenantId(uid)) {
      throw new PublicError('معرّف العميل غير صالح.');
    }
    const tenants = readJsonMap<TenantRecord>(this.tenantsFile);
    const now = new Date().toISOString();
    const base = tenants[uid]
      ? this.hydrateTenantRecord(tenants[uid])
      : this.hydrateTenantRecord({ uid, displayName: uid });

    const updated: TenantRecord = {
      ...base,
      ...(patch.planTier ? { planTier: normalizePlanTier(patch.planTier) } : {}),
      quotaLimits: normalizeQuotaLimits({
        ...base.quotaLimits,
        ...(patch.quotaLimits || {}),
      }),
      updatedAt: now,
    };
    tenants[uid] = updated;
    this.saveTenants(tenants);
    return updated;
  }

  computeTenantDiskUsage(uid: string): {
    booksBytes: number;
    audioBytes: number;
    videosBytes: number;
    imagesBytes: number;
    exportsBytes: number;
    indexBytes: number;
    totalBytes: number;
    indexedBooksCount: number;
    indexedChunksCount: number;
  } {
    const dirs = ensureTenantDirectories(this.dataDir, uid);
    const booksBytes = sumDirectoryBytes(dirs.books);
    const audioBytes = sumDirectoryBytes(dirs.audio);
    const videosBytes = sumDirectoryBytes(dirs.videos);
    const imagesBytes = sumDirectoryBytes(dirs.images);
    const exportsBytes = sumDirectoryBytes(dirs.exports);
    const indexBytes = sumDirectoryBytes(dirs.indexes);

    let indexedBooksCount = 0;
    let indexedChunksCount = 0;
    if (fs.existsSync(dirs.indexes)) {
      for (const file of fs.readdirSync(dirs.indexes)) {
        if (!file.endsWith('.json')) continue;
        indexedBooksCount += 1;
        try {
          const parsed = JSON.parse(fs.readFileSync(path.join(dirs.indexes, file), 'utf8')) as BookIndexFile;
          indexedChunksCount += Array.isArray(parsed.chunks) ? parsed.chunks.length : 0;
        } catch {
          // ignore malformed index count
        }
      }
    }

    const totalBytes = booksBytes + audioBytes + videosBytes + imagesBytes + exportsBytes + indexBytes;
    return {
      booksBytes,
      audioBytes,
      videosBytes,
      imagesBytes,
      exportsBytes,
      indexBytes,
      totalBytes,
      indexedBooksCount,
      indexedChunksCount,
    };
  }

  reconcileTenantUsage(uid: string): TenantRecord | null {
    if (!isValidSafeTenantId(uid)) return null;
    const disk = this.computeTenantDiskUsage(uid);
    const tenants = readJsonMap<TenantRecord>(this.tenantsFile);
    const now = new Date().toISOString();
    const base = tenants[uid]
      ? this.hydrateTenantRecord(tenants[uid])
      : this.hydrateTenantRecord({ uid, displayName: uid });

    const projects = readJsonMap<ProjectOwnerRecord>(this.projectsFile);
    const tenantProjectsCount = Object.values(projects).filter((p) => p.ownerId === uid).length;

    const updated: TenantRecord = {
      ...base,
      usageCounters: {
        ...base.usageCounters,
        booksCount: disk.indexedBooksCount,
        storageBytes: disk.totalBytes,
        videoProjectsCount: Math.max(base.usageCounters.videoProjectsCount, tenantProjectsCount),
      },
      updatedAt: now,
    };
    tenants[uid] = updated;
    this.saveTenants(tenants);
    return updated;
  }

  /**
   * Atomically validates and reserves quota under per-tenant lock BEFORE async execution starts.
   * Prevents concurrent Promise.all bursts from exceeding limits; rolls back cleanly on failure.
   */
  /**
   * Cheap early check, before an upload body is written to disk: would `incomingBytes` fit in this user's storage
   * quota? Throws QuotaExceededError. The atomic reservation after the upload stays the authority.
   */
  checkStorageHeadroom(uid: string, incomingBytes: number): void {
    const tenant = this.getTenant(uid);
    if (!tenant || incomingBytes <= 0) return;
    const disk = this.computeTenantDiskUsage(uid);
    const used = Math.max(disk.totalBytes, tenant.usageCounters.storageBytes) + (this.pendingBytes.get(uid) ?? 0);
    if (used + incomingBytes > tenant.quotaLimits.maxStorageBytes) {
      throw new QuotaExceededError(
        `تجاوزت مساحة التخزين المسموحة لحسابك (${Math.round(tenant.quotaLimits.maxStorageBytes / (1024 * 1024))} MB).`,
        'storageBytes',
        tenant.quotaLimits.maxStorageBytes,
        used
      );
    }
  }

  async acquireQuotaReservation(
    uid: string,
    params: {
      countField?: QuotaMetricField;
      countDelta?: number;
      bytesDelta?: number;
      /** The bytes are already written to the tenant dir (multer). Check the limit against disk, do not add them twice. */
      bytesAlreadyOnDisk?: boolean;
    }
  ): Promise<QuotaReservation> {
    const countDelta = Math.max(0, Math.round(params.countDelta ?? 0));
    const requestedBytes = Math.max(0, Math.round(params.bytesDelta ?? 0));
    const bytesDelta = params.bytesAlreadyOnDisk ? 0 : requestedBytes;

    return this.withTenantLock(uid, () => {
      const tenant =
        this.getTenant(uid) ??
        this.resolveOrCreateTenant({
          uid,
          email: '',
          emailVerified: true,
        });

      const pendingCountMap = this.pendingCounts.get(uid) ?? {};
      const currentPendingBytes = this.pendingBytes.get(uid) ?? 0;

      // Sync real storage bytes from disk so deletions or prior files are reflected accurately
      const disk = this.computeTenantDiskUsage(uid);
      const effectiveStorageBytes = Math.max(disk.totalBytes, tenant.usageCounters.storageBytes) + currentPendingBytes;

      const checkBytes = params.bytesAlreadyOnDisk ? requestedBytes : bytesDelta;
      if (checkBytes > 0 && (params.bytesAlreadyOnDisk ? effectiveStorageBytes : effectiveStorageBytes + bytesDelta) > tenant.quotaLimits.maxStorageBytes) {
        throw new QuotaExceededError(
          `تجاوزت مساحة التخزين المسموحة لحسابك (${Math.round(tenant.quotaLimits.maxStorageBytes / (1024 * 1024))} MB).`,
          'storageBytes',
          tenant.quotaLimits.maxStorageBytes,
          effectiveStorageBytes
        );
      }

      if (params.countField && countDelta > 0) {
        const limitMap: Record<QuotaMetricField, { limit: number; label: string }> = {
          booksCount: { limit: tenant.quotaLimits.maxBooks, label: 'عدد الكتب' },
          storiesCount: { limit: tenant.quotaLimits.maxStories, label: 'عدد القصص' },
          verificationsCount: { limit: tenant.quotaLimits.maxVerifications, label: 'عمليات التحقق' },
          videoProjectsCount: { limit: tenant.quotaLimits.maxVideoProjects, label: 'مشاريع الفيديو' },
          exportsCount: { limit: tenant.quotaLimits.maxExports, label: 'تصديرات الفيديو' },
        };

        const currentCount =
          params.countField === 'booksCount'
            ? Math.max(disk.indexedBooksCount, tenant.usageCounters.booksCount)
            : tenant.usageCounters[params.countField];
        const pendingForField = pendingCountMap[params.countField] ?? 0;
        const { limit, label } = limitMap[params.countField];

        if (currentCount + pendingForField + countDelta > limit) {
          throw new QuotaExceededError(
            `وصلت إلى الحد الأقصى المسموح به لـ (${label}: ${limit}). يمكنك مراجعة مدير المنصة لرفع الحد.`,
            params.countField,
            limit,
            currentCount + pendingForField
          );
        }

        pendingCountMap[params.countField] = pendingForField + countDelta;
        this.pendingCounts.set(uid, pendingCountMap);
      }

      if (bytesDelta > 0) {
        this.pendingBytes.set(uid, currentPendingBytes + bytesDelta);
      }

      return {
        id: `qres_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        uid,
        countField: params.countField,
        countDelta,
        bytesDelta,
        released: false,
        committed: false,
      };
    });
  }

  async commitQuotaReservation(reservation: QuotaReservation): Promise<TenantRecord | null> {
    if (reservation.committed || reservation.released) return this.getTenant(reservation.uid);

    return this.withTenantLock(reservation.uid, () => {
      if (reservation.committed || reservation.released) return this.getTenant(reservation.uid);
      reservation.committed = true;

      this.clearPending(reservation);

      const tenants = readJsonMap<TenantRecord>(this.tenantsFile);
      const base = tenants[reservation.uid]
        ? this.hydrateTenantRecord(tenants[reservation.uid])
        : this.hydrateTenantRecord({ uid: reservation.uid, displayName: reservation.uid });

      const disk = this.computeTenantDiskUsage(reservation.uid);
      const nextUsage: TenantUsageCounters = {
        ...base.usageCounters,
        storageBytes: disk.totalBytes,
        booksCount: disk.indexedBooksCount,
      };

      if (reservation.countField && reservation.countDelta > 0) {
        if (reservation.countField === 'booksCount') {
          nextUsage.booksCount = Math.max(disk.indexedBooksCount, base.usageCounters.booksCount + reservation.countDelta);
        } else {
          nextUsage[reservation.countField] = base.usageCounters[reservation.countField] + reservation.countDelta;
        }
      }

      const now = new Date().toISOString();
      const updated: TenantRecord = {
        ...base,
        usageCounters: nextUsage,
        lastActivityAt: now,
        updatedAt: now,
      };
      tenants[reservation.uid] = updated;
      this.saveTenants(tenants);
      if (reservation.countField && reservation.countDelta > 0) {
        try {
          this.mirror?.increment?.(reservation.uid, reservation.countField, reservation.countDelta);
        } catch {
          // the mirror must never break a request
        }
      }
      return updated;
    });
  }

  async releaseQuotaReservation(reservation: QuotaReservation): Promise<void> {
    if (reservation.committed || reservation.released) return;
    await this.withTenantLock(reservation.uid, () => {
      if (reservation.committed || reservation.released) return;
      reservation.released = true;
      this.clearPending(reservation);
    });
  }

  private clearPending(reservation: QuotaReservation): void {
    if (reservation.countField && reservation.countDelta > 0) {
      const pendingMap = this.pendingCounts.get(reservation.uid);
      if (pendingMap) {
        const nextVal = Math.max(0, (pendingMap[reservation.countField] ?? 0) - reservation.countDelta);
        if (nextVal === 0) {
          delete pendingMap[reservation.countField];
        } else {
          pendingMap[reservation.countField] = nextVal;
        }
        this.pendingCounts.set(reservation.uid, pendingMap);
      }
    }
    if (reservation.bytesDelta > 0) {
      const current = this.pendingBytes.get(reservation.uid) ?? 0;
      const nextBytes = Math.max(0, current - reservation.bytesDelta);
      if (nextBytes === 0) {
        this.pendingBytes.delete(reservation.uid);
      } else {
        this.pendingBytes.set(reservation.uid, nextBytes);
      }
    }
  }

  logAdminAccess(params: {
    adminUid: string;
    adminEmail: string;
    actorName?: string;
    action: string;
    targetTenantUid: string;
    targetTenantEmail?: string;
    oldValue?: unknown;
    newValue?: unknown;
    details?: string;
  }): AdminAuditRecord {
    const records = readJsonArray<AdminAuditRecord>(this.auditFile);
    const entry: AdminAuditRecord = {
      id: `audit_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      adminUid: params.adminUid,
      adminEmail: params.adminEmail,
      ...(params.actorName ? { actorName: params.actorName } : {}),
      action: params.action,
      targetTenantUid: params.targetTenantUid,
      ...(params.targetTenantEmail ? { targetTenantEmail: params.targetTenantEmail } : {}),
      ...(params.oldValue !== undefined ? { oldValue: params.oldValue } : {}),
      ...(params.newValue !== undefined ? { newValue: params.newValue } : {}),
      ...(params.details ? { details: params.details } : {}),
      createdAt: new Date().toISOString(),
    };
    const next = [entry, ...records].slice(0, 1000);
    writeJsonAtomic(this.auditFile, next);
    return entry;
  }

  listAdminAuditLogs(filters?: string | { targetTenantUid?: string; action?: string }): AdminAuditRecord[] {
    const records = readJsonArray<AdminAuditRecord>(this.auditFile);
    const opts = typeof filters === 'string' ? { targetTenantUid: filters } : filters || {};
    return records.filter((r) => {
      if (opts.targetTenantUid && r.targetTenantUid !== opts.targetTenantUid) return false;
      if (opts.action && r.action !== opts.action) return false;
      return true;
    });
  }

  private getDefaultPlanTemplatesMap(): Record<PlanTier, PlanTemplateRecord> {
    const now = new Date().toISOString();
    return {
      free: {
        tier: 'free',
        nameAr: 'الخطة المجانية (الافتراضية)',
        descriptionAr: 'الحصة الأساسية المجانية الممنوحة تلقائياً لكل عميل جديد عند التسجيل.',
        quotaLimits: { ...DEFAULT_FREE_QUOTA_LIMITS },
        updatedAt: now,
      },
      future: {
        tier: 'future',
        nameAr: 'قالب التوسع المستقبلي',
        descriptionAr: 'قالب حصص داخلي موسّع لصنّاع المحتوى النشطين (مجاني بدون بوابة دفع حالياً).',
        quotaLimits: { ...DEFAULT_FUTURE_QUOTA_LIMITS },
        updatedAt: now,
      },
    };
  }

  listPlanTemplates(): PlanTemplateRecord[] {
    const defaults = this.getDefaultPlanTemplatesMap();
    const stored = readJsonMap<PlanTemplateRecord>(this.templatesFile);
    return (['free', 'future'] as PlanTier[]).map((tier) => {
      const s = stored[tier];
      if (!s) return defaults[tier];
      return {
        tier,
        nameAr: s.nameAr || defaults[tier].nameAr,
        descriptionAr: s.descriptionAr || defaults[tier].descriptionAr,
        quotaLimits: normalizeQuotaLimits(s.quotaLimits),
        updatedAt: s.updatedAt || defaults[tier].updatedAt,
        ...(s.updatedBy ? { updatedBy: s.updatedBy } : {}),
      };
    });
  }

  getPlanTemplate(tier: PlanTier): PlanTemplateRecord {
    const list = this.listPlanTemplates();
    return list.find((t) => t.tier === tier) || list[0];
  }

  updatePlanTemplate(
    tier: PlanTier,
    patch: {
      nameAr?: string;
      descriptionAr?: string;
      quotaLimits?: Partial<TenantQuotaLimits>;
      updatedBy?: string;
      applyToExistingTierTenants?: boolean;
    }
  ): { previous: PlanTemplateRecord; updated: PlanTemplateRecord; updatedTenantsCount: number } {
    const previous = this.getPlanTemplate(tier);
    const stored = readJsonMap<PlanTemplateRecord>(this.templatesFile);
    const updated: PlanTemplateRecord = {
      tier,
      nameAr: (patch.nameAr?.trim() || previous.nameAr).slice(0, 120),
      descriptionAr: (patch.descriptionAr?.trim() || previous.descriptionAr).slice(0, 400),
      quotaLimits: normalizeQuotaLimits({
        ...previous.quotaLimits,
        ...(patch.quotaLimits || {}),
      }),
      updatedAt: new Date().toISOString(),
      ...(patch.updatedBy ? { updatedBy: patch.updatedBy } : {}),
    };

    const nextMap = {
      ...this.getDefaultPlanTemplatesMap(),
      ...stored,
      [tier]: updated,
    };
    writeJsonAtomic(this.templatesFile, nextMap);

    let updatedTenantsCount = 0;
    if (patch.applyToExistingTierTenants) {
      const tenants = readJsonMap<TenantRecord>(this.tenantsFile);
      const now = new Date().toISOString();
      for (const uid of Object.keys(tenants)) {
        const hydrated = this.hydrateTenantRecord(tenants[uid]);
        if (hydrated.planTier === tier) {
          tenants[uid] = {
            ...hydrated,
            quotaLimits: { ...updated.quotaLimits },
            updatedAt: now,
          };
          updatedTenantsCount += 1;
        }
      }
      if (updatedTenantsCount > 0) {
        this.saveTenants(tenants);
      }
    }

    return { previous, updated, updatedTenantsCount };
  }

  recordOperationalEvent(params: {
    uid: string;
    type: OperationalEventType;
    details?: string;
    createdAt?: string;
  }): OperationalEventRecord {
    const entry: OperationalEventRecord = {
      id: `evt_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      uid: params.uid,
      type: params.type,
      ...(params.details ? { details: params.details.slice(0, 300) } : {}),
      createdAt: params.createdAt || new Date().toISOString(),
    };
    // Logging must never fail the user's operation.
    try {
      const events = readJsonArray<OperationalEventRecord>(this.eventsFile);
      writeJsonAtomic(this.eventsFile, [entry, ...events].slice(0, 5000), { compact: true });
    } catch (err) {
      console.error('recordOperationalEvent failed:', (err as Error).message);
    }
    return entry;
  }

  listOperationalEvents(opts?: { uid?: string; limit?: number }): OperationalEventRecord[] {
    const events = readJsonArray<OperationalEventRecord>(this.eventsFile);
    const filtered = opts?.uid ? events.filter((e) => e.uid === opts.uid) : events;
    return opts?.limit ? filtered.slice(0, opts.limit) : filtered;
  }

  getQuarantinedLegacyFiles(): string[] {
    const qDir = path.join(this.dataDir, 'legacy_quarantine');
    if (!fs.existsSync(qDir)) return [];
    const results: string[] = [];
    const walk = (dir: string, prefix = '') => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.name.startsWith('.')) continue;
        const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
        if (entry.isDirectory()) {
          walk(path.join(dir, entry.name), rel);
        } else if (entry.isFile()) {
          results.push(rel);
        }
      }
    };
    walk(qDir);
    return results;
  }

  buildAdminDashboardSummary(range: 'daily' | 'weekly' | 'monthly' = 'daily'): AdminDashboardSummary {
    const rawTenants = this.listTenants();
    const tenants = rawTenants.map((t) => this.reconcileTenantUsage(t.uid) ?? t);

    const nowMs = Date.now();
    const ms7d = 7 * 24 * 60 * 60 * 1000;
    const ms30d = 30 * 24 * 60 * 60 * 1000;

    let activeTenants = 0;
    let suspendedTenants = 0;
    let newTenantsLast7Days = 0;
    let newTenantsLast30Days = 0;
    let totalBooks = 0;
    let totalStories = 0;
    let totalVerifications = 0;
    let totalVideoProjects = 0;
    let totalExports = 0;
    let totalStorageBytes = 0;
    let nearLimitCount = 0;
    let atLimitCount = 0;

    const nearLimitTenants: AdminDashboardSummary['nearLimitTenants'] = [];

    for (const t of tenants) {
      if (t.accountStatus === 'active') activeTenants += 1;
      else suspendedTenants += 1;

      const createdMs = Date.parse(t.createdAt);
      if (!Number.isNaN(createdMs)) {
        if (nowMs - createdMs <= ms7d) newTenantsLast7Days += 1;
        if (nowMs - createdMs <= ms30d) newTenantsLast30Days += 1;
      }

      const disk = this.computeTenantDiskUsage(t.uid);
      totalBooks += t.usageCounters.booksCount;
      totalStories += t.usageCounters.storiesCount;
      totalVerifications += t.usageCounters.verificationsCount;
      totalVideoProjects += t.usageCounters.videoProjectsCount;
      totalExports += t.usageCounters.exportsCount;
      totalStorageBytes += disk.totalBytes;

      const pct = computeQuotaPercentages(t.quotaLimits, t.usageCounters, disk.totalBytes);
      if (pct.maxPct >= 80) {
        nearLimitCount += 1;
        if (pct.maxPct >= 100) atLimitCount += 1;
        nearLimitTenants.push({
          uid: t.uid,
          displayName: t.displayName,
          email: t.email,
          planTier: t.planTier,
          accountStatus: t.accountStatus,
          percentages: pct,
        });
      }
    }

    nearLimitTenants.sort((a, b) => b.percentages.maxPct - a.percentages.maxPct);

    const events = this.listOperationalEvents();
    const bucketKeyForDate = (iso: string): string | null => {
      const d = new Date(iso);
      if (Number.isNaN(d.getTime())) return null;
      if (range === 'daily') {
        return d.toISOString().slice(0, 10);
      }
      if (range === 'weekly') {
        const utc = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
        const day = utc.getUTCDay();
        const diff = (day + 1) % 7; // align to Saturday week start
        utc.setUTCDate(utc.getUTCDate() - diff);
        return utc.toISOString().slice(0, 10);
      }
      return d.toISOString().slice(0, 7);
    };

    const buckets: DashboardTimeSeriesPoint[] = [];
    const bucketMap = new Map<string, DashboardTimeSeriesPoint>();
    const today = new Date();

    if (range === 'daily') {
      for (let i = 13; i >= 0; i--) {
        const d = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() - i));
        const key = d.toISOString().slice(0, 10);
        const point: DashboardTimeSeriesPoint = {
          key,
          label: d.toLocaleDateString('ar-EG', { month: 'short', day: 'numeric' }),
          newClients: 0,
          booksUploaded: 0,
          storiesCreated: 0,
          verificationsRun: 0,
          exportsCompleted: 0,
          failures: 0,
        };
        buckets.push(point);
        bucketMap.set(key, point);
      }
    } else if (range === 'weekly') {
      const currentWeekStart = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()));
      const diff = (currentWeekStart.getUTCDay() + 1) % 7;
      currentWeekStart.setUTCDate(currentWeekStart.getUTCDate() - diff);

      for (let i = 7; i >= 0; i--) {
        const d = new Date(currentWeekStart.getTime());
        d.setUTCDate(d.getUTCDate() - i * 7);
        const key = d.toISOString().slice(0, 10);
        const point: DashboardTimeSeriesPoint = {
          key,
          label: `أسبوع ${d.toLocaleDateString('ar-EG', { month: 'short', day: 'numeric' })}`,
          newClients: 0,
          booksUploaded: 0,
          storiesCreated: 0,
          verificationsRun: 0,
          exportsCompleted: 0,
          failures: 0,
        };
        buckets.push(point);
        bucketMap.set(key, point);
      }
    } else {
      for (let i = 5; i >= 0; i--) {
        const d = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - i, 1));
        const key = d.toISOString().slice(0, 7);
        const point: DashboardTimeSeriesPoint = {
          key,
          label: d.toLocaleDateString('ar-EG', { year: '2-digit', month: 'short' }),
          newClients: 0,
          booksUploaded: 0,
          storiesCreated: 0,
          verificationsRun: 0,
          exportsCompleted: 0,
          failures: 0,
        };
        buckets.push(point);
        bucketMap.set(key, point);
      }
    }

    for (const t of tenants) {
      const key = bucketKeyForDate(t.createdAt);
      const target = key ? bucketMap.get(key) : undefined;
      if (target) target.newClients += 1;
    }

    for (const evt of events) {
      const key = bucketKeyForDate(evt.createdAt);
      const target = key ? bucketMap.get(key) : undefined;
      if (!target) continue;
      if (evt.type === 'book_uploaded') target.booksUploaded += 1;
      else if (evt.type === 'story_created') target.storiesCreated += 1;
      else if (evt.type === 'story_verified') target.verificationsRun += 1;
      else if (evt.type === 'export_succeeded') target.exportsCompleted += 1;
      else if (evt.type === 'upload_failed' || evt.type === 'export_failed' || evt.type === 'operation_error') {
        target.failures += 1;
      }
    }

    return {
      range,
      totals: {
        totalTenants: tenants.length,
        activeTenants,
        suspendedTenants,
        newTenantsLast7Days,
        newTenantsLast30Days,
        totalBooks,
        totalStories,
        totalVerifications,
        totalVideoProjects,
        totalExports,
        totalStorageBytes,
        nearLimitCount,
        atLimitCount,
      },
      nearLimitTenants,
      timeSeries: buckets,
    };
  }

  getAdminAlerts(): AdminAlertItem[] {
    const alerts: AdminAlertItem[] = [];
    const tenants = this.listTenants().map((t) => this.reconcileTenantUsage(t.uid) ?? t);
    const events = this.listOperationalEvents();
    const recentCutoffMs = Date.now() - 7 * 24 * 60 * 60 * 1000;

    const failuresByUid = new Map<string, OperationalEventRecord[]>();
    const recentErrors: OperationalEventRecord[] = [];

    for (const evt of events) {
      const ts = Date.parse(evt.createdAt);
      if (Number.isNaN(ts) || ts < recentCutoffMs) continue;
      if (evt.type === 'upload_failed' || evt.type === 'export_failed') {
        const list = failuresByUid.get(evt.uid) ?? [];
        list.push(evt);
        failuresByUid.set(evt.uid, list);
      } else if (evt.type === 'operation_error') {
        recentErrors.push(evt);
      }
    }

    for (const t of tenants) {
      const disk = this.computeTenantDiskUsage(t.uid);
      const pct = computeQuotaPercentages(t.quotaLimits, t.usageCounters, disk.totalBytes);

      if (pct.statusLevel === 'exceeded100') {
        alerts.push({
          id: `alert_exceeded_${t.uid}`,
          severity: 'critical',
          category: 'quota_exceeded',
          title: `عميل استهلك 100% من الحصة (${t.displayName})`,
          description: `وصل الحساب ${t.email || t.uid} إلى الحد الأقصى للحصة (${pct.maxPct}%). يرجى المراجعة أو تعديل الحدود من لوحة الحصص.`,
          tenantUid: t.uid,
          tenantName: t.displayName,
          tenantEmail: t.email,
          metricValue: `${pct.maxPct}%`,
          createdAt: t.updatedAt,
        });
      } else if (pct.statusLevel === 'critical90' || pct.statusLevel === 'warning80') {
        alerts.push({
          id: `alert_near_${t.uid}`,
          severity: 'warning',
          category: pct.storage >= 80 ? 'high_storage' : 'quota_warning',
          title: `اقتراب من استهلاك الحصة (${pct.maxPct}%) — ${t.displayName}`,
          description: `الحساب ${t.email || t.uid} تجاوز عتبة ${pct.statusLevel === 'critical90' ? '90%' : '80%'} (التخزين ${pct.storage}% · الكتب ${pct.books}% · القصص ${pct.stories}%).`,
          tenantUid: t.uid,
          tenantName: t.displayName,
          tenantEmail: t.email,
          metricValue: `${pct.maxPct}%`,
          createdAt: t.updatedAt,
        });
      }

      const tenantFailures = failuresByUid.get(t.uid) ?? [];
      if (tenantFailures.length >= 2) {
        alerts.push({
          id: `alert_fail_${t.uid}`,
          severity: tenantFailures.length >= 4 ? 'critical' : 'warning',
          category: 'repeated_failures',
          title: `فشل متكرر في الرفع أو التصدير (${tenantFailures.length} مرات)`,
          description: `واجه العميل ${t.displayName} (${t.email || t.uid}) ${tenantFailures.length} إخفاقات متكررة خلال آخر 7 أيام.`,
          tenantUid: t.uid,
          tenantName: t.displayName,
          tenantEmail: t.email,
          metricValue: `${tenantFailures.length} إخفاق`,
          createdAt: tenantFailures[0].createdAt,
        });
      }
    }

    const quarantined = this.getQuarantinedLegacyFiles();
    if (quarantined.length > 0) {
      alerts.push({
        id: 'alert_legacy_quarantine',
        severity: 'warning',
        category: 'quarantined_files',
        title: `ملفات قديمة معزولة بدون مالك (${quarantined.length})`,
        description: `توجد ${quarantined.length} ملفات يتيمة في مجلد legacy_quarantine تتطلب مراجعة يدوية: ${quarantined.slice(0, 4).join('، ')}${quarantined.length > 4 ? '...' : ''}.`,
        metricValue: `${quarantined.length} ملف`,
        createdAt: new Date().toISOString(),
      });
    }

    for (const errEvt of recentErrors.slice(0, 5)) {
      const t = this.getTenant(errEvt.uid);
      alerts.push({
        id: `alert_operr_${errEvt.id}`,
        severity: 'warning',
        category: 'operational_error',
        title: 'خطأ تشغيلي مسجل على الخادم',
        description: errEvt.details || `حدث خطأ أثناء تنفيذ عملية للعميل ${t?.displayName || errEvt.uid}.`,
        tenantUid: errEvt.uid,
        tenantName: t?.displayName,
        tenantEmail: t?.email,
        createdAt: errEvt.createdAt,
      });
    }

    const rank: Record<AdminAlertItem['severity'], number> = { critical: 0, warning: 1, info: 2 };
    return alerts.sort((a, b) => rank[a.severity] - rank[b.severity] || b.createdAt.localeCompare(a.createdAt));
  }

  registerMediaAsset(params: {
    mediaType: MediaCategory;
    fileName: string;
    ownerId: string;
    bookId?: string;
    projectId?: string;
    sizeBytes?: number;
  }): MediaAssetRecord {
    const media = readJsonMap<MediaAssetRecord>(this.mediaFile);
    const safeName = path.basename(params.fileName);
    const relativePath = `${params.mediaType}/${safeName}`;
    const record: MediaAssetRecord = {
      relativePath,
      mediaType: params.mediaType,
      fileName: safeName,
      ownerId: params.ownerId,
      ...(params.bookId ? { bookId: params.bookId } : {}),
      ...(params.projectId ? { projectId: params.projectId } : {}),
      ...(typeof params.sizeBytes === 'number' ? { sizeBytes: params.sizeBytes } : {}),
      createdAt: new Date().toISOString(),
    };
    media[relativePath] = record;
    writeJsonAtomic(this.mediaFile, media);
    return record;
  }

  getMediaAsset(mediaType: MediaCategory, fileName: string): MediaAssetRecord | null {
    const safeName = path.basename(fileName);
    const relativePath = `${mediaType}/${safeName}`;
    const media = readJsonMap<MediaAssetRecord>(this.mediaFile);
    if (media[relativePath]) return media[relativePath];

    // Fallback check against tenant-isolated indexed books
    if (mediaType === 'books') {
      const tenantsRoot = path.join(this.dataDir, 'tenants');
      if (fs.existsSync(tenantsRoot)) {
        for (const tenantEntry of fs.readdirSync(tenantsRoot, { withFileTypes: true })) {
          if (!tenantEntry.isDirectory()) continue;
          const idxDir = path.join(tenantsRoot, tenantEntry.name, 'indexes');
          if (!fs.existsSync(idxDir)) continue;
          for (const f of fs.readdirSync(idxDir).filter((x) => x.endsWith('.json'))) {
            try {
              const parsed = JSON.parse(fs.readFileSync(path.join(idxDir, f), 'utf8')) as BookIndexFile;
              if (parsed.fileUrl && path.basename(parsed.fileUrl.split('?')[0]) === safeName) {
                return {
                  relativePath,
                  mediaType: 'books',
                  fileName: safeName,
                  ownerId: parsed.ownerId,
                  bookId: parsed.bookId,
                  createdAt: new Date().toISOString(),
                };
              }
            } catch {
              // ignore corrupted index
            }
          }
        }
      }
    }

    return null;
  }

  deleteMediaAsset(mediaType: MediaCategory, fileName: string): void {
    const relativePath = `${mediaType}/${path.basename(fileName)}`;
    const media = readJsonMap<MediaAssetRecord>(this.mediaFile);
    if (media[relativePath]) {
      delete media[relativePath];
      writeJsonAtomic(this.mediaFile, media);
    }
  }

  registerProjectOwner(projectId: string, ownerId: string, storyId?: string): ProjectOwnerRecord {
    const projects = readJsonMap<ProjectOwnerRecord>(this.projectsFile);
    const now = new Date().toISOString();
    const existing = projects[projectId];
    const record: ProjectOwnerRecord = {
      projectId,
      ownerId: existing ? existing.ownerId : ownerId,
      storyId: storyId || existing?.storyId,
      createdAt: existing?.createdAt || now,
      updatedAt: now,
    };
    projects[projectId] = record;
    writeJsonAtomic(this.projectsFile, projects);
    return record;
  }

  getProjectOwner(projectId: string): ProjectOwnerRecord | null {
    const projects = readJsonMap<ProjectOwnerRecord>(this.projectsFile);
    return projects[projectId] ?? null;
  }

  listProjectsForTenant(uid: string): ProjectOwnerRecord[] {
    const projects = readJsonMap<ProjectOwnerRecord>(this.projectsFile);
    return Object.values(projects).filter((p) => p.ownerId === uid);
  }

  registerStoryOwner(params: {
    storyId: string;
    ownerId: string;
    reviewStatus: StoryOwnerRecord['reviewStatus'];
    approvedBy?: string;
  }): StoryOwnerRecord {
    const stories = readJsonMap<StoryOwnerRecord>(this.storiesFile);
    const existing = stories[params.storyId];
    const record: StoryOwnerRecord = {
      storyId: params.storyId,
      ownerId: existing ? existing.ownerId : params.ownerId,
      reviewStatus: params.reviewStatus,
      ...(params.approvedBy ? { approvedBy: params.approvedBy } : existing?.approvedBy ? { approvedBy: existing.approvedBy } : {}),
      updatedAt: new Date().toISOString(),
    };
    stories[params.storyId] = record;
    writeJsonAtomic(this.storiesFile, stories);
    return record;
  }

  getStoryOwner(storyId: string): StoryOwnerRecord | null {
    const stories = readJsonMap<StoryOwnerRecord>(this.storiesFile);
    return stories[storyId] ?? null;
  }

  listStoriesForTenant(uid: string): StoryOwnerRecord[] {
    const stories = readJsonMap<StoryOwnerRecord>(this.storiesFile);
    return Object.values(stories).filter((s) => s.ownerId === uid);
  }

  listMediaForTenant(uid: string): MediaAssetRecord[] {
    return Object.values(readJsonMap<MediaAssetRecord>(this.mediaFile)).filter((m) => m.ownerId === uid);
  }

  /** Account deletion: removes this tenant's registry records (tenant, media, projects, story owners). Under the tenant lock. Idempotent. */
  async purgeTenantRecords(uid: string): Promise<{ tenant: boolean; media: number; projects: number; stories: number }> {
    return this.withTenantLock(uid, () => {
      const tenants = readJsonMap<TenantRecord>(this.tenantsFile);
      const hadTenant = uid in tenants;
      if (hadTenant) { delete tenants[uid]; this.saveTenants(tenants); }
      const drop = <T extends { ownerId: string }>(file: string): number => {
        const m = readJsonMap<T>(file);
        const keys = Object.keys(m).filter((k) => (m[k] as { ownerId: string }).ownerId === uid);
        if (keys.length) { for (const k of keys) delete m[k]; writeJsonAtomic(file, m); }
        return keys.length;
      };
      return { tenant: hadTenant, media: drop<MediaAssetRecord>(this.mediaFile), projects: drop<ProjectOwnerRecord>(this.projectsFile), stories: drop<StoryOwnerRecord>(this.storiesFile) };
    });
  }
}

export const defaultTenantRegistry = new TenantRegistryStore();
