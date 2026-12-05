# Cloud backup, stage 4: restoring and verifying (BOO-126) — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Get files back from Booth Cloud: missing files to where they were, or a whole library onto a new Mac (recovery code, snapshot, where each place goes), checked by fingerprint and byte hash, with the restored Mac detached until the person says "This is my Mac now"; plus "Verify backup" for the cloud.

**Architecture:** One engine (`src/lib/server/cloudBackup/restore.ts`) restores a set of files from their `cloud_file` records: download, decrypt, put audio and tag bytes back together, check, write beside the target and rename into place, giving the file its recorded modified time back. Missing-files restore calls it for the files the library can't find. New-Mac restore first recovers the key, downloads and checks a snapshot, rewrites its paths for the places the person chose, restores Booth's own files, swaps the snapshot in as the database at the next start, then runs the same engine over every file. Verifying downloads a rotating sample through the same download-and-check path without placing anything.

**Tech Stack:** Bun, `bun:sqlite`, stages 1–3; tests use the in-process cloud and the B2 stand-in from `scripts/cloud-backup-fixture.ts`.

**Spec:** `docs/superpowers/specs/2026-12-03-booth-cloud-backup-design.md` (sections 3 "recovering" and "a restored Mac starts detached", 4, 6, 7). Stage 4 of 5; needs stages 1–3.

## Global Constraints

All Global Constraints of stages 1–3 apply. In addition:

- Nothing wrong is ever placed: a file is renamed into place only after it decrypted cleanly, its whole-file sha256 matches the record, and its fingerprint (when recorded) matches. A failed file is reported and retried once in the same run.
- A restore never overwrites a file that exists at its target.
- A restored Mac is read-only towards the cloud until "This is my Mac now": no sync, no backup, no recovery-code change, no used-list.
- Restored files must not look new: the file list, analysis and backup records must still match them, so nothing is re-analysed or re-uploaded.
- While a new-Mac restore is in progress, library syncs (boot, scheduled, the sync button) don't run.
- Restore screen copy (verbatim): "Files restored into Apple Music's folder aren't added to the Music app's own library. You can let Booth manage those releases, or add them to the Music app yourself."; detached: "This Mac was restored from Booth Cloud and isn't syncing yet."; button "This is my Mac now", with "Your other Mac will be signed out of Booth Cloud."

## Decisions this stage makes

