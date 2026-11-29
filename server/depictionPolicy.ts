// سياسة عدم التجسيد: لا تُعرض صورة أو مشهد لأي نبي أو صحابي، ولا لأي وجه أو هيئة بشرية في الصور المستوردة.
// هذه الطبقة الأولى (نصية). الطبقات الأخرى: التعليمات في system prompts، فحص رؤية Gemini للصور المستوردة،
// ومراجعة بشرية صريحة قبل اعتماد أي صورة وقبل أي نشر.

const PROPHETS_AR =
  'النبي|الرسول|رسول الله|محمد|ﷺ|الأنبياء|نبي|إبراهيم|موسى|عيسى|نوح|يوسف|يعقوب|داود|سليمان|آدم|إسماعيل|إسحاق|يونس|أيوب|زكريا|يحيى|هود|صالح|لوط|شعيب|إدريس|هارون';
const COMPANIONS_AR =
  'الصحابة|الصحابي|صحابي|أبو بكر|أبي بكر|عمر بن الخطاب|عمر|عثمان|علي بن أبي طالب|علي|خالد بن الوليد|بلال|حمزة|مصعب|سعد بن أبي وقاص|الزبير|طلحة|عبد الرحمن بن عوف|أبو عبيدة|عمار|سلمان|أبو هريرة|خديجة|عائشة|فاطمة|أم المؤمنين|آل البيت';
const NAMES_EN =
  'prophet|muhammad|mohammad|mohammed|messenger of god|companions?|sahaba|abu bakr|umar|uthman|ali ibn|khalid ibn|bilal|hamza|khadija|aisha|fatima|ahl al-bayt|moses|jesus|abraham|noah|joseph|david|solomon|adam|ishmael';

// Arabic matching is done on a normalized form (no tashkeel/tatweel, hamza/alef variants folded) and on whole words,
// allowing one attached prefix (و ف ب ل ك ال ...). A bare substring never matches ("عمار" inside "العمارة" is not a name).
const TITLES_AR =
  'ذو النورين|ذي النورين|ذا النورين|سيف الله المسلول|امين هذه الامة|حواري رسول الله|الخلفاء الراشدين|الخلفاء الراشدون|العشرة المبشرين|ام المؤمنين|امهات المؤمنين';

export function normalizeForPolicy(input: string): string {
  return (input || '')
    .normalize('NFKC')
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ؤ/g, 'و')
    .replace(/ئ/g, 'ي')
    .replace(/\s+/g, ' ')
    .trim();
}

function arabicTermPattern(list: string): string {
  return normalizeForPolicy(list)
    .split('|')
    .map((t) => t.replace(/ى/g, '[ىي]').replace(/ /g, '\\s+'))
    .join('|');
}

const AR_PREFIX = '(?:و|ف)?(?:لل|(?:ب|ل|ك)?(?:ال)?)';
const AR_SUFFIX = '(?:ه|ها|هم|هما|ي|ك|نا|ان|ين|ون)?';
const AR_LEFT = '(?<![\\p{L}\\p{N}])';
const AR_RIGHT = '(?![\\p{L}\\p{N}])';

function arabicWordRx(list: string, withSuffix = false): RegExp {
  return new RegExp(`${AR_LEFT}${AR_PREFIX}(?:${arabicTermPattern(list)})${withSuffix ? AR_SUFFIX : ''}${AR_RIGHT}`, 'u');
}

const NAME_AR_RX = arabicWordRx(`${PROPHETS_AR}|${COMPANIONS_AR}|${TITLES_AR}`);
// Titles that are also ordinary words (صديق = friend) only count with the definite article.
const NAME_AR_DEFINITE_RX = new RegExp(`${AR_LEFT}(?:و|ف)?(?:لل|(?:ب|ك|ل)?ال)(?:صديق|فاروق|مصطفى|حيدر)${AR_RIGHT}`, 'u');
const NAME_EN_RX = new RegExp(`\\b(?:${NAMES_EN})\\b`, 'i');

function mentionsProphetOrCompanion(text: string): boolean {
  if (text.includes('ﷺ') || text.includes('﷽')) return true;
  const n = normalizeForPolicy(text);
  return NAME_AR_RX.test(n) || NAME_AR_DEFINITE_RX.test(n) || NAME_EN_RX.test(text);
}

