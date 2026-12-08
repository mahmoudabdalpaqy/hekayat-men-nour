import { enforceVisualPromptPolicy } from './depictionPolicy.ts';
import type { StudioScene } from './studioSceneTypes.ts';
import type { SummaryLine } from './extractiveSummary.ts';

/**
 * Turning a book (or a chapter, or a summary) into video scenes without a model.
 *
 * The owner's rule for this app: nothing invented, every line sourced. So a scene here is built out of a
 * sentence that already exists in the book, and it carries that sentence's page. No text is written by a
 * machine; the only things this module decides are visual choices (which motif, how long the scene shows)
 * and they are drawn from a fixed list, not from a model.
 */

export interface SourcedScene extends StudioScene {
  /** PDF page the sentence was copied from. */
  sourcePage: number;
  /** Printed page as the book shows it, when the book carries one. */
  sourcePrintedPage: string | null;
  sourceChunkId: string;
}

export const SCENE_FROM_SOURCE_LIMITS = {
  maxScenes: 24,
  minScenes: 1,
  minSecPerScene: 5,
  minDurationSec: 20,
  maxDurationSec: 600,
} as const;

const MOTIF_CYCLE: StudioScene['visualMotif'][] = [
  'manuscript_scroll',
  'mosque_arch',
  'desert_horizon',
  'crescent_lantern',
  'caravan_map',
  'justice_scale',
  'palm_courtyard',
  'timeline_milestone',
];

/** Fixed, figurative descriptions. They name objects and places only, never a person or a prophet. */
const MOTIF_PROMPTS: Record<StudioScene['visualMotif'], string> = {
  manuscript_scroll: 'مخطوطة عربية قديمة مفتوحة على رف خشبي، ورق عتيق وخط أسود، إضاءة دافئة هادئة',
  mosque_arch: 'قوس معماري إسلامي قديم بحجر رملي، ظلال هادئة، بلا أشخاص',
  desert_horizon: 'أفق صحراوي واسع عند الغروب، رمال وكثبان، سماء صافية بلا أشخاص',
  crescent_lantern: 'فانوس نحاسي معلّق يضيء في غرفة مظلمة، زخارف هندسية إسلامية',
  caravan_map: 'خريطة قديمة مرسومة يدوياً لطرق القوافل، خطوط وعلامات مدن، بلا أشخاص',
  justice_scale: 'ميزان نحاسي رمزي على رخام، خلفية معمارية إسلامية، بلا أشخاص',
  palm_courtyard: 'فناء داخلي بنخيل وماء، بلاط هندسي إسلامي، ضوء نهار ناعم، بلا أشخاص',
  timeline_milestone: 'خط زمني مرسوم بالحبر على ورق قديم، علامات سنوات ونقاط مضيئة',
};

const BACKDROP_IMAGE_MAP: Record<StudioScene['visualMotif'], string> = {
  mosque_arch: '/src/assets/images/story_cover_architecture_1795085902379.jpg',
  palm_courtyard: '/src/assets/images/story_cover_architecture_1795085902379.jpg',
  manuscript_scroll: '/src/assets/images/story_cover_manuscript_1795085902844.jpg',
  justice_scale: '/src/assets/images/hero_islamic_library_1795085903514.jpg',
  crescent_lantern: '/src/assets/images/hero_islamic_library_1795085903514.jpg',
  caravan_map: '/src/assets/images/infographic_desert_route_1795085902741.jpg',
  desert_horizon: '/src/assets/images/infographic_desert_route_1795085902741.jpg',
  timeline_milestone: '/src/assets/images/story_cover_manuscript_1795085902844.jpg',
};

