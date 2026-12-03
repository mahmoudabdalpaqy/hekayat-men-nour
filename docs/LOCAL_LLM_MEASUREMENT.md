# Local summary model and Arabic OCR, measured 2026-12-03

Machine: build sandbox, 1 CPU core, 2 GB RAM, no GPU, llama-cpp-python 0.3.38 (CPU wheel), n_threads=1. NOT his i5/8GB. Script: scripts/bench/llm_summary_bench.py. Test: 3 Arabic passages (~340 prompt tokens, ~190 words), "summarise in 3 sentences, cite the passage number after each". One text, one run per model, temperature 0. This is a smoke test, not an evaluation.

| model (Q4_K_M GGUF) | disk | peak RSS | wall | gen speed | result |
|---|---|---|---|---|---|
| Qwen2.5-1.5B-Instruct | 1.1 GB | 1.8 GB | 19.6 s | 4.6 tok/s | nothing invented, citations correct, but it only copied the first sentence of each passage. Not a summary. First prompt ignored citations entirely. |
| Qwen2.5-3B-Instruct | 2.1 GB | 1.8 GB (file mapped, model larger than this box's RAM so it paged) | 57 s | 1.0 tok/s | a real summary, all 3 claims correct, citations [2][3][3] correct, nothing invented. Missed the story's beginning. One spelling slip (hamza). |

Reading: 1.5B fails the bar (no real summarisation). 3B passed this one check. One passed run does not prove it never invents; it needs a larger check on real library passages before shipping. Speed here is distorted by paging, so his i5/8GB number is unknown (expected several times faster, not measured).
Licence: Qwen2.5-1.5B is Apache-2.0. Qwen2.5-3B uses the Qwen Research licence (research / non-commercial). That must be checked against how he uses the app before 3B is shipped. Not verified by me against the licence text.

## Arabic OCR (tesseract + tessdata_fast ara, 1.4 MB, fetched free from the tesseract-ocr GitHub)
Test image: 3 lines of clean synthetic Arabic text, rendered by me. Result: word-for-word match, 27/27 words, 0.3 s. This is clean digital text, NOT a phone photo or a scanned page. Real scans were not tested.

## Honesty check on real library text (Qwen2.5-3B Q4), 2026-12-03 15:58
Script: scripts/bench/llm_honesty_check.py. Passages cut from the starter library (Ibn Hisham, Waqidi), 3 passages of ~330 chars, temp 0, 1 core. Wall 67 s for 382 prompt tokens (trap run 37 s).
- Summary test (Ibn Hisham, Hira passage): FAILED. Sentence 1 said "كان النبي يختبئ من الناس" (the Prophet hid from people). The passage says nothing like it (it says he looked around and saw only trees and stones). That is an invented claim about the Prophet. Sentence 2 ("جبريل أرسل رسالات الله") is a loose paraphrase. Sentence 3 was accurate. An automatic check (words in the output not in the passages) also flagged the new words, as designed.
- Trap test (question whose answer is not in the passages): PASSED once, with the exact refusal sentence.
Decision: NO-SHIP for generated summaries of this text. One invented claim about the Prophet is enough under his bar, whatever the speed. The 1.5B model already failed on usefulness. Ship cited-passage search (exact passages with source and page), and the summary feature is not there.
Caveat: 2 runs, one passage set. A different prompt or a bigger model might behave differently; nothing else was tested. Licence of 3B is also research/non-commercial (huggingface.co/Qwen/Qwen2.5-3B-Instruct/blob/main/LICENSE, confirmed via search results), a second blocker.
