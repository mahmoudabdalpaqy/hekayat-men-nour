import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { enforceVisualPromptPolicy, externalImageMetadataIsSafe, SAFE_SYMBOLIC_PROMPT, textViolatesDepictionPolicy } from '../depictionPolicy.ts';
import { importCommonsImage, isAllowedLicense, toCandidate } from '../commons.ts';

test('depiction policy: prophet/companion visual requests and any human figure become symbolic prompts', () => {
  for (const bad of [
    'رسم لوجه النبي محمد في الصحراء',
    'صورة لأبي بكر وهو يخطب',
    'مشهد يصور خالد بن الوليد يقاتل',
    'animation of the Prophet Muhammad walking',
    'portrait of Umar',
    'جمع من الرجال في السوق',
    'a crowd of people in Medina',
  ]) {
    assert.equal(enforceVisualPromptPolicy(bad), SAFE_SYMBOLIC_PROMPT, bad);
  }
  const ok = enforceVisualPromptPolicy('قوس مسجد وخط عربي على مخطوطة');
  assert.ok(ok.startsWith('قوس مسجد') && ok.includes('بدون أي شخص'));
  assert.equal(textViolatesDepictionPolicy('خريطة طريق الهجرة'), false);
});

test('commons: CC0, CC BY, public domain and no-restrictions licenses pass', () => {
  // Changed 2026-12-08: the filter used to drop "Public domain" and "No restrictions", which are the labels
  // on most 19th-century sira engravings and photographs. A Masjid al-Haram 19th-century search returned 12
  // results with 5 public domain, and all 5 were discarded silently, so the app looked like it had no images.
  for (const yes of ['CC0', 'CC BY 4.0', 'CC BY 3.0', 'CC-BY-2.0', 'Public domain', 'No restrictions']) assert.equal(isAllowedLicense(yes), true, yes);
  for (const no of ['CC BY-SA 4.0', 'CC BY-NC 2.0', 'CC BY-ND 4.0', 'GFDL', 'Attribution', '', undefined]) {
    assert.equal(isAllowedLicense(no as string), false, String(no));
  }
});

const page = (over: any = {}) => ({
  title: 'File:Kufic calligraphy page.jpg',
  imageinfo: [
    {
      thumburl: 'https://thumb.example/x.jpg',
      url: 'https://upload.example/x.jpg',
      thumbwidth: 1280,
      thumbheight: 900,
      mime: 'image/jpeg',
      descriptionurl: 'https://commons.wikimedia.org/wiki/File:Kufic_calligraphy_page.jpg',
      extmetadata: {
        LicenseShortName: { value: 'CC BY 4.0' },
        Artist: { value: '<a href="#">Jane Doe</a>' },
        Categories: { value: 'Manuscripts in Arabic calligraphy' },
        ...over,
      },
    },
  ],
});

test('commons: candidate carries credit; figurative or prophet-related metadata and bad licenses are dropped', () => {
  const c = toCandidate(page());
  assert.ok(c && c.credit.includes('Jane Doe') && c.credit.includes('CC BY 4.0'));
  assert.equal(toCandidate(page({ LicenseShortName: { value: 'CC BY-SA 4.0' } })), null);
  assert.equal(toCandidate(page({ Categories: { value: 'Paintings of people|Muhammad' } })), null);
  assert.equal(toCandidate(page({ ImageDescription: { value: 'Miniature painting of a battle scene' } })), null);
  assert.equal(externalImageMetadataIsSafe('Mosque courtyard arches'), true);
});

test('commons: import re-validates, runs vision check fail-closed, stores credit sidecar', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'commons-'));
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(3000, 1)]);
  const fake = (async (u: string) => {
    if (u.startsWith('https://commons.wikimedia.org/w/api.php')) return new Response(JSON.stringify({ query: { pages: [page()] } }), { status: 200 });
    return new Response(jpeg, { status: 200 });
  }) as unknown as typeof fetch;
  await assert.rejects(
    importCommonsImage({ title: 'File:Kufic calligraphy page.jpg', imagesDir: dir, fetchImpl: fake, visionCheck: async () => ({ ok: false, reason: 'figure' }) }),
    /عدم التجسيد/
  );
  assert.equal(fs.readdirSync(dir).length, 0);
  const ok = await importCommonsImage({ title: 'File:Kufic calligraphy page.jpg', imagesDir: dir, fetchImpl: fake, visionCheck: async () => ({ ok: true, reason: 'x' }) });
  assert.ok(fs.existsSync(path.join(dir, ok.fileName)));
  assert.ok(JSON.parse(fs.readFileSync(path.join(dir, `${ok.fileName}.credit.json`), 'utf8')).credit.includes('Jane Doe'));
  await assert.rejects(importCommonsImage({ title: 'not a file title', imagesDir: dir, fetchImpl: fake }), /غير مسموحة/);
});

test('depiction policy v5: no substring false positives, diacritics and titles do not bypass', () => {
  // review findings: "عمار/علي/هود" inside other words must not trigger; the safe prompt itself must pass
  assert.equal(textViolatesDepictionPolicy('صور المساجد العمارة الإسلامية'), false);
  assert.equal(textViolatesDepictionPolicy('صورة لعمارة المساجد على الجدار'), false);
  assert.equal(textViolatesDepictionPolicy(SAFE_SYMBOLIC_PROMPT), false);
  assert.equal(enforceVisualPromptPolicy(SAFE_SYMBOLIC_PROMPT), SAFE_SYMBOLIC_PROMPT);
  const again = enforceVisualPromptPolicy('قوس مسجد وخط عربي');
  assert.equal(enforceVisualPromptPolicy(again), again);
  for (const bad of [
    'رسم لوجه مُحَمَّد',
    'صورة لابو بكر وهو يخطب',
    'صورة لأبو بكر',
    'رسم للصديق وهو يمشي',
    'تصوير الفاروق وهو يخطب',
    'صورة للنبي ﷺ',
    'صورة لسيدنا عمر',
    'مشهد يصور ذا النورين',
  ]) {
    assert.equal(textViolatesDepictionPolicy(bad), true, bad);
    assert.equal(enforceVisualPromptPolicy(bad), SAFE_SYMBOLIC_PROMPT, bad);
  }
  assert.equal(externalImageMetadataIsSafe('File:مُحَمَّد calligraphy.jpg'), false);
  assert.equal(externalImageMetadataIsSafe('File:Kufic calligraphy page.jpg'), true);
});

test('commons v5: CC BY ported licenses are accepted, SA/NC/ND still refused', () => {
  for (const yes of ['CC BY 3.0 Poland', 'CC BY 3.0 Netherlands', 'CC BY 3.0 France', 'CC BY 3.0 Finland', 'CC BY 3.0 Ireland', 'CC BY 4.0']) assert.equal(isAllowedLicense(yes), true, yes);
  for (const no of ['CC BY-SA 3.0 Poland', 'CC BY-NC 4.0', 'CC BY-ND 2.0', 'CC BY-NC-SA 3.0']) assert.equal(isAllowedLicense(no), false, no);
});
