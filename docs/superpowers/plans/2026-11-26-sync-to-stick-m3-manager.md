# Sync to stick, milestone 3: the sync manager — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** In the app, Booth notices USB sticks, remembers what each should hold, says when one is out of date (plugged in or not), and syncs it with one click, with progress, a summary and Eject.

**Architecture:** A volume lister (macOS `diskutil`, or a fake folder of "volumes" for tests) and a per-stick background job runner on the server, behind `/api/sticks` routes. The job first gets the stick's unanalysed tracks analysed (the queue already puts stick files first; the job waits for them), then runs milestone 2's `syncStick`. The client adds a `stick` nav section: a Sticks list in the sidebar and a full-width stick page.

**Tech Stack:** SvelteKit, Svelte 5 runes, the existing rail/shell components, `plist` (already a dependency) for `diskutil -plist`.

**Spec:** `docs/superpowers/specs/2026-11-24-sync-to-stick-design.md` (milestone 3, Failures). Builds on milestone 2 (`stick/engine.ts`, `stick/sticks.ts`, `stick/desired.ts`, `stick/plan.ts`).

## Global Constraints

- Work on `main`; commits with "P-BOO-5" and the trailer `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Don't push.
- Never touch `~/.booth/booth.db`; never write to a real stick in tests: UI checks run against `BOOTH_FAKE_VOLUMES=<scratch dir>` on a throwaway server (port 5197, scratch `BOOTH_*_PATH`, `BOOTH_NO_SYNC=1`, `BOOTH_NO_ANALYSIS=1` unless analysis is under test). Kill only your own PIDs.
- Booth prompts, never syncs by itself. A new drive appears in the sidebar, never as a pop-up. "Not a DJ stick" hides that drive for good.
- Laptop only: nothing here reaches the phone or Booth Cloud; the Sticks section hides itself when `/api/sticks` isn't there.
- Copy (from the spec): takeover warning "This stick has a rekordbox export. Booth will replace its playlists on the player. Your other files stay. Don't open this stick in rekordbox afterwards; it will rewrite it." While syncing: "Don't unplug". Held-back reasons say why (rekordbox is open, not enough space, takeover not confirmed).
- Talk at the level of the problem in UI copy: no file paths, no ids.

## Review Focus

- **The stick is unplugged mid-sync:** the job ends with a clear "the stick went away" result, nothing crashes, and the stick shows as behind. Test in Task 2.
- **Two syncs started for one stick** (double click, two windows): the second request gets the running job, not a second job. Test in Task 2.
- **A remembered stick plugged in under a different volume name or mount point:** recognised by its record, not its name. Test in Task 1.
- **A drive that isn't removable or is formatted APFS/HFS** (Time Machine disk, the system disk): never listed. Test in Task 1.
- **A playlist or folder ticked for a stick is deleted from the library:** the stick page doesn't break; the selection drops it at the next save; behind counts it as changed. Test in Task 3.

---

### Task 1: Finding sticks

**Files:** Create `src/lib/server/stick/volumes.ts`; test `scripts/verify-stick-volumes.ts`.

**Interfaces — Produces:**
```ts
export interface Volume { mountPoint: string; name: string; uuid: string; fsType: 'msdos' | 'exfat'; totalBytes: number; freeBytes: number; stickId: string | null; hasRekordboxExport: boolean }
export function parseDiskutilInfo(plistXml: string, mountPoint: string): Omit<Volume, 'stickId' | 'hasRekordboxExport'> | null  // null unless removable/ejectable/external and FAT or exFAT
export function listVolumes(): Volume[]   // /Volumes/* through `diskutil info -plist`, or BOOTH_FAKE_VOLUMES subfolders (uuid = folder name, exfat, sizes from statfs); cached 3 s
```
- [ ] Test (fail first): parse captured `diskutil info -plist` samples embedded in the test (a FAT32 USB stick, an exFAT one, an APFS Time Machine disk, an internal APFS volume) → only the first two; with `BOOTH_FAKE_VOLUMES` pointing at a scratch dir holding `GIG` (with a `PIONEER/booth/stick.json` record) and `EMPTY`, `listVolumes` returns both, `GIG` with its `stickId`, and renaming the folder keeps the id.
- [ ] Implement; run; commit `feat(stick): find USB sticks players can read (P-BOO-5)`.

### Task 2: Sync jobs

**Files:** Create `src/lib/server/stick/jobs.ts`; test `scripts/verify-stick-jobs.ts`.

**Interfaces — Consumes:** `syncStick`, `recordSync`, `getStick`, `desiredState`, `kickAnalysisQueue`, `analysisStatus`.
**Produces:**
```ts
export type JobState =
  | { state: 'analysing'; waiting: number }
  | { state: 'syncing'; progress: SyncProgress }
  | { state: 'done'; result: SyncResult; at: string }
  | { state: 'problem'; problem: SyncProblem | { kind: 'unplugged' } | { kind: 'error'; message: string }; at: string };
export function startSync(db, stickId: string, root: string, opts?: { confirmTakeover?: boolean; sync?: typeof syncStick; waitForAnalysis?: (fileIds: string[]) => Promise<void> }): JobState  // returns the running job if one exists
export function jobFor(stickId: string): JobState | null
export function cancelSync(stickId: string): void
export function unanalysed(db, fileIds: string[]): string[]  // no file_analysis row, or a failed one with attempts < 2
```
The job: work out the stick's files; if some lack analysis and analysis is running, kick the queue (stick files are first) and wait until they're done or the queue goes idle, reporting `analysing`; then `syncStick` with progress; record the result with `recordSync`. An exception whose root is gone (`!existsSync(root)`) becomes `unplugged`.
- [ ] Test (fail first) with a fake `sync` and a fake `waitForAnalysis`: a job goes analysing → syncing → done and records the sync; a second `startSync` while running returns the same job; a fake sync that deletes the root and throws → `problem: unplugged`; `cancelSync` aborts the signal passed to the fake sync.
- [ ] Implement; run; commit `feat(stick): background sync jobs that get a stick's tracks analysed first (P-BOO-5)`.

