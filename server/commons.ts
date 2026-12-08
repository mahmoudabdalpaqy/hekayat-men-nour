import { PublicError } from './publicError.ts';
import { writeFileAtomic } from './atomicFile.ts';
import fs from 'node:fs';
import path from 'node:path';
import { Type } from './ai/AIOrchestrator.ts';
import { externalImageMetadataIsSafe, textViolatesDepictionPolicy } from './depictionPolicy.ts';
import { getGeminiClient } from './ai/AIOrchestrator.ts';
import { MODELS } from './models.ts';

const API = 'https://commons.wikimedia.org/w/api.php';
const UA = 'HekayatMenNour/1.0 (educational Islamic studio; contact via app owner)';

export interface CommonsCandidate {
  title: string;
  thumbUrl: string;
  fullUrl: string;
  width: number;
  height: number;
  mime: string;
  sourcePageUrl: string;
  license: string;
  licenseUrl: string | null;
  author: string;
  credit: string;
}

/**
 * CC0 and CC BY (any version), plus the two Commons labels that grant the same freedom:
 * "Public domain" and "No restrictions". Not CC BY-SA, NC, ND, GFDL or unknown.
 */
export function isAllowedLicense(shortName: string | undefined | null): boolean {
  const s = (shortName || '').trim();
  if (/^CC0\b/i.test(s) || /^CC[- ]?Zero\b/i.test(s)) return true;
  // Commons uses these exact short names for files with no rights reserved; older sira material
  // (engravings, photographs) is usually labelled one of them, and dropping them emptied searches.
  if (/^Public domain\b/i.test(s)) return true;
  if (/^No restrictions\b/i.test(s)) return true;
  if (!/^CC[- ]BY[- ]\d(\.\d)?(\s|$)/i.test(s)) return false;
  // Look at the license-element tokens only ("CC BY-SA 4.0"), not at jurisdiction names like Poland or Finland.
  const elements = s.replace(/^CC[- ]BY/i, '').replace(/\d+(\.\d+)?.*$/, '');
  return !/(^|[-\s])(SA|NC|ND)([-\s]|$)/i.test(elements);
}

function stripHtml(html: string): string {
  return html
    .replace(/<[^>]*>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function buildCredit(c: { title: string; author: string; license: string; sourcePageUrl: string }): string {
  const name = c.title.replace(/^File:/, '').replace(/\.[a-z0-9]+$/i, '');
  return `صورة: ${name} · ${c.author || 'المؤلف غير مذكور'} · ${c.license} · Wikimedia Commons`;
}

interface PageInfo {
  title?: string;
  imageinfo?: Array<{
    thumburl?: string;
    url?: string;
    thumbwidth?: number;
    thumbheight?: number;
    width?: number;
    height?: number;
    mime?: string;
    descriptionurl?: string;
    extmetadata?: Record<string, { value?: string }>;
  }>;
}

/** Turns a Commons API page into a candidate, or null if license / metadata / mime rules fail. */
export function toCandidate(page: PageInfo): CommonsCandidate | null {
  const info = page.imageinfo?.[0];
  if (!page.title || !info?.thumburl || !info.url) return null;
  if (!['image/jpeg', 'image/png'].includes(info.mime || '')) return null;
  const meta = info.extmetadata || {};
  const license = (meta.LicenseShortName?.value || '').trim();
  if (!isAllowedLicense(license)) return null;
  const description = stripHtml(meta.ImageDescription?.value || '');
  const categories = (meta.Categories?.value || '').replace(/\|/g, ' ');
  const objectName = stripHtml(meta.ObjectName?.value || '');
  const haystack = `${page.title} ${objectName} ${description} ${categories}`;
  if (textViolatesDepictionPolicy(haystack) || !externalImageMetadataIsSafe(haystack)) return null;
  const author = stripHtml(meta.Artist?.value || '').slice(0, 120);
  const base = {
    title: page.title,
    author,
    license,
    sourcePageUrl: info.descriptionurl || `https://commons.wikimedia.org/wiki/${encodeURIComponent(page.title.replace(/ /g, '_'))}`,
  };
  return {
    ...base,
    thumbUrl: info.thumburl,
    fullUrl: info.url,
    width: info.thumbwidth || info.width || 0,
    height: info.thumbheight || info.height || 0,
    mime: info.mime!,
    licenseUrl: meta.LicenseUrl?.value || null,
    credit: buildCredit(base),
  };
}

const cache = new Map<string, { at: number; value: unknown }>();
async function commonsFetch(params: Record<string, string>, fetchImpl: typeof fetch = fetch): Promise<any> {
  const url = `${API}?${new URLSearchParams({ format: 'json', formatversion: '2', ...params }).toString()}`;
  const hit = cache.get(url);
  if (hit && Date.now() - hit.at < 60 * 60 * 1000) return hit.value;
  const res = await fetchImpl(url, { headers: { 'User-Agent': UA } });
  if (res.status === 429) throw new PublicError('ويكيميديا كومنز تطلب تخفيف عدد الطلبات، حاول بعد دقيقة.');
  if (!res.ok) throw new PublicError(`تعذر الاتصال بـ Wikimedia Commons (${res.status}).`);
  const value = await res.json();
  cache.set(url, { at: Date.now(), value });
  return value;
}

const IMAGEINFO = { prop: 'imageinfo', iiprop: 'url|mime|size|extmetadata', iiurlwidth: '1280' };

export async function searchCommons(query: string, limit = 12, fetchImpl: typeof fetch = fetch): Promise<CommonsCandidate[]> {
  const q = query.trim().slice(0, 120);
  if (!q || textViolatesDepictionPolicy(q)) return [];
  const data = await commonsFetch(
    { action: 'query', generator: 'search', gsrnamespace: '6', gsrlimit: '30', gsrsearch: `${q} filetype:bitmap`, ...IMAGEINFO },
    fetchImpl
  );
  const pages: PageInfo[] = data?.query?.pages ?? [];
  return pages
    .map(toCandidate)
    .filter((c): c is CommonsCandidate => c !== null)
    .slice(0, limit);
}

export async function getCommonsCandidate(title: string, fetchImpl: typeof fetch = fetch): Promise<CommonsCandidate | null> {
  if (!/^File:[^\n|]{3,200}$/.test(title)) return null;
  const data = await commonsFetch({ action: 'query', titles: title, ...IMAGEINFO }, fetchImpl);
  const page: PageInfo | undefined = data?.query?.pages?.[0];
  return page ? toCandidate(page) : null;
}

/** Vision check (fail closed): rejects any image with a human/animal figure or face, or when the check cannot run. */
export async function visionHasNoFigures(image: Buffer, mime: string): Promise<{ ok: boolean; reason: string }> {
  try {
    const ai = getGeminiClient();
    const res = await ai.models.generateContent({
      model: MODELS.text,
      contents: {
        parts: [
          { inlineData: { mimeType: mime, data: image.toString('base64') } },
          {
            text: 'افحص الصورة بدقة. هل فيها أي إنسان أو وجه أو هيئة بشرية أو ظل بشري أو حيوان أو رسم لشخص (حتى لو صغير أو في الخلفية أو في مخطوطة مزخرفة)؟ أجب JSON فقط.',
          },
        ],
      },
      config: {
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            containsHumanOrFigure: { type: Type.BOOLEAN },
            containsFace: { type: Type.BOOLEAN },
            containsAnimal: { type: Type.BOOLEAN },
            note: { type: Type.STRING },
          },
          required: ['containsHumanOrFigure', 'containsFace', 'containsAnimal'],
        },
      },
    });
    const v = JSON.parse((res.text ?? '{}').trim()) as { containsHumanOrFigure?: boolean; containsFace?: boolean; containsAnimal?: boolean };
    if (v.containsHumanOrFigure === false && v.containsFace === false && v.containsAnimal === false) {
      return { ok: true, reason: 'no figures detected' };
    }
    return { ok: false, reason: 'figure, face or animal detected or answer unclear' };
  } catch (err) {
    return { ok: false, reason: `vision check failed: ${err instanceof Error ? err.message : 'unknown'}` };
  }
}

