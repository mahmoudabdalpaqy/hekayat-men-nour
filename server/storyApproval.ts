import crypto from 'crypto';
import { FirestoreConflictError, type FsDoc, type TrustedFirestore } from './firestoreServer.ts';

/**
 * Server-only story workflow writes. Firestore rules deny clients every protected field, so these functions are
 * the single path to 'verified', 'approved' or 'rejected'. Role checks happen in the route (requireRole), the
 * ownership and state checks happen here against the stored document, never against client-supplied values.
 */
export class ApprovalError extends Error {
  constructor(public status: number, message: string, public code: string) {
    super(message);
  }
}

export function storyTextHash(story: FsDoc): string {
  return crypto
    .createHash('sha256')
    .update(JSON.stringify([String(story.title ?? ''), String(story.originalText ?? ''), String(story.revisedText ?? '')]))
    .digest('hex');
}

/**
 * Hash of EVERY content field that can end up in the approved text: title, originalText and revisedText.
 * Taken when verification starts and re-checked inside the transaction that saves the result, so a change to any
 * of them while verification ran rejects the result.
 * The final text that is shown and approved is `revisedText` (the verifier's output, always set by a verification);
 * originalText is the source it was verified from.
 */
export function storySourceHash(story: FsDoc): string {
  return storyTextHash(story);
}

export interface VerificationResult {
  verificationEvents?: unknown[];
  needsCorrectionEvents?: string[];
  unverifiedEvents?: string[];
  suggestions?: string[];
  references?: unknown[];
  narrationsDifferNote?: string;
  verifiedRatio: number;
  revisedText?: string;
}

const asMapList = (v: unknown, max: number) =>
  (Array.isArray(v) ? v : []).slice(0, max).filter((x) => x && typeof x === 'object') as Record<string, never>[];
const asStrList = (v: unknown, max: number) =>
  (Array.isArray(v) ? v : []).slice(0, max).map((x) => String(x).slice(0, 2000));

/**
 * Step 1 of verification: reads the stored story (never client text), checks ownership and state, and returns the
 * exact text to verify plus its hash. If the client sent a storyText it must equal the stored one.
 */
export async function loadStoryForVerification(
  fs: TrustedFirestore,
  uid: string,
  storyId: string,
  clientText?: string
): Promise<{ title: string; text: string; sourceHash: string }> {
  const story = await fs.getDoc(`stories/${storyId}`);
  if (!story) throw new ApprovalError(404, 'القصة غير موجودة.', 'STORY_NOT_FOUND');
  if (story.ownerId !== uid) throw new ApprovalError(403, 'لا تملك هذه القصة.', 'NOT_OWNER');
  if (story.reviewStatus === 'approved' || ['scheduled', 'published'].includes(String(story.publishStatus))) {
    throw new ApprovalError(409, 'القصة معتمدة. أي تعديل يتطلب إنشاء نسخة جديدة وإعادة الاعتماد.', 'ALREADY_APPROVED');
  }
  const text = String(story.originalText ?? '');
  if (!text.trim()) throw new ApprovalError(400, 'نص القصة المحفوظ فارغ.', 'EMPTY_STORY');
  if (typeof clientText === 'string' && clientText.trim() !== text.trim()) {
    throw new ApprovalError(409, 'النص المرسل لا يطابق النص المحفوظ للقصة. احفظ التعديل أولاً ثم أعد التحقق.', 'TEXT_MISMATCH');
  }
  return { title: String(story.title ?? ''), text, sourceHash: storySourceHash(story) };
}

/**
 * Saves the server-computed verification result on the caller's own story, atomically, only if the stored text is
 * still exactly the text that was verified (`expectedSourceHash`). Never approves. Records verifiedSourceHash and
 * verifiedTextHash so an approval can later prove the text did not change.
 */
