import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AcademyStore, AcademyError, approveQuestion, gradeAttempt, learnerView, validateCourse, type Course } from '../academy.ts';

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
