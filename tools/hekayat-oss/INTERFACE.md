# Interface contract — what the app calls

Written for the Hekayat engineering agent. Nothing here changes app code yet; it is the contract
to wire in. The tool layer is a self-contained folder (`hekayat-oss/`) that the app calls as
subprocesses, the same way `server/videoExporter.ts` already calls `ffmpeg` and `ffprobe`.

## One action, one call

The app already has everything a scene needs. The only thing missing is a local renderer that
turns a storyboard into a finished MP4 without Gemini. That is one function:

```
POST /api/studio/local-render
{
  "projectId": "salman-local-001",
  "width": 1280, "height": 720, "fps": 24,
  "voice": "ar_JO-kareem-medium",
  "scenes": [ { "sceneId": "scene_01", "order": 1, "kind": "title",
                "title": "...", "narrationText": "...", "subtitleText": "...",
                "visualMotif": "mosque_arch", "statHighlight": "...",
                "sourceCitation": "...", "clip": null } ]
}
→ 200 { "videoUrl": "/media/videos/hekayat_<projectId>_<ts>.mp4",
        "fileName": "...", "sizeBytes": 12952730, "totalDurationSec": 114.4,
        "scenes": [ { "sceneId": "...", "seconds": 6.0, "captions": 2, "visual": "card" } ] }
```

`StudioScene` already has every field above, so the client sends the object it already holds.
The route writes the scenes JSON into the tenant's `tmp_render` folder, shells out, and moves the
result into the tenant's `videos` folder — same directory layout as `exportScenesToMp4`.

## The four calls the route makes

| # | Call | Args | Fails when |
|---|---|---|---|
| 1 | `python render_scenes.py` | `--scenes <json> --out <cards> --width W --height H` | Pillow or an Arabic font is missing |
| 2 | `python tts.py` | `--scenes <json> --out <audio> --voices-dir <voices>` | piper or the voice model is missing |
| 3 | `node --experimental-strip-types build_video.mjs` | `--scenes --cards --timings <audio/timings.json> --out <mp4>` | ffmpeg is missing |
| 4 | (inside 3) `ffmpeg` | Ken Burns + `subtitles=cap_i.ass` + libx264 + `loudnorm` | — |

Step 3 imports the app's own `server/captions.ts` (`buildAss`), so burned captions look exactly
like today's exports. Keep one copy of that file: point `build_video.mjs` at
`../server/captions.ts` instead of the vendored copy when you wire it in.

## What the app must do when a step is missing

`python run.py --capabilities` returns JSON (`{ok, missing[], tools{...}}`) and exit code 3 when
something is absent. Use it once at server start:

- **All present** → show the "توليد محلي" button, enabled.
- **piper or the voice missing** → keep the button enabled but return the same Arabic message the
  capability probe names ("الصوت المحلي غير مثبت") and offer the download step; do **not** fall
  back to Gemini TTS silently.
- **ffmpeg missing** → the app cannot export at all today either; same existing error path.
- **Pillow missing** → cards step fails; message names `pip install pillow`.
- **Never fail the whole request silently**: the route should return the failing step's name so
  the UI can say which piece is missing.

## The Muse slot (the one manual action)

`build_video.mjs` accepts a clip instead of a card for any scene: `"clip": "<path>.mp4"` in the
scene, or drop `<sceneId>.mp4` into a folder passed as `--clip-dir`. The clip is scaled/cropped
to the frame, looped or trimmed to the narration length, and captioned like everything else.
That is the entire integration surface for Muse: **the app prepares the prompts and absorbs the
mp4s; it does not need to know Muse exists.**

Why it stays manual: Muse has no API on his account (browser-only, US-only, no key). The app can
prepare the batch of prompts in one click and take the results back in one drop; it cannot fetch
them itself.

## Automatic vs one manual action

- Fully automatic: cards, narration, caption timing, burned captions, motion, encode, loudness.
- One manual action: Muse scene generation (prompt batch out, mp4s back in). Everything after it
  is automatic.
- Nothing else is manual. If a step feels manual, it is a defect in this layer, not a limit.
