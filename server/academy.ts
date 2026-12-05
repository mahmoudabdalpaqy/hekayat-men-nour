/**
 * The learning academy (mandate 15): courses made of lessons and questions, quizzes graded on the server, review
 * flashcards, and per-user progress. The same rule as the encyclopedia holds: every lesson and every question
 * carries a source a learner can open, a question reaches learners only after a named human who is not its author
 * approves it, and AI-origin questions can never be approved by the AI or by their own requester.
 * Essay questions are never auto-graded: the learner sees the model answer and its source and marks themselves.
 */
import fs from 'node:fs';
import path from 'node:path';
import { writeFileAtomic } from './atomicFile.ts';
import { sourceIsOpenable, type SourceRef } from './encyclopedia.ts';

export class AcademyError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
    this.name = 'AcademyError';
  }
}

export interface Lesson { id: string; title: string; body: string; sources: SourceRef[] }
export interface Question {
  id: string;
  kind: 'mcq' | 'essay';
  prompt: string;
  choices?: string[];
  answerIndex?: number;
  modelAnswer?: string;
  sources: SourceRef[];
  origin: 'human' | 'ai';
  createdBy: string;
  status: 'draft' | 'approved';
  approvedBy?: string;
}
export interface Course {
  id: string;
  title: string;
  description: string;
  lessons: Lesson[];
  questions: Question[];
  createdBy: string;
  updatedAt: string;
}
export interface Attempt { courseId: string; at: string; score: number; total: number }

export function validateCourse(c: Course): string[] {
  const p: string[] = [];
  if (!c.title?.trim()) p.push('عنوان المسار مطلوب.');
  for (const l of c.lessons ?? []) {
    if (!l.title?.trim() || !l.body?.trim()) p.push('درس ناقص العنوان أو النص.');
    if (!l.sources?.length || l.sources.some((s) => !sourceIsOpenable(s))) p.push(`درس بلا مصدر قابل للفتح: ${l.title ?? ''}`);
  }
  for (const q of c.questions ?? []) {
    if (!q.prompt?.trim()) p.push('سؤال فارغ.');
    if (!q.sources?.length || q.sources.some((s) => !sourceIsOpenable(s))) p.push(`سؤال بلا مصدر قابل للفتح: ${q.prompt?.slice(0, 40) ?? ''}`);
    if (q.kind === 'mcq') {
      const n = q.choices?.length ?? 0;
      if (n < 2 || n > 8 || q.choices!.some((x) => !String(x).trim())) p.push('سؤال الاختيار يحتاج من 2 إلى 8 خيارات غير فارغة.');
      if (!Number.isInteger(q.answerIndex) || (q.answerIndex as number) < 0 || (q.answerIndex as number) >= n) p.push('الإجابة الصحيحة خارج الخيارات.');
    } else if (q.kind === 'essay') {
      if (!q.modelAnswer?.trim()) p.push('السؤال المقالي يحتاج إجابة نموذجية.');
    } else p.push('نوع السؤال غير معروف.');
    if (q.status === 'approved') {
      if (!q.approvedBy || q.approvedBy === 'ai') p.push('الاعتماد يحتاج مراجعاً بشرياً مسجّلاً.');
      if (q.approvedBy === q.createdBy) p.push('لا يعتمد الكاتب سؤاله بنفسه.');
    }
  }
  const ids = [...(c.lessons ?? []).map((l) => l.id), ...(c.questions ?? []).map((q) => q.id)];
  if (new Set(ids).size !== ids.length) p.push('معرّفات مكرّرة داخل المسار.');
  return p;
}

export function approveQuestion(c: Course, qid: string, reviewer: string): Course {
  const q = c.questions.find((x) => x.id === qid);
  if (!q) throw new AcademyError('السؤال غير موجود.', 404);
  if (!reviewer || reviewer === 'ai') throw new AcademyError('المراجع يجب أن يكون شخصاً مسجّلاً.', 403);
  if (reviewer === q.createdBy) throw new AcademyError('لا يعتمد الكاتب سؤاله بنفسه.', 403);
  const next: Course = { ...c, questions: c.questions.map((x) => (x.id === qid ? { ...x, status: 'approved', approvedBy: reviewer } : x)) };
  const problems = validateCourse(next);
  if (problems.length) throw new AcademyError(problems.join(' · '), 422);
  return next;
}

/** What a learner may see: lessons with sources, approved questions, and never the answer key. */
export function learnerView(c: Course) {
  return {
    id: c.id, title: c.title, description: c.description, lessons: c.lessons,
    questions: c.questions.filter((q) => q.status === 'approved').map((q) => ({ id: q.id, kind: q.kind, prompt: q.prompt, choices: q.choices, sources: q.sources })),
  };
}

