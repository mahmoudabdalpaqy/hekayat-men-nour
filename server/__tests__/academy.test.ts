import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AcademyStore, AcademyError, applyCourseEdit, reviewCard, cardIsDue, approveQuestion, gradeAttempt, learnerView, validateCourse, type Course } from '../academy.ts';

const src = { bookId: 'b', title: 'السيرة', page: '3' };
const course = (over: Partial<Course> = {}): Course => ({
  id: 'c1', title: 'السيرة', description: '', createdBy: 'u1', updatedAt: '', lessons: [{ id: 'l1', title: 'المولد', body: 'نص', sources: [src] }],
  questions: [
    { id: 'q1', kind: 'mcq', prompt: 'متى؟', choices: ['أ', 'ب'], answerIndex: 1, sources: [src], origin: 'human', createdBy: 'u1', status: 'draft' },
    { id: 'q2', kind: 'essay', prompt: 'اشرح', modelAnswer: 'شرح', sources: [src], origin: 'ai', createdBy: 'u1', status: 'draft' },
  ], ...over,
});

describe('academy rules', () => {
  it('accepts a sourced course', () => assert.deepEqual(validateCourse(course()), []));
  it('rejects unsourced lesson/question, bad mcq, essay without answer', () => {
    const c = course();
    c.lessons[0].sources = []; c.questions[0].sources = [{ title: 'x' }]; c.questions[0].answerIndex = 5; c.questions[1].modelAnswer = '';
    assert.ok(validateCourse(c).length >= 4);
  });
  it('author and ai cannot approve; independent reviewer can', () => {
    assert.throws(() => approveQuestion(course(), 'q1', 'u1'), AcademyError);
    assert.throws(() => approveQuestion(course(), 'q1', 'ai'), AcademyError);
    assert.equal(approveQuestion(course(), 'q1', 'rev').questions[0].status, 'approved');
  });
  it('a hand-forged approved question with no reviewer is refused on save', () => {
    const c = course(); c.questions[0].status = 'approved';
    assert.ok(validateCourse(c).length > 0);
  });
  it('learners see only approved questions and never the answer key', () => {
    const v = learnerView(approveQuestion(course(), 'q1', 'rev'));
    assert.equal(v.questions.length, 1);
    assert.ok(!JSON.stringify(v).includes('answerIndex') && !JSON.stringify(v).includes('modelAnswer'));
  });
  it('grades on the server; essays are returned for self-marking, not scored', () => {
    let c = approveQuestion(course(), 'q1', 'rev'); c = approveQuestion(c, 'q2', 'rev');
    const g = gradeAttempt(c, { q1: 1 });
    assert.equal(g.attempt.score, 1); assert.equal(g.attempt.total, 1); assert.equal(g.essays.length, 1);
    assert.equal(gradeAttempt(c, { q1: 0 }).attempt.score, 0);
    assert.throws(() => gradeAttempt(course(), {}), AcademyError);
  });
  it('store keeps courses and per-user progress', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acad-')); const s = new AcademyStore(dir);
    s.putCourse(course()); assert.equal(new AcademyStore(dir).course('c1')?.title, 'السيرة');
    s.record('u9', { courseId: 'c1', at: 'x', score: 1, total: 2 }); assert.equal(s.progress('u9').length, 1); assert.equal(s.progress('u8').length, 0);
  });
});

describe('academy and account data', () => {
  it('removeUser erases only that user\'s results', () => {
    const s = new AcademyStore(fs.mkdtempSync(path.join(os.tmpdir(), 'acad-')));
    s.record('a', { courseId: 'c', at: 'x', score: 1, total: 1 }); s.record('b', { courseId: 'c', at: 'x', score: 0, total: 1 });
    assert.equal(s.removeUser('a'), true); assert.equal(s.progress('a').length, 0); assert.equal(s.progress('b').length, 1); assert.equal(s.removeUser('a'), false);
  });
});

