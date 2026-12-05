import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EncyclopediaStore, EncyclopediaError, assertPublishable, validateEntry, type EncyclopediaEntry } from '../encyclopedia.ts';

const src = { bookId: 'b1', title: 'السيرة', page: '12' };
const base = (over: Partial<EncyclopediaEntry> = {}): EncyclopediaEntry => ({
  id: 'e1', kind: 'event', title: 'بدر', aliases: [], summary: 'غزوة بدر الكبرى وقعت في رمضان.',
  claims: [{ id: 'c1', kind: 'fact', text: 'غزوة بدر الكبرى وقعت في رمضان.', sources: [src] }],
  dates: [], relations: [], verification: 'draft', reviewNotes: [], origin: 'human',
  createdBy: 'u1', createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', ...over,
});
const note = (by: string, decision: 'verified' | 'note' = 'verified') => ({ at: '2026-01-02T00:00:00Z', by, note: 'ok', decision });

describe('encyclopedia validation', () => {
  it('accepts a sourced draft', () => assert.deepEqual(validateEntry(base()), []));

  it('rejects a claim with no source and one whose source cannot be opened', () => {
    const a = validateEntry(base({ claims: [{ id: 'c', kind: 'fact', text: 'x', sources: [] }] }));
    assert.ok(a.some((p) => p.code === 'claim_source'));
    const b = validateEntry(base({ claims: [{ id: 'c', kind: 'fact', text: 'x', sources: [{ bookId: 'b1', title: 'T' }] }] }));
    assert.ok(b.some((p) => p.code === 'source_not_openable'));
  });

  it('rejects an entry with no claims and a dated item with no source', () => {
    assert.ok(validateEntry(base({ claims: [] })).some((p) => p.code === 'claims'));
    const d = validateEntry(base({ dates: [{ label: '2 هـ', source: { title: 'T' } }] }));
    assert.ok(d.some((p) => p.code === 'date_source'));
  });

  it('rejects self, duplicate relations', () => {
    assert.ok(validateEntry(base({ relations: [{ entryId: 'e1', kind: 'about' }] })).some((p) => p.code === 'relation_self'));
    assert.ok(validateEntry(base({ relations: [{ entryId: 'e2', kind: 'about' }, { entryId: 'e2', kind: 'about' }] })).some((p) => p.code === 'relation_dup'));
  });

  it('verified needs a recorded human review', () => {
    assert.ok(validateEntry(base({ verification: 'verified' })).some((p) => p.code === 'verify_reviewer'));
    assert.deepEqual(validateEntry(base({ verification: 'verified', reviewNotes: [note('rev1')] })), []);
  });

  it('AI-written content cannot be verified by its own author or by "ai"', () => {
    for (const by of ['u1', 'ai']) {
      const p = validateEntry(base({ origin: 'ai', verification: 'verified', reviewNotes: [note(by)] }));
      assert.ok(p.some((x) => p.length && x.code === 'ai_self_verify'), by);
    }
    assert.deepEqual(validateEntry(base({ origin: 'ai', verification: 'verified', reviewNotes: [note('rev1')] })), []);
  });

  it('only a verified entry is publishable', () => {
    assert.throws(() => assertPublishable(base()), EncyclopediaError);
    assertPublishable(base({ verification: 'verified', reviewNotes: [note('rev1')] }));
  });
});

describe('encyclopedia store', () => {
  const mk = () => new EncyclopediaStore(fs.mkdtempSync(path.join(os.tmpdir(), 'enc-')));

  it('refuses to save an invalid entry and keeps valid ones across instances', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'enc-'));
    const s = new EncyclopediaStore(dir);
    assert.throws(() => s.save(base({ claims: [] })), EncyclopediaError);
    s.save(base());
    assert.equal(new EncyclopediaStore(dir).get('e1')?.title, 'بدر');
  });

  it('filters by kind, text and verified-only; removes', () => {
    const s = mk();
    s.save(base());
    s.save(base({ id: 'e2', kind: 'person', title: 'أبو بكر', summary: 'الصديق.', verification: 'verified', reviewNotes: [note('rev1')] }));
    assert.equal(s.list({ kind: 'person' }).length, 1);
    assert.equal(s.list({ q: 'بدر' }).length, 1);
    assert.equal(s.list({ verifiedOnly: true }).length, 1);
    assert.equal(s.remove('e1'), true);
    assert.equal(s.remove('e1'), false);
  });
});

import { applyReview } from '../encyclopedia.ts';
describe('applyReview', () => {
  it('the author cannot verify their own entry, nor can "ai"', () => {
    assert.throws(() => applyReview(base(), { uid: 'u1' }, 'verified', 'ok'), /بنفسه/);
    assert.throws(() => applyReview(base(), { uid: 'ai' }, 'verified', 'ok'), EncyclopediaError);
  });
  it('an independent reviewer verifies a sourced entry, with the note recorded', () => {
    const e = applyReview(base({ origin: 'ai' }), { uid: 'rev1' }, 'verified', 'تحققت من الصفحة');
    assert.equal(e.verification, 'verified');
    assert.equal(e.reviewNotes.at(-1)?.by, 'rev1');
  });
  it('needs a note, and send-back returns to draft', () => {
    assert.throws(() => applyReview(base(), { uid: 'rev1' }, 'verified', ' '), EncyclopediaError);
    const v = applyReview(base(), { uid: 'rev1' }, 'verified', 'ok');
    assert.equal(applyReview(v, { uid: 'rev2' }, 'sent_back', 'غير دقيق').verification, 'draft');
  });
});

describe('editor cannot verify their own edit', () => {
  it('refuses verification by the last editor, allows a third person', () => {
    const e = base({ editedBy: 'ed', verification: 'draft' });
    assert.throws(() => applyReview(e, { uid: 'ed' }, 'verified', 'ok'), EncyclopediaError);
    assert.equal(applyReview(e, { uid: 'rev2' }, 'verified', 'ok').verification, 'verified');
  });
});