export function gradeAttempt(c: Course, answers: Record<string, unknown>, now = new Date()) {
  const mcq = c.questions.filter((q) => q.status === 'approved' && q.kind === 'mcq');
  if (!mcq.length) throw new AcademyError('لا توجد أسئلة اختيار معتمدة في هذا المسار.', 422);
  const results = mcq.map((q) => ({ id: q.id, correct: answers[q.id] === q.answerIndex, answerIndex: q.answerIndex as number, sources: q.sources }));
  const score = results.filter((r) => r.correct).length;
  const essays = c.questions.filter((q) => q.status === 'approved' && q.kind === 'essay').map((q) => ({ id: q.id, modelAnswer: q.modelAnswer, sources: q.sources }));
  return { attempt: { courseId: c.id, at: now.toISOString(), score, total: mcq.length } as Attempt, results, essays };
}

/**
 * Editing a course (mandate 15 editor). Every edit goes through the same validation as creation, so a course can never
 * be saved with a lesson or question that has no openable source. Changing a question's content sends it back to draft
 * and makes the editor its author, so an approved question can never be altered and stay approved, and the person who
 * edited it can never be the one who approves the edit.
 */
export type CourseEdit =
  | { op: 'update-course'; title?: string; description?: string }
  | { op: 'add-lesson'; lesson: { title: string; body: string; sources: SourceRef[] } }
  | { op: 'update-lesson'; id: string; title?: string; body?: string; sources?: SourceRef[] }
  | { op: 'remove-lesson'; id: string }
  | { op: 'move-lesson'; id: string; to: number }
  | { op: 'add-question'; question: Partial<Question> }
  | { op: 'update-question'; id: string; patch: Partial<Pick<Question, 'prompt' | 'choices' | 'answerIndex' | 'modelAnswer' | 'sources' | 'kind'>> }
  | { op: 'remove-question'; id: string };

export function applyCourseEdit(c: Course, e: CourseEdit, actor: string, now = new Date()): Course {
  if (!actor || actor === 'ai') throw new AcademyError('المحرّر يجب أن يكون شخصاً مسجّلاً.', 403);
  const stamp = { updatedAt: now.toISOString() };
  const lessonIdx = (id: string) => {
    const i = c.lessons.findIndex((l) => l.id === id);
    if (i < 0) throw new AcademyError('الدرس غير موجود.', 404);
    return i;
  };
  const questionIdx = (id: string) => {
    const i = c.questions.findIndex((q) => q.id === id);
    if (i < 0) throw new AcademyError('السؤال غير موجود.', 404);
    return i;
  };
  let next: Course;
  switch (e.op) {
    case 'update-course':
      next = { ...c, title: e.title ?? c.title, description: e.description ?? c.description, ...stamp };
      break;
    case 'add-lesson':
      next = { ...c, lessons: [...c.lessons, { id: newAcademyId('les', now.getTime()), title: String(e.lesson.title ?? ''), body: String(e.lesson.body ?? ''), sources: Array.isArray(e.lesson.sources) ? e.lesson.sources : [] }], ...stamp };
      break;
    case 'update-lesson': {
      const i = lessonIdx(e.id); const l = c.lessons[i];
      const lessons = [...c.lessons];
      lessons[i] = { ...l, title: e.title ?? l.title, body: e.body ?? l.body, sources: Array.isArray(e.sources) ? e.sources : l.sources };
      next = { ...c, lessons, ...stamp };
      break;
    }
    case 'remove-lesson':
      lessonIdx(e.id);
      next = { ...c, lessons: c.lessons.filter((l) => l.id !== e.id), ...stamp };
      break;
    case 'move-lesson': {
      const i = lessonIdx(e.id);
      const to = Math.max(0, Math.min(c.lessons.length - 1, Math.trunc(Number(e.to))));
      if (!Number.isFinite(to)) throw new AcademyError('موضع غير صالح.', 422);
      const lessons = [...c.lessons]; const [m] = lessons.splice(i, 1); lessons.splice(to, 0, m);
      next = { ...c, lessons, ...stamp };
      break;
    }
    case 'add-question': {
      const q = e.question;
      next = { ...c, questions: [...c.questions, {
        id: newAcademyId('q', now.getTime()), kind: q.kind === 'essay' ? 'essay' : 'mcq', prompt: String(q.prompt ?? ''),
        choices: q.choices, answerIndex: q.answerIndex, modelAnswer: q.modelAnswer, sources: Array.isArray(q.sources) ? q.sources : [],
        origin: q.origin === 'ai' ? 'ai' : 'human', createdBy: actor, status: 'draft',
      } as Question], ...stamp };
      break;
    }
    case 'update-question': {
      const i = questionIdx(e.id); const q = c.questions[i];
      const kind = e.patch.kind === 'essay' || e.patch.kind === 'mcq' ? e.patch.kind : q.kind;
      const edited: Question = { ...q, ...e.patch, kind, id: q.id, origin: q.origin, createdBy: actor, status: 'draft' };
      delete edited.approvedBy;
      if (kind === 'essay') { delete edited.choices; delete edited.answerIndex; } else delete edited.modelAnswer;
      const questions = [...c.questions]; questions[i] = edited;
      next = { ...c, questions, ...stamp };
      break;
    }
    case 'remove-question':
      questionIdx(e.id);
      next = { ...c, questions: c.questions.filter((q) => q.id !== e.id), ...stamp };
      break;
    default:
      throw new AcademyError('تعديل غير معروف.', 400);
  }
  const problems = validateCourse(next);
  if (problems.length) throw new AcademyError(problems.join(' · '), 422);
  return next;
}

