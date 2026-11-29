# Notices and third-party content / المصادر والتراخيص

Status: DRAFT for owner review. Not legal advice. The project's own license is the owner's decision (package.json is currently UNLICENSED).

## Quran text and audio
- Text: Quran.com / Quran Foundation Content API v4 (Hafs, Uthmani). Terms: https://api-docs.quran.com/legal/developer-terms/ . FAQ says: free to use, credit Quran Foundation where its data is shown, display unaltered, no redistribution of raw content as a dataset. Production use may require registering an app in their Developer Console (client_id). TODO owner: register, confirm exact attribution wording ("Quran data provided by ...").
- Audio: mp3quran.net, streamed from the source, not copied. Underlying rights stay with each reciter. Do not download or re-host.
- Never edit, summarize or generate Quran text. Quran text only comes from the API.

## Books (starter library)
- OpenITI corpus (Ibn Hisham, al-Waqidi, Ibn Khayyat). Terms: https://openiti.org/docs/Terms%20of%20Use.html . CC BY-SA 4.0 with non-commercial wording. Credit the source on every use. Ask openiti@umd.edu before any commercial use. Derived text (timelines, excerpts) should stay under the same terms.

## Images
- Wikimedia Commons, only CC0 and CC BY, license checked per image, credit drawn on the scene. No depiction of prophets or companions, enforced in code (server/depictionPolicy.ts) and by manual approval.

## Software (production dependencies, checked with license-checker)
- MIT, Apache-2.0, ISC, BSD, BlueOak, 0BSD: permissive, keep notices.
- MPL-2.0: lightningcss (build tool, file-level copyleft, unmodified).
- LGPL-3.0-or-later: @img/sharp-libvips (dynamically linked binary used by sharp, unmodified).
- CC-BY-4.0: caniuse-lite (data, attribution).
- jszip: dual MIT OR GPL, used under MIT.
- Models: multilingual-e5-small (MIT per its model card, verify before shipping), Noto Sans Arabic (SIL OFL).
Run `npm run licenses` to regenerate the list.
