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
    if (!(uid in all)) return false;
    delete all[uid]; this.save('academy-progress.json', all); return true;
  }
  record(uid: string, a: Attempt) {
    const all = this.load<Record<string, Attempt[]>>('academy-progress.json', {});
    all[uid] = [...(all[uid] ?? []), a].slice(-200);
    this.save('academy-progress.json', all);
  }
}
