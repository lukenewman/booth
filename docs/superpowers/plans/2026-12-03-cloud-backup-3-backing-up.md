# Cloud backup, stage 3: backing up (BOO-125) — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Booth Cloud becomes a backup destination beside the folders: turning it on makes the key and new recovery codes, and a run uploads each distinct audio once, each file's tags separately, Booth's own files, an encrypted database snapshot and the history logs, resumably, with the same status and nudge as folder backups.

**Architecture:** A cloud destination is a `backup_destination` row of kind `cloud`. `runCloudBackup` (in `src/lib/server/cloudBackup/run.ts`) mirrors `runLibraryBackup`: it uses the same file list, records into `backup_item` so the existing status and "releases not backed up" work unchanged, and adds its own records (`cloud_file`, `cloud_extra`, `cloud_upload`, `backup_place`). It talks to the cloud through a small client (`client.ts`) that uploads straight to B2 with the links stage 2 hands out. The existing runner runs it in turn with folder destinations.

**Tech Stack:** Bun, `bun:sqlite`, stage 1's format and keys, stage 2's routes; tests run the real cloud (`createCloud`) in-process against `scripts/fake-s3.ts`.

**Spec:** `docs/superpowers/specs/2026-12-03-booth-cloud-backup-design.md` (sections 1, 2, 3 "turning backup off", 6). Stage 3 of 5; needs stages 1 and 2.

## Global Constraints

All of stage 1's and stage 2's Global Constraints apply. In addition:

- With no cloud configured, backups behave exactly as today (`verify-library-backup` passes untouched).
- A folder destination being offline never blocks the cloud one, and vice versa.
- Automatic cloud runs: only after a sync that brought something new, at most once an hour.
- Turning on issues new recovery codes that replace the old ones, shown once, with the line that they are now the only way to get the backup back. Turning back on with the same key issues no new codes.
- Key missing from the Keychain: backup pauses with "Enter a recovery code to keep backing up"; nothing is uploaded under a new key.
- In use means anything the library still knows about, including missing and excluded files.
- Copy (verbatim): button "Back up to Booth Cloud"; under the codes: "These codes are now the only way to get your backup back if this Mac is lost. Keep them somewhere safe: Booth doesn't keep a copy."; setup note: "If this Mac and every code are lost, the backup can't be read."; paused: "Enter a recovery code to keep backing up."

## Decisions this stage makes

