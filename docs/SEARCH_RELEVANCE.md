# Library search relevance, measured 2026-12-03

Setup: Ibn Hisham, Sira (1616 chunks, avg 860 chars) from the starter library, embedded with the local multilingual-e5-small (142 ms per chunk on the 1-core build box, 4 min total) into a TEMP copy of the index (/tmp, not the repo). Search = the app's own hybridSearchLibrary, topK 3, EMBEDDING_PROVIDER=local. Only this one book; Waqidi and Khayyat not tested. The shipped starter index has NO embeddings (built keyword-only), so the real app today searches by keywords only; the numbers below are for what it would do after the starter is re-embedded locally.
Judging: me, reading the top-3 text. 10 Arabic queries I wrote, one judge, no blind check.

| query | top-1 relevant | notes |
|---|---|---|
| الهجرة إلى المدينة | NO | none of 3 on topic (poetry, permission to fight) |
| بدء الوحي في غار حراء | yes | #1 is the Jibril/bid' al-wahy narration |
| إسلام عمر بن الخطاب | yes | 3/3 on topic |
| غزوة بدر | NO | the chapter "غزوة بدر الكبرى" EXISTS in the text (line 9668) and was not returned. A real retrieval miss. |
| حصار الشعب | NO | that phrase is not in the text; the book may use another wording, so unclear |
| قصة أصحاب الفيل | yes | #1 the end of Abraha; #3 word glosses |
| زواج النبي من خديجة | yes | 2/3 |
| الإسراء والمعراج | yes | #1, #2 on topic |
| بيعة العقبة | yes | 2/3 |
| وفاة أبي طالب | partly | #1 contains the heading at its end; #2 on topic |

Top-1 relevant 7/10 (one only partly), clear misses 2 to 3. Query time 110-350 ms warm, 1.7 s first call (model load).
Reading: good enough to show the user cited passages and let them judge, NOT good enough to hide the raw passages or to call it reliable. Keep the original text and page next to every hit, as the UI does. Event-name queries about big events (Badr) can miss the chapter. No improvement was tried (chunking by heading, title boost).

## After the heading boost (same 10 queries, same Ibn Hisham index and embeddings), 2026-12-03 16:45
Change: chunks now carry `headings` (short title-like lines, 2-7 words, no digits or poetry marks); +0.5 score when the query makes up at least half of such a line; the API returns `matchedHeading`. Old starter indexes (no indexVersion) are rebuilt on start; embeddings are re-made in the background (existing first-start embedding, EMBEDDING_PROVIDER=local, not run end to end here).
Queries NOT changed after seeing results.
- غزوة بدر: top-1 is now the chapter chunk, p704 (printed 151), matched heading "غزوة بدر الكبرى", score 1.30. Before: not in the top 3.
- Heading hits also now top-1 for: إسلام عمر بن الخطاب (heading "إسلام عمر بن الخطاب رضي الله عنه"), الإسراء والمعراج ("ذكر الإسراء والمعراج"), بيعة العقبة ("بيعة العقبة الأولى"). They were already top-1 before.
- الهجرة إلى المدينة: NO matching heading was detected, so no boost. Reason: in this text the heading "الإذن لمسلمي مكة بالهجرة إلى المدينة" shares a wrapped line with the first words of the body, so it is not a short line. Result unchanged: top-3 = p549 (poetry), p542, p562.
  CORRECTION to my earlier judgement: p542 (rank 2) is the chunk that CONTAINS that chapter ("الإذن لمسلمي مكة بالهجرة إلى المدينة", line 7038). I first read only its first 230 characters (about the permission to fight) and called it a miss. So the Hijra query does return the right chunk, at rank 2, with the chapter start in the middle of the chunk. Judging by the first characters undercounts; judging whole chunks could change other rows too.
  Other Hijra phrasings, not tuned: "هجرة النبي إلى المدينة" top-1 is "ذكر المهاجرين إلى المدينة" (p543, next chapter, related); "الإذن بالهجرة" top-1 p542; "طريق الهجرة" top-1 is Suraqa's story (p569), the chapter heading "طريق الهجرة" is at p569 area but not matched because it also shares a wrapped line.
- Unchanged: حصار الشعب (wording absent), وفاة أبي طالب, خديجة, الفيل.
Second reader: I am the same judge, so I cannot give an independent pass. /downloads/blind_sheet.md has the 30 top-3 passages (whole text, shuffled, no queries) and blind_key.tsv the key, for a reader who has not seen the queries.
Limit: the boost only sees headings that sit alone on short lines. Not tested on PDF or docx uploads (PDF text has no line structure here).
