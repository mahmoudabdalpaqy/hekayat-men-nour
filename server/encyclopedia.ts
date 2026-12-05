/**
 * The knowledge encyclopedia (mandate 11): linked entries - people, events, places, battles, dates, terms, books,
 * authors - where every entry carries its sources, its dates, its relations and a verification level, and where
 * facts are kept apart from opinions and disputed narrations.
 *
 * The rule the mandate sets is a hard gate, not a style note: nothing becomes "verified" without a source that a
 * reader can open (a book page or a URL), and nothing an AI wrote can be verified or published by the AI itself -
 * a named human reviewer has to do that. `validateEntry` is the single place that enforces it, and the store
 * refuses to save an entry that fails it.
 */
import fs from 'node:fs';
import path from 'node:path';
import { writeFileAtomic } from './atomicFile.ts';
import { getBookIndex, STARTER_OWNER_ID } from './libraryStore.ts';

export const ENTRY_KINDS = ['person', 'event', 'place', 'battle', 'date', 'term', 'book', 'author'] as const;
export type EntryKind = (typeof ENTRY_KINDS)[number];

export const CLAIM_KINDS = ['fact', 'opinion', 'disputed'] as const;
export type ClaimKind = (typeof CLAIM_KINDS)[number];

export const VERIFICATION_LEVELS = ['draft', 'needs_review', 'verified', 'disputed'] as const;
export type Verification = (typeof VERIFICATION_LEVELS)[number];

export interface SourceRef {
  /** A book in the app's library, when the source is one of its books. */
  bookId?: string;
  title: string;
  author?: string;
  /** The printed page the sentence came from, as the book prints it. */
  page?: string | null;
  /** A public link, for sources that are not in the library. */
  url?: string;
}

export interface Claim {
  id: string;
  kind: ClaimKind;
  /** The sentence as written in the source (verbatim for extractive drafts, never paraphrased by a model). */
  text: string;
  sources: SourceRef[];
}

export interface EntryDate {
  label: string;
  hijri?: string | null;
  gregorian?: string | null;
  source: SourceRef;
}

export interface Relation {
  entryId: string;
  /** What the link means: teacher_of, student_of, took_place_in, participated_in, wrote, about, same_as... */
  kind: string;
}

export interface ReviewNote {
  at: string;
  by: string;
  note: string;
  decision: 'note' | 'verified' | 'disputed' | 'sent_back';
}

export interface EncyclopediaEntry {
  id: string;
  kind: EntryKind;
  title: string;
  aliases: string[];
  /** The definition: a short paragraph the reader sees first. */
  summary: string;
  claims: Claim[];
  dates: EntryDate[];
  relations: Relation[];
  verification: Verification;
  reviewNotes: ReviewNote[];
  /** Who wrote it. 'ai' entries can never be verified by the same machine. */
  origin: 'human' | 'ai';
  createdBy: string;
  /** The last person who changed the text. They cannot be the one who verifies that change. */
  editedBy?: string;
  createdAt: string;
  updatedAt: string;
}

export class EncyclopediaError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
    this.name = 'EncyclopediaError';
  }
}

export interface ValidationProblem {
  code: string;
  message: string;
}

export function sourceIsOpenable(s: SourceRef): boolean {
  if (!s || typeof s.title !== 'string' || !s.title.trim()) return false;
  const hasPage = typeof s.page === 'string' && s.page.trim().length > 0;
  const hasUrl = typeof s.url === 'string' && /^https?:\/\//i.test(s.url);
  const hasBook = typeof s.bookId === 'string' && s.bookId.trim().length > 0;
  // A book reference is only openable when it also says where inside the book.
  return hasUrl || (hasBook && hasPage);
}

/**
 * The whole rights-of-way for an encyclopedia entry. Returns every problem instead of the first, so a review
 * screen can show a writer everything that is missing at once.
 */