- **Parts and single uploads are 16 MiB.** A presigned PUT needs a known length, so the Mac encrypts each part into memory before sending it; 16 MiB × 3 uploads at once keeps memory modest. Three files upload at a time.
- **One read pass per changed file** computes the audio bytes' sha256 and the whole file's sha256 together (`hashLayout`, added to stage 1's splitter in Task 3; `layoutOf` only reads headers, and `hashSpan` plus a whole-file hash would read every file twice). A file whose size or modified time differ between before and after the pass is skipped this run ("changed while reading", not a failure).
- **Before completing an upload the file is statted again**; if it changed since the hashing pass the multipart upload is aborted (or the single PUT not completed) and the file skipped. Content names promise content, so a changed file must never complete under the old name.
- **A multipart upload in progress is recorded in `cloud_upload`** (name, upload id, salt, size, where the bytes come from) before the first part goes up. The next run asks the cloud which parts landed and sends only the rest, encrypting with the recorded salt. A recorded upload whose name this run no longer needs is aborted. **Before reusing a recorded salt, re-read the file's current layout, take start and length from it (never from the record), re-hash that span and confirm it still matches the hash the name was made from; if the file is gone, changed size or hashes differently, abort the upload and start over with a fresh salt.** A retag moves the audio span (a 21 KB shift was measured) without changing the audio hash, so the name is still wanted while the recorded start is stale; encrypting different bytes under the same salt reuses AES-GCM nonces, which leaks plaintext XOR and the object's authentication key. Pin it with a test: start a multipart upload, grow the file's tags, resume, and see the recorded upload aborted and restarted with a new salt.
- **Records:** `cloud_file` per library file: the audio (or whole) object's name, the tag object's name, whether it's whole, the audio and whole-file sha256, the fingerprint, size and modified time when backed up. `backup_item` gets the same size and mtime with `dest_path` = the audio object's name and `sha256` = whole-file sha256, so status needs no change. `cloud_extra` per Booth-made file (cover art root, analysis root) by relative path. `backup_place` holds the places and their paths as of the last run, so a restore on a new Mac knows where Booth's folder and each folder source were.
- **What a run uploads, in order:** audio and tag objects for files that need them; Booth-made files; the history logs (`log/<id>-a`, `log/<id>-p`, gzipped); then the snapshot (`db/<id>`, `VACUUM INTO`, local-only rows stripped as for the phone's snapshot, `integrity_check`, gzipped). Logs before the snapshot, so a listed snapshot always has its logs. Then the used-list.
- **The used-list** is every name in `cloud_file` and `cloud_extra`. `cloud_file` rows are removed by `ON DELETE CASCADE` only when the library forgets the `audio_file`, which is exactly "audio the library has forgotten".
- **An audit answering `storage_empty` ends the run as failed** with "Booth Cloud's storage looks empty; nothing was uploaded." and uploads nothing: a wrong bucket or key is likelier than a lost backup, and carrying on would re-upload the whole library into it.
- **A complete whose answer is lost is retried once** before the file counts as failed; stage 2 made a retried complete safe.
- **A file the cloud reports held is recorded without uploading**, including after stage 2's audit dropped a lost object (then it's not held and is uploaded again).
- **Cloud destination online** = connected, not detached, key loaded and matching the cloud's key check, and the cloud answered within the last two minutes (the sync loop's `cloudSyncStatus().lastOkAt`, which already exists). The status shows which of these is missing.
- **Turning on** (`POST /api/backup/cloud`): if the cloud has a key check and the Keychain holds a key that matches it, reuse it (no new codes). If the cloud has a key check and the Keychain doesn't match, answer `needs_code`. Otherwise make a key, store it in the Keychain, make codes, send them (`PUT /recovery`), then `POST /backup/on`, then add the destination. With `{ code }`: unlock through `POST /recovery/key`, store the key, then issue a fresh set of codes (one was just spent) and show them.
- **Turning off** (`DELETE /api/backup/cloud`) and **disconnecting from the cloud**: `POST /backup/off` (best effort when disconnecting), destination `active = 0`. The Keychain key stays. Connecting to a different cloud deactivates the cloud destination; its Keychain account differs, so turning on there makes a new key.

## Review Focus

1. **A retag of a file during a long first backup** (Music.app or the tag writer touching a file mid-run): that file is skipped this run and the next run uploads only its tag object. Pinned in Task 3.
2. **The laptop sleeping in the middle of a multipart upload** (links expired, connection reset): the run fails that file, records the upload, and the next run sends only the missing parts. Pinned in Task 3.
3. **A missing file (dead drive) and an excluded file:** neither is uploaded, and neither's object gets a deletion clock. Pinned in Task 3.
4. **Turning backup off and on again within 90 days:** same key, no new codes, nothing re-uploaded. Pinned in Task 4.
5. **The Keychain key deleted while backup is on:** runs refuse with the paused message; no key is made; turning on asks for a code. Pinned in Task 4.

---

### Task 1: Storage on the Mac for cloud destinations

**Files:**
- Create: `src/lib/server/db/migrations/038_cloud_backup.sql`
- Modify: `src/lib/server/backup/library.ts` (`Destination` gains `kind`; `listDestinations`/`getDestination` take `cloud?: { online: boolean; needsCode: boolean; problem: string | null }` in their options; export `libraryFiles`; `runLibraryBackup` and the folder-only functions refuse a cloud destination)
- Test: `scripts/verify-library-backup.ts` (unchanged, must pass), `scripts/verify-cloud-backup-run.ts` (new; grows through Task 3)

