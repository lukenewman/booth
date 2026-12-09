# Storage card and "Add to Library" drop folder: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Booth's folder and drop folder move to visible defaults under `~/Music/Booth`. "Your files" becomes an always-visible Storage card. The drop folder becomes a special "Add to Library" source that notices drops within seconds.

**Architecture:** Path defaults change in the ingest path helpers, which everything already resolves through. A drop watcher (macOS file events plus a 30-second timer) runs a cheap check that shares the ingest's settle map, and starts the normal local sync when a file has settled. Ingest records the releases it added, so the hub summary can show the latest import. Two hub cards change: Sources gains the drop row and modal, and Your files becomes Storage.

**Tech Stack:** SvelteKit + Svelte 5 runes, Bun (`bun:sqlite`, `node:fs` `watch` with `recursive`), verify scripts under `scripts/` (no unit test runner), CDP harness against the sandbox app for UI.

**Spec:** `docs/superpowers/specs/2026-12-09-storage-and-drop-folder-design.md`

## Global Constraints

- Default Booth folder `~/Music/Booth/Library`. Default drop folder `~/Music/Booth/Add to Library`. Kept originals under a parent folder named `Booth` → `<parent>/Kept Originals`, otherwise unchanged (`<parent>/Booth Kept Originals`).
- A path saved in the settings file always wins over a default.
- Storage is the audio files and their tags only. No database location anywhere in the UI.
- A file is only taken once two checks see the same size (existing `pickStable` rule). Zero-byte files never settle.
- Files in the drop folder are never counted as library tracks, even when the drop folder sits inside Booth's folder.
- Copy follows house style in `docs/CONTEXT.md`: plain words, curly apostrophes (`’`), no exclamation marks.
- Verification scripts touch temp directories only, never `~/.booth`, `~/Music` or the real database (memories: never bulk-delete; don't run verify scripts blindly).
- Commit to main, staging files by name (other sessions commit concurrently). Commit messages name BOO-241 / BOO-242.

## Review Focus

1. **A file that fails to import stays in the drop folder at the same size.** Every 30-second check would see it as settled and start a full sync, forever. Expected: a failed file at an unchanged size doesn't trigger another sync. A changed size does. (Test in Task 2.)
2. **The drop folder nested inside Booth's folder** (Luke's current layout, until he moves it). Expected: waiting files are not scanned as tracks, and Booth's folder still counts as empty for Change… if it holds only the drop folder's contents. (Test in Task 1.)
3. **A zip, a `.part` download, or only non-audio files dropped.** Expected: no sync starts, and the row says a zip is waiting. (Test in Task 2.)
4. **A burst of file events while a large album copies in.** Expected: one sync after the copy settles, not one per event, and never two syncs at once. (Test in Task 3.)
5. **Changing the drop folder while files are waiting in it, or to a folder inside Booth's folder.** Expected: refused with a plain reason, and nothing moved. (Test in Task 5.)

---

### Task 1: Visible defaults, and the library scan skips the drop folder

**Files:**
- Modify: `src/lib/server/sources/local/ingest_paths.ts` (`defaultInboxRoot`, `defaultLibraryRoot`)
- Modify: `src/lib/server/sources/local/ingest.ts` (`listAudioFiles`)
- Modify: `src/lib/server/sources/local/sync.ts` (library scan call)
- Modify: `src/lib/server/handover/paths.ts` (`keptRootFor`)
- Modify: `src/lib/server/takeover/runner.ts` (`DEFAULT_BOOTH_FOLDER`, `boothFolder().hasFiles`)
- Modify: `src/lib/components/TakeoverPanel.svelte` (the `'~/Music/Booth'` literal → `'~/Music/Booth/Library'`)
- Create: `src/lib/server/sources/local/legacy_inbox.ts`
- Test: `scripts/verify-storage-defaults.ts`

