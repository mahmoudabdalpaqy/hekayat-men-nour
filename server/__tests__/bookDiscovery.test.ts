import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyRights,
  discoverBooks,
  gutendexAdapter,
  internetArchiveAdapter,
  openLibraryAdapter,
  starterCatalogueAdapter,
  languageLabel,
  ARCHIVE_HOSTS,
  GUTENDEX_HOSTS,
  OPENLIBRARY_HOSTS,
} from '../bookDiscovery.ts';
import { assertSafeUrl, isPrivateAddress, safeFetchText, UnsafeUrlError } from '../urlGuard.ts';

const publicLookup = async () => [{ address: '93.184.216.34' }];
const fixture = (body: unknown) => async () => JSON.stringify(body);

describe('discovery rights classification', () => {
  it('public domain with a full text link is downloadable', () => {
    const r = classifyRights({ license: 'public domain', copyright: false, hasFullText: true });
    assert.equal(r.status, 'downloadable');
    assert.equal(r.downloadAllowed, true);
  });

  it('a non-commercial licence is readable only, even when the same sentence says public domain', () => {
    // This is the OpenITI shape: heritage text, public domain, wrapped in a CC BY-NC-SA project licence.
    const r = classifyRights({ license: 'الملك العام. النسخة الرقمية من OpenITI بترخيص Creative Commons يشترط ذكر المصدر وعدم الاستخدام التجاري', hasFullText: true });
    assert.equal(r.status, 'read_only');
    assert.equal(r.downloadAllowed, false);
    assert.match(r.note, /OpenITI/);
  });

  it('no-derivatives is readable only and says why', () => {
    const r = classifyRights({ license: 'CC BY-ND 4.0', hasFullText: true });
    assert.equal(r.status, 'read_only');
    assert.match(r.note, /التعديل|إعادة النشر/);
  });

  it('plain attribution licences may be downloaded and keep the attribution note', () => {
    const r = classifyRights({ license: 'CC BY 4.0', hasFullText: true });
    assert.equal(r.status, 'downloadable');
    assert.match(r.note, /ذكر المصدر/);
  });

  it('a borrow-only record needs a purchase or permission, never a download', () => {
    const r = classifyRights({ license: '', borrowable: true, hasFullText: true });
    assert.equal(r.status, 'needs_purchase');
    assert.equal(r.downloadAllowed, false);
  });

  it('a public scan without a stated licence is readable only, and an unknown licence is metadata only', () => {
    assert.equal(classifyRights({ license: '', publicScan: true, hasFullText: true }).status, 'read_only');
    const unknown = classifyRights({ license: '', hasFullText: false });
    assert.equal(unknown.status, 'metadata_only');
    assert.equal(unknown.downloadAllowed, false);
  });

  it('no state ever allows a download without a full text link', () => {
    for (const license of ['public domain', 'CC0', 'CC BY 4.0', 'CC BY-NC 4.0', '', 'all rights reserved']) {
      assert.equal(classifyRights({ license, hasFullText: false }).downloadAllowed, false, license);
    }
  });

  it('language labels are Arabic and fall back to the code', () => {
    assert.equal(languageLabel('ar'), 'العربية');
    assert.equal(languageLabel('EN'), 'الإنجليزية');
    assert.equal(languageLabel('sv'), 'sv');
  });
});