**Interfaces:**
- Produces (SQL):
  - `backup_destination` rebuilt with `kind IN ('folder', 'cloud')` (rebuild the way `013_gigs.sql` rebuilt `playlist_track`, keeping ids and the foreign keys from `backup_run` and `backup_item`); a cloud row's `path` is the cloud URL.
  - `cloud_file (file_id TEXT PRIMARY KEY REFERENCES audio_file(id) ON DELETE CASCADE, audio_name TEXT NOT NULL, tags_name TEXT, whole INTEGER NOT NULL, audio_sha256 TEXT NOT NULL, file_sha256 TEXT NOT NULL, fingerprint TEXT, size INTEGER NOT NULL, mtime_ms INTEGER NOT NULL, backed_at TEXT NOT NULL)`
  - `cloud_extra (root TEXT NOT NULL CHECK (root IN ('artwork', 'analysis')), rel_path TEXT NOT NULL, name TEXT NOT NULL, size INTEGER NOT NULL, mtime_ms INTEGER NOT NULL, PRIMARY KEY (root, rel_path))`
  - `cloud_upload (name TEXT PRIMARY KEY, upload_id TEXT NOT NULL, salt BLOB NOT NULL, size INTEGER NOT NULL, source TEXT NOT NULL, started_at TEXT NOT NULL)` (`source` is JSON `{ path, start, length }`)
  - `backup_place (name TEXT PRIMARY KEY, path TEXT NOT NULL)`
- Produces (TS): `export interface Destination { id: string; kind: 'folder' | 'cloud'; path: string; sameDisk: boolean; online: boolean; needsCode?: boolean; problem?: string | null }`; `export function libraryFiles(db: Database): LibraryFile[]` and its `LibraryFile` type (unchanged query, now exported); `export function addCloudDestination(db: Database, cloudUrl: string): Destination` (adopts an inactive cloud row with the same URL, else inserts).

- [ ] **Step 1: Write the failing test** — start `scripts/verify-cloud-backup-run.ts` with migrations on `:memory:` and:

```ts
const d = addCloudDestination(db, 'https://cloud.test');
assert(d.kind === 'cloud' && !d.online, 'cloud destination is offline until the live state says otherwise');
assert(listDestinations(db, { libraryRoots: [], cloud: { online: true, needsCode: false, problem: null } }).find((x) => x.id === d.id)!.online, 'online from the cloud state');
assert(addCloudDestination(db, 'https://cloud.test').id === d.id, 'adding the same cloud again adopts it');
await assertRejects(() => runLibraryBackup(db, deps, { destinationId: d.id }), 'folder runner refuses a cloud destination');
```

- [ ] **Step 2: Run it to see it fail**

Run: `bun verify scripts/verify-cloud-backup-run.ts`
Expected: `addCloudDestination` not exported.

- [ ] **Step 3: Write the migration and the library changes.**

- [ ] **Step 4: Run both**

Run: `bun verify scripts/verify-cloud-backup-run.ts && bun verify scripts/verify-library-backup.ts && bun check`
Expected: `OK`, `OK`, no type errors.

- [ ] **Step 5: Commit**

```bash
git add src/lib/server/db/migrations/038_cloud_backup.sql src/lib/server/backup/library.ts scripts/verify-cloud-backup-run.ts
git commit -m "feat(backup): Booth Cloud as a kind of backup destination, with its records (BOO-125)"
```

---

### Task 2: The Mac's client for the backup routes

**Files:**
- Create: `src/lib/server/cloudBackup/client.ts`
- Modify: `cloud/backupRoutes.ts`, `cloud/README.md` (the backup endpoint table): a new `POST /backup/upload/abort` `{ name, uploadId }` → `{ ok }` (aborts the part upload in storage and ends its record; unknown or already-ended upload → `{ ok }` too; Mac only, not open to a detached Mac). Stage 2 has no abort route, and the client needs one for a file that changed mid-upload and for a resume that must start over with a fresh salt; otherwise the stale upload lingers until the daily job, a day after it was last asked about.
- Test: `scripts/verify-cloud-backup-client.ts`, `scripts/verify-cloud-backup-routes.ts` (abort case added)

