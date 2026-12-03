# STOPPING POINT (updated after storage/quotas commit)
Done, committed on dev/v6.3, 212/212 tests, typecheck+lint clean, rules 86/86 (at c7cb14f):
Phase 1 baseline; 6.1 lock; 6.3 rate limit; ZERO_COST_LOCKED v1; drafts server+client+UI (docs/DRAFTS_TEST_REPORT.md); mobile touch/header/drawer fixes (M15/M16, scripts/mobile-measure.mjs); 6.2 decision single-instance + tests; atomic writes for library index, starter index, commons image+credit, TTS wav (docs/STORAGE_AUDIT.md).
Known gaps: multer partial upload not cleaned after a kill; tenant secret file non-atomic at first creation; library upload form not wired to drafts; video tests depend on ffmpeg version (8.1 fails 3); no Windows/phone run.
NEXT: Gemini zero-cost PROOF (his demand): settings+code that make a paid call impossible, safe stop at free-quota exhaustion, demonstrated. Key stays LOCKED, never set ZERO_COST_ALLOW_EXTERNAL. Needs real termsVerifiedAt dates, per-user consent, local fallbacks. Then local AI (i5/8GB, no GPU: measure), library/OCR, summarisation with citations.
Env: workspace PATH=/usr/bin:/bin:$HOME/node24/bin first (ffmpeg 4.4.2); JDK21 for test:rules. Never push/deploy. Zips to /downloads and to main at gates. Drive the real build in headless Chrome for anything called done.
- Gemini zero-cost proof committed; see docs/ZERO_COST_PROOF.md. Next: per-user cap, two-tabs test, multer cleanup, local AI.
- Multer partial upload DONE (partStorage.ts, .part then rename, sweep on first tenant touch; SIGKILL test). Next: two-tabs real-browser test, then local AI measurement.
- Two-tabs defect fixed (expectRev pin in saveLocal, test 12, real-browser script). Limit: idle tab not notified live. Next: local AI measurement (i5/8GB), library/OCR, summaries with citations.
- Local AI: embeddings measured (docs/LOCAL_AI_MEASUREMENT.md). whisper, Arabic OCR, local LLM NOT measured. Next: Arabic OCR with ara traineddata if obtainable free, library OCR path, summaries with citations (needs a local LLM decision).
- 3B passes a smoke test, 1.5B fails; licence of 3B unverified; need larger honesty check. Arabic OCR works on clean synthetic only. Docs: LOCAL_LLM_MEASUREMENT.md. Not wired into app.
- DECISION: no generated summaries (3B invented a claim). Ship cited-passage search only. Docs updated.
- Clear-all-data restore verified in real Chrome; banner wording bug fixed. Next: cited-passage search real-browser check; library upload to drafts.
- Library search real-browser check done; label honest when no AI; summarize button hidden while locked (health.zeroCostLocked). Search relevance with EMBEDDING_PROVIDER=none is keyword-only and was weak for 'الهجرة إلى المدينة' (top hit about fighting). Next: library upload form to drafts; relevance check with local embeddings.
