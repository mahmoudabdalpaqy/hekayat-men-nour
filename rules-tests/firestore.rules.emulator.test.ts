/**
 * Executable security tests for firestore.rules, run against the Firebase Firestore Emulator.
 * Run: npm run test:rules   (needs Java 21+ and network on first run to download the emulator).
 * Each denial is paired with a positive control so a broken fixture cannot make a denial pass vacuously.
 */
import { assertFails, assertSucceeds, initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { doc, getDoc, getDocs, setDoc, updateDoc, deleteDoc, collection, query, where, serverTimestamp, Timestamp } from 'firebase/firestore';
import fs from 'node:fs';
import { after, before, beforeEach, describe, it } from 'node:test';

let env: RulesTestEnvironment;
const FREE_LIMITS = { maxBooks: 10, maxStorageBytes: 52428800, maxStories: 25, maxVerifications: 50, maxVideoProjects: 15, maxExports: 20 };
const ZERO = { booksCount: 0, storageBytes: 0, storiesCount: 0, verificationsCount: 0, videoProjectsCount: 0, exportsCount: 0 };
const OLD_HARDCODED_EMAIL = 'former-hardcoded-admin@example.test';

const as = (uid: string, extra: Record<string, unknown> = {}) =>
  env.authenticatedContext(uid, { email: `${uid}@example.test`, email_verified: true, ...extra }).firestore();

const profile = (uid: string, over: Record<string, unknown> = {}) => ({
  uid, email: `${uid}@example.test`, displayName: uid, role: 'creator', accountStatus: 'active', planTier: 'free',
  quotaLimits: { ...FREE_LIMITS }, usageCounters: { ...ZERO }, createdAt: serverTimestamp(), updatedAt: serverTimestamp(), ...over,
});
const story = (id: string, ownerId: string, over: Record<string, unknown> = {}) => ({
  id, ownerId, title: 'قصة', category: 'السيرة النبوية', originType: 'user_submitted', originalText: 'نص',
  reviewStatus: 'draft', publishStatus: 'draft', verifiedRatio: 0, createdAt: serverTimestamp(), updatedAt: serverTimestamp(), ...over,
});
const book = (id: string, ownerId: string, over: Record<string, unknown> = {}) => ({
  id, ownerId, title: 'كتاب', author: 'مؤلف', category: 'السيرة النبوية', volumesCount: 1, language: 'ar', fileName: 'a.txt',
  fileType: 'txt', totalPages: 10, chunksCount: 5, ocrUsed: false, copyrightConfirmed: true, status: 'ready',
  createdAt: serverTimestamp(), updatedAt: serverTimestamp(), ...over,
});
const video = (id: string, ownerId: string, storyId: string) => ({
  id, ownerId, storyId, title: 'v', mode: 'whiteboard', aspectRatio: '16:9', durationSec: 60, quality: '720p', fontFamily: 'x',
  themeColor: 'white', voiceName: 'Kore', voiceSpeed: 1, detailLevel: 'balanced', includeAppLogo: true, includeSourcesOutro: true,
  includeBackgroundAudio: false, scenes: [], exportStatus: 'draft', createdAt: serverTimestamp(), updatedAt: serverTimestamp(),
});
const log = (id: string, ownerId: string) => ({
  id, ownerId, actorName: 'a', action: 'x', targetType: 'story', aiTokensUsed: 0, estimatedCostUsd: 0, createdAt: serverTimestamp(),
});

async function seed(fn: (db: ReturnType<ReturnType<RulesTestEnvironment['authenticatedContext']>['firestore']>) => Promise<void>) {
  await env.withSecurityRulesDisabled(async (ctx) => fn(ctx.firestore() as never));
}
const T = () => Timestamp.fromDate(new Date('2026-01-01T00:00:00Z'));

before(async () => {
  env = await initializeTestEnvironment({ projectId: 'demo-hekayat', firestore: { rules: fs.readFileSync('firestore.rules', 'utf8') } });
});
after(async () => { await env.cleanup(); });
beforeEach(async () => {
  await env.clearFirestore();
  await seed(async (db) => {
    for (const u of ['alice', 'bob']) {
      await setDoc(doc(db, 'users', u), profile(u, { createdAt: T(), updatedAt: T() }));
      await setDoc(doc(db, 'users', u, 'private', 'info'), { uid: u, email: `${u}@example.test`, updatedAt: T() });
    }
    await setDoc(doc(db, 'stories', 'bobstory'), story('bobstory', 'bob', { createdAt: T(), updatedAt: T() }));
    await setDoc(doc(db, 'stories', 'alicestory'), story('alicestory', 'alice', { createdAt: T(), updatedAt: T() }));
    await setDoc(doc(db, 'books', 'bobbook'), book('bobbook', 'bob', { createdAt: T(), updatedAt: T() }));
    await setDoc(doc(db, 'activityLogs', 'l1'), log('l1', 'alice'));
    await setDoc(doc(db, 'admins', 'root'), { uid: 'root' });
  });
});

describe('admin source of truth (admins/{uid} only, no hardcoded email)', () => {
  it('the former hardcoded admin email grants NO admin power', async () => {
    const db = as('mallory', { email: OLD_HARDCODED_EMAIL });
    await assertFails(getDoc(doc(db, 'users', 'alice')));
    await assertFails(getDocs(collection(db, 'users')));
    await assertFails(setDoc(doc(db, 'admins', 'mallory'), { uid: 'mallory' }));
  });
  it('a user cannot make themselves admin; even an admin cannot write admins/ from a client', async () => {
    await assertFails(setDoc(doc(as('alice'), 'admins', 'alice'), { uid: 'alice' }));
    await assertFails(setDoc(doc(as('root'), 'admins', 'alice'), { uid: 'alice' }));
    await assertFails(deleteDoc(doc(as('root'), 'admins', 'root')));
  });
  it('a regular user cannot read or list admins/', async () => {
    await assertFails(getDoc(doc(as('alice'), 'admins', 'root')));
    await assertFails(getDocs(collection(as('alice'), 'admins')));
    await assertSucceeds(getDoc(doc(as('alice'), 'admins', 'alice')));
  });
  it('deleting the admins/{uid} document withdraws admin power immediately', async () => {
    await assertSucceeds(getDoc(doc(as('root'), 'users', 'alice')));
    await seed(async (db) => { await deleteDoc(doc(db, 'admins', 'root')); });
    await assertFails(getDoc(doc(as('root'), 'users', 'alice')));
  });
  it('changing the email on the token never grants admin', async () => {
    const db = as('alice', { email: 'root@example.test' });
    await assertFails(getDoc(doc(db, 'users', 'bob')));
  });
  it('an admins/{uid} document grants admin (positive control)', async () => {
    const db = as('root');
    await assertSucceeds(getDoc(doc(db, 'users', 'alice')));
    await assertSucceeds(getDocs(collection(db, 'users')));
  });
  it('an admin with an unverified email is not admin', async () => {
    const db = as('root', { email_verified: false });
    await assertFails(getDoc(doc(db, 'users', 'alice')));
  });
  it('rules file contains no hardcoded email', () => {
    const rules = fs.readFileSync('firestore.rules', 'utf8');
    if (/@[a-z0-9-]+\.[a-z]{2,}/i.test(rules)) throw new Error('email literal found in firestore.rules');
  });
});

describe('privilege escalation', () => {
  it('creating a profile with role admin is denied; creator is allowed', async () => {
    await assertFails(setDoc(doc(as('carol'), 'users', 'carol'), profile('carol', { role: 'admin' })));
    await assertSucceeds(setDoc(doc(as('carol'), 'users', 'carol'), profile('carol')));
  });
  it('updating own role to admin is denied', async () => {
    await assertFails(updateDoc(doc(as('alice'), 'users', 'alice'), { role: 'admin', updatedAt: serverTimestamp() }));
    await assertSucceeds(updateDoc(doc(as('alice'), 'users', 'alice'), { displayName: 'Alice 2', updatedAt: serverTimestamp() }));
  });
  it('a creator cannot update another user profile', async () => {
    await assertFails(updateDoc(doc(as('alice'), 'users', 'bob'), { displayName: 'x', updatedAt: serverTimestamp() }));
  });
  it('a creator cannot delete a user', async () => {
    await assertFails(deleteDoc(doc(as('alice'), 'users', 'alice')));
    await assertSucceeds(deleteDoc(doc(as('root'), 'users', 'alice')));
  });
});

describe('quota and status tampering', () => {
  const upd = (over: Record<string, unknown>) => updateDoc(doc(as('alice'), 'users', 'alice'), { updatedAt: serverTimestamp(), ...over });
  it('raising quotaLimits is denied', async () => {
    await assertFails(upd({ quotaLimits: { ...FREE_LIMITS, maxBooks: 9999 } }));
  });
  it('resetting usageCounters is denied', async () => {
    await seed(async (db) => { await setDoc(doc(db, 'users', 'alice'), profile('alice', { createdAt: T(), updatedAt: T(), usageCounters: { ...ZERO, booksCount: 10 } })); });
    await assertFails(upd({ usageCounters: { ...ZERO } }));
  });
  it('changing planTier is denied', async () => { await assertFails(upd({ planTier: 'future' })); });
  it('self-reactivating a suspended account is denied', async () => {
    await seed(async (db) => { await setDoc(doc(db, 'users', 'alice'), profile('alice', { createdAt: T(), updatedAt: T(), accountStatus: 'suspended' })); });
    await assertFails(upd({ accountStatus: 'active' }));
  });
  it('creating a profile with inflated quota is denied', async () => {
    await assertFails(setDoc(doc(as('carol'), 'users', 'carol'), profile('carol', { quotaLimits: { ...FREE_LIMITS, maxBooks: 1000 } })));
  });
  it('an admin can change quotas (positive control)', async () => {
    await assertSucceeds(updateDoc(doc(as('root'), 'users', 'alice'), { quotaLimits: { ...FREE_LIMITS, maxBooks: 50 }, updatedAt: serverTimestamp() }));
  });
});

describe('cross-tenant isolation', () => {
  it('cannot read another tenant story or book', async () => {
    await assertFails(getDoc(doc(as('alice'), 'stories', 'bobstory')));
    await assertFails(getDoc(doc(as('alice'), 'books', 'bobbook')));
    await assertSucceeds(getDoc(doc(as('alice'), 'stories', 'alicestory')));
  });
  it('cannot create a story owned by someone else', async () => {
    await assertFails(setDoc(doc(as('alice'), 'stories', 's2'), story('s2', 'bob')));
    await assertSucceeds(setDoc(doc(as('alice'), 'stories', 's2'), story('s2', 'alice')));
  });
  it('cannot update or delete another tenant doc', async () => {
    await assertFails(updateDoc(doc(as('alice'), 'stories', 'bobstory'), { title: 'x', updatedAt: serverTimestamp() }));
    await assertFails(deleteDoc(doc(as('alice'), 'stories', 'bobstory')));
  });
  it('cannot reassign ownerId of own story to another tenant', async () => {
    await assertFails(updateDoc(doc(as('alice'), 'stories', 'alicestory'), { ownerId: 'bob', updatedAt: serverTimestamp() }));
  });
  it('unfiltered list is denied, owner-filtered list is allowed', async () => {
    await assertFails(getDocs(collection(as('alice'), 'stories')));
    await assertSucceeds(getDocs(query(collection(as('alice'), 'stories'), where('ownerId', '==', 'alice'))));
    await assertFails(getDocs(query(collection(as('alice'), 'stories'), where('ownerId', '==', 'bob'))));
  });
  it('cannot read another user profile or private info', async () => {
    await assertFails(getDoc(doc(as('alice'), 'users', 'bob')));
    await assertFails(getDoc(doc(as('alice'), 'users', 'bob', 'private', 'info')));
    await assertSucceeds(getDoc(doc(as('alice'), 'users', 'alice', 'private', 'info')));
  });
  it('cannot create a video project on another tenant story; orphan project denied', async () => {
    await assertFails(setDoc(doc(as('alice'), 'videoProjects', 'v1'), video('v1', 'alice', 'bobstory')));
    await assertFails(setDoc(doc(as('alice'), 'videoProjects', 'v1'), video('v1', 'alice', 'nonexistent')));
    await assertSucceeds(setDoc(doc(as('alice'), 'videoProjects', 'v1'), video('v1', 'alice', 'alicestory')));
  });
});

describe('input validation and integrity', () => {
  it('unlisted ghost field is denied', async () => {
    await assertFails(setDoc(doc(as('alice'), 'stories', 's3'), story('s3', 'alice', { isOfficialFatwa: true })));
  });
  it('oversized title and text are denied', async () => {
    await assertFails(setDoc(doc(as('alice'), 'stories', 's4'), story('s4', 'alice', { title: 'a'.repeat(251) })));
    await assertFails(setDoc(doc(as('alice'), 'stories', 's5'), story('s5', 'alice', { originalText: 'a'.repeat(50001) })));
  });
  it('poisoned document ids are denied', async () => {
    await assertFails(setDoc(doc(as('alice'), 'books', 'x'.repeat(129)), book('x'.repeat(129), 'alice')));
    await assertFails(setDoc(doc(as('alice'), 'books', 'a.b'), book('a.b', 'alice')));
    await assertSucceeds(setDoc(doc(as('alice'), 'books', 'okid'), book('okid', 'alice')));
  });
  it('backdated createdAt is denied', async () => {
    await assertFails(setDoc(doc(as('alice'), 'books', 'b9'), book('b9', 'alice', { createdAt: T() })));
  });
  it('book without copyright confirmation is denied', async () => {
    await assertFails(setDoc(doc(as('alice'), 'books', 'b8'), book('b8', 'alice', { copyrightConfirmed: false })));
  });
  it('activity logs are append-only', async () => {
    await assertFails(updateDoc(doc(as('alice'), 'activityLogs', 'l1'), { action: 'y' }));
    await assertFails(deleteDoc(doc(as('alice'), 'activityLogs', 'l1')));
    await assertSucceeds(setDoc(doc(as('alice'), 'activityLogs', 'l2'), log('l2', 'alice')));
  });
  it('unverified email is denied everywhere', async () => {
    const db = as('alice', { email_verified: false });
    await assertFails(getDoc(doc(db, 'stories', 'alicestory')));
    await assertFails(setDoc(doc(db, 'stories', 's6'), story('s6', 'alice')));
  });
  it('unauthenticated access is denied', async () => {
    const db = env.unauthenticatedContext().firestore();
    await assertFails(getDoc(doc(db, 'stories', 'alicestory')));
  });
});

describe('suspended accounts', () => {
  beforeEach(async () => {
    await seed(async (db) => { await setDoc(doc(db, 'users', 'alice'), profile('alice', { createdAt: T(), updatedAt: T(), accountStatus: 'suspended' })); });
  });
  it('cannot write or delete', async () => {
    await assertFails(setDoc(doc(as('alice'), 'stories', 's7'), story('s7', 'alice')));
    await assertFails(deleteDoc(doc(as('alice'), 'stories', 'alicestory')));
  });
});

describe('phase 2: story approval protection (client can never approve)', () => {
  const ref = (uid: string, id = 'alicestory') => doc(as(uid), 'stories', id);
  const upd2 = (uid: string, fields: Record<string, unknown>, id = 'alicestory') =>
    updateDoc(ref(uid, id), { ...fields, updatedAt: serverTimestamp() });
  const asAdmin = () => as('adm');
  beforeEach(async () => { await seed(async (db) => { await setDoc(doc(db, 'admins', 'adm'), { uid: 'adm' }); }); });

  it('positive control: owner can still edit title and text of a draft', async () => {
    await assertSucceeds(upd2('alice', { title: 'عنوان جديد', originalText: 'نص جديد' }));
  });
  it('creator cannot self-approve (reviewStatus approved)', async () => {
    await assertFails(upd2('alice', { reviewStatus: 'approved' }));
    await assertFails(upd2('alice', { reviewStatus: 'approved', publishStatus: 'approved', approvedBy: 'alice', approvedAt: new Date().toISOString() }));
  });
  it('creator cannot set reviewStatus verified or change verifiedRatio', async () => {
    await assertFails(upd2('alice', { reviewStatus: 'verified' }));
    await assertFails(upd2('alice', { verifiedRatio: 100 }));
  });
  it('creator cannot publish or schedule directly', async () => {
    await assertFails(upd2('alice', { publishStatus: 'published', publishedAt: new Date().toISOString() }));
    await assertFails(upd2('alice', { publishStatus: 'scheduled', scheduledAt: new Date().toISOString() }));
    await assertFails(upd2('alice', { publishStatus: 'approved' }));
  });
  it('creator cannot edit references, events, suggestions or approver fields', async () => {
    await assertFails(upd2('alice', { references: [{ bookId: 'x' }] }));
    await assertFails(upd2('alice', { verificationEvents: [{ event: 'x' }] }));
    await assertFails(upd2('alice', { suggestions: ['x'] }));
    await assertFails(upd2('alice', { approvedBy: 'adm' }));
    await assertFails(upd2('alice', { approvedTextHash: 'abc' }));
  });
  it('creating a story already approved/verified/with ratio/with references is denied; a clean draft is allowed', async () => {
    await assertFails(setDoc(doc(as('alice'), 'stories', 'n1'), story('n1', 'alice', { reviewStatus: 'approved' })));
    await assertFails(setDoc(doc(as('alice'), 'stories', 'n2'), story('n2', 'alice', { reviewStatus: 'verified' })));
    await assertFails(setDoc(doc(as('alice'), 'stories', 'n3'), story('n3', 'alice', { verifiedRatio: 100 })));
    await assertFails(setDoc(doc(as('alice'), 'stories', 'n4'), story('n4', 'alice', { publishStatus: 'published' })));
    await assertFails(setDoc(doc(as('alice'), 'stories', 'n5'), story('n5', 'alice', { references: [{ bookId: 'x' }] })));
    await assertSucceeds(setDoc(doc(as('alice'), 'stories', 'n6'), story('n6', 'alice')));
  });
  it('creator cannot edit another user story', async () => {
    await assertFails(upd2('alice', { title: 'x' }, 'bobstory'));
    await assertFails(upd2('alice', { reviewStatus: 'approved' }, 'bobstory'));
  });
  it('an admin client write to protected fields is also denied (approval is server-only)', async () => {
    await assertFails(updateDoc(doc(asAdmin(), 'stories', 'alicestory'), { reviewStatus: 'approved', publishStatus: 'approved', approvedBy: 'adm', updatedAt: serverTimestamp() }));
    await assertFails(updateDoc(doc(asAdmin(), 'stories', 'alicestory'), { title: 'x', updatedAt: serverTimestamp() }));
  });
  it('a reviewer (no admins/ doc) cannot write approval fields from the client', async () => {
    await assertFails(upd2('rev', { reviewStatus: 'approved' }));
    await assertFails(upd2('rev', { reviewStatus: 'approved' }, 'bobstory'));
  });
  it('an approved story is locked for the owner (text edits denied, so approval cannot be silently changed)', async () => {
    await seed(async (db) => {
      await setDoc(doc(db, 'stories', 'appr'), story('appr', 'alice', { reviewStatus: 'approved', publishStatus: 'approved', verifiedRatio: 90, approvedBy: 'adm', approvedAt: '2026-01-01T00:00:00Z', createdAt: T(), updatedAt: T() }));
    });
    await assertFails(upd2('alice', { originalText: 'نص مغير بعد الاعتماد' }, 'appr'));
    await assertFails(upd2('alice', { title: 'عنوان' }, 'appr'));
  });
  it('storyApprovals audit trail: clients (even admin) cannot create, edit or delete; owner can read', async () => {
    await seed(async (db) => { await setDoc(doc(db, 'storyApprovals', 'r1'), { id: 'r1', storyId: 'alicestory', ownerId: 'alice', decision: 'approved', decidedBy: 'adm' }); });
    await assertSucceeds(getDoc(doc(as('alice'), 'storyApprovals', 'r1')));
    await assertFails(getDoc(doc(as('bob'), 'storyApprovals', 'r1')));
    await assertFails(setDoc(doc(as('alice'), 'storyApprovals', 'r2'), { id: 'r2', storyId: 'alicestory', ownerId: 'alice', decision: 'approved', decidedBy: 'alice' }));
    await assertFails(updateDoc(doc(asAdmin(), 'storyApprovals', 'r1'), { decision: 'rejected' }));
    await assertFails(deleteDoc(doc(asAdmin(), 'storyApprovals', 'r1')));
  });
  it('posts cannot be scheduled/published for an unapproved story (old path)', async () => {
    const post = (id: string) => ({ id, ownerId: 'alice', storyId: 'alicestory', title: 'p', shortDescription: 'd', fullText: 't', platforms: ['youtube'], reviewStatus: 'approved', publishStatus: 'published', createdAt: serverTimestamp(), updatedAt: serverTimestamp() });
    await assertFails(setDoc(doc(as('alice'), 'posts', 'p1'), post('p1')));
  });
});