**Interfaces:**
- Consumes: stage 2's routes (table in stage 2, Task 3); `PART_PIECES`, `PIECE_SIZE`, `HEADER_SIZE`, `TAG_SIZE`, `encryptedSize` from the protocol module.
- Produces:
  - `export class CloudBackupError extends Error { constructor(readonly code: 'offline' | 'detached' | 'no_storage' | 'storage_empty' | 'refused' | 'stopped', message: string) }`
  - `export type EncryptPart = (fromPiece: number, toPiece: number) => AsyncIterable<Uint8Array>`
  - `export interface CloudBackupClient { audit(): Promise<{ checked: number; missing: number }>; exists(names: string[]): Promise<Set<string>>; upload(name: string, size: number, encrypt: EncryptPart, opts?: { resumeUploadId?: string; onUploadId?(id: string): void; beforeComplete?(): Promise<boolean>; shouldStop?(): boolean }): Promise<{ result: 'uploaded' | 'held' | 'skipped'; bytes: number }>; abortUpload(name: string, uploadId: string): Promise<void>; downloadUrls(names: string[]): Promise<Map<string, string>>; fetchObject(url: string, range?: { start: number; end: number }): Promise<ReadableStream<Uint8Array>>; usedList(names: string[]): Promise<{ nowUnused: number; backInUse: number }>; snapshots(): Promise<{ name: string; size: number; uploadedAt: string; logs: string[] }[]>; state(): Promise<{ on: boolean; keyCheck: string | null; offSince: string | null }>; turnOn(keyCheck: string): Promise<void>; turnOff(): Promise<void>; recoveryLeft(): Promise<{ left: number; withKey: number }>; replaceRecovery(codes: { proof: string; keyCopy: string }[]): Promise<void>; keyFromCode(proof: string): Promise<string>; claimThisMac(): Promise<void> }`
  - `export function createBackupClient(cfg: { url: string; token: string; fetch?: typeof fetch }): CloudBackupClient`
  - `export async function recoverWithCode(url: string, proof: string, deviceName: string, fetchImpl?: typeof fetch): Promise<{ token: string; keyCopy: string | null }>` (the sign-in route; no token)
- Behaviour the tests pin: `exists` and `downloadUrls` batch by 1,000; `usedList` pages by 5,000; `upload` asks part links 32 at a time and again for any part whose PUT answers 403 (expired); with `resumeUploadId` it asks `upload/status` and skips parts already there; `beforeComplete` returning false aborts (multipart) or skips completing (single) and gives `'skipped'`; a network error or 5xx becomes `offline` (except 503 `no_storage` and 503 `storage_empty`, which keep their own codes); 409 `detached` becomes `detached`; a complete that fails `offline` is retried once; `abortUpload` calls `POST /backup/upload/abort`.

- [ ] **Step 1: Write the failing test** against an in-process `createCloud` + fake S3 (a helper `startTestCloud()` in `scripts/cloud-backup-fixture.ts`, reused by later tasks, returns `{ cloud, fake, url, desktopToken, fetch, dropNextAnswer, stop }` where `fetch` routes requests for `url` to `cloud.fetch` and everything else to the real `fetch`, so presigned links reach the fake):

```ts
// a 40 MiB object made of encrypted pieces: upload → 'uploaded', 3 parts; exists → held; upload again → 'held'
// expire links: fake clock +16 min between parts → upload still completes (asked again)
// stop after part 1 (shouldStop) → CloudBackupError 'stopped', onUploadId was called; resume with that id → only parts 2..3 PUT (count fake.requests)
// beforeComplete → false: multipart aborted in the fake, nothing recorded, 'skipped'
// 2,500 names: exists makes 3 requests; usedList with 12,000 names makes start + 3 adds + finish
// cloud down (stop the cloud) → CloudBackupError 'offline'
// detached token → 'detached' on upload, exists still works
// audit with records on file and the fake bucket emptied → CloudBackupError 'storage_empty'
// abortUpload mid-multipart → the fake holds no open upload for that name; aborting again → no error
// first complete's answer lost (fixture.dropNextAnswer('/backup/upload/complete'): the cloud handles it, the client sees a network error) → retried once, object recorded
```

