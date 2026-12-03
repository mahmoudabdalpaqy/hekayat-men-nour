# Local AI: what exists today

Status: **detection and recommendation only.** No feature in the app uses a local model. No model has answered a prompt in this project, so there is no tokens-per-second or wall-time number to report. Do not call it a local AI feature until there is one (measured on a constrained machine).

## What is built and tested
- `server/ai/AIOrchestrator.ts`: every Gemini/Groq call goes through it; the zero-cost lock stays in force; outcomes are logged ("blocked" vs "error").
- `server/ai/jobQueue.ts`: one queue for all AI calls. Limit = `AI_MAX_CONCURRENCY` if set, else 1 below 4 GB RAM, else min(2, cores/2). Tested: at limit 1 two requests never overlap.
- `server/ai/localAi.ts`: finds a local Ollama (`GET /api/tags` only, 1.5 s timeout). Anything not on this machine is refused unless `OLLAMA_ALLOW_REMOTE=1`. Lists the models Ollama reports and tags each as fits / tight / too large against RAM (rule of thumb: size x 1.3 against 50% / 80% of RAM).
- `server/ai/localModels.ts` and the admin panel (Admin > content): owner presses "show size", sees size and free disk, then "download". Refused if the size shown no longer matches the registry, if it is above 3 GB (about 4 GB RAM at inference), or if the disk is too small. Delete reports the space the disk really gained.
- Nothing downloads by itself, and nothing downloads on first run.

## Assumptions (stated, not measured)
- CPU only. There is no GPU detection on purpose: the company PC must not be probed, and the target machine (i5-7500, 8 GB) has no GPU.
- The model size cap of 3 GB is a guess at "about 4 GB RAM while running". It was not measured with a real model.
- Sizes come from the Ollama registry manifest (a request carrying only the model name). Fit is an estimate.

## Not built
Running any local model; choosing a model automatically; streaming download progress; GPU detection; per-feature tiering (tier 1/2 features do not call a local model).

## Tested with
Fake Ollama and a fake registry on localhost (unit tests and a headless Chrome run, scripts/local-ai-browser.mjs). Not tested against a real Ollama, and not on Windows.
