# Local AI measurement (V6.3), 2026-12-03

Machine: the build sandbox, 1 CPU core, 2 GB RAM, no GPU. Mahmoud's PC (i5, 8 GB, no GPU) was NOT measured. These numbers are from a weaker machine, so they are a rough floor for speed, not his result. Memory use is the same order on his PC.

## Measured: local embeddings (multilingual-e5-small, q8, transformers.js)
- Model on disk: 130 MB (data/hf-cache).
- Load + first passage: 3.4 s. Process memory after load: 502 MB RSS.
- 32 Arabic passages (~600 chars each), batch 16: 1.68 s, 53 ms per passage. RSS 655 MB.
- Vector size 384.
- Sanity check, one pair only: query "ما هو الصدق؟" vs a related passage 0.817, vs an unrelated passage 0.740. The gap is small. This is one pair, not a retrieval-quality test.

## Not measured
- whisper.cpp speech to text: binary and model not installed here.
- Arabic OCR: the sandbox tesseract has only eng and osd, no Arabic data. Not measured.
- Any local LLM for summaries: none is configured. Not tested.
- Anything on Windows or on his PC.

## Reading
Embedding a library of a few thousand passages is minutes of CPU on a weak machine, and fits 8 GB. Nothing here proves summary or OCR quality.

## First-start embedding, all three starter books, end to end (2026-12-03)

Measured on this 1-core sandbox (Mahmoud's i5/8GB not measured; expect faster but same order).

- Books: Ibn Hisham 1616 chunks, Waqidi 1144, Khayyat 466 = 3226 chunks, local-e5-small, dim 384.
- Index build (lexical, searchable immediately): 877 ms.
- Full embedding: started 16:58:52 EET, finished 17:14:27 EET = 15 min 35 s wall across 9 process runs (8 runs killed at 105 s to simulate restarts, plus model reload each run; a single uninterrupted run should be somewhat less).
- RSS peak: 1362 MB during embedding, ~150 MB when idle with index loaded.
- Restart behaviour: each killed run left a `.partial` file; the next run resumed from it and embedded only the remainder. Verified across 8 restarts; final indexes contain all 3226 embeddings. Before this change, a kill lost the whole book's embedding work. `.partial` files are invisible to search/index listings and deleted on completion.
- Sections: real OpenITI `# |` headings carried per chunk (Ibn Hisham 1616/1616, Waqidi 1144/1144, Khayyat 462/466; the 4 without a section are front matter before the first heading).

The user can search lexically within a second of first start; semantic results fill in over the next ~15 minutes in the background, and an app close/reopen does not restart the work.
