# Taking over a stick that already has playlists: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** On first plug-in, Booth says which playlists a stick holds, pre-ticks the matching ones, and can move songs from the old playlist folders into place instead of copying them again.

**Architecture:** A scan (`onStick.ts`) lists plain playlist folders and rekordbox playlists, and matches them to Booth's by name. Set-up stores the match on the stick's row and ticks the playlists. During the first sync, `oldFolders.ts` fingerprints the songs in matched folders, and the engine moves them in place of copies, then clears what's provably redundant after the database swap.

**Tech Stack:** Bun, bun:sqlite, SvelteKit, Svelte 5, ffmpeg (through the existing `audioFingerprint`).

**Spec:** `docs/superpowers/specs/2026-12-17-stick-takeover-offer-design.md`. Background: "Sync to stick" in `docs/CONTEXT.md`.

## Global Constraints

- A song whose audio isn't in the library is never moved or deleted. A matching name or size is never enough.
- Nothing is moved or deleted unless the box is ticked. The box is off by default.
- Set-up writes only Booth's marker file to the stick.
- Only folders matched to a playlist still ticked when the sync starts are touched.
- Pre-ticks are playlist ids, never folder ids.
- All of this applies only until the stick's first completed sync (`lastSyncedAt` is null).
- rekordbox's existing warning and clear-out box keep working as they do now.
- Public repo: no real names, track lists or library data in tests, docs or commits.
- Tests use scratch folders, in-memory databases or a `sqlite3 .backup` copy. Never `~/.booth/booth.db`, never `/Volumes`. Throwaway servers run on port 5197; stop only the one you started.
- Work on `main`. Stage files by name, never `git add -A`. Don't push.
- Run a verify script with `bun run verify scripts/<name>.ts`; it passes when it exits 0 with no `FAIL:` line.

## Review Focus

1. **A library file lives on the stick itself** (a folder source pointing at it): that file is never moved or deleted, and doesn't count as a safe library copy. Task 3.
2. **A track fails to copy or convert:** its old-folder original stays. Task 4.
3. **macOS companion files (`._song.mp3`, `.DS_Store`)** aren't songs, aren't listed as left, and don't keep an empty folder alive. Tasks 1 and 3.
4. **Two broken files with no audio** share a fingerprint (the MD5 of nothing): never treated as the same song. Task 3.
5. **Names made only of symbols** all clean up to the same placeholder: they match nothing. Task 1.

## Files

- Create `src/lib/server/stick/onStick.ts`: what a drive already holds, and which Booth playlists match.
- Create `src/lib/server/stick/oldFolders.ts`: which songs in matched folders can be reused, and the clean-up.
- Create `src/lib/server/db/migrations/043_stick_found.sql`.
- Modify `cdj/pdbRead.ts`, `stick/sticks.ts`, `stick/service.ts`, `stick/engine.ts`, `stick/jobs.ts` (all under `src/lib/server`).
- Modify `src/routes/api/sticks/+server.ts`, `sticks/[id]/+server.ts`, `sticks/volumes/[uuid]/+server.ts`, `src/lib/stores/sticks.svelte.ts`, `src/lib/components/StickView.svelte`.
- Create `scripts/verify-stick-found.ts`, `scripts/verify-stick-old-folders.ts`. Extend `scripts/verify-stick-engine.ts`, `scripts/verify-stick-jobs.ts`, `scripts/verify-sticks-api.ts`.

---

### Task 1: See what's on a stick and match it

**Files:** Create `stick/onStick.ts`, `scripts/verify-stick-found.ts`. Modify `cdj/pdbRead.ts`.

**Interfaces (produces):**

```ts
// cdj/pdbRead.ts
export function readPlaylists(pdb: Uint8Array): { name: string; parent: string | null }[]; // playlists only, folders give `parent`

// stick/onStick.ts
export interface FoundFolder { path: string; name: string; parent: string | null } // path relative to the root, '/'-separated
export interface OnStick { folders: FoundFolder[]; rekordbox: { name: string; parent: string | null }[] | null } // null: no export
export interface Matched {
  folders: (FoundFolder & { playlistId: string | null })[];
  rekordbox: { playlists: number; matched: number } | null;
  playlistIds: string[]; // distinct, from both
}
export function scanStick(root: string): Promise<OnStick>;
export function matchOnStick(db: Database, found: OnStick): Matched;
```