**Interfaces:**
- Produces: `listAudioFiles(root: string, opts?: { skip?: string[] }): string[]`, which skips any directory whose resolved path is in `skip`.
- Produces: `moveLegacyInbox(legacyRoot: string, inboxRoot: string): number`, which moves every file (audio or not) from the old inbox into the new one, keeping relative paths, de-duplicating names with `dedupePath` and using the ingest's `moveFile`. Returns the count moved. It is a no-op when the two are the same path or the legacy root is missing. It removes emptied legacy dirs.
- Produces: `LEGACY_INBOX_ROOT = join(homedir(), '.booth', 'inbox')`.

- [ ] **Step 1: Write the failing verify script.** Use temp dirs only. Assertions:
  - `defaultLibraryRoot()` ends with `/Music/Booth/Library`, and `defaultInboxRoot()` ends with `/Music/Booth/Add to Library`.
  - `keptRootFor('/x/Music/Booth/Library') === '/x/Music/Booth/Kept Originals'` and `keptRootFor('/x/Music/Booth') === '/x/Music/Booth Kept Originals'` (an existing layout is unchanged).
  - With `lib/A/a.mp3` and `lib/Add to Library/b.mp3`, `listAudioFiles(lib, { skip: [lib + '/Add to Library'] })` returns only `a.mp3`.
  - `moveLegacyInbox(old, new)` with `old/x.flac` and `old/sub/y.zip` moves both, returns 2, and leaves `old` with no files. A second call returns 0.
- [ ] **Step 2: Run it and check it fails.** `bun run scripts/verify-storage-defaults.ts`. Expected: FAIL on the first default.
- [ ] **Step 3: Implement.** Change both defaults and `keptRootFor` (look at `basename(dirname(root)) === 'Booth'`). Add `skip` to `listAudioFiles`. In the local sync, scan the library with `skip: [inboxRoot]`. Make `boothFolder().hasFiles` use the same skip. Write `legacy_inbox.ts`. Update `DEFAULT_BOOTH_FOLDER` and the TakeoverPanel literal.
- [ ] **Step 4: Run it and check it passes,** plus `bun run scripts/verify-ingest.ts`, `bun run scripts/verify-ingest-run.ts` and `bun run check`. Expected: all PASS, check clean.
- [ ] **Step 5: Commit.** `feat(storage): Booth's folders default to ~/Music/Booth, and the library scan skips the drop folder (BOO-241)`

### Task 2: The drop check, sharing the ingest's settle map

**Files:**
- Modify: `src/lib/server/sources/local/ingest.ts` (move `previousSizes` behind exported accessors)
- Create: `src/lib/server/sources/local/drop_check.ts`
- Test: `scripts/verify-drop-check.ts`

**Interfaces:**
- Produces, in `ingest.ts`: `inboxSizes(inboxRoot: string): Map<string, number>` (listing + stat, as `runInboxIngest` does today), and `settleState: { previous: Map<string, number> }`, which `runInboxIngest` reads and writes in place of its module variable.
- Produces, in `drop_check.ts`:
  ```ts
  export interface DropCheck { checkedAt: string; ready: number; waiting: number; zips: number; }
  export function checkDrop(inboxRoot: string, failed: Map<string, number>): DropCheck
  ```
  It updates `settleState.previous` to the current sizes, exactly as an ingest pass would, so the sync it triggers sees the same sizes and takes the files on its first pass. `ready` excludes any path whose current size equals its entry in `failed` (path → size at failure). `zips` counts `.zip` files anywhere in the inbox, outside "Already in Booth".
- Produces: `failedFromReport(failed: { path: string }[]): Map<string, number>`, which stats each still-present path.

- [ ] **Step 1: Write the failing verify script.** Assertions:
  - A new file: the first check gives `ready 0, waiting 1`. A second check at the same size gives `ready 1`. Then `runInboxIngest` called straight after moves it on its first pass (`ingested 1`).
  - A file growing between checks stays `waiting`.
  - A file listed in `failed` at its current size gives `ready 0`. After appending a byte and checking twice, it is `ready 1`.
  - Only `song.mp3.part`, `notes.txt` and `album.zip` present: `ready 0, waiting 0, zips 1`.
  - A zero-byte `.mp3` is never ready.
