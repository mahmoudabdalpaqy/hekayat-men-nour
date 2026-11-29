import test from 'node:test';
import assert from 'node:assert/strict';
import { loadReciters, loadSurahVerses, loadSurahs } from '../quran.ts';

test('Quran loaders map source payloads (stubbed network)', async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string) => {
    const u = String(url);
    const body = u.includes('/chapters')
      ? { chapters: [{ id: 1, name_arabic: 'الفاتحة', verses_count: 7, revelation_place: 'makkah' }] }
      : u.includes('/verses/uthmani')
        ? { verses: [{ verse_key: '1:1', text_uthmani: 'بِسْمِ' }] }
        : { reciters: [{ id: 1, name: 'قارئ', moshaf: [
            { id: 9, name: 'حفص', server: 'https://cdn.example/a/', surah_list: '1,2,200' },
            { id: 10, name: 'bad', server: 'http://insecure/', surah_list: '1' },
          ] }] };
    return new Response(JSON.stringify(body), { status: 200 });
  }) as typeof fetch;
  try {
    assert.equal((await loadSurahs())[0].revelation, 'مكية');
    assert.equal((await loadSurahVerses(1))[0].number, 1);
    const r = await loadReciters();
    assert.deepEqual(r[0].moshafs.map((m) => m.id), [9]);
    assert.deepEqual(r[0].moshafs[0].surahs, [1, 2]);
  } finally {
    globalThis.fetch = realFetch;
  }
});