And in `verify-cloud-backup-routes.ts`: `POST /backup/upload/abort` ends the upload (its `upload/status` → 404 `unknown_upload`), answers `{ ok }` for an unknown id, and a detached token gets 409 `detached`.

- [ ] **Step 2: Run it to see it fail**

Run: `bun verify scripts/verify-cloud-backup-client.ts`
Expected: import error.

- [ ] **Step 3: Implement the abort route, `client.ts` and `scripts/cloud-backup-fixture.ts`.** The fixture's `fetch` also offers `dropNextAnswer(pathSuffix)`: pass the request to the cloud, then throw a network error instead of returning its answer.

- [ ] **Step 4: Run it to see it pass**

Run: `bun verify scripts/verify-cloud-backup-client.ts && bun verify scripts/verify-cloud-backup-routes.ts`
Expected: `OK`, `OK`.

- [ ] **Step 5: Commit**

```bash
git add cloud/backupRoutes.ts cloud/README.md src/lib/server/cloudBackup/client.ts scripts/cloud-backup-fixture.ts scripts/verify-cloud-backup-client.ts scripts/verify-cloud-backup-routes.ts
git commit -m "feat(cloud-backup): the Mac's client uploads straight to storage, in resumable parts (BOO-125)"
```

---

### Task 3: The run

**Files:**
- Create: `src/lib/server/cloudBackup/run.ts`
- Modify: `src/lib/server/cloudBackup/split.ts` (add `hashLayout`)
- Test: `scripts/verify-cloud-backup-run.ts` (main body), `scripts/verify-cloud-backup-split.ts` (`hashLayout` agrees with `hashSpan` and a whole-file sha256 for every fixture format)

**Interfaces:**
- Consumes: `libraryFiles`, `copyPathFor`, `Place` (`backup/library.ts`); `layoutOf`, `hashSpan` (resume re-check only), `tagObject` (stage 1 split); `deriveKeys`, `objectName`, `snapshotName`, `logName` (stage 1 keys); `encryptPieces`, `encryptBytes`, `newSalt` (stage 1 format); `CloudBackupClient` (Task 2); `stripLocalOnly` (`cloud/snapshotStrip.ts`).
- Produces:
  - in `split.ts`: `export async function hashLayout(path: string, layout: Layout): Promise<{ audioSha256: string | null; fileSha256: string }>` — one pass of positioned reads; `audioSha256` null for a whole layout
  - `export interface CloudBackupDeps { client: CloudBackupClient; keys: LibraryKeys; snapshotDb(to: string): void; logs: { annotations: string; playlists: string }; extraRoots: { artwork: string; analysis: string }; places: Place[]; concurrency?: number; /** tests: called after a file's hashing pass, before its upload */ afterHash?(path: string): Promise<void> }`
  - `export interface CloudBackupResult extends BackupResult { bytesUploaded: number; audioUploaded: number; tagsUploaded: number; extrasUploaded: number; changedWhileReading: number }`
  - `export async function runCloudBackup(db: Database, deps: CloudBackupDeps, opts: { destinationId: string; shouldStop?: () => boolean; onProgress?: () => void }): Promise<CloudBackupResult>` — writes a `backup_run` row and finishes it like `runLibraryBackup`.

- [ ] **Step 1: Write the failing test.** Fixtures in a temp dir, synced into the in-memory database the way `verify-library-backup.ts` does (`buildLocalResult` + `collate`, with the real `audioFingerprint` and `readTags`): three 3 s ffmpeg tone MP3s at different pitches, a fourth that is a copy of the first with different made-up tags (a duplicate), a 4.5 min WAV (about 45 MB, so it goes in three parts), a cover in a temp artwork root and a waveform file in a temp analysis root, and made-up annotations and playlists logs. Keys from a fixed test key. Then:

