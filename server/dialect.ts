import { PublicError } from './publicError.ts';

/**
 * Egyptian-colloquial guard for narration text.
 *
 * The scene prompt asks for narration in Egyptian colloquial, with one exception: a literal quote
 * from the source stays fusha inside quotation marks. The model sometimes ignores the instruction
 * and answers in fusha anyway, and the mistake only becomes audible after the audio is made and a
 * voice reads it. This check runs on the generated text before any audio exists, so the failure is
 * an error the app reports instead of a wrong-sounding video the user has to catch.
 *
 * It is a heuristic, not a language model. It looks for markers that are unambiguously Egyptian
 * (مش، أوي، عشان، اللي، بقى…) against markers that are unambiguously fusha (tanwin endings, ثم،
 * ليس، الذي، سوف…), and ignores everything inside quotation marks because a source quote is
 * supposed to stay fusha.
 */

/** Quoted material stays fusha by design, so it is removed before scoring. */
const QUOTED = /«[^»]*»|"[^"]*"|“[^”]*”|﴿[^﴾]*﴾/g;

const EGYPTIAN_WORDS = [
  'مش', 'أوي', 'اوي', 'عشان', 'اللي', 'بقى', 'خلاص', 'كده', 'كدا', 'حاجة', 'حاجه',
  'إيه', 'ايه', 'ده', 'دي', 'دول', 'لسه', 'برضو', 'زي', 'بعدين', 'دلوقتي', 'ازاي', 'إزاي',
  'ليه', 'فين', 'منين', 'بتاع', 'بتاعة', 'طيب', 'يعني', 'ممكن', 'يبقى', 'كتير', 'لحد',
  'عايز', 'عايزة', 'عايزه', 'بيحب', 'بيقول', 'بيحكي', 'بيروح', 'بياخد', 'بيبقى', 'رحلته',
];

const FUSHA_WORDS = [
  'ثم', 'ليس', 'ليست', 'الذي', 'التي', 'الذين', 'هذه', 'هذا', 'هؤلاء', 'أولئك', 'سوف',
  'لقد', 'إذ', 'حيث', 'بينما', 'كثيراً', 'كثيرا', 'أحد', 'يريد', 'يترك', 'طاف', 'بحث',
  'ومن', 'لذا', 'عليه', 'إليه', 'كانوا', 'بعدما', 'قبلما', 'كذلك', 'أيضاً', 'أيضا',
];

/** Tanwin is written in fusha and almost never in Egyptian colloquial. */
const TANWIN = /[\u064B\u064C\u064D]/g;

function words(text: string): string[] {
  return text.split(/[\s،؛:.!؟?()«»"“”]+/u).filter((w) => w.length > 0);
}

function countMarkers(text: string, markers: string[]): number {
  let n = 0;
  for (const w of words(text)) {
    const bare = w.replace(/^و/, '');
    if (markers.includes(bare) || markers.includes(w)) n += 1;
  }
  return n;
}

export interface DialectVerdict {
  ok: boolean;
  egyptian: number;
  fusha: number;
  wordCount: number;
  /** The text with quoted material removed, so a caller can see what was scored. */
  scoredText: string;
}

export function dialectVerdict(text: string): DialectVerdict {
  const scoredText = (text || '').replace(QUOTED, ' ');
  const wordCount = words(scoredText).length;
  const egyptian = countMarkers(scoredText, EGYPTIAN_WORDS);
  const tanwin = (scoredText.match(TANWIN) || []).length;
  const fusha = countMarkers(scoredText, FUSHA_WORDS) + tanwin;
  // Short lines carry too little signal to judge; they pass unless they are plainly fusha.
  const ok = wordCount < 6 ? fusha === 0 || egyptian > 0 : egyptian > 0 && egyptian >= fusha;
  return { ok, egyptian, fusha, wordCount, scoredText };
}

/**
 * Throws a PublicError when the generated narration came back in fusha. Called before any audio is
 * made, so a storyboard that ignored the dialect instruction fails loudly instead of narrating in
 * the wrong register.
 */
export function assertEgyptianNarration(
  scenes: Array<{ sceneId?: string; narrationText?: string }>,
): DialectVerdict[] {
  const verdicts: DialectVerdict[] = [];
  const offenders: string[] = [];
  for (const scene of scenes) {
    const text = (scene.narrationText || '').trim();
    if (!text) continue;
    const v = dialectVerdict(text);
    verdicts.push(v);
    if (!v.ok) offenders.push(scene.sceneId || text.slice(0, 40));
  }
  if (offenders.length > 0) {
    throw new PublicError(
      `التعليق الصوتي رجع بالفصحى لا بالعامية المصرية في ${offenders.length} مشهد، فلم يُصنع أي صوت. أعد توليد القصة.`,
    );
  }
  return verdicts;
}