export function validateEntry(entry: EncyclopediaEntry): ValidationProblem[] {
  const problems: ValidationProblem[] = [];
  if (!ENTRY_KINDS.includes(entry.kind)) problems.push({ code: 'kind', message: 'نوع العنصر غير معروف.' });
  if (!entry.title?.trim()) problems.push({ code: 'title', message: 'العنوان مطلوب.' });
  if (!entry.summary?.trim()) problems.push({ code: 'summary', message: 'التعريف مطلوب.' });
  if (!entry.claims?.length) problems.push({ code: 'claims', message: 'العنصر بلا أي مادة مصدرها معروف.' });

  const claims = entry.claims ?? [];
  for (const c of claims) {
    if (!CLAIM_KINDS.includes(c.kind)) problems.push({ code: 'claim_kind', message: `نوع المادة غير معروف: ${c.kind}` });
    if (!c.text?.trim()) problems.push({ code: 'claim_text', message: 'مادة فارغة.' });
    if (!c.sources?.length) {
      problems.push({ code: 'claim_source', message: `مادة بلا مصدر: «${c.text?.slice(0, 60) ?? ''}»` });
      continue;
    }
    if (c.sources.some((s) => !sourceIsOpenable(s))) {
      problems.push({ code: 'source_not_openable', message: `مصدر غير قابل للفتح (يحتاج صفحة أو رابطاً): «${c.text?.slice(0, 60) ?? ''}»` });
    }
  }

  for (const d of entry.dates ?? []) {
    if (!d.label?.trim()) problems.push({ code: 'date_label', message: 'تاريخ بلا وصف.' });
    if (!d.source || !sourceIsOpenable(d.source)) problems.push({ code: 'date_source', message: `تاريخ بلا مصدر قابل للفتح: ${d.label ?? ''}` });
  }

  const ids = new Set<string>();
  for (const r of entry.relations ?? []) {
    if (!r.entryId?.trim()) problems.push({ code: 'relation_target', message: 'علاقة بلا عنصر.' });
    else if (r.entryId === entry.id) problems.push({ code: 'relation_self', message: 'العنصر مرتبط بنفسه.' });
    else if (ids.has(`${r.kind}:${r.entryId}`)) problems.push({ code: 'relation_dup', message: 'علاقة مكرّرة.' });
    ids.add(`${r.kind}:${r.entryId}`);
  }

  // Only the two states that claim authority are gated this hard.
  if (entry.verification === 'verified' || entry.verification === 'disputed') {
    if (!claims.length) problems.push({ code: 'verify_empty', message: 'لا يمكن توثيق عنصر بلا مادة.' });
    const unsourced = claims.filter((c) => !c.sources?.length || c.sources.some((s) => !sourceIsOpenable(s)));
    if (unsourced.length) problems.push({ code: 'verify_unsourced', message: 'كل مادة يجب أن يكون لها مصدر قابل للفتح قبل التوثيق.' });
    if (!entry.reviewNotes?.some((n) => n.decision === 'verified' || n.decision === 'disputed')) {
      problems.push({ code: 'verify_reviewer', message: 'التوثيق يحتاج مراجعة بشرية مسجّلة بالاسم.' });
    }
    if (entry.origin === 'ai') {
      const human = entry.reviewNotes?.some((n) => n.decision === 'verified' && n.by && n.by !== 'ai' && n.by !== entry.createdBy);
      if (!human) problems.push({ code: 'ai_self_verify', message: 'محتوى كتبه الذكاء الاصطناعي لا يُوثّق إلا بمراجع بشري مستقل.' });
    }
  }
  return problems;
}

/** Publishing means showing it as settled knowledge, so only a verified entry may be published. */
export function assertPublishable(entry: EncyclopediaEntry): void {
  const problems = validateEntry(entry);
  if (problems.length) throw new EncyclopediaError(problems.map((p) => p.message).join(' · '), 422);
  if (entry.verification !== 'verified') throw new EncyclopediaError('لا يُنشر عنصر غير موثّق.', 422);
}

const STORE_FILE = 'encyclopedia.json';

interface StoreShape {
  version: 1;
  entries: EncyclopediaEntry[];
}

export class EncyclopediaStore {
  constructor(private readonly dataDir: string) {}

  private file(): string {
    return path.join(this.dataDir, STORE_FILE);
  }

  private read(): StoreShape {
    try {
      const raw = fs.readFileSync(this.file(), 'utf8');
      const parsed = JSON.parse(raw) as StoreShape;
      if (!parsed || !Array.isArray(parsed.entries)) return { version: 1, entries: [] };
      return parsed;
    } catch {
      return { version: 1, entries: [] };
    }
  }

  private write(shape: StoreShape): void {
    fs.mkdirSync(this.dataDir, { recursive: true });
    writeFileAtomic(this.file(), JSON.stringify(shape, null, 2));
  }

  list(filter: { kind?: EntryKind; q?: string; verifiedOnly?: boolean } = {}): EncyclopediaEntry[] {
    const q = filter.q?.trim().toLowerCase();
    return this.read().entries.filter((e) => {
      if (filter.kind && e.kind !== filter.kind) return false;
      if (filter.verifiedOnly && e.verification !== 'verified') return false;
      if (!q) return true;
      return `${e.title} ${e.aliases.join(' ')} ${e.summary}`.toLowerCase().includes(q);
    });
  }

  get(id: string): EncyclopediaEntry | null {
    return this.read().entries.find((e) => e.id === id) ?? null;
  }

  /** Saves only what passes validation; a draft still has to carry its sources. */
  save(entry: EncyclopediaEntry): EncyclopediaEntry {
    const problems = validateEntry(entry);
    if (problems.length) throw new EncyclopediaError(problems.map((p) => p.message).join(' · '), 422);
    const shape = this.read();
    const i = shape.entries.findIndex((e) => e.id === entry.id);
    if (i >= 0) shape.entries[i] = entry;
    else shape.entries.push(entry);
    this.write(shape);
    return entry;
  }

