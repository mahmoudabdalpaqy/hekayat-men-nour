import fs from 'node:fs';
import path from 'node:path';
import type { TenantRegistryStore } from './tenantRegistry.ts';
import { getTenantPaths } from './tenantRegistry.ts';
import type { DraftStore } from './draftStore.ts';
import type { TrustedFirestore } from './firestoreServer.ts';

/** The exact words the client must send to delete an account. Anything else is refused. */
export const DELETE_CONFIRM_PHRASE = 'DELETE MY ACCOUNT';

export interface AccountExport {
  exportedAt: string;
  format: 'hekayat-account-export-v1';
  profile: { email: string; displayName: string; role: string; planTier: string; createdAt: string; lastActivityAt: string } | null;
  drafts: Array<{ draftId: string; revision: number; savedAt: string; content: unknown }>;
  stories: Array<{ storyId: string; reviewStatus: string; document: unknown }>;
  storiesUnreadable: string[];
  files: Array<{ relativePath: string; mediaType: string; sizeBytes?: number; createdAt: string }>;
  libraryBooks: Array<{ bookId: string; title: string; author: string; category: string; totalPages: number; chunks: number }>;
  projects: Array<{ projectId: string; storyId?: string }>;
  /** Last positions, bookmarks, notes and folders. */
  reader?: unknown;
  /** Stories this account shared (snapshots, states, the decision history). */
  shares?: unknown;
  academy?: unknown;
  /** Video projects with their 12 stages and products (summary, scenes, subtitles). */
  videoPipeline?: unknown;
  notIncluded: string[];
}

/** Everything the server holds for this account that is readable as data. Binary files are listed, not bundled (no archive library in the project). */
export async function buildAccountExport(opts: { registry: TenantRegistryStore; drafts: DraftStore; firestore: TrustedFirestore; uid: string; reader?: unknown; shares?: unknown; academy?: unknown; videoPipeline?: unknown }): Promise<AccountExport> {
  const { registry, drafts, firestore, uid } = opts;
  const t = registry.getTenant(uid);
  const stories: AccountExport['stories'] = [];
  const storiesUnreadable: string[] = [];
  for (const s of registry.listStoriesForTenant(uid)) {
    try {
      const doc = await firestore.getDoc(`stories/${s.storyId}`);
      if (doc) stories.push({ storyId: s.storyId, reviewStatus: s.reviewStatus, document: doc });
      else storiesUnreadable.push(s.storyId);
    } catch { storiesUnreadable.push(s.storyId); }
  }
  const draftRows: AccountExport['drafts'] = [];
  for (const d of drafts.list(uid)) {
    try { const r = drafts.get(uid, d.draftId); draftRows.push({ draftId: d.draftId, revision: r.revision, savedAt: r.savedAt, content: r.content }); } catch { /* unreadable draft: left out of the export, never deleted */ }
  }
  const books: AccountExport['libraryBooks'] = [];
  try {
    const idx = getTenantPaths(registry.getDataDir(), uid).indexes;
    for (const n of fs.readdirSync(idx).filter((x) => x.endsWith('.json'))) {
      try {
        const j = JSON.parse(fs.readFileSync(path.join(idx, n), 'utf8')) as { bookId?: string; bookTitle?: string; author?: string; category?: string; totalPages?: number; chunks?: unknown[] };
        books.push({ bookId: String(j.bookId ?? n), title: String(j.bookTitle ?? ''), author: String(j.author ?? ''), category: String(j.category ?? ''), totalPages: Number(j.totalPages ?? 0), chunks: j.chunks?.length ?? 0 });
      } catch { /* skip unreadable index */ }
    }
  } catch { /* no library yet */ }
  return {
    exportedAt: new Date().toISOString(),
    format: 'hekayat-account-export-v1',
    profile: t ? { email: t.email, displayName: t.displayName, role: t.role, planTier: t.planTier, createdAt: t.createdAt, lastActivityAt: t.lastActivityAt } : null,
    drafts: draftRows,
    stories,
    storiesUnreadable,
    files: registry.listMediaForTenant(uid).map((m) => ({ relativePath: m.relativePath, mediaType: m.mediaType, sizeBytes: m.sizeBytes, createdAt: m.createdAt })),
    libraryBooks: books,
    ...(opts.reader !== undefined ? { reader: opts.reader } : {}),
    ...(opts.shares !== undefined ? { shares: opts.shares } : {}),
    ...(opts.academy !== undefined ? { academy: opts.academy } : {}),
    ...(opts.videoPipeline !== undefined ? { videoPipeline: opts.videoPipeline } : {}),
    projects: registry.listProjectsForTenant(uid).map((p) => ({ projectId: p.projectId, ...(p.storyId ? { storyId: p.storyId } : {}) })),
    notIncluded: [
      'The uploaded book, audio, image and video FILES themselves: only their names and sizes are listed. Download them from the app before deleting.',
      'Search indexes and embeddings (rebuilt from your books).',
      'The sign-in account at Google/Firebase: this server cannot delete it.',
    ],
  };
}

export interface DeleteReport { storiesDeleted: number; storyDeleteFailures: string[]; filesRemoved: boolean; registry: { tenant: boolean; media: number; projects: number; stories: number } }

/**
 * Deletes this account's data. Order: stories in Firestore, then the tenant folder (books, audio, videos, images, indexes, drafts,
 * exports), then the registry records. Safe to run again after a failure: each step skips what is already gone.
 * Audit logs about the account stay (they record admin actions; they hold the uid, not content).
 */
export async function deleteAccountData(opts: { registry: TenantRegistryStore; firestore: TrustedFirestore; uid: string }): Promise<DeleteReport> {
  const { registry, firestore, uid } = opts;
  const failures: string[] = [];
  let deleted = 0;
  for (const s of registry.listStoriesForTenant(uid)) {
    try { await firestore.deleteDoc(`stories/${s.storyId}`); deleted++; } catch { failures.push(s.storyId); }
  }
  if (failures.length) { // keep the registry records so a retry still knows which stories remain
    return { storiesDeleted: deleted, storyDeleteFailures: failures, filesRemoved: false, registry: { tenant: false, media: 0, projects: 0, stories: 0 } };
  }
  const root = getTenantPaths(registry.getDataDir(), uid).root;
  fs.rmSync(root, { recursive: true, force: true });
  const reg = await registry.purgeTenantRecords(uid);
  return { storiesDeleted: deleted, storyDeleteFailures: [], filesRemoved: !fs.existsSync(root), registry: reg };
}
