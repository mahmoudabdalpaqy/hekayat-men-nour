import { storySourceHash, storyTextHash } from '../../storyApproval.ts';
import { FirestoreConflictError, type FsDoc, type FsValue, type FsTransaction, type TrustedFirestore } from '../../firestoreServer.ts';

/**
 * In-memory stand-in for the trusted Firestore client, used ONLY by the older HTTP workflow tests that are not
 * about approval storage (RBAC, tenancy, export). The approval/verification logic itself is tested against the real
 * Firestore Emulator with the real rules in rules-tests/storyApproval.emulator.test.ts.
 */
export function createMemoryFirestore(seed: Record<string, FsDoc> = {}): TrustedFirestore & { docs: Map<string, FsDoc> } {
  const docs = new Map<string, FsDoc>(Object.entries(seed).map(([k, v]) => [k, { ...v }]));
  let chain: Promise<unknown> = Promise.resolve();
  return {
    docs,
    isConfigured: () => true,
    // Serialised, buffered writes applied only if fn succeeds (same all-or-nothing contract as the real client).
    transact<T>(fn: (tx: FsTransaction) => Promise<T>): Promise<T> {
      const run = async (): Promise<T> => {
        const ops: Array<() => void> = [];
        const tx: FsTransaction = {
          async get(p) {
            const d = docs.get(p);
            return d ? JSON.parse(JSON.stringify(d)) : null;
          },
          patch(p, fields) {
            ops.push(() => {
              const cur = docs.get(p);
              if (!cur) throw new FirestoreConflictError('المستند غير موجود.');
              docs.set(p, { ...cur, ...(fields as FsDoc) });
            });
          },
          create(p, fields) {
            ops.push(() => {
              if (docs.has(p)) throw new FirestoreConflictError('exists');
              docs.set(p, { ...(fields as FsDoc) });
            });
          },
        };
        const out = await fn(tx);
        const snapshot = new Map([...docs].map(([k, v]) => [k, { ...v }]));
        try {
          for (const op of ops) op();
        } catch (e) {
          docs.clear();
          for (const [k, v] of snapshot) docs.set(k, v);
          throw e;
        }
        return out;
      };
      const next = chain.then(run, run);
      chain = next.catch(() => undefined);
      return next;
    },
    async getDoc(p) {
      const d = docs.get(p);
      return d ? JSON.parse(JSON.stringify(d)) : null;
    },
    async patchDoc(p, fields: Record<string, FsValue>, o) {
      const cur = docs.get(p);
      if (!cur && o?.mustExist) throw new Error('missing');
      docs.set(p, { ...(cur ?? {}), ...(fields as FsDoc) });
    },
    async setDoc(p, fields) {
      docs.set(p, { ...(fields as FsDoc) });
    },
    async incrementDoc(p, field, delta) {
      const cur = docs.get(p) ?? {};
      const v = Number(cur[field] ?? 0) + delta;
      docs.set(p, { ...cur, [field]: v });
      return v;
    },
    async deleteDoc(p) {
      docs.delete(p);
    },
  };
}

export const verifiedStory = (id: string, ownerId: string): FsDoc => {
  const d: FsDoc = {
    id, ownerId, title: 'قصة', originalText: 'نص', reviewStatus: 'verified', publishStatus: 'under_review',
    verifiedRatio: 90, references: [{ bookId: 'b1', title: 'مرجع' }],
  };
  // what a real verification stores, so approval's "text unchanged since verification" check can pass
  return { ...d, verifiedSourceHash: storySourceHash(d), verifiedTextHash: storyTextHash(d) };
};