describe('academy editor', () => {
  const NOW = new Date('2026-12-05T10:00:00Z');
  it('adds, edits, moves and removes lessons, each re-validated', () => {
    let c = applyCourseEdit(course(), { op: 'add-lesson', lesson: { title: 'الهجرة', body: 'نص', sources: [src] } }, 'ed', NOW);
    assert.equal(c.lessons.length, 2);
    c = applyCourseEdit(c, { op: 'move-lesson', id: c.lessons[1].id, to: 0 }, 'ed', NOW);
    assert.equal(c.lessons[0].title, 'الهجرة');
    c = applyCourseEdit(c, { op: 'update-lesson', id: 'l1', title: 'عنوان جديد' }, 'ed', NOW);
    assert.equal(c.lessons.find((l) => l.id === 'l1')?.title, 'عنوان جديد');
    c = applyCourseEdit(c, { op: 'remove-lesson', id: 'l1' }, 'ed', NOW);
    assert.equal(c.lessons.length, 1);
  });
  it('refuses an edit that would leave a lesson or question without an openable source', () => {
    assert.throws(() => applyCourseEdit(course(), { op: 'add-lesson', lesson: { title: 'ت', body: 'ب', sources: [] } }, 'ed'), AcademyError);
    assert.throws(() => applyCourseEdit(course(), { op: 'update-lesson', id: 'l1', sources: [{ title: 'بلا رابط' }] }, 'ed'), AcademyError);
    assert.throws(() => applyCourseEdit(course(), { op: 'add-question', question: { kind: 'essay', prompt: 'س', modelAnswer: 'ج', sources: [] } }, 'ed'), AcademyError);
  });
  it('adds an essay question as a draft owned by the editor, and an AI cannot edit', () => {
    const c = applyCourseEdit(course(), { op: 'add-question', question: { kind: 'essay', prompt: 'ناقش', modelAnswer: 'جواب', sources: [src] } }, 'ed', NOW);
    const q = c.questions[c.questions.length - 1];
    assert.equal(q.status, 'draft'); assert.equal(q.createdBy, 'ed'); assert.equal(q.origin, 'human');
    assert.throws(() => applyCourseEdit(course(), { op: 'update-course', title: 'x' }, 'ai'), AcademyError);
  });
  it('editing an approved question returns it to draft and the editor cannot approve their own edit', () => {
    const approved = approveQuestion(course(), 'q1', 'rev');
    const edited = applyCourseEdit(approved, { op: 'update-question', id: 'q1', patch: { prompt: 'متى ولد؟' } }, 'ed', NOW);
    const q = edited.questions.find((x) => x.id === 'q1')!;
    assert.equal(q.status, 'draft'); assert.equal(q.approvedBy, undefined); assert.equal(q.createdBy, 'ed');
    assert.equal(learnerView(edited).questions.some((x) => x.id === 'q1'), false);
    assert.throws(() => approveQuestion(edited, 'q1', 'ed'), AcademyError);
    assert.equal(approveQuestion(edited, 'q1', 'rev').questions.find((x) => x.id === 'q1')?.status, 'approved');
  });
  it('switching a question from choice to essay drops the answer key and demands a model answer', () => {
    assert.throws(() => applyCourseEdit(course(), { op: 'update-question', id: 'q1', patch: { kind: 'essay' } }, 'ed'), AcademyError);
    const c = applyCourseEdit(course(), { op: 'update-question', id: 'q1', patch: { kind: 'essay', modelAnswer: 'جواب' } }, 'ed');
    assert.equal(c.questions[0].choices, undefined); assert.equal(c.questions[0].answerIndex, undefined);
  });
  it('unknown ids are 404', () => {
    assert.throws(() => applyCourseEdit(course(), { op: 'remove-lesson', id: 'nope' }, 'ed'), (e: unknown) => e instanceof AcademyError && e.status === 404);
  });
});

describe('spaced repetition', () => {
  const T0 = new Date('2026-12-05T10:00:00Z');
  it('a new card is due; remembering moves it up the boxes 1,2,4,8,16 days; forgetting resets it', () => {
    assert.equal(cardIsDue(undefined, T0), true);
    let s = reviewCard(undefined, true, T0);
    assert.equal(s.box, 0); assert.equal(new Date(s.due).getTime() - T0.getTime(), 86_400_000);
    s = reviewCard(s, true, T0); assert.equal(new Date(s.due).getTime() - T0.getTime(), 2 * 86_400_000);
    s = reviewCard(s, true, T0); s = reviewCard(s, true, T0); s = reviewCard(s, true, T0); s = reviewCard(s, true, T0);
    assert.equal(s.box, 4); assert.equal(new Date(s.due).getTime() - T0.getTime(), 16 * 86_400_000);
    assert.equal(cardIsDue(s, T0), false);
    assert.equal(cardIsDue(s, new Date(T0.getTime() + 17 * 86_400_000)), true);
    const back = reviewCard(s, false, T0); assert.equal(back.box, 0); assert.equal(back.reviews, s.reviews + 1);
  });
  it('card states are per user, saved, and removed with the account', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acd-'));
    const st = new AcademyStore(dir);
    st.reviewCard('u1', 'e1', true, T0); st.reviewCard('u2', 'e1', false, T0);
    assert.equal(st.cardStates('u1').e1.box, 0);
    assert.equal(st.removeUser('u1'), true);
    assert.deepEqual(st.cardStates('u1'), {});
    assert.equal(st.cardStates('u2').e1.reviews, 1);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