- [ ] **Step 2: Run it and check it fails.** `bun run scripts/verify-drop-check.ts`
- [ ] **Step 3: Implement** the accessors and `drop_check.ts`.
- [ ] **Step 4: Run it and check it passes,** plus both ingest verify scripts.
- [ ] **Step 5: Commit.** `feat(drop): a cheap drop-folder check that shares the ingest's settle rule (BOO-242)`

### Task 3: The drop watcher

**Files:**
- Create: `src/lib/server/sources/local/drop_watcher.ts`
- Modify: `src/hooks.server.ts` (start it beside the scheduler, under the same `syncDisabled` gate and not when `BOOTH_SYNC_INTERVAL_MINUTES=0`)
- Create: `src/routes/api/drop-folder/check/+server.ts` (POST → runs a check now, returns `DropStatus`)
- Test: `scripts/verify-drop-watcher.ts`

**Interfaces:**
- Consumes: `checkDrop`, `failedFromReport` (Task 2), `moveLegacyInbox` (Task 1), `runSync(db, 'local')`.
- Produces:
  ```ts
  export interface DropStatus { path: string; lastCheckedAt: string | null; waiting: number; zips: number; syncing: boolean; }
  export interface DropWatcherDeps { inboxRoot: () => string; check: typeof checkDrop; sync: () => Promise<{ summary?: { ingest?: { failed: { path: string }[] } } }>; watch: (dir: string, onEvent: () => void) => () => void; now?: () => number; }
  export function createDropWatcher(deps: DropWatcherDeps, timing?: { pollMs: number; debounceMs: number; settleMs: number }): { start(): void; stop(): void; checkNow(): Promise<DropStatus>; status(): DropStatus }
  export function dropWatcher(): ReturnType<typeof createDropWatcher>   // the process-wide one, on globalThis so hot reloads don't stack watchers
  ```
- Behaviour: default timing `{ pollMs: 30_000, debounceMs: 1_500, settleMs: 3_000 }`.
  - A file event debounces into one check. While `waiting > 0`, the next check is scheduled `settleMs` out.
  - `ready > 0` starts a sync. Only one runs at a time, and a check during a sync is skipped and re-run when the sync ends.
  - After each sync, `failed` is replaced from the run's `ingest.failed`.
  - `start()` calls `moveLegacyInbox(LEGACY_INBOX_ROOT, inboxRoot())` once and creates the inbox folder.
  - If the inbox root changes (Task 5), the watch is re-armed.
  - Real `watch` is `fs.watch(dir, { recursive: true })`. Its errors are logged and swallowed, and the timer keeps going.

- [ ] **Step 1: Write the failing verify script** with fake `watch`, fake `sync` and real temp folders, using short timings (`pollMs 200, debounceMs 20, settleMs 50`). Assertions:
  - 20 events fired while a file grows over ~300 ms → exactly one `sync` call, made after the size stops changing.
  - A slow `sync` (300 ms) plus more ready files during it → never two calls in flight, and a second call after the first ends.
  - A sync whose report lists the file as failed → no further `sync` calls across 3 poll periods.
  - With no events at all, a file dropped in is synced within two poll periods (the safety net).
  - `stop()` → no further checks.
- [ ] **Step 2: Run it and check it fails.**
- [ ] **Step 3: Implement** the watcher, the hook wiring and the check endpoint.
- [ ] **Step 4: Run it and check it passes,** plus `bun run check`.
- [ ] **Step 5: Commit.** `feat(drop): notice drops within seconds: file events plus a 30-second check (BOO-242)`

### Task 4: What came in, recorded, and the hub summary