- **Restored files get their recorded modified time back** (`utimes` to `cloud_file.mtime_ms`). Size and modified time then match the file list, `file_analysis` and `backup_item`, so the spec's "update the database's record of each restored file" reduces to updating `audio_file.path` (when the place moved) and `present`/`missing_since`.
- **Every file comes back byte for byte from its audio and tag objects**, managed copies included. The spec has managed copies rewritten from the snapshot's facts through the tag writer; with exact restore, the tags they come back with are the ones they had at the last backup, and the existing startup check queues a rewrite for any copy whose tags drifted from what Booth knows (the spec's "after the files" step). One path, no special case.
- **Each file's rename and row update happen under the library lock** (`library/lock.ts`), so a sync scan never sees half a placement. Downloading and checking happen outside it.
- **Restores share the backup runner's one-at-a-time slot**, so a backup and a restore never run together, and stopping, progress and "carry on after restart" work the same way. Restore runs are recorded in a new `restore_run` table shaped like `backup_run`. Carrying on is just running again: a file already present with its recorded size and mtime is skipped.
- **New-Mac restore state** lives in `<data folder>/restore/` (the database's folder): the downloaded snapshot, its logs, and `state.json` `{ phase: 'prepared' | 'files' | 'done', snapshot, places }`. While `state.json` exists and its phase isn't `done`, syncs are paused.
- **The database swap happens at the next start**, in `getDb()` before it opens the file: if `<db path>.restore-pending` exists and the current database has no `audio_file` and no `release` rows, the current database (and its `-wal`/`-shm`) is moved aside to `<db path>.before-restore` and the pending file renamed into place; otherwise the pending file is left and a warning logged. The desktop app relaunches itself (a new `relaunch()` on the page-to-app bridge); without the bridge (`bun dev`) the screen says "Quit and reopen Booth to finish restoring."
- **Places on a new Mac** come from the snapshot's `backup_place` table. Each file's place is found with `copyPathFor(path, places)`; its new path is the chosen folder plus the rest of its path. Moving the "Booth" place sets `BOOTH_LIBRARY_PATH`, "Kept Originals" sets `BOOTH_KEPT_ORIGINALS_PATH`, "Booth Inbox" sets `BOOTH_INBOX_PATH`; a folder source's place rewrites that folder source's path. "Other" keeps absolute paths. The default for each is its old path.
- **The history logs** taken with the chosen snapshot are placed as the new Mac's `annotations.log` and `playlists.log` in its backups folder, so the restored Mac can rewind as the old one could.
- **Verify sample:** files whose bucket (first 8 hex digits of sha256(file id), mod 12) equals the ISO week number mod 12, so the whole library is checked about every three months. On a 50 GB library that is about 4 GB a week, far inside B2's free download allowance. "Check everything" ignores the bucket. Each check downloads, decrypts and reassembles into a temp file, compares sha256 and fingerprint, then deletes it. The newest snapshot is checked too. Results land in a `backup_run` row with `verify = 1` for the cloud destination, so the panel shows them like a folder's.
- **A recovery code from before backup was turned on** (the cloud has no key copy for it) gives the token but can't unlock anything: the screen says the code is from before Booth Cloud backup was on, and nothing is saved.

## Corrections after stage 3 landed (2026-12-05)

Checked against the code stage 3 committed. These override the tasks below where they disagree.

- **Modified times are restored as whole milliseconds, and the analysis record is brought in line.** The file list, folder and cloud backups record modified time rounded down; the analysis queue rounds to nearest. A file whose original time had a fraction of half a millisecond or more is recorded one millisecond apart in the two, so restoring the recorded time alone would re-queue analysis for about half the library. After placing a file (mtime set to `cloud_file.mtime_ms` exactly), its `file_analysis` row is updated to that time when its size matches and its time was that or one more. This is the spec's "update the database's record of each restored file".
- **A code from before backup was on** can't be told apart from a wrong one: the Mac sends only the code's proof, and the cloud's own codes are stored as hashes of the typed code, so it answers 403 either way. Sending the typed code as a second try would spend it for a token that unlocks nothing. So `recoverOnThisMac` answers `wrong_code`, and the screen says "That code didn't work. Codes from before Booth Cloud backup was turned on can't restore a backup." `no_backup` remains for an accepted code with no key copy.
- **Syncs pause in one place:** inside `runSync` (it serves boot, the scheduler and the sync button), not in each caller. A paused sync records nothing and returns a row with state `skipped` and the error "Restoring from Booth Cloud; syncing resumes when it's done."
- **Restore downloads** use `downloadUrls` + `fetchObject` (the client has no single "fetch by name"); a 403 from storage (an expired link) asks for fresh links once, which is the plan's "one retry with fresh links".
- **The restored database carries the old Mac's cloud destination and `cloud_file` rows**, which is what the restore reads. The key goes under the new Mac's Keychain entry (`keyAccount(url, newDataDir)`), so after "This is my Mac now" backups carry on with those records and upload nothing for restored files.

## Review Focus

1. **A new-Mac restore stopped half way and Booth reopened:** it carries on without downloading finished files again, and syncs stay paused until it's done. Pinned in Task 4.
2. **A missing file whose old folder no longer exists** (the dead drive's mount point is gone): the folder is created and the file placed; a target folder that can't be created is a per-file failure, not a crashed run. Pinned in Task 1.
3. **After a new-Mac restore, a library sync with no Apple Music library chosen:** it refuses (the existing guard) and no restored track is removed. Pinned in Task 4.
4. **Two library files sharing one audio object restored in the same run:** both come back with their own tags. Pinned in Task 1.
5. **The test restore onto the sandbox, never confirmed:** the cloud's snapshot, edit log, recovery codes and every object's clock are exactly as before. Pinned in Task 4.

---

### Task 1: The restore engine

**Files:**
- Create: `src/lib/server/db/migrations/039_restore.sql` (`restore_run`, columns as `backup_run` plus `kind TEXT NOT NULL CHECK (kind IN ('missing', 'new_mac'))`)
- Create: `src/lib/server/cloudBackup/restore.ts`
- Test: `scripts/verify-cloud-backup-restore.ts` (grows through Task 4)

**Interfaces:**
- Consumes: `cloud_file` records (stage 3), `CloudBackupClient.downloadUrls`/`fetchObject` (stage 3), `decryptPieces`/`decryptBytes` (stage 1), `parseTagObject`/`reassemble` (stage 1), `withLibraryLock` (or whatever `library/lock.ts` exports).
- Produces:
  - `export interface RestoreDeps { client: CloudBackupClient; keys: LibraryKeys; fingerprint(path: string): Promise<string>; concurrency?: number }`
  - `export interface RestoreResult { state: 'done' | 'failed' | 'stopped'; restored: number; skipped: number; bytes: number; failed: { fileId: string; path: string; error: string }[]; error?: string }`
  - `export async function restoreFiles(db: Database, deps: RestoreDeps, opts: { kind: 'missing' | 'new_mac'; fileIds: string[]; shouldStop?: () => boolean; onProgress?: () => void }): Promise<RestoreResult>` (targets are each file's `audio_file.path`; new-Mac restore rewrites those paths beforehand)
  - `export async function fetchAndCheck(db: Database, deps: RestoreDeps, fileId: string, out: string): Promise<void>` (download, decrypt, reassemble into `out`, check sha256 and fingerprint; throws on any mismatch; used by verify too)

- [ ] **Step 1: Write the failing test.** Reuse stage 3's fixtures (move their builder into `scripts/cloud-backup-fixture.ts` as `buildLibrary(root, db)` if it isn't there yet), back up once, then:

```ts
// behaviour 6: delete two files from disk (one the duplicate's original), mark them missing as a sync would
const r = await restoreFiles(db, rdeps, { kind: 'missing', fileIds: [a.id, dupOriginal.id] });
assert(r.state === 'done' && r.restored === 2, 'both restored');
assert(sha256File(a.path) === aShaBefore && statSync(a.path).mtimeMs === aMtimeBefore, 'byte-identical, original modified time');
assert(rowOf(a.id).present === 1, 'present again');
assert(statSync(untouched.path).mtimeMs === untouchedMtime, 'other files untouched');
// both sharing one audio object come back with their own tags (read tags back)
// a missing file whose folder is gone: folder created, file placed
// target exists already → that file fails with 'something is already there', the existing file is untouched
// target folder can't be created (parent is a file) → per-file failure, run carries on
// behaviour 4: for each of truncate / flip a byte / swap two objects' bytes in the fake:
//   restore fails that file, reported, no file at the target, no *.booth-part left beside it, and it was tried twice (count GETs)
// stop after the first file → 'stopped'; run again → the first is skipped, the second restored
// nothing re-analysed: file_analysis row for a restored file still matches its size and mtime (the analysis queue's own "needs analysis" check says no)
```

- [ ] **Step 2: Run it to see it fail**

Run: `bun verify scripts/verify-cloud-backup-restore.ts`
Expected: import error for `restore.ts`.

- [ ] **Step 3: Implement** the migration and `restore.ts` to the decisions: temp files `<target>.booth-part` and `<target>.booth-part-audio` beside the target; `mkdirSync(dirname, { recursive: true })`; three files at a time; `utimes` before the rename; rename and row update under the library lock; one retry with fresh links.

- [ ] **Step 4: Run it to see it pass**

Run: `bun verify scripts/verify-cloud-backup-restore.ts`
Expected: `OK`.

- [ ] **Step 5: Commit**

```bash
git add src/lib/server/db/migrations/039_restore.sql src/lib/server/cloudBackup/restore.ts scripts/verify-cloud-backup-restore.ts scripts/cloud-backup-fixture.ts
git commit -m "feat(cloud-backup): restore files from Booth Cloud, checked byte for byte before they're placed (BOO-126)"
```

---

### Task 2: Getting missing files back

**Files:**
- Create: `src/routes/api/restore/missing/+server.ts`
- Modify: `src/lib/server/backup/runner.ts` (`startRestore`, sharing the running slot and Stop), `src/lib/components/BackupPanel.svelte` (in the Booth Cloud row: "N files are missing. Get them back from Booth Cloud", progress, result)
- Test: `scripts/verify-cloud-backup-restore.ts` (section)

**Interfaces:**
- Produces:
  - `export function missingInCloud(db: Database): { fileIds: string[]; files: number; releases: number; bytes: number }` in `restore.ts` (files not present, with a `cloud_file` record, not excluded)
  - `export function startRestore(db: Database, opts: { kind: 'missing' | 'new_mac'; fileIds?: string[] }): boolean` in `runner.ts` (false when a backup or restore is running; `fileIds` defaults to `missingInCloud(db).fileIds`)
  - `GET /api/restore/missing` → `{ files, releases, bytes, running }`; `POST /api/restore/missing` → `202 { started: true }` · `409 { error: 'busy' }` · `409 { error: 'detached' }` (a detached Mac restores only through the new-Mac flow)

- [ ] **Step 1: Write the failing test section:** `missingInCloud` counts only missing, backed-up, non-excluded files; a file never backed up isn't offered; `startRestore` refuses while a backup runs (stub the slot).
- [ ] **Step 2: Run it to see it fail**

Run: `bun verify scripts/verify-cloud-backup-restore.ts`
Expected: `missingInCloud` not exported.

- [ ] **Step 3: Implement** the function, the runner entry, the route and the panel line.
- [ ] **Step 4: Run it and check types**

Run: `bun verify scripts/verify-cloud-backup-restore.ts && bun check`
Expected: `OK`, no errors.

- [ ] **Step 5: Commit**

```bash
git add src/lib/server/cloudBackup/restore.ts src/lib/server/backup/runner.ts src/routes/api/restore/missing/+server.ts src/lib/components/BackupPanel.svelte scripts/verify-cloud-backup-restore.ts
git commit -m "feat(backup): get missing files back from Booth Cloud (BOO-126)"
```

---

### Task 3: Recovering on another Mac, detached until confirmed

**Files:**
- Create: `src/routes/api/restore/recover/+server.ts`, `src/routes/api/cloud/this-mac/+server.ts`
- Create: `src/lib/server/cloudBackup/detached.ts`
- Modify: `src/lib/server/cloud/config.ts` (`cloudConfig()` gains `detached: boolean` from `BOOTH_CLOUD_DETACHED`), `src/lib/server/cloud/live.ts` (never starts while detached), `src/lib/server/cloudBackup/live.ts` and `setup.ts` (refuse while detached), `src/routes/api/cloud/status/+server.ts` (report detached), `src/lib/components/CloudPanel.svelte` (the detached line and the confirm button; then the new codes via `RecoveryCodes`)
- Test: `scripts/verify-cloud-backup-recover.ts`

**Interfaces:**
- Consumes: `deriveFromCode`, `unlockKey`, `codesForKey` (stage 1), `recoverWithCode`, `CloudBackupClient.claimThisMac`/`replaceRecovery` (stage 3), `KeyStore`, `keyAccount`.
- Produces, in `detached.ts`:
  - `export async function recoverOnThisMac(deps: { url: string; code: string; deviceName: string; keystore: KeyStore; dataDir: string; fetch?: typeof fetch; save(settings: Record<string, string>): void }): Promise<{ ok: true } | { ok: false; error: 'wrong_code' | 'no_backup' | 'unreachable' }>` — saves `BOOTH_CLOUD_URL`, `BOOTH_CLOUD_TOKEN`, `BOOTH_CLOUD_DETACHED=1` only after the key unlocked and is stored
  - `export async function confirmThisMac(deps: { client: CloudBackupClient; keys: LibraryKeys; save(settings: Record<string, string>): void; startSync(): Promise<void> }): Promise<{ codes: string[] }>` — claim, clear the flag, start the normal (not fresh) sync so phone edits since the snapshot come down, then issue and send new codes
- Routes: `POST /api/restore/recover { url, code }` → `200 { ok: true }` · `403 { error: 'wrong_code' }` · `409 { error: 'no_backup' }` · `502 { error: 'unreachable' }`; `POST /api/cloud/this-mac` → `200 { codes }` · `409 { error: 'not_detached' }`.

- [ ] **Step 1: Write the failing test** (test cloud, memory key stores for "old Mac" and "new Mac", in-memory settings recorder):

```ts
// old Mac: enable backup → codes C (8)
const res = await recoverOnThisMac({ url, code: C[2], deviceName: 'New Mac', keystore: newKs, dataDir: '/new', fetch, save });
assert(res.ok && Buffer.compare((await newKs.get(keyAccount(url, '/new')))!, oldKey) === 0, 'key unlocked onto the new Mac');
assert(saved.BOOTH_CLOUD_DETACHED === '1', 'saved as detached');
// C[2] again → wrong_code (single use)
// a code with no key copy (set up a second cloud without backup, recover with its setup code) → no_backup, nothing saved, no key stored
// detached: the cloud sync gate refuses to start; enableCloudBackup refuses; a backup run on the cloud destination fails without contacting the cloud
// confirmThisMac → old Mac's token now 401; new token can upload; returns 8 new codes; C[0] no longer recovers; one of the new codes does
// behaviour 7 is these together: key recovery works, old codes stop working, used code replaced
```

- [ ] **Step 2: Run it to see it fail**

Run: `bun verify scripts/verify-cloud-backup-recover.ts`
Expected: import error for `detached.ts`.

- [ ] **Step 3: Implement** `detached.ts`, the two routes, the gates and the panel.
- [ ] **Step 4: Run it, the cloud sync tests, and types**

Run: `bun verify scripts/verify-cloud-backup-recover.ts && bun verify scripts/verify-cloud-sync.ts && bun verify scripts/verify-cloud-panel.ts && bun check`
Expected: all `OK`.

- [ ] **Step 5: Commit**

```bash
git add src/lib/server/cloudBackup/detached.ts src/routes/api/restore/recover/+server.ts src/routes/api/cloud/this-mac/+server.ts src/lib/server/cloud/config.ts src/lib/server/cloud/live.ts src/lib/server/cloudBackup/live.ts src/lib/server/cloudBackup/setup.ts src/routes/api/cloud/status/+server.ts src/lib/components/CloudPanel.svelte scripts/verify-cloud-backup-recover.ts
git commit -m "feat(cloud-backup): recover the key on another Mac with a recovery code; it stays detached until confirmed (BOO-126)"
```

---

### Task 4: Restoring onto a new Mac

**Files:**
- Create: `src/lib/server/cloudBackup/newMac.ts`
- Create: `src/routes/api/restore/snapshots/+server.ts`, `src/routes/api/restore/prepare/+server.ts`, `src/routes/api/restore/start/+server.ts`, `src/routes/api/restore/state/+server.ts`
- Create: `src/lib/components/RestoreFlow.svelte`
- Modify: `src/lib/server/db/index.ts` (pending swap in `getDb()`), `src/lib/server/library/scheduler.ts` and the boot sync and the sync route (paused while restoring), `src/lib/components/EmptyState.svelte` (first-run "Restore from Booth Cloud"), `desktop/src/main.ts` and `src/app.d.ts` (`relaunch()` on the bridge), `src/hooks.server.ts` or wherever boot work starts (carry on a `files` phase restore at start)
- Test: `scripts/verify-cloud-backup-restore.ts` (behaviour 5 section)

**Interfaces:**
- Consumes: `restoreFiles`/`startRestore` (Tasks 1–2), `copyPathFor` (backup library), `decryptPieces` (stage 1), the client (stage 3), `stripLocalOnly` not needed (the snapshot is already stripped).
- Produces, in `newMac.ts`:
  - `export interface PlaceSummary { name: string; oldPath: string; files: number; bytes: number }`
  - `export async function prepareRestore(deps: { client: CloudBackupClient; keys: LibraryKeys; dir: string }, snapshot: string): Promise<{ places: PlaceSummary[]; tracks: number; releases: number; playlists: number }>` — downloads and decrypts the snapshot and its logs into `dir`, gunzips, runs `integrity_check`, writes `state.json` phase `prepared`
  - `export function mapPlaces(stagingDbPath: string, mapping: Record<string, string>): { settings: Record<string, string> }` — rewrites `audio_file.path` and folder-source paths in the staging copy, sets every file not present with `missing_since` now, refuses a target inside another chosen target or not absolute
  - `export async function restoreExtras(stagingDbPath: string, deps: { client: CloudBackupClient; keys: LibraryKeys; roots: { artwork: string; analysis: string } }): Promise<{ restored: number; failed: number }>`
  - `export function stagePendingSwap(stagingDbPath: string, liveDbPath: string): void` (refuses when the live library has `audio_file` or `release` rows), and in `db/index.ts`: `export function applyPendingSwap(liveDbPath: string): 'swapped' | 'none' | 'refused'` (called by `getDb()` before opening)
  - `export function restoreInProgress(dataDir: string): boolean`
- Routes: `GET /api/restore/snapshots` → `{ snapshots: [{ name, at, size }] }` (`at` from the ULID); `POST /api/restore/prepare { snapshot }` → `{ places, tracks, releases, playlists }`; `POST /api/restore/start { places: { [name]: path } }` → `{ relaunching: boolean }`; `GET /api/restore/state` → `{ phase, run }`.

- [ ] **Step 1: Write the failing test** — behaviour 5, all in temp dirs with file databases: "old Mac" = stage 3's fixture library with made-up stars, notes and two playlists, one file given `ownership = 'booth'` and Booth's facts written by the tag writer, analysis rows and a waveform; enable backup and run it. "New Mac" = an empty migrated database at a different temp root, a memory key store with the key recovered through `recoverOnThisMac`. Then:

```ts
const prep = await prepareRestore({ client: detachedClient, keys, dir: newRestoreDir }, newestSnapshot);
assert(prep.tracks === oldTrackCount && prep.places.some((p) => p.name === 'Booth'), 'snapshot summary');
const { settings } = mapPlaces(staging, Object.fromEntries(prep.places.map((p) => [p.name, join(newRoot, p.name)])));
assert(settings.BOOTH_LIBRARY_PATH === join(newRoot, 'Booth'), 'Booth’s folder moves with its place');
await restoreExtras(staging, { client: detachedClient, keys, roots: newRoots });
stagePendingSwap(staging, newDbPath);
assert(applyPendingSwap(newDbPath) === 'swapped', 'swapped at start');
const newDb = new Database(newDbPath); runMigrations(newDb);
const r = await restoreFiles(newDb, rdeps, { kind: 'new_mac', fileIds: missingInCloud(newDb).fileIds });
assert(r.state === 'done' && r.failed.length === 0, 'every file restored');
// same library: track and release counts; every star, note and playlist entry equal to the old Mac's (compare by query)
// every restored file: sha256 equal to the old file, fingerprint equal to the record, path under newRoot
// managed copy: rebuildCheck on its release → matches
// covers and waveform present under the new roots, byte-identical
// nothing looks new: no file needs analysis by the queue's own check
// detached and read-only: the cloud's library.json mtime, latestEditId, recoveryLeft and every backup_object.unused_since are exactly as before the restore
// a second applyPendingSwap with a non-empty live db → 'refused', live db untouched
// a sync with no Apple Music library chosen after the restore refuses and removes no track (call the local sync entry with ITUNES_XML_PATH unset in a scoped env)
// stopping half way, then restoreFiles again → finished files skipped (no GETs for them), the rest restored
```

- [ ] **Step 2: Run it to see it fail**

Run: `bun verify scripts/verify-cloud-backup-restore.ts`
Expected: import error for `newMac.ts`.

- [ ] **Step 3: Implement** `newMac.ts`, the swap in `getDb()`, the sync pause, the boot carry-on (phase `files` → `startRestore({ kind: 'new_mac' })`; phase becomes `done` when a run finishes with no failures), the routes, the bridge's `relaunch()`, and `RestoreFlow.svelte`: address and code → snapshot (newest preselected, with date and counts) → places (each with its old path as the default, a folder chooser, the Apple Music note when that place is present) → progress (from `/api/restore/state`) → done, pointing at "This is my Mac now" in the Booth Cloud panel.

- [ ] **Step 4: Run it, the existing tests the changed modules feed, and types**

Run: `bun verify scripts/verify-cloud-backup-restore.ts && bun verify scripts/verify-db.ts && bun check`
Expected: all `OK`.

- [ ] **Step 5: Commit**

```bash
git add src/lib/server/cloudBackup/newMac.ts src/routes/api/restore src/lib/components/RestoreFlow.svelte src/lib/components/EmptyState.svelte src/lib/server/db/index.ts src/lib/server/library/scheduler.ts desktop/src/main.ts src/app.d.ts scripts/verify-cloud-backup-restore.ts
git commit -m "feat(cloud-backup): restore a whole library onto a new Mac from Booth Cloud (BOO-126)"
```

(Add the boot and sync-route files you changed to the `git add` by name.)

---

### Task 5: Verify backup for the cloud

**Files:**
- Create: `src/lib/server/cloudBackup/verify.ts`
- Modify: `src/lib/server/backup/runner.ts` (`startBackup({ verify: true })` on a cloud destination runs the check; `verify: 'all'` for everything), `src/routes/api/backup/run/+server.ts` (pass the mode), `src/lib/components/BackupPanel.svelte` ("Check a sample" / "Check everything" on the Booth Cloud row; result line)
- Test: `scripts/verify-cloud-backup-restore.ts` (section)

**Interfaces:**
- Consumes: `fetchAndCheck` (Task 1).
- Produces: `export function inSample(fileId: string, now: Date): boolean`; `export async function verifyCloudBackup(db: Database, deps: RestoreDeps, opts: { destinationId: string; mode: 'sample' | 'all'; now?: Date; shouldStop?: () => boolean }): Promise<BackupResult>` (records a `backup_run` with `verify = 1`; `filesChecked`, `failed`).

- [ ] **Step 1: Write the failing test section:**

```ts
// over 1,200 made-up file ids, inSample picks between 70 and 130 in any given week, and every id is picked in some week of a 12-week span
// mode 'all' on the fixture: every file checked, none failed, the newest snapshot's integrity_check ok, no file placed anywhere (library folder mtimes unchanged)
// one object flipped in the fake → that file reported failed; the run state is 'done' with failed = 1
// a snapshot object flipped → run failed with "the newest database snapshot didn't pass its check"
```

- [ ] **Step 2: Run it to see it fail**

Run: `bun verify scripts/verify-cloud-backup-restore.ts`
Expected: import error for `verify.ts`.

- [ ] **Step 3: Implement** `verify.ts` and the wiring.
- [ ] **Step 4: Run it and check types**

Run: `bun verify scripts/verify-cloud-backup-restore.ts && bun check`
Expected: `OK`, no errors.

- [ ] **Step 5: Commit**

```bash
git add src/lib/server/cloudBackup/verify.ts src/lib/server/backup/runner.ts src/routes/api/backup/run/+server.ts src/lib/components/BackupPanel.svelte scripts/verify-cloud-backup-restore.ts
git commit -m "feat(cloud-backup): verify the cloud backup by downloading and checking a rotating sample (BOO-126)"
```

- [ ] **Step 6: Release note.** Add to `~/.booth-release-notes.md`: "Get missing files back from Booth Cloud, or restore your whole library onto a new Mac with a recovery code (BOO-126)."

---

### Task 6: Docs and Linear

- [ ] **Step 1:** `docs/CONTEXT.md`: restoring (both kinds, the checks, exact restore and modified times, detached Macs, the swap at start, verify sample), file map entries. Commit:

```bash
git add docs/CONTEXT.md
git commit -m "docs(context): restoring from Booth Cloud and verifying it (BOO-126)"
```

- [ ] **Step 2: Linear.** Rewrite BOO-126's description to what the cloud can and can't check (the cloud can't unlock anything, so verifying runs on the Mac); comment with the commits; keep it In Progress until stage 5's sandbox restore. File a ticket for "restored Apple Music files aren't in Music.app; a later sync with a fresh Music library would drop them" if the Task 4 test shows that risk is real.