```ts
// behaviour 1: first run
const r1 = await runCloudBackup(db, deps, { destinationId: d.id });
assert(r1.state === 'done' && r1.audioUploaded === 4 /* 3 distinct MP3 audio + 1 whole WAV */ && r1.tagsUploaded === 4, 'each distinct audio once; every file’s tags');
assert(count(fake, 'a/') === 3 && count(fake, 'w/') === 1 && count(fake, 't/') === 4 && count(fake, 'f/') === 2 && count(fake, 'db/') === 1 && count(fake, 'log/') === 2, 'what is stored');
// second run uploads nothing
const before = puts(fake); const r2 = await runCloudBackup(db, deps, { destinationId: d.id });
assert(puts(fake) === before + 3 /* snapshot + 2 logs */ && r2.audioUploaded === 0 && r2.tagsUploaded === 0, 'nothing re-uploaded');
// retag two files (Booth's writer), resync, run: only two tag objects
await retag(mp3b); await retag(mp3dup); await sync();
const r3 = await runCloudBackup(db, deps, { destinationId: d.id });
assert(r3.audioUploaded === 0 && r3.tagsUploaded === 2, 'retags upload only tag objects');
// the duplicate and its original share an audio name and keep different tag names
// behaviour 2: interrupted first backup (fresh db + fresh cloud): fake.failNext on the WAV's second part → run ends with the WAV failed, the MP3s recorded; next run uploads no MP3 audio and only the WAV's missing parts (count part PUTs), and the WAV completes
// changed while reading: afterHash rewrites mp3c's tags → skipped, not recorded, changedWhileReading === 1; next run uploads its tags
// missing and excluded: mark one file present = 0 and another excluded = 1 → not uploaded; finishUsedList reports 0 nowUnused
// forgotten: delete one audio_file row (its only file) → next run's used-list gives nowUnused === 1 (its tag object; the audio stays if the duplicate still uses it)
// behaviour 3: nothing readable leaves the Mac — scan every fake request (path, query, body), every stored object, and every file under the cloud's data dir (cloud.db included) for: each fixture's fingerprint, file names, made-up tag strings, the fixture folder path, and three 64-byte windows from each MP3's audio bytes. None found.
// the snapshot: download db/<newest>, decrypt, gunzip → integrity_check ok, cloud_file has 5 rows, backup_place has the places
// behaviour 8: backupStatus(db, { cloud: online }) → cloud destination releasesNotBackedUp 0 after a run; after a retag + sync and before a run, 1
// a stop request mid-run → state 'stopped'; the next run carries on
// storage_empty: empty the fake bucket after a run → next run fails with the storage-empty message and makes no upload requests
```

- [ ] **Step 2: Run it to see it fail**

Run: `bun verify scripts/verify-cloud-backup-run.ts`
Expected: import error for `run.ts`.

- [ ] **Step 3: Implement `runCloudBackup`** to the decisions: audit; plan every library file (stat; recorded and unchanged → its recorded names, else one hashing pass); `exists` for every name planned; upload what isn't held, three at a time, each file's audio then tags, recording `cloud_file` and `backup_item` as each file completes; Booth-made files by walking both roots (skip dotfiles); `backup_place` replaced with this run's places; logs then snapshot; used-list; finish. Progress counts files and bytes like the folder runner. Stopping returns between files and leaves a recorded upload for the next run.

- [ ] **Step 4: Run it to see it pass**

Run: `bun verify scripts/verify-cloud-backup-run.ts && bun verify scripts/verify-cloud-backup-split.ts`
Expected: `OK`, `OK`. Time the run test; record the run time in the commit message.

- [ ] **Step 5: Commit**

