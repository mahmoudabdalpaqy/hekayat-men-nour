- Gemini zero-cost proof: quota breaker, model allow-list, persistent counter, 6 tests.
- Uploads write to .part and rename on completion; leftover .part swept at first tenant access.
- Two tabs on one profile no longer overwrite each other silently.

## Sections, resumable embedding, first-start timing (uncommitted date 2026-12-03)
- Starter build captures real OpenITI `# |` headings into `<id>.headings.json` sidecars (tracked in data/starter/): Ibn Hisham 189, Waqidi 128, Khayyat 1066. Text byte-identical rebuild verified.
- Index: BookChunk.section carries the nearest preceding real heading across pages; INDEX_VERSION 4; starter rebuilds older indexes on start.
- Search response and result card show the section (display form kept, ة stays ة); i18n keys lib_section / lib_matched_heading in ar+en.
- reindexTenantEmbeddings is resumable: atomic `.partial` checkpoints every 160 chunks, invisible to search and index listings, deleted on completion; embedFn/batchSize injectable for tests. embedResume.test.ts proves crash-after-20-chunks resumes the remainder only. Before this, a kill lost a whole book's embedding work.
- First-start embedding of all three books measured end to end on this 1-core box: 3226 chunks in 15m35s wall across 9 runs (8 simulated restarts), RSS peak 1362MB. See docs/LOCAL_AI_MEASUREMENT.md.
