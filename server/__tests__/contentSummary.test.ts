import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildContentSummary } from '../contentSummary.ts';
import { SharingStore } from '../sharingStore.ts';
import { EncyclopediaStore } from '../encyclopedia.ts';
import { AcademyStore } from '../academy.ts';

describe('content summary', () => {
  it('is all zeros on an empty data dir and counts what is stored', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-'));
    const sharing = new SharingStore(dir); const enc = new EncyclopediaStore(dir); const acd = new AcademyStore(dir);
    const empty = buildContentSummary(sharing, enc, acd);
    assert.deepEqual(empty, { shares: { byState: {}, openReports: 0 }, encyclopedia: { byState: {}, total: 0 }, academy: { courses: 0, questionsDraft: 0, questionsApproved: 0 } });
    const src = { title: 'T', url: 'https://example.org/x' };
    enc.save({ id: 'e1', kind: 'term', title: 't', aliases: [], summary: 's', claims: [{ id: 'c', kind: 'fact', text: 'x', sources: [src] }], dates: [], relations: [], verification: 'draft', reviewNotes: [], origin: 'human', createdBy: 'u', createdAt: '', updatedAt: '' });
    acd.putCourse({ id: 'c1', title: 'C', description: '', lessons: [], createdBy: 'u', updatedAt: '', questions: [{ id: 'q', kind: 'essay', prompt: 'p', modelAnswer: 'm', sources: [src], origin: 'human', createdBy: 'u', status: 'draft' }] });
    const s = buildContentSummary(sharing, enc, acd);
    assert.equal(s.encyclopedia.byState.draft, 1); assert.equal(s.academy.questionsDraft, 1); assert.equal(s.academy.courses, 1);
  });
});
