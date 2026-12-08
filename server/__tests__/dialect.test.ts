import test from 'node:test';
import assert from 'node:assert/strict';
import { assertEgyptianNarration, dialectVerdict } from '../dialect.ts';
import { PublicError } from '../publicError.ts';

const EGYPTIAN =
  'كان في راجل اسمه سلمان، أصله من فارس، وأبوه كان بيحبه أوي ومش عايزه يسيب البيت. وفي يوم من الأيام، سلمان خرج يدور على الحق، ولف بلاد كتير، لحد ما وصل للمدينة.';

const FUSHA =
  'كان لسلمان أصل من فارس، وكان أبوه يحبه كثيراً ولا يريد أن يترك البيت. ثم خرج سلمان يبحث عن الحق، وطاف بلاداً كثيرة حتى وصل إلى المدينة، حيث لقي النبي عليه الصلاة والسلام.';

test('dialect: Egyptian narration passes', () => {
  const v = dialectVerdict(EGYPTIAN);
  assert.equal(v.ok, true, JSON.stringify(v));
  assert.ok(v.egyptian >= 4, `expected several Egyptian markers, got ${v.egyptian}`);
});

test('dialect: fusha narration fails', () => {
  const v = dialectVerdict(FUSHA);
  assert.equal(v.ok, false, JSON.stringify(v));
  assert.ok(v.fusha > v.egyptian, `fusha ${v.fusha} should outweigh egyptian ${v.egyptian}`);
});

test('dialect: a literal fusha quote inside Egyptian narration is ignored', () => {
  const mixed =
    'وفي يوم من الأيام سلمان خرج يدور على الحق، ولحد ما وصل المدينة سمع كلام النبي ﷺ: «وَمَنْ كَانَ يُؤْمِنُ بِاللَّهِ وَالْيَوْمِ الآخِرِ فَلْيَقُلْ خَيْراً أَوْ لِيَصْمُتْ». وبقى بعد كده من أقرب الناس ليه.';
  const v = dialectVerdict(mixed);
  assert.equal(v.ok, true, JSON.stringify(v));
  assert.ok(!v.scoredText.includes('فَلْيَقُلْ'), 'the quote must be removed before scoring');
});

test('dialect: a short line with no markers is not judged', () => {
  assert.equal(dialectVerdict('المدينة').ok, true);
});

test('dialect: assertEgyptianNarration throws on a fusha storyboard and names the scene', () => {
  assert.throws(
    () => assertEgyptianNarration([{ sceneId: 'scene_1', narrationText: EGYPTIAN }, { sceneId: 'scene_2', narrationText: FUSHA }]),
    (err: unknown) => {
      assert.ok(err instanceof PublicError);
      assert.match((err as Error).message, /فصحى/);
      assert.match((err as Error).message, /1 مشهد/);
      return true;
    },
  );
});

test('dialect: assertEgyptianNarration returns verdicts when every scene is Egyptian', () => {
  const verdicts = assertEgyptianNarration([{ sceneId: 'a', narrationText: EGYPTIAN }, { sceneId: 'b', narrationText: '' }]);
  assert.equal(verdicts.length, 1, 'an empty scene is skipped, not judged');
  assert.equal(verdicts[0].ok, true);
});
