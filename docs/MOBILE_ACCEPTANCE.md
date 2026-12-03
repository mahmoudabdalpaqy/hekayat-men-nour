# MOBILE ACCEPTANCE GATE (release cannot be called Stable until every line is run and recorded)
Device scope (his decision, 3 Dec 2026): **Android and Windows only**. iPhone/iOS is out of scope: no iOS item, test or claim exists in this gate.
Status of every line today: NOT RUN (no mobile test exists in the repo; baseline had 0 browser tests).
Legend: H = can run in headless Chrome with a real mobile viewport + touch + UA emulation (Chrome 157 is on the build box; a runner, e.g. puppeteer-core, still has to be added as a dev dependency). D = needs a real device. H does NOT prove D.
Viewports: phone 360x740 and 390x844 (DPR 3, touch), tablet 768x1024 and 820x1180, desktop 1366x768.

| # | Check (observable) | Pass rule | How |
|---|---|---|---|
| M1 | Every route (dashboard, library, reader, search, summaries, story generator, verification, video studio, video library, Quran, publishing, notifications, settings, each admin view, login) at phone and tablet widths | document.scrollingElement.scrollWidth <= innerWidth; no element's right edge > innerWidth except inside a declared horizontal scroller | H |
| M2 | Touch targets: every button, link, input, select, tab | bounding box >= 44x44 CSS px (>= 40 allowed only if spacing to neighbours >= 8) | H |
| M3 | Every modal and side panel (source page, confirmations, menus, dialogs) opened at phone and tablet | box fully inside viewport; close control reachable; no overlap with fixed header/bottom bar (elementFromPoint at the close button returns the button); body scroll locked | H |
| M4 | File inputs | library: accept lists pdf/docx/txt; audio: accept=audio/*; any image/video input has accept=image/* or video/*; capture attribute present only where a camera is the point; every picker has a visible label | H (attributes) / D (picker really opens) |
| M5 | Camera / microphone permission text | A clear Arabic sentence is shown BEFORE the browser prompt; refusing the permission leaves the app usable | D |
| M6 | Draft survives reload: story text, prompt, video project settings, library upload form | after reload the same values are restored; no silent loss | H (needs the draft feature, which does not exist yet) |
| M7 | Draft survives offline reload | with network off, reload loads the shell from the service worker and restores the draft; an upload or generation attempted offline shows a clear queued/failed state, never silent success | H for emulated offline; D for real airplane mode |
| M8 | Installability | manifest valid (name, start_url, display standalone, 192 and 512 icons, maskable); Chrome reports installable | H (Android Chrome criteria); real install on an Android phone D |
| M9 | Storage guard before any model download | with navigator.storage.estimate mocked to low quota, a local-model download is refused with a message and NO network request for the model file is made; the user consent dialog appears first and states the size | H (needs the local-model feature, which does not exist yet) |
| M10 | Video export guard | when the device/server cannot hold the result (estimated output + working space > free), export refuses to start with a clear reason and creates no partial file | H for the server and quota check; D for phone memory pressure |
| M11 | Same functions, same security on phone and desktop | the same API calls, auth header and 401/403 behaviour from a phone UA as from desktop; no feature hidden only on phone | H |
| M12 | Real-phone smoke (Android Chrome) | login, upload a PDF from the phone, search, read a page, open a story, play audio, install to home screen, kill the browser and reopen | D |
| M13 | Performance under limits | on a 4x CPU throttle + Slow 4G profile the first screen is interactive in a stated budget; no main-thread freeze > 200 ms during reader scroll | H (throttled), D for a real low-end phone |
| M14 | Rotation and keyboard | rotate portrait/landscape and open the on-screen keyboard: focused input stays visible, no layout break | D |

Evidence rule: each line records the command or steps, the date, the build commit, the result and a screenshot path. A line with no run stays NOT RUN and blocks "Stable".
