import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { srtFromScenes, srtTime } from '../captions.ts';
import { createApiApp } from '../app.ts';
import { TenantRegistryStore } from '../tenantRegistry.ts';
import { createMemoryFirestore } from './helpers/memoryFirestore.ts';

// Item 24 (video): "voice, titles and translation (srt)". A subtitle file built from the scenes' own words,
// timed across each scene, free and local. The words must be the scenes' words, and the timing must follow them.

describe('srt subtitles from the scenes', () => {
  it('numbers the cues, keeps the words, and follows the scenes on one timeline', () => {
    const r = srtFromScenes([
      { text: 'غزوة بدر الكبرى كانت أول معركة فاصلة في الإسلام.', durationSec: 6 },
      { text: 'ثم كتب الله النصر للمسلمين وارتفعت راية الإسلام بعدها.', durationSec: 4 },
    ]);
    const lines = r.srt.split('\n');
    assert.equal(lines[0], '1', 'أول سطر هو رقم الترجمة');
    assert.match(lines[1], /^00:00:00,\d{3} --> 00:00:0\d,\d{3}$/, 'صيغة الوقت قياسية');
    assert.ok(r.srt.includes('غزوة بدر الكبرى'), 'الكلمات كما هي');
    assert.equal(r.totalSec, 10, 'المجموع يساوي مجموع المشاهد');
    const last = r.segments[r.segments.length - 1];
    assert.ok(last.end <= 10.01 && last.end > 8, 'آخر ترجمة داخل آخر مشهد');
    // Cue numbering is continuous and starts at 1.
    const numbers = lines.filter((l) => /^\d+$/.test(l)).map(Number);
    assert.deepEqual(numbers, Array.from({ length: numbers.length }, (_, i) => i + 1));
  });

  it('splits a long sentence into readable cues instead of one wall of text', () => {
    const long = 'بدأت القصة بمقدمة طويلة عن حال العرب قبل البعثة وتقاليدهم في الحج والتجارة بين الشام واليمن ثم انتقلت إلى بناء الكعبة وحرب الفجار وحلف الفضول وما جرى في تلك السنوات الطويلة.';
    const r = srtFromScenes([{ text: long, durationSec: 12 }], 42);
    assert.ok(r.segments.length >= 2, 'الجملة الطويلة تُقسَّم');
    for (const seg of r.segments) {
      assert.ok(seg.text.length <= 46, `كل سطر قصير بما يكفي للقراءة: ${seg.text.length}`);
      assert.ok(seg.end > seg.start, 'كل ترجمة لها مدة موجبة');
    }
    const joined = r.segments.map((s) => s.text).join(' ');
    for (const word of ['بدر', 'الكعبة', 'الفضول']) {
      if (long.includes(word)) assert.ok(joined.includes(word), `الكلمة محفوظة: ${word}`);
    }
  });

  it('formats the clock the way players expect', () => {
    assert.equal(srtTime(0), '00:00:00,000');
    assert.equal(srtTime(3661.5), '01:01:01,500');
  });

  it('an empty scene list gives an empty file, not a broken one', () => {
    const r = srtFromScenes([]);
    assert.equal(r.srt, '');
    assert.equal(r.segments.length, 0);
    assert.equal(r.totalSec, 0);
  });
});

describe('srt route', () => {
  const startApp = async (dataDir: string) => {
    const claims = (u: string) => ({
      aud: 'x', iss: 'x', sub: u, user_id: u, email: `${u}@example.test`, email_verified: true, name: u,
      exp: Math.floor(Date.now() / 1000) + 3600, iat: Math.floor(Date.now() / 1000) - 10,
    });
    const app = createApiApp({
      registry: new TenantRegistryStore(dataDir),
      skipAutoMigration: true,
      adminLookup: async () => false,
      trustedFirestore: createMemoryFirestore(),
      trustProxy: false,
      verifyToken: async (t) => claims(t),
    } as Parameters<typeof createApiApp>[0]);
    const server = await new Promise<http.Server>((r) => { const x = app.listen(0, '127.0.0.1', () => r(x)); });
    return { server, base: `http://127.0.0.1:${(server.address() as { port: number }).port}` };
  };

  it('returns a real srt file body for the scenes it is given', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hk-srt-'));
    const { server, base } = await startApp(path.join(tmp, 'data'));
    try {
      const res = await fetch(`${base}/api/studio/srt`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer demo-user' },
        body: JSON.stringify({
          fileName: 'حكايات من نور',
          scenes: [{ text: 'جملة أولى من الكتاب.', durationSec: 5 }, { text: 'جملة ثانية من الكتاب.', durationSec: 5 }],
        }),
      });
      assert.equal(res.status, 200);
      const body = (await res.json()) as { srt: string; fileName: string; segments: number; totalSec: number; aiGenerated: boolean; usage: { tokensUsed: number } };
      assert.ok(body.srt.includes('-->'), 'ملف الترجمة فيه أسطر وقت');
      assert.ok(body.srt.includes('جملة أولى من الكتاب'), 'النص محفوظ');
      assert.ok(body.fileName.endsWith('.srt'), 'اسم الملف بامتداد srt');
      assert.equal(body.totalSec, 10);
      assert.equal(body.aiGenerated, false);
      assert.equal(body.usage.tokensUsed, 0);
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  });

  it('refuses an empty request instead of returning an empty subtitle file', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hk-srt-empty-'));
    const { server, base } = await startApp(path.join(tmp, 'data'));
    try {
      const res = await fetch(`${base}/api/studio/srt`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer demo-user' },
        body: JSON.stringify({ scenes: [] }),
      });
      assert.equal(res.status, 400);
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  });
});