**Files:**
- Modify: `src/lib/server/sources/local/ingest.ts` (`IngestSummary` gains `added`, `alreadyHaveNames`)
- Modify: `src/lib/server/sources/types.ts` (`IngestReport` gains the same, optional, so old runs still parse)
- Modify: `src/lib/server/sources/local/sync.ts` (pass them through)
- Modify: `src/lib/server/library/hub.ts`, `src/lib/hub.ts` (`HubSummary` gains `drop` and `storage`)
- Modify: `src/routes/api/` hub endpoint that calls `libraryHub` (merge `dropWatcher().status()`)
- Modify: `src/lib/dev/hubStates.ts` (fixtures for the new fields)
- Test: extend `scripts/verify-ingest-run.ts`; create `scripts/verify-hub-drop.ts`

**Interfaces:**
- Produces: `added: { artist: string; album: string | null; tracks: number }[]`, grouped by album artist + album from the tags the ingest already reads (a loose track is `album: null`, with its title in `artist`'s place: use the track's artist and title, as BOO-188 names singles). Also `alreadyHaveNames: string[]` (file base names).
- Produces, on `HubSummary`:
  ```ts
  drop: { path: string; lastCheckedAt: string | null; waiting: number; zips: number; syncing: boolean;
          lastImport: { at: string; added: { artist: string; album: string | null; tracks: number }[] } | null;
          recent: { at: string; added: ...; alreadyHave: string[]; failed: { name: string; error: string }[] }[] }   // last 5 local runs with ingest activity
  storage: { path: string; chosen: boolean; hasFiles: boolean; releases: number; bytes: number }
  ```
  `path` values are tilde paths. `bytes` = sum of `audio_file.size` where `ownership = 'booth' AND present = 1`. `releases` = `files.managed`. `lastImport` = newest local `sync_run` whose summary has `ingest.ingested > 0`.

- [ ] **Step 1: Extend the verify scripts.**
  - In `verify-ingest-run`: dropping two tracks of one album plus one loose single gives `added` = `[{artist, album, tracks: 2}, {…, album: null, tracks: 1}]`.
  - In `verify-hub-drop` (scratch DB with migrations, two inserted `sync_run` rows): `lastImport` is the newer run with `ingested > 0`, a run with only `waiting` is skipped, and `recent` has at most 5 entries, newest first.
- [ ] **Step 2: Run them and check they fail.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run them and check they pass,** plus `bun run check`.
- [ ] **Step 5: Commit.** `feat(drop): remember what each drop brought in, for the hub (BOO-242)`

### Task 5: Changing the drop folder

**Files:**
- Create: `src/lib/server/library/dropFolder.ts`
- Create: `src/routes/api/drop-folder/+server.ts` (POST `{ path }` → `{ path }`, or 400 `{ error }`)
- Modify: `src/lib/server/takeover/runner.ts` (`chooseBoothFolder` keeps refusing the drop folder, unchanged; check it still does)
- Test: `scripts/verify-drop-folder-choice.ts`

**Interfaces:**
- Produces: `checkDropFolder(path: string, opts: { current: { path: string; waiting: number }; forbidden: { path: string; why: string }[] }): string`, which throws `DropFolderError`. Also `chooseDropFolder(db: Database, path: string): string`, which validates, creates the folder, writes `BOOTH_INBOX_PATH` with `writeSetting` + `setEnv`, and re-arms the watcher.
- Rules, in order:
  - The path must be absolute.
  - The same path as now is OK.
  - Not your home folder or above it: `That’s your whole home folder. Pick a folder of its own.`
  - The current drop folder must hold nothing waiting: `Files are still waiting in the drop folder. Let them finish, or move them out, first.`
  - It may not overlap Booth's folder, a folder source, Music.app's media folder or a backup folder: `That folder overlaps {why}. Pick a folder of its own.` Booth's folder counts as forbidden only inside it, so `~/Music/Booth/Add to Library` beside `~/Music/Booth/Library` is fine.