/**
 * Spaced repetition for review cards: five boxes, a card moves up when remembered and back to the first box when not.
 * Pure date arithmetic, nothing leaves the machine.
 */
export const REVIEW_DAYS = [1, 2, 4, 8, 16] as const;
export interface CardState { box: number; due: string; reviews: number }
export function reviewCard(prev: CardState | undefined, remembered: boolean, now = new Date()): CardState {
  const box = remembered ? Math.min(REVIEW_DAYS.length - 1, (prev?.box ?? -1) + 1) : 0;
  const due = new Date(now.getTime() + REVIEW_DAYS[box] * 86_400_000).toISOString();
  return { box, due, reviews: (prev?.reviews ?? 0) + 1 };
}
export const cardIsDue = (s: CardState | undefined, now = new Date()) => !s || new Date(s.due).getTime() <= now.getTime();

let n = 0;
export const newAcademyId = (p: string, now = Date.now()) => `${p}_${now.toString(36)}_${(++n % 1000).toString(36)}`;

export class AcademyStore {
  constructor(private readonly dir: string) {}
  private f = (name: string) => path.join(this.dir, name);
  private load<T>(name: string, fallback: T): T {
    try { return JSON.parse(fs.readFileSync(this.f(name), 'utf8')) as T; } catch { return fallback; }
  }
  private save(name: string, v: unknown) { fs.mkdirSync(this.dir, { recursive: true }); writeFileAtomic(this.f(name), JSON.stringify(v, null, 2)); }
  courses(): Course[] { return this.load<Course[]>('academy-courses.json', []); }
  course(id: string) { return this.courses().find((c) => c.id === id) ?? null; }
  putCourse(c: Course): Course {
    const p = validateCourse(c);
    if (p.length) throw new AcademyError(p.join(' · '), 422);
    const all = this.courses(); const i = all.findIndex((x) => x.id === c.id);
    if (i >= 0) all[i] = c; else all.push(c);
    this.save('academy-courses.json', all); return c;
  }
  removeCourse(id: string) { const all = this.courses(); const rest = all.filter((c) => c.id !== id); this.save('academy-courses.json', rest); return rest.length !== all.length; }
  progress(uid: string): Attempt[] { return this.load<Record<string, Attempt[]>>('academy-progress.json', {})[uid] ?? []; }
  /** Account deletion: a user's quiz results go with the account. */
  removeUser(uid: string) {
    const all = this.load<Record<string, Attempt[]>>('academy-progress.json', {});
    const cards = this.load<Record<string, Record<string, CardState>>>('academy-cards.json', {});
    const hadCards = uid in cards;
    if (hadCards) { delete cards[uid]; this.save('academy-cards.json', cards); }
    if (!(uid in all)) return hadCards;
    delete all[uid]; this.save('academy-progress.json', all); return true;
  }
  cardStates(uid: string): Record<string, CardState> {
    return this.load<Record<string, Record<string, CardState>>>('academy-cards.json', {})[uid] ?? {};
  }
  reviewCard(uid: string, cardId: string, remembered: boolean, now = new Date()): CardState {
    const all = this.load<Record<string, Record<string, CardState>>>('academy-cards.json', {});
    const mine = all[uid] ?? {};
    mine[cardId] = reviewCard(mine[cardId], remembered, now);
    all[uid] = mine; this.save('academy-cards.json', all);
    return mine[cardId];
  }
  record(uid: string, a: Attempt) {
    const all = this.load<Record<string, Attempt[]>>('academy-progress.json', {});
    all[uid] = [...(all[uid] ?? []), a].slice(-200);
    this.save('academy-progress.json', all);
  }
}