- [ ] **Step 1: Write the failing tests** in `scripts/verify-stick-found.ts`, in the `assert` style of `verify-stick-engine.ts`. Audio files can be empty, since the scan goes by extension.
  - Scan: `House/a.mp3` and `Sets/Deep/b.wav` give paths `House` (parent null) and `Sets/Deep` (parent `Sets`). `Sets` isn't listed. Audio at the root, in `Contents`, `PIONEER`, `.hidden` and `System Volume Information` gives nothing. A folder holding only `._a.mp3` and `.DS_Store` gives nothing.
  - rekordbox: a database built with `buildDatabase` and `playlistTreeRow` holding folder `Gigs` > playlist `Friday`, plus top-level `House`, gives `[{Friday, Gigs}, {House, null}]` in any order. `export.pdb` containing `garbage` gives `[]`, not a throw. No export gives null.
  - Match: folder `HOUSE` matches playlist `house`; `Drum _ Bass` matches `Drum / Bass`; a decomposed `Café` matches a composed one.
  - Two playlists called `Deep`, in Booth folders `Sets` and `Old`: stick folder `Sets/Deep` matches the first; a top-level `Deep` matches neither.
  - Playlists `???` and `...`, stick folder `___`: no match.
  - The same playlist found as a folder and in rekordbox appears once in `playlistIds`.
- [ ] **Step 2: Run it.** Expected: fails on the missing module.
- [ ] **Step 3: Implement.** `readPlaylists` reads `Table.playlistTree` rows in the layout `playlistTreeRow` writes: parent id at 0, id at 12, is-folder at 16, name at 20, all u32 little-endian apart from the name (`readDeviceString`). Use async `readdir` and the extension test exported from `sources/local/ingest_paths.ts`. The comparison key is `safeSegment(name).toLowerCase()`, or no key when the name has no letter or number (`/[\p{L}\p{N}]/u`). With several candidates, keep those whose Booth folder's key equals the found parent's key; match only if exactly one is left.
- [ ] **Step 4: Run it, and `bun run check`.** Expected: both pass.
- [ ] **Step 5: Commit** `feat(stick): see which playlists a drive already holds (BOO-269)`.

### Task 2: Set-up remembers the match and ticks it

**Files:** Create migration `043_stick_found.sql`. Modify `sticks.ts`, `service.ts`, `jobs.ts`, the three routes. Extend `verify-stick-found.ts`, `verify-sticks-api.ts`.

**Interfaces:**
- Consumes: `scanStick`, `matchOnStick`, `Matched`.
- Produces:

```ts
// sticks.ts: Stick gains
found: Matched | null;
clearFolders: boolean;
export function setFound(db: Database, id: string, found: Matched): void;
export function setClearFolders(db: Database, id: string, on: boolean): void;
// service.ts
export function setUpVolume(db: Database, uuid: string, name: string, found?: OnStick | null): Stick | null;
```

- Migration: `ALTER TABLE stick ADD COLUMN found TEXT; ALTER TABLE stick ADD COLUMN clear_folders INTEGER NOT NULL DEFAULT 0;`
- `GET /api/sticks/volumes/[uuid]` returns `{ found: Matched | null }` (null when the scan fails; 404 when unplugged).
- `POST /api/sticks` scans before calling `setUpVolume`; a failed scan passes null and set-up goes ahead.
- `PATCH /api/sticks/[id]` also accepts `clearFolders: boolean`.

- [ ] **Step 1: Write the failing tests.**
  - In `verify-stick-found.ts`, with `BOOTH_FAKE_VOLUMES`: after set-up with found folders, `selection.playlistIds` equals the matched ids, `folderIds` is empty and `clearFolders` is false. A listing of the drive before and after differs only by `PIONEER/booth/stick.json`.
  - A drive that already has a record keeps its selection when set up again with `found` passed.
  - In `verify-sticks-api.ts`, put a folder named after the playlist argument, holding one audio file, on the first drive before set-up. `GET volumes/<uuid>` reports one matched folder; after `POST` the page shows that playlist ticked; `PATCH { clearFolders: true }` reads back as true.
- [ ] **Step 2: Run `verify-stick-found.ts`.** Expected: the new assertions fail.
- [ ] **Step 3: Implement.** Only the branch of `setUpVolume` that creates a new record stores the match and sets the ticks.
- [ ] **Step 4: Run** `verify-stick-found.ts`, `verify-sticks.ts`, `verify-stick-volumes.ts`, and `verify-sticks-api.ts` against a throwaway server on 5197 with a library copy and `BOOTH_FAKE_VOLUMES`. Expected: all pass.
- [ ] **Step 5: Commit** `feat(stick): setting up a used stick ticks the playlists it already has (BOO-269)`.

### Task 3: Decide what can be reused, and clear safely

