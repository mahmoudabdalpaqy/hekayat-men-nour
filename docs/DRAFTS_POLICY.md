# Drafts: storage guarantees and deletion policy (V6.3)

## What a draft is
The user's unfinished work (story prompt, text to verify, video settings and scenes). Small JSON, max 512 KB, max 50 drafts per account. Never books, audio or video files.

## Where it lives
1. Browser: IndexedDB database `hekayat-drafts` (survives closing the browser, restart, offline).
2. Server: `DATA_DIR/tenants/{uid}/drafts/{draftId}/` (second copy, survives clearing the browser, other devices).

## Guarantees (and how each is enforced)
- Atomic write: server writes a temp file, fsyncs, reads it back and checks SHA-256, renames it into place, then does the same for the small `manifest.json` that names the head version. A crash leaves the old manifest or the new one, never a half file. Browser: one IndexedDB transaction adds the version and moves the head together, or aborts.
- A failed save never damages the last good copy: every save is a NEW numbered version; older versions are not touched. The head moves only after the new version is verified.
- Restore verifies: head version checksum is checked; if it fails, the newest older version that verifies is restored and the user is told the time it came from. If the manifest is lost or torn it is rebuilt from the version files.
- Concurrent saves: the server serialises per draft and uses a revision number. A save based on a stale revision is answered 409 with the current copy and nothing is overwritten; the client then saves its text as the next version, so both texts stay in the history.
- Offline: saves go to IndexedDB marked "not synced" and are sent when the connection returns.

## Automatic deletion policy
- **No draft is ever deleted automatically.** No timer, no quota sweep, no "old drafts" cleanup, no cleanup on logout (the existing logout cache cleanup does not touch `hekayat-drafts`).
- The only automatic removal is pruning OLDER VERSIONS of the same draft beyond the last 5 verified versions, and only after a newer version is verified. The head and the last verified version are never pruned.
- Stray temp files (`*.tmp`) from a crashed write are not drafts; they are ignored on restore and removed when older than 1 hour during the next save.
- A whole draft is deleted only by an explicit user action with a confirmation, and the action is logged.
- If the account quota blocks a save, the draft is NOT dropped: the user is told, and the browser copy keeps working.

## Known limits (stated, not hidden)
- Deleting the data folder or a disk failure loses the server copy; the browser copy may remain.
- The browser may evict IndexedDB under storage pressure or "clear site data"; the app asks for persistent storage, which the browser may refuse.
- One server per data folder (enforced by the instance lock). Multi-server safety is NOT claimed.