```bash
git add src/lib/server/cloudBackup/run.ts src/lib/server/cloudBackup/split.ts scripts/verify-cloud-backup-run.ts scripts/verify-cloud-backup-split.ts
git commit -m "feat(cloud-backup): a backup run uploads each distinct audio once, tags separately, then the snapshot and logs (BOO-125)"
```

---

### Task 4: Turning it on and off, the runner, and automatic runs

**Files:**
- Create: `src/lib/server/cloudBackup/setup.ts` (pure, takes deps)
- Create: `src/lib/server/cloudBackup/live.ts` (real client, Keychain, account, cached keys, online state)
- Create: `src/routes/api/backup/cloud/+server.ts`
- Modify: `src/lib/server/backup/runner.ts` (a cloud destination runs `runCloudBackup` with live deps; `maybeCloudBackup`), `src/lib/server/backup/index.ts` (call `maybeCloudBackup` where the post-sync snapshot is taken), `src/routes/api/backup/+server.ts` (pass the cloud state to `backupStatus`), `src/routes/api/cloud/connect/+server.ts` (disconnect and replace turn backup off)
- Test: `scripts/verify-cloud-backup-setup.ts`

**Interfaces:**
- Consumes: `codesForKey`, `deriveFromCode`, `unlockKey` (stage 1 recovery), `KeyStore` (stage 1), `CloudBackupClient` (Task 2), `addCloudDestination` (Task 1).
- Produces, in `setup.ts`:
  - `export type EnableResult = { ok: true; codes: string[] | null } | { ok: false; needsCode: true } | { ok: false; error: string }` (`codes` null = reused key, no new codes)
  - `export async function enableCloudBackup(db: Database, deps: { client: CloudBackupClient; keystore: KeyStore; account: string; cloudUrl: string }, opts?: { code?: string }): Promise<EnableResult>`
  - `export async function disableCloudBackup(db: Database, deps: { client: CloudBackupClient | null }): Promise<void>`
  - `export async function loadKeys(deps: { client: CloudBackupClient; keystore: KeyStore; account: string }): Promise<LibraryKeys | 'needs_code'>`
- Produces, in `live.ts`: `export function cloudBackupState(): { online: boolean; needsCode: boolean; problem: string | null }` (synchronous, from cached state refreshed by the runner and status route); `export async function liveCloudBackupDeps(db: Database): Promise<CloudBackupDeps | 'needs_code' | 'offline'>`.
- Produces, in `runner.ts`: `export function maybeCloudBackup(db: Database, now?: Date): boolean` (true when it started a run).
- Route: `POST /api/backup/cloud { code? }` → `200 { codes: string[] | null }` · `409 { error: 'needs_code' }` · `409 { error: 'not_connected' }` · `403 { error: 'wrong_code' }`; `DELETE /api/backup/cloud` → `200 { ok: true }`.

- [ ] **Step 1: Write the failing test** (test cloud fixture, memory key store, in-memory db):

```ts
// first enable: codes returned (8), key in store, cloud state on with this key's check, destination active, the cloud's setup-made recovery code no longer recovers
const e1 = await enableCloudBackup(db, deps); assert(e1.ok && e1.codes!.length === 8, 'codes shown once');
// off then on (same key in store): codes null, no PUT /recovery, cloud state on again
// key deleted from the store: loadKeys → 'needs_code'; enable → { needsCode: true }; no key created (store still empty)
// enable with one of e1's codes: ok, new codes (8), key back in the store and equal to the old key; that code spent (recoveryLeft drops, then all 8 replaced)
// enable with a wrong code: { ok: false, error } and nothing changed
// disable: cloud state off, destination inactive, key still in the store
// maybeCloudBackup: false when nothing to copy, false within an hour of the last cloud run, true otherwise (with a stub runner); never when a folder run is going
```

- [ ] **Step 2: Run it to see it fail**

Run: `bun verify scripts/verify-cloud-backup-setup.ts`
Expected: import error for `setup.ts`.

