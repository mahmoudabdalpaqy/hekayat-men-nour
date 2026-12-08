# Measured exports: how to run one and not fool yourself

Every export claim in this repo has to come from a real run in real headless Chrome, on a fresh build, against a
server you know is running the code you just changed. That last part is where measurement goes wrong, so it is
written down here.

## The stale server trap (it cost two false failures on 8 Dec 2026)

The demo server keeps one instance per data folder and refuses to start while another is alive:

```
FATAL: another instance (modal, pid 9800) is using .../data. ... Refusing to start.
```

If a server from an earlier run is still holding the port, the new process exits, the old one keeps serving, and your
"measured" export is measuring the previous build. The symptoms are convincing: the page loads, the flow runs, and a
fix you just made appears not to work. Two export runs were reported as 403 failures that way, and both passed on the
same commit once the stale process was killed.

Before any measured run:

```bash
pkill -f "tsx server.ts"; sleep 1; rm -f data/.instance.lock
```

Then start the server inside the same command that drives the browser, and check its log line
(`Hekayat Men Nour DEMO running on http://127.0.0.1:3120`) rather than assuming it came up.

## A measured export, in order

1. `npx tsc --noEmit && npm test && npm run build:demo` on the commit being measured.
2. Kill leftover servers (above), start one, and drive the app in headless Chrome.
3. Record, from the network, not from the UI text: how many approval requests were made, their status, and the
   export status. The export route returns `reason` in its 403 body; read it, never guess from the Arabic message,
   which covers two different causes.
4. Record the file itself: `ffprobe -show_entries format=duration,size,bit_rate`.
5. Prove it is a video and not a still: pull frames at scene boundaries and compare their hashes. Six identical
   hashes mean one scene held for the whole duration, whatever the duration says.

## Baseline numbers (24-plate test book, 480p, plain-colour backdrop)

| What | Value |
|---|---|
| Approval requests for 20 frames | 1 (batched), 200 |
| export-mp4 | 200 |
| Click-to-done | 21.9 s |
| File | 516,959 bytes, 120.02 s, 34,457 bit/s |
| Frames at 3/21/45/69/93/117 s | six different md5s |

## Known gap, not a defect of this pipeline

The cards are typographic: a motif frame and one sentence. That is the app's current design and it is the next thing
that decides whether the output looks professional. Card design is a separate job, not part of the export fix.