  remove(id: string): boolean {
    const shape = this.read();
    const before = shape.entries.length;
    shape.entries = shape.entries.filter((e) => e.id !== id);
    if (shape.entries.length === before) return false;
    this.write(shape);
    return true;
  }
}

let counter = 0;
export function newEntryId(now = Date.now()): string {
  counter = (counter + 1) % 1000;
  return `ent_${now.toString(36)}_${counter.toString(36)}`;
}

/**
 * Builds a draft entry from one real page of a library book: the definition and the claim are the book's own
 * sentences, cut out of the index verbatim, with the printed page attached. No model is involved, so a draft can
 * never contain a sentence the book does not contain.
 */
export async function draftEntryFromBookPage(input: {
  bookId: string;
  ownerId: string;
  page: number;
  kind: EntryKind;
  title: string;
  createdBy: string;
  dataDir?: string;
  now?: Date;
}): Promise<EncyclopediaEntry> {
  const index = (await getBookIndex(input.bookId, input.ownerId, input.dataDir)) ?? (await getBookIndex(input.bookId, STARTER_OWNER_ID, input.dataDir));
  if (!index) throw new EncyclopediaError('الكتاب غير موجود في الفهرس.', 404);
  const chunk = index.chunks.find((c) => c.pdfPageNumber === input.page) ?? index.chunks.find((c) => c.pdfPageNumber >= input.page);
  if (!chunk) throw new EncyclopediaError('لا يوجد نص في هذه الصفحة.', 404);
  const sentences = chunk.text
    .split(/(?<=[.!؟])\s+|\n+/u)
    .map((s) => s.trim())
    .filter((s) => s.length >= 40);
  const passage = sentences.slice(0, 2).join(' ').slice(0, 600);
  if (!passage) throw new EncyclopediaError('لم يُعثر على جملة صالحة في هذه الصفحة.', 422);
  const at = (input.now ?? new Date()).toISOString();
  const source: SourceRef = {
    bookId: input.bookId,
    title: index.bookTitle,
    author: index.author,
    page: chunk.printedPageNumber ?? String(chunk.pdfPageNumber),
    url: index.sourceUrl,
  };
  const entry: EncyclopediaEntry = {
    id: newEntryId((input.now ?? new Date()).getTime()),
    kind: input.kind,
    title: input.title.trim(),
    aliases: [],
    summary: passage,
    claims: [{ id: `clm_${(input.now ?? new Date()).getTime().toString(36)}`, kind: 'fact', text: passage, sources: [source] }],
    dates: [],
    relations: [],
    verification: 'draft',
    reviewNotes: [],
    origin: 'ai',
    createdBy: input.createdBy,
    createdAt: at,
    updatedAt: at,
  };
  const problems = validateEntry(entry);
  if (problems.length) throw new EncyclopediaError(problems.map((p) => p.message).join(' · '), 422);
  return entry;
}

/**
 * A human reviewer's decision. The reviewer is recorded by uid, may not be the entry's author, and a verified
 * entry must still pass every gate in validateEntry or the decision is refused and nothing changes.
 */
export function applyReview(
  entry: EncyclopediaEntry,
  reviewer: { uid: string },
  decision: 'verified' | 'disputed' | 'sent_back' | 'note',
  note: string,
  now = new Date(),
): EncyclopediaEntry {
  if (!reviewer.uid || reviewer.uid === 'ai') throw new EncyclopediaError('المراجع يجب أن يكون شخصاً مسجّلاً.', 403);
  if (reviewer.uid === entry.createdBy && (decision === 'verified' || decision === 'disputed')) {
    throw new EncyclopediaError('لا يراجع الكاتب عنصره بنفسه.', 403);
  }
  if (entry.editedBy && reviewer.uid === entry.editedBy && (decision === 'verified' || decision === 'disputed')) {
    throw new EncyclopediaError('لا يراجع المحرّر تعديله بنفسه.', 403);
  }
  if (!['verified', 'disputed', 'sent_back', 'note'].includes(decision)) throw new EncyclopediaError('قرار غير معروف.', 400);
  const text = String(note ?? '').trim().slice(0, 1000);
  if (decision !== 'note' && !text) throw new EncyclopediaError('اكتب ملاحظة المراجعة.', 400);
  const at = now.toISOString();
  const next: EncyclopediaEntry = {
    ...entry,
    reviewNotes: [...entry.reviewNotes, { at, by: reviewer.uid, note: text, decision }],
    verification: decision === 'verified' ? 'verified' : decision === 'disputed' ? 'disputed' : decision === 'sent_back' ? 'draft' : entry.verification,
    updatedAt: at,
  };
  const problems = validateEntry(next);
  if (problems.length) throw new EncyclopediaError(problems.map((p) => p.message).join(' · '), 422);
  return next;
}