describe('discovery adapters', () => {
  it('the bundled OpenITI catalogue answers offline and marks its books readable only', async () => {
    const books = await starterCatalogueAdapter.search({ title: 'السيرة' }, async () => { throw new Error('must not fetch'); });
    assert.ok(books.length >= 1);
    assert.ok(books.every((b) => b.rights.status === 'read_only' && b.rights.downloadAllowed === false));
    assert.ok(books.every((b) => b.sourceName === 'OpenITI'));
  });

  it('Gutendex results become downloadable books with the real text link', async () => {
    const adapter = gutendexAdapter(fixture({ results: [{ id: 1234, title: 'Kitab Test', authors: [{ name: 'Author A' }], languages: ['en'], subjects: ['History'], copyright: false, formats: { 'text/plain; charset=utf-8': 'https://www.gutenberg.org/ebooks/1234.txt.utf-8', 'image/jpeg': 'https://www.gutenberg.org/cache/epub/1234/pg1234.cover.jpg' } }] }));
    const books = await adapter.search({ title: 'kitab' });
    assert.equal(books.length, 1);
    assert.equal(books[0].id, 'gutenberg:1234');
    assert.equal(books[0].rights.status, 'downloadable');
    assert.equal(books[0].fullTextUrl, 'https://www.gutenberg.org/ebooks/1234.txt.utf-8');
    assert.equal(books[0].sourcePageUrl, 'https://www.gutenberg.org/ebooks/1234');
  });

  it('Gutendex records with no plain text format never claim a download', async () => {
    const adapter = gutendexAdapter(fixture({ results: [{ id: 9, title: 'No text', authors: [], languages: ['en'], copyright: false, formats: { 'image/jpeg': 'https://www.gutenberg.org/x.jpg' } }] }));
    const books = await adapter.search({ title: 'x' });
    assert.equal(books[0].fullTextUrl, null);
    assert.equal(books[0].rights.downloadAllowed, false);
  });

  it('Open Library keeps borrow-only records as needs_purchase and public scans as read only', async () => {
    const adapter = openLibraryAdapter(fixture({ docs: [
      { key: '/works/OL1W', title: 'Borrow only', author_name: ['B'], language: ['ar'], ebook_access: 'borrowable' },
      { key: '/works/OL2W', title: 'Public scan', author_name: ['C'], language: ['ar'], public_scan_b: true, ia: ['item1'], ebook_access: 'public' },
      { key: '/works/OL3W', title: 'Metadata only', author_name: ['D'], language: ['ar'] },
    ] }));
    const books = await adapter.search({ title: 'anything' });
    assert.equal(books[0].rights.status, 'needs_purchase');
    assert.equal(books[1].rights.status, 'read_only');
    assert.equal(books[1].fullTextUrl, 'https://archive.org/details/item1');
    assert.equal(books[2].rights.status, 'metadata_only');
  });

  it('Internet Archive: a public-domain mark offers the text, an unmarked item stays metadata only', async () => {
    const adapter = internetArchiveAdapter(fixture({ response: { docs: [
      { identifier: 'pd-book', title: 'Public domain book', creator: 'A', year: '1890', language: 'ar', licenseurl: 'http://creativecommons.org/publicdomain/mark/1.0/' },
      { identifier: 'unknown-book', title: 'Unmarked book', creator: ['B', 'C'], language: ['ar'] },
    ] } }));
    const books = await adapter.search({ title: 'anything', language: 'ar' });
    assert.equal(books.length, 2);
    assert.equal(books[0].rights.status, 'downloadable');
    assert.equal(books[0].fullTextUrl, 'https://archive.org/details/pd-book');
    assert.equal(books[0].year, 1890);
    assert.equal(books[1].rights.status, 'metadata_only');
    assert.equal(books[1].fullTextUrl, null);
    assert.equal(books[1].author, 'B');
  });

  it('Internet Archive is only ever asked through archive.org', async () => {
    const seen: string[] = [];
    const adapter = internetArchiveAdapter(async (url) => { seen.push(url); return JSON.stringify({ response: { docs: [] } }); });
    await adapter.search({ title: 'x' });
    assert.equal(seen.length, 1);
    assert.match(seen[0], /^https:\/\/archive\.org\/advancedsearch\.php\?/);
    assert.match(seen[0], /mediatype%3Atexts/);
    assert.ok(!/language%3A%5C%28|language:\(/.test(seen[0]), 'the archive returns 502 for language:(xx)');
  });

  it('Open Library is never queried with an empty search', async () => {
    const adapter = openLibraryAdapter(async () => { throw new Error('must not fetch'); });
    assert.deepEqual(await adapter.search({}), []);
  });

  it('a failing adapter is reported, not hidden, and the others still answer', async () => {
    const failing = { id: 'bad', name: 'bad', search: async () => { throw new Error('upstream down'); } };
    const out = await discoverBooks({ title: 'السيرة' }, { adapters: [failing, starterCatalogueAdapter], fetchText: async () => '{}' });
    const bad = out.adapters.find((a) => a.id === 'bad');
    assert.equal(bad?.ok, false);
    assert.match(bad?.error ?? '', /upstream down/);
    assert.ok(out.results.length >= 1);
  });

  it('the same book from two sources is kept once, preferring the one with a full text link', async () => {
    const meta = { id: 'a', title: 'Same Book', author: 'Same Author', year: null, language: 'ar', subject: null, sourceName: 'X', sourcePageUrl: 'https://x/1', previewUrl: null, fullTextUrl: null, rights: classifyRights({ license: '', hasFullText: false }) };
    const full = { ...meta, id: 'b', sourceName: 'Y', fullTextUrl: 'https://y/1', rights: classifyRights({ license: 'public domain', hasFullText: true }) };
    const a1 = { id: 'one', name: 'one', search: async () => [meta] };
    const a2 = { id: 'two', name: 'two', search: async () => [full] };
    const out = await discoverBooks({ title: 'same' }, { adapters: [a1, a2] });
    assert.equal(out.results.length, 1);
    assert.equal(out.results[0].id, 'b');
  });
});

describe('url guard', () => {
  it('knows private, loopback and link-local addresses', () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '192.168.0.5', '172.16.4.4', '169.254.169.254', '100.64.0.1', '::1', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1']) {
      assert.equal(isPrivateAddress(ip), true, ip);
    }
    for (const ip of ['93.184.216.34', '8.8.8.8', '2606:4700:4700::1111']) {
      assert.equal(isPrivateAddress(ip), false, ip);
    }
  });

  it('refuses http, credentials, odd ports and hosts that are not on the allowlist', async () => {
    await assert.rejects(() => assertSafeUrl('http://gutendex.com/books', GUTENDEX_HOSTS, publicLookup), UnsafeUrlError);
    await assert.rejects(() => assertSafeUrl('https://user:pw@gutendex.com/books', GUTENDEX_HOSTS, publicLookup), UnsafeUrlError);
    await assert.rejects(() => assertSafeUrl('https://gutendex.com:8080/books', GUTENDEX_HOSTS, publicLookup), UnsafeUrlError);
    await assert.rejects(() => assertSafeUrl('https://evil.example/books', GUTENDEX_HOSTS, publicLookup), UnsafeUrlError);
    await assert.rejects(() => assertSafeUrl('https://gutendex.com.evil.example/books', GUTENDEX_HOSTS, publicLookup), UnsafeUrlError);
  });

  it('refuses a public hostname that resolves to a private address', async () => {
    await assert.rejects(() => assertSafeUrl('https://gutendex.com/books', GUTENDEX_HOSTS, async () => [{ address: '127.0.0.1' }]), UnsafeUrlError);
    await assert.rejects(() => assertSafeUrl('https://gutendex.com/books', GUTENDEX_HOSTS, async () => [{ address: '93.184.216.34' }, { address: '10.0.0.7' }]), UnsafeUrlError);
  });

  it('refuses localhost and private literals by name', async () => {
    await assert.rejects(() => assertSafeUrl('https://localhost/books', ['localhost'], publicLookup), UnsafeUrlError);
    await assert.rejects(() => assertSafeUrl('https://169.254.169.254/latest/meta-data', ['169.254.169.254'], publicLookup), UnsafeUrlError);
    await assert.rejects(() => assertSafeUrl('file:///etc/passwd', ['etc'], publicLookup), UnsafeUrlError);
  });

  it('follows an allowlisted redirect but refuses one that leaves the allowlist', async () => {
    const okFetch = (async (url: string) => {
      if (String(url).includes('first')) return new Response(null, { status: 302, headers: { location: 'https://gutendex.com/second' } });
      return new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'application/json' } });
    }) as unknown as typeof fetch;
    const ok = await safeFetchText('https://gutendex.com/first', { allowedHosts: GUTENDEX_HOSTS, fetchImpl: okFetch, lookup: publicLookup });
    assert.match(ok.text, /ok/);

    const evilFetch = (async () => new Response(null, { status: 302, headers: { location: 'https://127.0.0.1/secret' } })) as unknown as typeof fetch;
    await assert.rejects(() => safeFetchText('https://gutendex.com/first', { allowedHosts: GUTENDEX_HOSTS, fetchImpl: evilFetch, lookup: publicLookup }), UnsafeUrlError);
  });

  it('refuses an oversized body instead of silently truncating it', async () => {
    const big = (async () => new Response('x'.repeat(5000), { status: 200 })) as unknown as typeof fetch;
    await assert.rejects(() => safeFetchText('https://gutendex.com/books', { allowedHosts: GUTENDEX_HOSTS, fetchImpl: big, lookup: publicLookup, maxBytes: 1000 }), UnsafeUrlError);
  });

  it('gives up after too many redirects', async () => {
    let n = 0;
    const loop = (async () => new Response(null, { status: 302, headers: { location: `https://gutendex.com/hop${++n}` } })) as unknown as typeof fetch;
    await assert.rejects(() => safeFetchText('https://gutendex.com/start', { allowedHosts: GUTENDEX_HOSTS, fetchImpl: loop, lookup: publicLookup, maxRedirects: 2 }), UnsafeUrlError);
  });

  it('the archive.org allowlist is its own list', async () => {
    await assert.rejects(() => assertSafeUrl('https://openlibrary.org/search.json', ARCHIVE_HOSTS, publicLookup), UnsafeUrlError);
    const ok = await assertSafeUrl('https://archive.org/advancedsearch.php?q=x', ARCHIVE_HOSTS, publicLookup);
    assert.equal(ok.hostname, 'archive.org');
  });

  it('Open Library host allowlist does not cover Gutendex and the reverse', async () => {
    await assert.rejects(() => assertSafeUrl('https://gutendex.com/books', OPENLIBRARY_HOSTS, publicLookup), UnsafeUrlError);
    await assert.rejects(() => assertSafeUrl('https://openlibrary.org/search.json', GUTENDEX_HOSTS, publicLookup), UnsafeUrlError);
  });
});