function stripOwnSafeText(text: string): string {
  return text.split(SAFE_SYMBOLIC_PROMPT).join(' ').split(NO_DEPICTION_SUFFIX).join(' ');
}

const VISUAL_INTENT_RX = new RegExp(
  [
    'وجه|وجوه|صورة|صور|رسم|ترسم|تجسيد|يجسد|ملامح|هيئة|هيئات|مجسم|تمثال|يظهر|تظهر|يمثل|ممثل|تمثيل|شخصية|مشهد يصور|يصور|تصوير|بورتريه|لوحة|منمنمة|أنيميشن|رسوم متحركة|كرتون|فيديو لـ|يجلس|يمشي|يخطب|يقاتل|فارس|محارب|رجل|رجال|شخص|أشخاص|ناس|امرأة|طفل',
    '\\b(?:face|faces|portrait|depict\\w*|figure|figures|silhouette|painting|miniature|illustration|illustrat\\w*|statue|actor|animation|animated|cartoon|person|people|man|men|woman|child|rider|warrior|soldier|crowd|image of|picture of|draw\\w*)\\b',
  ].join('|'),
  'i'
);

const HUMAN_FIGURE_AR_RX = arabicWordRx(
  'وجه|وجوه|ملامح|بورتريه|شخص|اشخاص|رجل|رجال|امراه|نساء|طفل|اطفال|جمهور|حشد|جنود|جندي|فارس|فرسان|محارب|محاربين|ظل بشري|هيئه بشريه|انسان|بشر',
  true
);
const HUMAN_FIGURE_EN_RX = /\b(?:face|faces|portrait|person|people|man|men|woman|women|child|children|crowd|soldier|soldiers|warrior|rider|human|figure|figures|silhouette)\b/i;

export const SAFE_SYMBOLIC_PROMPT =
  'لوحة رمزية من الخط العربي والمخطوطات والعمارة الإسلامية والخرائط والطبيعة، بدون أي شخص أو وجه أو هيئة بشرية، ودون أي تجسيد للأنبياء أو الصحابة.';

export const NO_DEPICTION_SUFFIX = ' (بدون أي شخص أو وجه أو هيئة بشرية، ودون تجسيد للأنبياء أو الصحابة)';

/** True when the text names a prophet/companion AND asks for something visual about them (conservative). */
export function textViolatesDepictionPolicy(text: string): boolean {
  const t = (text || '').trim();
  if (!t) return false;
  const body = stripOwnSafeText(t);
  return mentionsProphetOrCompanion(body) && VISUAL_INTENT_RX.test(normalizeForPolicy(body)) || (mentionsProphetOrCompanion(body) && VISUAL_INTENT_RX.test(body));
}

export function mentionsHumanFigure(text: string): boolean {
  const body = normalizeForPolicy(stripOwnSafeText(text || ''));
  return HUMAN_FIGURE_AR_RX.test(body) || HUMAN_FIGURE_EN_RX.test(body);
}

/** Visual prompts: any prophet/companion depiction request, or any human figure at all, becomes a symbolic prompt. */
export function enforceVisualPromptPolicy(prompt: string): string {
  const t = (prompt || '').trim();
  if (!t) return SAFE_SYMBOLIC_PROMPT;
  if (t === SAFE_SYMBOLIC_PROMPT) return t;
  if (textViolatesDepictionPolicy(t) || mentionsHumanFigure(t)) return SAFE_SYMBOLIC_PROMPT;
  return t.endsWith(NO_DEPICTION_SUFFIX) ? t : `${t}${NO_DEPICTION_SUFFIX}`;
}

/** Metadata (title/description/categories) of an external image: reject if it names a prophet/companion at all,
 *  or hints at figurative art. Stricter than prompts because we cannot see the image from its text alone. */
export function externalImageMetadataIsSafe(metadata: string): boolean {
  const t = (metadata || '').toLowerCase();
  if (mentionsProphetOrCompanion(metadata || '')) return false;
  return !/portrait|painting|miniature|illustrat|people|person|persons|man |men |woman|women|child|soldier|warrior|crowd|statue|depiction|depicting|scene|battle|procession|figure|face|بورتريه|منمنمة|لوحة|رسم/.test(t);
}
