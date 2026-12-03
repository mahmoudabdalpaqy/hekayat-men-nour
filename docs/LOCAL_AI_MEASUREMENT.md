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