- [ ] **Step 3: Implement** `setup.ts`, `live.ts` (Keychain store; account `keyAccount(cloudUrl, dirname(BOOTH_DB_PATH or ~/.booth/booth.db))`; keys cached in memory after `loadKeys`; deps for `runCloudBackup` with `backupPlaces(db)`, the real log paths from `backup/index.ts`, `resolvedArtworkRoot()` and the analysis root; refuses when detached, see stage 4), the route, and the runner/connect changes. In `startBackup`, a cloud destination whose deps come back `needs_code` or `offline` finishes its run as failed with the paused message or "Booth Cloud can't be reached." and the loop carries on to the next destination.

- [ ] **Step 4: Run it, plus the existing backup and cloud tests**

Run: `bun verify scripts/verify-cloud-backup-setup.ts && bun verify scripts/verify-library-backup.ts && bun verify scripts/verify-cloud-panel.ts && bun check`
Expected: all `OK`.

- [ ] **Step 5: Commit**

```bash
git add src/lib/server/cloudBackup/setup.ts src/lib/server/cloudBackup/live.ts src/routes/api/backup/cloud/+server.ts src/lib/server/backup/runner.ts src/lib/server/backup/index.ts src/routes/api/backup/+server.ts src/routes/api/cloud/connect/+server.ts scripts/verify-cloud-backup-setup.ts
git commit -m "feat(cloud-backup): turn Booth Cloud backup on with new recovery codes; runs by hand and after syncs (BOO-125)"
```

---

### Task 5: The panel

**Files:**
- Create: `src/lib/components/RecoveryCodes.svelte` (moved out of `CloudPanel.svelte`: the eight codes grouped, copy button, the line under them passed in)
- Modify: `src/lib/components/CloudPanel.svelte` (use `RecoveryCodes`; show how many recovery codes are left, from `GET /recovery` through the status route), `src/lib/components/BackupPanel.svelte` (a "Booth Cloud" row like a folder destination: last backup, releases not backed up, Back up now, Stop, progress, bytes uploaded, the paused state with a code field; "Back up to Booth Cloud" when connected and not on, with the setup note, then the codes; "Turn off" with an inline confirm saying files stay for 90 days), `src/lib/backupEta.ts` if the ETA needs the cloud's bytes

- [ ] **Step 1: Build it**, reusing the folder row's markup and the existing status shape. Every string from Global Constraints verbatim.
- [ ] **Step 2: Check types**

Run: `bun check`
Expected: no errors.

- [ ] **Step 3: See it.** Run a throwaway desktop server on a scratch copy of the database (the recipe in `docs/CONTEXT.md`, Booth Cloud section, with every path pointed into the scratch folder) against `bun scripts/cloud-dev.ts` started with the fake S3's five variables, and drive it with the CDP harness: connect, turn backup on (codes shown), back up now (progress, then done), turn off. Screenshots in the scratchpad, not the repo. Stop both servers by their own PIDs.

- [ ] **Step 4: Commit**

```bash
git add src/lib/components/RecoveryCodes.svelte src/lib/components/CloudPanel.svelte src/lib/components/BackupPanel.svelte src/lib/backupEta.ts
git commit -m "feat(backup): Booth Cloud in the backups panel (BOO-125)"
```

- [ ] **Step 5: Release note.** Add to `~/.booth-release-notes.md`: "Back up your whole library to Booth Cloud, encrypted on your Mac: each recording is uploaded once, and retagging never re-uploads audio (BOO-125)."

---

### Task 6: Docs and Linear

**Files:**
- Modify: `docs/CONTEXT.md` (Backups section: the cloud destination, what a run uploads, the records, turning on/off, automatic runs; file map entries)

- [ ] **Step 1: Write the entries.**
- [ ] **Step 2: Commit**

```bash
git add docs/CONTEXT.md
git commit -m "docs(context): backing up to Booth Cloud (BOO-125)"
```

- [ ] **Step 3: Linear.** Comment on BOO-125 with what landed (commits), leave it In Progress until stage 5's real run; post the P-BOO-4 status update.