**Files:** Create `stick/oldFolders.ts`, `scripts/verify-stick-old-folders.ts`.

**Interfaces (produces):**

```ts
export interface OldSong { path: string; fingerprint: string | null } // path relative to the root; null: unreadable
export interface Reuse {
  songs: OldSong[];
  moves: Map<string, string>;  // fileId -> where its audio is now (an old-folder song, or already at usbPath)
  fingerprints: Map<string, string>; // fileId -> library fingerprint, for the planned copies
}
export function findReusable(db: Database, root: string, folders: string[], copies: PlannedTrack[], opts?: {
  onProgress?: (done: number, total: number) => void; signal?: AbortSignal;
}): Promise<Reuse>; // reads only
/** Moves one song to usbPath; true when the right audio is there afterwards. */
export function moveIntoPlace(root: string, from: string, usbPath: string): boolean;
/** Removes redundant songs and emptied folders; returns the songs left, as root-relative paths. */
export function clearOldFolders(db: Database, root: string, folders: string[], songs: OldSong[], onStick: Set<string>): Promise<string[]>;
```

`onStick` holds the fingerprints of audio known to be in Booth's area.

- [ ] **Step 1: Write the failing tests** with short ffmpeg tones, as in `verify-stick-engine.ts`.
  - A copy retagged with `-c copy` and renamed is in `moves`. A file with the library file's name but a different tone isn't.
  - A song needing conversion (`convert` set) is never in `moves`. Neither is one whose extension differs from `usbPath`'s.
  - Audio already at `usbPath` is in `moves` pointing at `usbPath`, even when the old folders no longer hold it.
  - A library file with no stored fingerprint still matches.
  - Nothing on the stick changes during `findReusable` (same listing, sizes and times).
  - `clearOldFolders` removes: a song whose fingerprint is in `onStick`; a song in the library but not in `onStick`, when the library file exists. It keeps and returns: an unknown song; an unreadable one; a library song whose file is gone from disk.
  - **Library file on the stick:** with `audio_file.path` pointing into an old folder, that file is never in `moves` and never removed, and a second copy of it isn't removed on its account.
  - **No audio:** a fingerprint of `d41d8cd98f00b204e9800998ecf8427e` is treated as null on either side.
  - A folder left with only `.DS_Store` and `._*` files is removed, with its emptied parents but never the root. One with `cover.jpg` stays. Removing `x.mp3` removes `._x.mp3`.
- [ ] **Step 2: Run it.** Expected: fails on the missing module.
- [ ] **Step 3: Implement.** Songs are the audio files directly inside each folder, skipping dotfiles. Use `audio_file.fingerprint` when the row's `size` and `mtime_ms` match the file on disk, otherwise `audioFingerprint`. Before deleting a song on the strength of a library copy, require that copy to be outside `root`, present, and confirmed the same way. `moveIntoPlace` uses `renameSync`, creating parent folders. If ffmpeg is missing, every song's fingerprint is null.
- [ ] **Step 4: Run it, and `bun run check`.** Expected: both pass.
- [ ] **Step 5: Commit** `feat(stick): tell which songs in old playlist folders can be reused (BOO-269)`.

### Task 4: The first sync moves, copies the rest, then clears

**Files:** Modify `engine.ts`, `jobs.ts`. Extend `verify-stick-engine.ts`, `verify-stick-jobs.ts`.

**Interfaces:**
- Consumes: all of Task 3; `Stick.found`, `Stick.clearFolders`.
- Produces:

```ts
// SyncOptions
oldFolders?: { path: string; playlistId: string }[]; // absent or empty: today's behaviour
// SyncProgress.phase gains 'reusing'
// SyncResult gains (copied excludes reused)
reused: number;
leftInOldFolders: string[];
// SyncProblem 'no-space' gains
canClearFolders?: boolean;
```

- [ ] **Step 1: Write the failing tests** in `verify-stick-engine.ts`, each on a fresh scratch stick.
  - Old folders `First` (retagged alpha, beta) and `Second` (beta, gamma, plus an unknown tone): the result has `reused === 3`, `copied === 0` and `leftInOldFolders` equal to the unknown song. `First` is gone, `Second` holds only the unknown song, and `cdj-validate.sh` passes.
  - Without `oldFolders`: the old folders are byte-for-byte unchanged and `copied === 3`.
  - A folder whose playlist isn't in the selection is untouched.
  - A FLAC in the library and the old folder: converted, then the original removed.
  - **Failed copy:** a FLAC the old folder also holds, with its conversion made to fail (the `usbPath` parent exists as a plain file): it's in `failed` and the original stays.
  - Space: with `freeBytes` just over the 20 MB margin and every song reusable, the sync succeeds. With one large missing song it returns `no-space` and the stick's listing is unchanged.
  - Interrupted: abort on the second `reusing` move, check every tone is still on the stick, then sync again: `reused === 3`, `copied === 0`.
  - In `verify-stick-jobs.ts`: `startSync` passes matched folders only when `clearFolders` is on and the stick has never finished a sync.