### Task 3: The sticks API

**Files:** Create `src/routes/api/sticks/+server.ts`, `src/routes/api/sticks/[id]/+server.ts`, `src/routes/api/sticks/[id]/sync/+server.ts`, `src/routes/api/sticks/[id]/eject/+server.ts`, `src/routes/api/sticks/volumes/[uuid]/+server.ts`; add `previewSync` to `stick/engine.ts`; test `scripts/verify-sticks-api.ts` (runs against a throwaway server URL given as an argument).

**Interfaces — Produces:**
- `GET /api/sticks` → `{ sticks: { id, name, mounted: Volume | null, behind: number, lastSyncedAt, job: JobState | null }[], volumes: Volume[] /* plugged in, not a known stick, not ignored */ }`
- `POST /api/sticks { uuid, name }` → sets up the plugged-in volume: writes an empty record (new stick id) so the stick is recognised, creates the stick row → `{ id }`.
- `GET /api/sticks/[id]` → `{ stick, mounted, tree /* library folders+playlists with ticked state, for the page */, preview: { add, remove, reanalyse, conversions, bytesToCopy, bytesFreed, skipped, unanalysed, freeBytes, totalBytes, boothBytes, needsTakeover: false | 'rekordbox-export' | 'rekordbox-changed', rekordboxRunning } | null /* null when not plugged in */, behind, job }`
- `PATCH /api/sticks/[id] { name?, selection? }`; `DELETE /api/sticks/[id]` forgets it (the stick's files stay).
- `POST /api/sticks/[id]/sync { confirmTakeover? }` → job; `DELETE /api/sticks/[id]/sync` cancels.
- `POST /api/sticks/[id]/eject` → `diskutil eject <mount>` (fake volumes: no-op) → `{ ok }`.
- `POST /api/sticks/volumes/[uuid] { ignore: true }` → "Not a DJ stick".
- `previewSync(db, root, sel)` in engine.ts: the plan and checks without writing anything.
- [ ] Test (fail first): against a throwaway server with `BOOTH_FAKE_VOLUMES`: an empty fake volume is listed under `volumes`; `POST` sets it up and it moves to `sticks`; `PATCH` a selection; `GET /api/sticks/[id]` shows a preview with N to add; `POST sync` then poll until `done`; `GET /api/sticks` shows behind 0; delete the ticked playlist in the library (scratch DB) → `GET` still works and behind is 1; `POST volumes/[uuid] {ignore}` hides another fake volume.
- [ ] Implement; run; commit `feat(stick): sticks API: list, set up, choose, preview, sync, eject (P-BOO-5)`.

### Task 4: Sticks in the sidebar and the stick page

**Files:** Modify `src/lib/stores/explorerState.svelte.ts` (`NavSection` gains `'stick'`; `parseNav` accepts it), `src/lib/stores/explorerController.svelte.ts` (no list loading for `stick`), `src/lib/components/Rail.svelte` (Sticks section under Gigs), `src/lib/components/DesktopShell.svelte` (stick page full width); create `src/lib/stores/sticks.svelte.ts`, `src/lib/components/StickView.svelte`.

Content:
- **Sidebar:** "Sticks" label; each known stick with a status line: "Up to date", "12 changes · Sync" (plugged in, behind), "4 playlists behind" (not plugged in), "Syncing…" (job running). New drives: "<volume name> · Set up". Polls `GET /api/sticks` every 5 s; hidden entirely when it 404s.
- **Set-up page** (nav `stick:volume:<uuid>`): name field (defaults to the volume name), "Set up", "Not a DJ stick". If the drive has a rekordbox export, the takeover warning shows here too.
- **Stick page** (nav `stick:<id>`): editable name; space bar (Booth's files / other / free now / free after sync); the library's folder and playlist tree with tick boxes (a ticked folder ticks and greys its contents); "What the next sync will do" (tracks to add and remove, playlists changed, analysis updates, conversions, tracks that can't go with reasons, tracks still being analysed); **Sync** → progress ("Analysing 8 tracks first", "Copying 34 of 120 · artist – title", "Don't unplug"), summary, **Eject**; held-back reasons in place of the button; takeover confirm dialog with the spec's copy; "Forget this stick". Not plugged in: the tree and "4 playlists behind" only. The analysis progress line from `/api/analysis` shows while tracks are pending.
- [ ] Verify with the CDP harness on a throwaway server with fake volumes (see Task 3): screenshots of the sidebar with a new drive, the set-up page, the stick page before a sync, during (a long fake playlist), after (summary + Eject), and a stick that isn't plugged in. `bun check`.
- [ ] Commit `feat(ui): Sticks: notice drives, choose playlists, sync with one click (P-BOO-5)`.

### Task 5: Which sticks a playlist is on

**Files:** Create `src/routes/api/sticks/for-playlist/[id]/+server.ts`; modify `src/lib/components/PlaylistView.svelte` and `src/lib/components/GigView.svelte` headers.

`GET /api/sticks/for-playlist/[id]` → `{ sticks: { id, name }[] }`: sticks whose selection includes the playlist directly or through a ticked folder above it. Headers show "On Gig stick, Saturday stick" (links to the stick page) when non-empty.
- [ ] Verify via the throwaway server (curl + one CDP screenshot); `bun check`; update docs/CONTEXT.md ("Sync to stick: the manager": volume detection, jobs, the API, the nav section); commit `feat(ui): a playlist shows which sticks it's on (P-BOO-5)`.
