# حكايات من نور — طبقة الأدوات المحلية (Local tool layer)

Every step below runs on the user's own machine: no GPU, no API key, no account, no quota.
Proven end to end on real app content: 9 storyboard scenes from the app's own library
(سيرة ابن هشام، OpenITI JK000797، ص 40–44) turned into a 1:53 narrated MP4 at 1280×720.

```
python3 get_voice.py                      # one time: download the Arabic voice (63 MB, no key)
python3 run.py --capabilities             # what is installed / what is missing
python3 run.py --scenes scenes.json --out build/run1
```

Output: `build/run1/video.mp4` + `cards/` + `audio/` + `manifest.json`.

## What each tool does

| Step | Tool | Licence | What it did on the test input |
|---|---|---|---|
| Scene stills | Pillow (PIL) + system Arabic fonts | HPND (MIT-like) | 9 documentary cards, 1280×720, 8 s total for all 9 |
| Arabic narration | Piper TTS + `ar_JO-kareem-medium` voice | engine GPL-3.0, voices MIT (see note) | 113 s of speech, 27 s to synthesize (≈4× realtime on 1 core) |
| Captions (burned) | FFmpeg `subtitles` (libass + HarfBuzz + FriBidi) | GPL-3.0 / LGPL | exact per-sentence timings, correct RTL shaping, no drift |
| Motion + encode | FFmpeg `zoompan`, libx264, AAC | GPL-3.0 | Ken Burns on every card, 24 fps, 12.9 MB, 113.2 s, 915 kb/s |
| Loudness | FFmpeg `loudnorm` | GPL-3.0 | one pass to −16 LUFS so scenes do not jump in level |

GitHub sources: https://github.com/python-pillow/Pillow · https://github.com/OHF-Voice/piper1-gpl
(the older MIT engine is archived: https://github.com/rhasspy/piper) · https://github.com/FFmpeg/FFmpeg
Voice: https://huggingface.co/rhasspy/piper-voices/tree/main/ar/ar_JO/kareem/medium

Licence note, in plain words: the piper engine is GPL-3.0 and this FFmpeg build is GPL because of
libx264. Both are called as **separate processes** (`execFile`), which is how the app already calls
FFmpeg, so his own use and his public repo are fine. If the app is ever shipped as a packaged
binary, that answer changes and it is worth a real look then. The `ar_JO-kareem` voice card points
at its training-data licence ("see URL", github.com/AliMokhammad/arabicttstrain) instead of
restating MIT; same reasoning, same trigger to re-check on distribution.

## Facts about this machine vs his

Measured here on 1 CPU core and 1 GB RAM: 9 cards in 8 s, narration in 27 s, full 720p encode in
100 s. His i5 with 8 GB has more cores, so it should be faster; 8 GB is enough because nothing
loads a large model (the voice is 63 MB, onnxruntime peaks well under 1 GB).

## Checking the voice is real, not noise

A WAV of garbage looks exactly like a WAV of speech until you listen. `verify_voice.py` transcribes
each scene with whisper.cpp and compares it to the script:

```
python3 verify_voice.py --scenes scenes.json --audio build/run1/audio \
    --whisper-bin whisper-cli --whisper-model ggml-base.bin
```

Run it after any change to the voice or the text. On the test episode the narration came back word
for word identical to the script.

## Limits, honestly

- **Voice is MSA with a Jordanian accent.** There is no free local Egyptian voice at this
  quality. If he wants Egyptian, that is a recording of his own voice (any WAV, same pipeline)
  or a hosted service that will cost money.
- **Stills are typographic, not photographic.** Free local image generation of photoreal
  scenes needs a GPU he does not have. That slot is where Muse goes (see INTERFACE.md); the
  pipeline takes a clip or an image per scene from any source.
- **No music.** Deliberate: nothing free is licence-clean enough for religious content, and
  silence reads as documentary. Adding a bed is one FFmpeg input if he wants it.

> **Voice status:** the voice step is a placeholder. The owner has not chosen the channel voice yet; this layer
> keeps the Piper voice proven in the first pass (`ar_JO-kareem-medium`) behind the same interface, so swapping it
> later replaces one file and nothing else. Cards, captions and assembly are not placeholders.