- [ ] **Step 2: Run both.** Expected: the new assertions fail.
- [ ] **Step 3: Implement.** Keep only folders whose `playlistId` is a key of `desired.playlistKeys`. Call `findReusable` before the space and file-size checks and leave moved tracks out of `bytesToCopy` and `too-big`. Move after those checks and before copying, checking `signal` between songs; a moved track goes through the same probe and `facts` as a copied one, and a failed move falls back to the copy loop. After the database swap, call `clearOldFolders` with the fingerprints of tracks that really reached the stick. Set `canClearFolders` in `jobs.ts` when the box is off and a matched folder exists. Update the engine's header comment, which says only recorded files are ever removed.
- [ ] **Step 4: Run** both scripts, `verify-stick-old-folders.ts`, `verify-stick-plan.ts`, `verify-stick-readback.ts`, `verify-stick-bringback.ts` and `bun run check`. Expected: all pass.
- [ ] **Step 5: Commit** `feat(stick): a first sync can move songs out of old playlist folders (BOO-269)`.

### Task 5: The screens

**Files:** Modify `StickView.svelte`, `sticks.svelte.ts`.

**Interfaces:** Consumes `GET volumes/[uuid]`, `stick.found`, `stick.clearFolders`, `PATCH { clearFolders }`, and the new result fields. Treat `reused` and `leftInOldFolders` as optional in the client type, since stored results predate them.

- [ ] **Step 1: New drive page.** Fetch `found` once per drive, not on the 5 s poll. Copy, with singular forms handled:
  - `Already on this stick: 14 playlist folders. 12 match playlists in Booth.`
  - `Already on this stick: a rekordbox export with 14 playlists. 12 match playlists in Booth.`
  - With no matches, the second sentence is `None match playlists in Booth.`
  - Then: `Set it up and Booth will rewrite the stick to hold the playlists you tick. The 12 that match start ticked. Nothing changes until you sync.` Drop the middle sentence when nothing matches. The count is distinct playlists.
- [ ] **Step 2: Stick page, while `lastSyncedAt` is null** and a ticked playlist matches a folder, above the Sync button. A folder counts when its playlist is ticked directly or through a ticked Booth folder:
  - Box: `Clear out the old folders for these playlists (12 folders)`
  - Hint: `Songs that are in your Booth library move into place, so they don't need copying again. Anything else in those folders stays.`
  - Unmatched: `Two folders match nothing in Booth and stay as they are: …`
- [ ] **Step 3: Space.** With the box on, don't disable Sync or show the not-enough-space line, because the preview can't know what will be reused; the sync checks before touching anything. With it off and space short, add `Clearing out the old folders could make room.`
- [ ] **Step 4: Progress and summary.** `Checking songs already on the stick, 34 of 120`. Summary adds `102 already on the stick` after the copied count, then `3 songs in the old folders aren't in your library, so Booth left them` with the list in a `<details>`. Unreadable songs are in the same list, so word it `aren't in your library or couldn't be read` when any are left.
- [ ] **Step 5: Check in the browser** against a throwaway server with `BOOTH_FAKE_VOLUMES`: folders only, rekordbox only, both, no matches, nothing found. Tick the box, reload, see it still ticked, sync, read the summary. Check the takeover question still confirms, since the page's refresh timer has reset it before. Run `bun run check`.
- [ ] **Step 6: Commit** `feat(stick): offer to take over a stick that already has playlists (BOO-269)`.

### Task 6: Wrap up

- [ ] **Step 1: Docs.** Add a short section to `docs/CONTEXT.md` under "Sync to stick: the manager": what's scanned, how names match, why only identical audio counts, the order of the first sync, and the library-file-on-the-stick rule. Correct its line saying only recorded files are ever deleted. Commit `docs: taking over a used stick (BOO-269)`.
- [ ] **Step 2: Release note.** Add a line to `~/.booth-release-notes.md` in plain language, naming BOO-269.
- [ ] **Step 3: Linear.** Comment on BOO-269 with what landed and move it to Done. File a hardware check for a real stick with playlist folders on a player, including confirming the tester's folder layout. Update the "More on the stick" project status.