- [ ] **Step 1: Write the failing verify script.** Cover each rule above, including: sibling of Booth's folder → OK; inside Booth's folder → refused; waiting files → refused, with nothing moved.
- [ ] **Step 2: Run it and check it fails.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run it and check it passes,** plus `bun run check`.
- [ ] **Step 5: Commit.** `feat(drop): choose where the drop folder lives (BOO-242)`

### Task 6: "Add to Library" in the Sources card

**Files:**
- Modify: `src/lib/components/hub/SourcesCard.svelte`
- Create: `src/lib/components/hub/DropFolderPanel.svelte`
- Modify: `src/lib/components/hub/SourceModal.svelte`, `src/lib/stores/hub.svelte.ts` (`HubSourceKey` gains `'drop'`, plus `checkDrop()`, which POSTs to the check endpoint and reloads)
- Modify: `src/lib/components/hub/LibraryHub.svelte` (while `drop.waiting > 0 || drop.syncing`, reload the summary every 3 s so the row moves on its own)

**Interfaces:**
- Consumes: `HubSummary.drop` (Task 4), `/api/drop-folder/check` (Task 3), `/api/drop-folder` (Task 5), `chooseFolder` from `$lib/pickFolder`.

- [ ] **Step 1: Build the row.** It is the first row of the card, with a folder-arrow mark and a thin divider under it to set it apart from connected services.
  - Text: `Add to Library`.
  - Small line: `Drop downloads into {path}`.
  - Action area, in this order of priority:
    - `adding {n}…` while syncing
    - `{n} zip{s} waiting, unzip to add` when `zips > 0`
    - `waiting for {n} file{s} to finish copying` when `waiting > 0`
    - otherwise `checked {relative}` · `{N} album{s} added {relative}` from `lastImport`
  - Buttons: `Check now`, `Show in Finder`, and ⚙ opening the `'drop'` modal. Show in Finder reuses whatever the app already uses to reveal a folder. If nothing does, add `POST /api/reveal { path }` running `open` on the path, refusing paths outside the home folder.
- [ ] **Step 2: Build `DropFolderPanel`** (modal title `Add to Library`, no History tab).
  - Where it is: Show in Finder and `Change…`, which opens the folder picker and posts to `/api/drop-folder`, showing the error inline.
  - One line: `Zips need unzipping first. Booth takes audio files only.`
  - `Recent` list from `drop.recent`: per run, its date and the releases added (`Artist — Album · 3 tracks`), `Already in Booth` names, and failures with their reason.
  - Empty state: `Nothing yet. Anything you drop here is filed into Booth’s folder.`
- [ ] **Step 3: Check it in the sandbox app over CDP** (memory: CDP harness; sandbox via `scripts/sandbox.ts`, never the real `~/.booth`). Drop a tagged test file into the sandbox's drop folder and snapshot the row through waiting → adding → added. Snapshot the modal. Drop a zip and snapshot the zip line. `bun run check` clean.
- [ ] **Step 4: Commit.** `feat(hub): Add to Library, the drop folder as its own source (BOO-242)`

### Task 7: The Storage card

**Files:**
- Modify (rename): `src/lib/components/hub/FilesCard.svelte` → `StorageCard.svelte`
- Modify: `src/lib/components/hub/LibraryHub.svelte` (always show it; drop the `filesHidden` gate)
- Modify: `src/lib/hub.ts` (remove `filesHidden` if nothing else uses it; `HubCardKey` `'files'` → `'storage'`, migrating any saved per-card UI state keyed by `'files'`, e.g. a closed info callout from BOO-233)
- Modify: `src/lib/components/hub/SourceModal.svelte` (`takeover` modal title `Your files` → `Storage`)

**Interfaces:**
- Consumes: `HubSummary.storage` (Task 4), `/api/takeover/folder` POST (existing), `chooseFolder`.