export async function saveVerificationResult(
  fs: TrustedFirestore,
  uid: string,
  storyId: string,
  expectedSourceHash: string,
  r: VerificationResult
): Promise<void> {
  const ratio = Math.max(0, Math.min(100, Number(r.verifiedRatio) || 0));
  await fs.transact(async (tx) => {
    const story = await tx.get(`stories/${storyId}`);
    if (!story) throw new ApprovalError(404, 'القصة غير موجودة.', 'STORY_NOT_FOUND');
    if (story.ownerId !== uid) throw new ApprovalError(403, 'لا تملك هذه القصة.', 'NOT_OWNER');
    if (story.reviewStatus === 'approved' || ['scheduled', 'published'].includes(String(story.publishStatus))) {
      throw new ApprovalError(409, 'القصة معتمدة. أي تعديل يتطلب إنشاء نسخة جديدة وإعادة الاعتماد.', 'ALREADY_APPROVED');
    }
    if (storySourceHash(story) !== expectedSourceHash) {
      throw new ApprovalError(409, 'تغيّر نص القصة أثناء التحقق. أعد التحقق.', 'TEXT_CHANGED_DURING_VERIFICATION');
    }
    // The final text is always something the verifier examined: its own revision, or else the verified original.
    // A revisedText that was on the story before verification (and never examined) is replaced, never carried over.
    const revised = typeof r.revisedText === 'string' && r.revisedText.trim() ? r.revisedText.slice(0, 50000) : String(story.originalText ?? '');
    const finalStory = { ...story, ...(revised !== undefined ? { revisedText: revised } : {}) };
    tx.patch(`stories/${storyId}`, {
      reviewStatus: 'verified',
      publishStatus: 'under_review',
      verifiedRatio: ratio,
      verificationEvents: asMapList(r.verificationEvents, 40) as never,
      needsCorrectionEvents: asStrList(r.needsCorrectionEvents, 40),
      unverifiedEvents: asStrList(r.unverifiedEvents, 40),
      suggestions: asStrList(r.suggestions, 20),
      references: asMapList(r.references, 40) as never,
      ...(r.narrationsDifferNote ? { narrationsDifferNote: String(r.narrationsDifferNote).slice(0, 3000) } : {}),
      revisedText: revised,
      verifiedSourceHash: expectedSourceHash,
      verifiedTextHash: storyTextHash(finalStory),
      updatedAt: new Date(),
    });
  });
}

export interface DecisionActor {
  uid: string;
  role: string;
  email?: string;
}

/**
 * Reviewer/admin decision, one Firestore transaction: the story state is read inside it, the audit record and the
 * story update commit together or not at all, and two concurrent approvals cannot both succeed. Approve requires a
 * verified story with references whose text still matches the verified hash, rejects reviewers acting on their own
 * story, and stamps approver and time from the verified token.
 */
export async function applyReviewDecision(
  fs: TrustedFirestore,
  actor: DecisionActor,
  storyId: string,
  decision: 'approved' | 'rejected',
  note?: string
): Promise<{ approvalId: string; ownerId: string }> {
  if (actor.role !== 'admin' && actor.role !== 'reviewer') {
    throw new ApprovalError(403, 'صلاحية المراجع أو المدير مطلوبة.', 'ROLE_REQUIRED');
  }
  try {
    return await fs.transact(async (tx) => {
      const story = await tx.get(`stories/${storyId}`);
      if (!story) throw new ApprovalError(404, 'القصة غير موجودة.', 'STORY_NOT_FOUND');
      const ownerId = String(story.ownerId ?? '');
      if (actor.role === 'reviewer' && ownerId === actor.uid) {
        throw new ApprovalError(403, 'لا يجوز للمراجع اعتماد قصته الخاصة.', 'SELF_REVIEW');
      }
      const before = { reviewStatus: story.reviewStatus, publishStatus: story.publishStatus };
      const textHash = storyTextHash(story);
      if (decision === 'approved') {
        if (story.reviewStatus === 'approved') {
          throw new ApprovalError(409, 'القصة معتمدة بالفعل.', 'ALREADY_APPROVED');
        }
        if (story.reviewStatus !== 'verified') {
          throw new ApprovalError(409, 'لا تُعتمد القصة قبل اكتمال التحقق منها.', 'NOT_VERIFIED');
        }
        if (!Array.isArray(story.references) || story.references.length === 0) {
          throw new ApprovalError(409, 'لا يمكن اعتماد قصة بلا مراجع موثقة.', 'NO_REFERENCES');
        }
        if (typeof story.verifiedTextHash !== 'string' || story.verifiedTextHash !== textHash) {
          throw new ApprovalError(409, 'تغيّر نص القصة بعد التحقق منها. أعد التحقق قبل الاعتماد.', 'TEXT_CHANGED_AFTER_VERIFICATION');
        }
      }
      const now = new Date();
      const approvalId = `${storyId}_${now.getTime()}_${crypto.randomBytes(4).toString('hex')}`;
      tx.create(`storyApprovals/${approvalId}`, {
        id: approvalId,
        storyId,
        ownerId,
        decision,
        decidedBy: actor.uid,
        decidedByRole: actor.role,
        decidedAt: now.toISOString(),
        textHash,
        before: before as never,
        ...(note ? { note: note.slice(0, 1000) } : {}),
      });
      tx.patch(
        `stories/${storyId}`,
        decision === 'approved'
          ? {
              reviewStatus: 'approved',
              publishStatus: 'approved',
              approvedBy: actor.uid,
              approvedByRole: actor.role,
              approvedAt: now.toISOString(),
              approvedTextHash: textHash,
              updatedAt: now,
            }
          : { reviewStatus: 'rejected', publishStatus: 'draft', updatedAt: now }
      );
      return { approvalId, ownerId };
    });
  } catch (e) {
    if (e instanceof FirestoreConflictError) throw new ApprovalError(409, 'تعارض أثناء حفظ القرار. أعد المحاولة.', 'CONFLICT');
    throw e;
  }
}
