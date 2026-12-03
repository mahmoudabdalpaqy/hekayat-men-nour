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