/** OCR'd books often start a page with "ص 245" or "245 -"; that is a page marker, not part of the title. */
export function stripLeadingPageMarker(text: string): string {
  return text
    .trim()
    .replace(/^[\s«"'([\-–—]*/, '')
    .replace(/^(?:ص(?:فحة)?\s*[0-9\u0660-\u0669]+|[0-9\u0660-\u0669]+\s*[-–—.:)])\s*[:.\-–—]?\s*/, '');
}

/** True when the text ends at a sentence terminator, allowing a closing quote or bracket. */
export function endsAtTerminator(text: string): boolean {
  return /[.\u061F!?\u061B\u2026]["'\u00BB\u201D)\]]*$/.test(text.trim());
}

/** True when the title is a real name and not a placeholder carrying an internal id. */
function realBookTitle(title: string | undefined): boolean {
  const t = (title ?? '').trim();
  if (!t) return false;
  if (/\d{6,}/.test(t)) return false;
  if (/الرف العام/.test(t)) return false;
  return t.length >= 3;
}

/** A short scene title taken from the sentence itself: the first few words, never a paraphrase. */
export function titleFromLine(text: string): string {
  // The whole sentence, never the first few words: the scene headline is drawn large on the page,
  // and a headline that stops mid-sentence shows the reader half a hadith. The renderer wraps and
  // shrinks it to fit instead.
  const whole = stripLeadingPageMarker(text).replace(/\s+/g, ' ').trim();
  return whole.length > 0 ? whole : 'مشهد';
}

/** The page as the reader sees it: printed page when the book has one, PDF page otherwise. */
export function pageLabel(line: Pick<SummaryLine, 'pdfPageNumber' | 'printedPageNumber'>): string {
  return line.printedPageNumber && line.printedPageNumber.trim() ? line.printedPageNumber.trim() : String(line.pdfPageNumber);
}

/**
 * Evenly spaced picks across the whole summary, so the video follows the book from beginning to end
 * instead of clustering on the opening pages.
 */
export function pickSpread<T>(items: T[], wanted: number): T[] {
  if (wanted <= 0) return [];
  if (items.length <= wanted) return items.slice();
  if (wanted === 1) return [items[0]];
  const step = (items.length - 1) / (wanted - 1);
  const out: T[] = [];
  for (let i = 0; i < wanted; i += 1) {
    out.push(items[Math.round(i * step)]);
  }
  return out;
}

/** Splits the total duration across scenes: whole seconds, every scene at least the minimum, the sum exact. */
export function distributeDuration(totalSec: number, sceneCount: number, minSec = SCENE_FROM_SOURCE_LIMITS.minSecPerScene): number[] {
  if (sceneCount <= 0) return [];
  const total = Math.max(sceneCount * minSec, Math.round(totalSec));
  const base = Math.floor(total / sceneCount);
  const remainder = total - base * sceneCount;
  return Array.from({ length: sceneCount }, (_, i) => base + (i < remainder ? 1 : 0));
}

export interface ScenesFromSummaryParams {
  bookId: string;
  bookTitle: string;
  lines: SummaryLine[];
  mode?: 'whiteboard' | 'infographic' | 'storytelling';
  durationSec?: number;
  maxScenes?: number;
  /** Timestamp used in scene ids so two calls in the same millisecond stay distinct. */
  now?: number;
}

export interface ScenesFromSummaryResult {
  scenes: SourcedScene[];
  method: 'extractive-book';
  aiGenerated: false;
  /** Lines that were available but not turned into a scene, so the count is never hidden. */
  droppedLines: number;
  totalDurationSec: number;
  pagesUsed: number[];
}

export function scenesFromSummaryLines(params: ScenesFromSummaryParams): ScenesFromSummaryResult {
  const maxScenes = Math.max(
    SCENE_FROM_SOURCE_LIMITS.minScenes,
    Math.min(SCENE_FROM_SOURCE_LIMITS.maxScenes, Math.floor(params.maxScenes ?? 12)),
  );
  const durationSec = Math.max(
    SCENE_FROM_SOURCE_LIMITS.minDurationSec,
    Math.min(SCENE_FROM_SOURCE_LIMITS.maxDurationSec, Math.round(params.durationSec ?? 180)),
  );

  // Invariant: a scene line never ends anywhere except at a real terminator. A line that stops
  // mid-sentence is a fragment of the book, and showing it cuts a hadith or a verse in half, so it
  // is dropped here rather than rendered.
  const usable = params.lines.filter(
    (l) => typeof l.text === 'string' && l.text.trim().length > 0 && endsAtTerminator(l.text),
  );
  const picked = pickSpread(usable, maxScenes);
  const durations = distributeDuration(durationSec, picked.length);
  const stamp = params.now ?? Date.now();

  const scenes: SourcedScene[] = picked.map((line, idx) => {
    const motif = MOTIF_CYCLE[idx % MOTIF_CYCLE.length];
    const text = line.text.trim();
    const page = pageLabel(line);
    return {
      sceneId: `scene_${stamp}_${idx + 1}`,
      order: idx + 1,
      title: titleFromLine(text),
      // The sentence itself: copied, not written.
      narrationText: text,
      subtitleText: text,
      visualPrompt: enforceVisualPromptPolicy(MOTIF_PROMPTS[motif]),
      visualMotif: motif,
      statHighlight: '',
      timelineYear: '',
      // "Where is this from?" answered inside the video: page plus book title.
      // A placeholder title ("الرف العام" plus an id) must never reach the screen: with no real
      // book name the whole citation line is dropped, rather than printing an internal id.
      sourceCitation: realBookTitle(params.bookTitle) ? `ص ${page} — ${params.bookTitle.trim()}` : '',
      durationSec: durations[idx],
      backdropImage: BACKDROP_IMAGE_MAP[motif],
      sourcePage: line.pdfPageNumber,
      sourcePrintedPage: line.printedPageNumber ?? null,
      sourceChunkId: line.chunkId,
    };
  });

  const pagesUsed = Array.from(new Set(scenes.map((s) => s.sourcePage))).sort((a, b) => a - b);

  return {
    scenes,
    method: 'extractive-book',
    aiGenerated: false,
    droppedLines: Math.max(0, usable.length - scenes.length),
    totalDurationSec: scenes.reduce((sum, s) => sum + s.durationSec, 0),
    pagesUsed,
  };
}