- [ ] **Step 1: Build the card.**
  - Title `Storage`.
  - Why: `Booth keeps its own copies of your music here, with notes, stars and other details written into the files themselves.`, followed by the existing players sentence when players are connected.
  - Folder row: `{path}`, small line `{releases} releases · {bytes as GB/MB}` (or `Empty for now` when there are no files), buttons `Show in Finder` and `Change…`. With `hasFiles`, Change… is disabled and the small line adds `Booth can’t move a library yet.`
  - Under it, a `Moving over` sub-heading and the existing steps, unchanged in logic and copy, shown only while some step isn't done.
- [ ] **Step 2: Check it in the sandbox over CDP.**
  - Empty folder → Change… opens the picker and the path updates.
  - With managed files → Change… is disabled, with the reason.
  - Everything moved over → the steps are gone and the card stays.
  - `bun run check` clean.
- [ ] **Step 3: Commit.** `feat(hub): Your files becomes Storage: where Booth's copies live, always shown (BOO-241)`

### Task 8: Notes, docs and tickets

**Files:** `docs/CONTEXT.md`, `~/.booth-release-notes.md` (outside the repo)

- [ ] **Step 1: Update `docs/CONTEXT.md`.**
  - Rewrite the drop-folder section: the new defaults, the skip rule and why, the watcher and why there are two triggers, failed-file suppression, the legacy inbox move, and `added` in ingest reports.
  - Name the Storage card in the hub description.
  - Add the new verify scripts to the script list.
- [ ] **Step 2: Release notes.** Add two lines: one for BOO-241 (Booth's folders now live in ~/Music/Booth where you can see them, and the Storage card shows where), one for BOO-242 (drop downloads into "Add to Library" and they're in Booth within seconds, with what came in shown under Sources).
- [ ] **Step 3: Commit the docs.** `docs: storage and drop folder (BOO-241, BOO-242)`
- [ ] **Step 4: Linear.** Move BOO-241 and BOO-242 to Done, each with a one-line comment naming the commits. File the zip-unpacking idea as a short follow-up ticket if it still seems worth it.

### Task 9: Move Luke's library to `~/Music/Booth/Library` (one-off, Luke runs `--apply`)

**Files:**
- Create: `scripts/move-booth-folder.ts`

**Interfaces:**
- CLI: `bun run scripts/move-booth-folder.ts --from ~/Music/Booth --to ~/Music/Booth/Library [--db ~/.booth/booth.db] [--settings .booth-settings.env] [--apply]`. It is a dry run by default.

- [ ] **Step 1: Write the script.**
  - Refuses to run if the dev server answers on its port, if a takeover is running (`takeover_run.state = 'running'`), or if `--to` already holds audio files.
  - Surveys every TEXT column of every table for the `--from/` prefix, and refuses if any table outside `audio_file.path`, `match_key.key_value`, `catalog_entry.location` and `source_facets.value` holds it (a new place it doesn't know how to rewrite).
  - Dry run prints the folders it would move and row counts per column.
  - `--apply`:
    1. Takes a `sqlite3 .backup` copy beside the database (memory: never `cp` a WAL database).
    2. Moves each top-level entry of `--from` except `--to` itself, `Add to Library` and dotted entries into `--to`.
    3. Rewrites prefixes in one transaction.
    4. Writes `BOOTH_LIBRARY_PATH` into the settings file.
    5. Re-runs the survey and expects zero rows under the old prefix outside `--to`.
- [ ] **Step 2: Dry run against a `sqlite3 .backup` copy of the real database and a scratch copy of the folder tree** (not the real folder). Check the counts match the spec's survey (53 / 53 / 4 / 4, or whatever the survey now finds).
- [ ] **Step 3: Commit** the script. `chore(storage): one-off script to move Booth's folder with its stored paths (BOO-241)`
- [ ] **Step 4: Hand over to Luke.** He stops bun dev and runs the dry run, then `--apply`. Then he starts bun dev and syncs. Check together: the same track count as before, 53 present files under `~/Music/Booth/Library`, no new missing-file findings, and stars and notes intact on three moved tracks. The empty `~/Music/Booth Kept Originals` can then be removed by hand.
