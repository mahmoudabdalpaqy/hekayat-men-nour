# BookDiscoveryAdapter (mandate 8.3): DESIGN ONLY, NOTHING BUILT

Status 2026-12-03 20:35: not built. No code, no network call, no source enabled. This file is the design and the rules the build must meet.

## What it is for
Owner types a title or author; the app lists matching books from sources that allow this, each result carrying where it came from and the licence stated by that source. Results are pointers (title, author, edition info, https link, licence text, source name). The app never downloads or hosts a book from discovery. Adding to the owner's library stays the existing owner upload path; publishing to the shelf stays the existing gated path (consent tick, rights tick, reviewer copyright check, owner presses publish).

## Hard rules
1. Source allow-list, off by default. A source is enabled only when a human has read its current terms/API policy and recorded in `server/discovery/sources.json`: source id, terms URL, date read, who read it, what use is allowed (metadata search only? link only? file download?), rate limit. No record, no calls. I have NOT read any source's terms yet: the terms status of every candidate below is UNVERIFIED (one fetch attempt of the Internet Archive API page returned nothing; the Gutenberg robot page returned only a title). Do not treat any candidate as approved.
2. Every result shows: source name, the exact source page URL, licence as stated by the source (verbatim string plus our mapped BOOK_LICENSES value or "unknown"), date fetched. A result with no stated licence is shown as "licence unknown" and cannot be sent to the shelf form pre-filled as public-domain.
3. Edition quality is not assumed. Religious texts: no "recommended" ranking, no "best edition" claim, no merging of different editions into one entry. Show publisher, editor/verifier (muhaqqiq), year and printing as the source gives them; show "not stated" when absent. A result missing author or edition data is labelled incomplete, not hidden and not guessed.
4. SSRF-safe fetch: https only, fixed host allow-list from sources.json, no redirects off the allow-list, resolve DNS and refuse private/loopback/link-local/metadata addresses (re-check after redirect), response size cap, timeout, no credentials, content-type check. Same URL rules as cleanBookMeta on the shelf.
5. Cost and lock: discovery uses no paid service and no Gemini. Respects ZERO_COST_LOCKED. Rate limited per user and globally, with a cache so a repeated query does no second call. A source failure shows "source unavailable", never an empty "no results" that looks like an answer.
6. Search is owner-pressed (button), never automatic, and sends only the typed query to the source. Nothing from the owner's library goes out.
7. Never: scrape sites that do not offer an API or permit it; bypass paywalls or login walls; fetch shadow libraries; show a result as "free to copy" on the strength of our own guess.

## Candidates (all UNVERIFIED, to be read by a human before any is enabled)
- Internet Archive search/metadata API (licence field is uploader-supplied and often wrong or missing: treat as a claim, say so).
- Project Gutenberg (mostly non-Arabic; Arabic coverage small).
- Wikisource (Arabic) via MediaWiki API.
- OpenITI / similar academic corpora (licence per text).
- Any publisher open-access listing the owner supplies himself.
Shamela, Waqfeya and similar sites: not candidates unless a written permission or terms allowing this use is recorded.

## Build plan when approved
`server/discovery/` : sources.json loader that refuses unrecorded sources; per-source adapter with a fake-server test; ssrfGuard with tests (private IPs, redirects, DNS rebinding, oversize); result type with required `source`, `sourceUrl`, `licenseText`, `fetchedAt`; route `GET /api/discovery/search` behind auth, rate limit and the lock check; UI panel on the library page with the "licence unknown" and "incomplete" labels; Chrome run showing: no call before the button, a source with no terms record is never called, a result without licence cannot prefill the shelf, a failing source shows "unavailable".
Tests required: unrecorded source refused; SSRF cases; missing-licence label; no-merge of editions; failure vs empty distinction; no import of gemini/groq (existing source-scan test).
Needs from Mahmoud (via main): which sources he wants, and someone to read and record each source's terms. Without that, the feature stays not built.