export interface ImportedCommonsImage {
  fileName: string;
  credit: string;
  license: string;
  licenseUrl: string | null;
  sourcePageUrl: string;
}

/** Re-validates server-side (never trusts client metadata), downloads, vision-checks, and stores in the tenant images dir. */
export async function importCommonsImage(params: {
  title: string;
  imagesDir: string;
  fetchImpl?: typeof fetch;
  visionCheck?: typeof visionHasNoFigures;
}): Promise<ImportedCommonsImage> {
  const f = params.fetchImpl ?? fetch;
  const cand = await getCommonsCandidate(params.title, f);
  if (!cand) throw new PublicError('الصورة غير مسموحة: الترخيص ليس CC0 أو CC BY، أو بياناتها تخالف سياسة عدم التجسيد.');
  const res = await f(cand.thumbUrl, { headers: { 'User-Agent': UA } });
  if (!res.ok) throw new PublicError(`تعذر تنزيل الصورة (${res.status}).`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length < 2000 || buf.length > 6 * 1024 * 1024) throw new PublicError('حجم الصورة غير مناسب.');
  const isJpeg = buf[0] === 0xff && buf[1] === 0xd8;
  const isPng = buf[0] === 0x89 && buf[1] === 0x50;
  if (!isJpeg && !isPng) throw new PublicError('الملف المنزّل ليس صورة صالحة.');
  const check = await (params.visionCheck ?? visionHasNoFigures)(buf, isPng ? 'image/png' : 'image/jpeg');
  if (!check.ok) throw new PublicError(`رُفضت الصورة بسياسة عدم التجسيد (${check.reason}).`);
  fs.mkdirSync(params.imagesDir, { recursive: true });
  const fileName = `commons_${Date.now()}_${Math.random().toString(36).slice(2, 7)}.${isPng ? 'png' : 'jpg'}`;
  // credit first: an image must never exist without its credit/licence record
  writeFileAtomic(
    path.join(params.imagesDir, `${fileName}.credit.json`),
    JSON.stringify({ title: cand.title, credit: cand.credit, license: cand.license, licenseUrl: cand.licenseUrl, sourcePageUrl: cand.sourcePageUrl })
  );
  writeFileAtomic(path.join(params.imagesDir, fileName), buf);
  return { fileName, credit: cand.credit, license: cand.license, licenseUrl: cand.licenseUrl, sourcePageUrl: cand.sourcePageUrl };
}
