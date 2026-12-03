# Library search relevance, measured 2026-12-03

> **Read this first.** Every number in this file comes from ONE book (Ibn Hisham, Sira), TEN queries written by the engineer, and ONE blind reader. It says: rank 1 was solid on these ten queries, ranks 2 and 3 are unreliable (about a third of them were off topic or only related). It is NOT a general claim about the quality of the search. The design answer to noisy ranks 2-3 is that every hit shows the book, volume, page and the chapter heading next to the exact text, so the reader can tell at once whether it is what they meant.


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

## Blind second reading (fresh reader who never saw the queries), 2026-12-03 16:50
30 top-3 passages (after the heading boost), whole text, shuffled; the reader wrote one line per passage on what the whole text is about (docs/blind_answers.txt); key in docs/blind_key.tsv. I compared each line with the query.
- Relevant to the query: 20. Related but not the topic (partial): 4 (P2 Aqaba query got the permission-to-fight text after Aqaba; P5 Elephant query got word glosses of the Fil surah; P19 revelation query got the jinn listening; P21 Badr query got a list of raids). Off topic: 6 (P1, P8 siege query got Badr/Uhud poems; P7 Khadija query got other wives; P13 Ansar praise poem for the revelation query; P24 Tabuk story for Badr; P28 Ali bin Abi Talib for Abu Talib's death).
- Top-1 per query: 10 of 10 relevant by the blind reading. Top-3: 20 of 30 fully relevant.
- Where my first judgement (first 230 characters of each chunk) was WRONG and the blind reader RIGHT: P14 (Hijra rank 1, p549: Hijra of Umar and Ayyash), P3 (Hijra rank 3, p562: permission to emigrate, Abu Bakr and the camels), P4 (Hijra rank 2, p542), P27 (siege of the Shi'b rank 1, p426: Abu Talib's verses on the siege). I had called all four off-topic. So my "7 of 10" top-1 was too harsh: the real figure was higher before the boost too, and Hijra and Shi'b were never misses. Badr WAS a real miss before the boost (the chunk with the chapter was not in the top 3) and is fixed.
- Where I think the blind reader is too generous: nowhere on the labels (they describe the text, they do not judge relevance); the relevance calls are mine. I call P5 partial, a blind reader might call it relevant.
- P2 and P4 (adjacent pages 541-542): the same flow of text (permission to fight, migration to Medina). They answer different queries (Aqaba vs Hijra), so they are not duplicates in one result list. P4 is a correct Hijra hit; P2 is a weak Aqaba hit.
- Remaining weakness: ranks 2-3 carry noise (6 off topic, 4 partial of the 20 non-top-1 slots). One book, 10 queries I wrote, one blind reader, so this is a rough read, not an evaluation.

## Rank-1 spot check, Waqidi and Khayyat (2026-12-03, my reading only, no blind pass, not tuned)
Five self-written queries per book, local embeddings, all three books in one search. I read the first ~260 characters of each book's best hit, so the same weakness as my first Ibn Hisham read applies: I may judge short openings wrongly. Not an evaluation.
- Waqidi: Khandaq rank 1 (chapter heading matched), Khaybar rank 1 (heading matched), Uhud and Tabuk: Waqidi's own chapter is rank 2 behind a Khayyat chunk, Fath Makka: MISS (Waqidi's best hit is the Hunayn chapter at overall rank 6, matched no heading).
- Khayyat: Abu Bakr's caliphate rank 1 (heading matched, correct). "Death of Umar": MISS, top hit is about the killing of al-Ansi in year 12. Siffin: top hit is the arbitration after Siffin, related but not the battle. Jamal: right section, text is the run-up in Basra. "Conquest of Egypt": chunk shown under the section "فتح مصر" but its text is about the Fars campaign, so the section label can be wrong for a chunk: it is the nearest preceding heading, not a guarantee about that passage.
- Read: Waqidi 2 of 5 clean rank-1 (own book), Khayyat 1 clean of 5 with 2 partial and 2 misses. Weaker than Ibn Hisham. The section label is a navigation hint, not proof the passage is about that heading.
