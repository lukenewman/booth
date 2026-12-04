# Cloud backup, stage 2: the cloud's storage routes — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Booth Cloud hands the Mac short-lived links to a private B2 bucket, keeps a record per stored object, stores the locked key copies with the recovery codes, keeps recovered Macs read-only until confirmed, and deletes what's gone unused for 90 days, all proven against a local B2 stand-in.

**Architecture:** A storage client in `cloud/storage.ts` speaks the S3-compatible API B2 offers, signing with `aws4fetch` (presigned URLs for the Mac, signed calls for the cloud's own housekeeping). Object records, upload sessions, used-lists and backup state live in `cloud.db` via `cloud/store.ts`. New routes live in `cloud/backupRoutes.ts`, called from `syncEndpoint` in `cloud/server.ts`. A fake S3 server for tests lives in `scripts/fake-s3.ts`. No audio passes through the cloud.

**Tech Stack:** Bun, `bun:sqlite`, `aws4fetch@1.0.20` (cloud only), the existing cloud server.

**Spec:** `docs/superpowers/specs/2026-12-03-booth-cloud-backup-design.md` (sections 3 and 5). Stage 2 of 5; stage 1 is `2026-12-03-cloud-backup-1-format-and-key.md` (the object-name rules in `src/lib/cloudBackupProtocol.ts` come from there).

## Global Constraints

All of stage 1's Global Constraints apply. In addition:

- B2 credentials only in the cloud's environment (Fly secrets): `BOOTH_CLOUD_B2_ENDPOINT`, `BOOTH_CLOUD_B2_REGION`, `BOOTH_CLOUD_B2_BUCKET`, `BOOTH_CLOUD_B2_KEY_ID`, `BOOTH_CLOUD_B2_APP_KEY`. Without all five, every backup route answers 503 `{ error: 'no_storage' }`; everything else works as today.
- Backup routes are desktop-token only. Links last **15 minutes**.
- Never log a request body, a token, a proof, a key copy or a presigned URL (they carry signatures).
- Objects unused for **90 days** are deleted; abandoned partial uploads after **1 day**. Newest **10** snapshots kept.
- `cloud/` may import only cloud-safe modules; `src/lib/cloudBackupProtocol.ts` is pure and is added to what `verify-cloud-safe-imports` accepts. `aws4fetch` is allowed for files under `cloud/` only.

## Decisions this stage makes

- **Single PUT up to 16 MiB of encrypted bytes; multipart above.** Part *k* carries pieces `[k × 32, (k+1) × 32)` (`PART_PIECES`), and part 0 also carries the 32-byte header. So every part but the last is ≥ 5 MiB, as S3 requires, and the Mac can encrypt any part on its own when resuming.
- **Every part's links are handed out on request, in batches of up to 32**, so a slow upload asks for fresh links instead of using expired ones.
- **Completing an upload is the only way an object gets a record.** The cloud then HEADs the object and records it only when its size equals the size the Mac declared; otherwise it deletes it and answers 409 `size_mismatch`.
- **The used-list is sent in pages** (`start` → `add` × N, up to 5,000 names each → `finish`), because a large library's list passes the 1 MiB JSON cap. `finish` sets `unused_since = now` on audio, tag, whole and file objects not in the list and clears it on those that are. Snapshots and logs are never in the used-list; they're kept by retention instead.
- **Snapshot retention is the cloud's job:** after completing a `db/` upload, the cloud keeps the newest 10 by ULID and deletes older ones with their logs, from B2 and from the records.
- **"Every run, check that what's held exists"** is `POST /backup/audit`: the cloud lists the bucket and drops any record whose object is missing or a different size, and answers how many. The Mac calls it at the start of each run, so the next "which are held" answer is true and lost objects are uploaded again.
- **Backup state** is one row in the store's `state` table under key `backup`: `{ on: boolean, keyCheck: string | null, offSince: string | null }`. Turning off sets every object's `unused_since` to now where it is empty. The daily job clears `keyCheck` once backup has been off 90 days and nothing is left.
- **A recovered desktop is detached.** `recover` creates the desktop device with `detached = 1`. A detached device may use only read routes: `GET /status`, `GET /devices`, `POST /backup/exists`, `POST /backup/download`, `GET /backup/snapshots`, `GET /backup/state`, `GET /recovery`, and `POST /this-mac`. Everything else answers 409 `{ error: 'detached' }`. `POST /this-mac` revokes every other desktop device (ending their event streams) and clears the flag.
- **Recovery codes from the Mac:** `PUT /recovery { codes: [{ proof, keyCopy }] × 8 }` replaces every code in one transaction. `recover` accepts `{ proof }` (hashed as given, no normalising) as well as the existing `{ code }`, and answers `{ token, keyCopy }` (`keyCopy` null for codes the cloud made). `POST /recovery/key { proof }` lets an attached Mac that lost its Keychain get a key copy; it spends the code. Both share the sign-in rate limits.
- **The daily job** runs from `createCloud` on a timer (first run one minute after start, then every 24 h) and is exposed as `cloud.backupHousekeeping(now?)` for tests.

## Review Focus

1. **A part upload whose link expired mid-transfer** (slow uplink, laptop asleep): the Mac can ask again for that part's link and the upload completes. Pinned in Task 3.
2. **Two completes for the same name** (a retry after a timeout whose first attempt succeeded): the second answers held, not an error, and there is still one record. Pinned in Task 3.
3. **A used-list that is started but never finished** (the run was stopped): nothing changes on any object's clock, and the abandoned list is dropped by the daily job. Pinned in Task 2.
4. **An object that comes back into use on day 89:** it loses its `unused_since` and survives day 91. Pinned in Task 4.
5. **A detached Mac calling a write route by accident** (a sync loop that wasn't meant to start): 409, nothing changes. Pinned in Task 3.

---

### Task 1: B2 stand-in and the storage client

**Files:**
- Create: `scripts/fake-s3.ts`
- Create: `cloud/storage.ts`
- Modify: `package.json` (add `aws4fetch` 1.0.20 to dependencies), `scripts/verify-cloud-safe-imports.ts` (allow `aws4fetch` under `cloud/`, accept `src/lib/cloudBackupProtocol.ts`)
- Test: `scripts/verify-cloud-storage.ts`

**Interfaces:**
- Produces, in `scripts/fake-s3.ts`:
  - `export function startFakeS3(opts: { accessKeyId: string; secretAccessKey: string; bucket: string; region?: string; now?: () => Date }): { endpoint: string; objects: Map<string, Uint8Array>; uploads: Map<string, { key: string; parts: Map<number, Uint8Array>; startedAt: Date }>; requests: { method: string; path: string; query: string; body: Uint8Array }[]; failNext(n: number, status?: number): void; stop(): void }`
  - Implements path-style `/<bucket>/<key>`: `PUT` object, `GET` (with `Range`), `HEAD`, `DELETE`, `GET ?list-type=2` (with `prefix`, `continuation-token`, `max-keys`), `POST ?uploads` (create), `PUT ?partNumber&uploadId`, `GET ?uploadId` (list parts), `POST ?uploadId` (complete, XML body), `DELETE ?uploadId` (abort), `GET ?uploads` (list multipart uploads). Checks every request's SigV4 (header or query) by re-signing with `aws4fetch` and comparing; refuses expired presigned URLs with 403. Records every request for the "never sees" test.
- Produces, in `cloud/storage.ts`:
  - `export interface StorageConfig { endpoint: string; region: string; bucket: string; keyId: string; appKey: string }`
  - `export function storageConfigFromEnv(env: Record<string, string | undefined>): StorageConfig | null`
  - `export interface ObjectStorage { presignPut(key: string, ttlSec: number): Promise<string>; presignGet(key: string, ttlSec: number): Promise<string>; createMultipart(key: string): Promise<string>; presignPart(key: string, uploadId: string, part: number, ttlSec: number): Promise<string>; listParts(key: string, uploadId: string): Promise<{ part: number; etag: string; size: number }[]>; completeMultipart(key: string, uploadId: string, parts: { part: number; etag: string }[]): Promise<void>; abortMultipart(key: string, uploadId: string): Promise<void>; listMultipartUploads(): Promise<{ key: string; uploadId: string; initiated: Date }[]>; head(key: string): Promise<number | null>; list(prefix?: string): AsyncIterable<{ key: string; size: number }>; delete(key: string): Promise<void> }`
  - `export function createStorage(cfg: StorageConfig, fetchImpl?: typeof fetch): ObjectStorage`

- [ ] **Step 1: Write the failing test** `scripts/verify-cloud-storage.ts`: start the fake with made-up credentials (`AKIAFAKE…`), create the storage client against it, then:

```ts
const put = await s.presignPut('a/' + 'f'.repeat(64), 900);
assert((await fetch(put, { method: 'PUT', body: bytes(1000) })).ok, 'presigned PUT works');
assert(await s.head('a/' + 'f'.repeat(64)) === 1000, 'head gives size');
const get = await s.presignGet('a/' + 'f'.repeat(64), 900);
const ranged = await fetch(get, { headers: { range: 'bytes=10-19' } });
assert(ranged.status === 206 && (await ranged.arrayBuffer()).byteLength === 10, 'ranged GET');
assert((await fetch(get.replace(/X-Amz-Signature=[0-9a-f]+/, 'X-Amz-Signature=' + '0'.repeat(64)))).status === 403, 'tampered link refused');
// expiry: fake clock moved past 900 s → 403
// multipart: create, two parts (5 MiB + 1 KiB), list parts, complete, head = sum
// abort: create, one part, abort → listMultipartUploads empty, no object
// list: 1,050 keys with max-keys paging gives all 1,050; prefix filters
// delete: gone afterwards, head null
assert(storageConfigFromEnv({}) === null, 'no config without all five variables');
```

- [ ] **Step 2: Run it to see it fail**

Run: `bun verify scripts/verify-cloud-storage.ts`
Expected: import error for `scripts/fake-s3.ts`.

- [ ] **Step 3: Add the dependency** (`bun add aws4fetch@1.0.20`), **implement `fake-s3.ts` and `cloud/storage.ts`** (`AwsClient` from `aws4fetch` with `service: 's3'`, path-style URLs `<endpoint>/<bucket>/<key>`, `signQuery: true` plus `X-Amz-Expires` for presigning; XML answers parsed with small regexes, since the shapes are fixed), and update `verify-cloud-safe-imports.ts`.

- [ ] **Step 4: Run it to see it pass**

Run: `bun verify scripts/verify-cloud-storage.ts && bun verify scripts/verify-cloud-safe-imports.ts`
Expected: both `OK`.

- [ ] **Step 5: Commit**

```bash
git add package.json bun.lock scripts/fake-s3.ts cloud/storage.ts scripts/verify-cloud-storage.ts scripts/verify-cloud-safe-imports.ts
git commit -m "feat(cloud): B2 storage client with presigned links, and a local stand-in for tests (BOO-125)"
```

---

### Task 2: Records in the cloud's store

**Files:**
- Modify: `cloud/store.ts`
- Test: `scripts/verify-cloud-backup-store.ts`

**Interfaces:**
- Produces, on the object `openStore` returns:
  - Schema additions (in `SCHEMA`, plus guarded `ALTER TABLE` for the two new columns on existing databases, checked with `PRAGMA table_info`): `backup_object (name TEXT PRIMARY KEY, size INTEGER NOT NULL, uploaded_at TEXT NOT NULL, unused_since TEXT)`, `backup_upload (upload_id TEXT PRIMARY KEY, name TEXT NOT NULL, size INTEGER NOT NULL, started_at TEXT NOT NULL)`, `backup_used (list_id TEXT NOT NULL, name TEXT NOT NULL, PRIMARY KEY (list_id, name))`, `backup_used_list (list_id TEXT PRIMARY KEY, started_at TEXT NOT NULL)`; `recovery_code.key_copy TEXT`; `device.detached INTEGER NOT NULL DEFAULT 0`.
  - `heldObjects(names: string[]): string[]`
  - `recordObject(name: string, size: number, now?: Date): void` (upsert; clears `unused_since`)
  - `dropObject(name: string): void`
  - `objectsUnusedBefore(cutoff: Date): string[]`
  - `allObjects(): { name: string; size: number }[]`
  - `snapshotsBeyond(keep: number): string[]` (`db/` names past the newest `keep`, oldest first)
  - `startUpload(uploadId: string, name: string, size: number, now?: Date): void`, `upload(uploadId: string): { name: string; size: number } | null`, `endUpload(uploadId: string): void`, `uploadsStartedBefore(cutoff: Date): string[]`
  - `startUsedList(now?: Date): string`, `addUsed(listId: string, names: string[]): boolean` (false for an unknown list), `finishUsedList(listId: string, now?: Date): { nowUnused: number; backInUse: number } | null`, `dropUsedListsBefore(cutoff: Date): number`
  - `backupState(): { on: boolean; keyCheck: string | null; offSince: string | null }`, `setBackupOn(keyCheck: string): void`, `setBackupOff(now?: Date): void` (starts the clock on every object without one), `clearKeyCheck(): void`
  - `replaceRecoveryCodes(codes: { proof: string; keyCopy: string }[]): void` (stores `hash(proof)`, deletes every other row)
  - `recoveryLeft(): { left: number; withKey: number }`
  - `recover` changes to `recover(input: { code?: string; proof?: string }, deviceName: string, now?: Date): { token: string; keyCopy: string | null } | null`, adding the device as detached
  - `spendForKey(proof: string, now?: Date): string | null` (marks used; returns the key copy)
  - `isDetached(deviceId: string): boolean`, `claimDesktop(deviceId: string, now?: Date): string[]` (revokes other desktops, returns their ids, clears the flag)

- [ ] **Step 1: Write the failing test** (temp dir store, fake clock):

```ts
store.recordObject('a/' + h1, 100, day(0));
assert(eq(store.heldObjects(['a/' + h1, 'a/' + h2]), ['a/' + h1]), 'held');
const list = store.startUsedList(day(1));
store.addUsed(list, ['a/' + h2]); // h1 not listed
assert(store.finishUsedList(list, day(1))!.nowUnused === 1, 'unlisted object gets a clock');
assert(eq(store.objectsUnusedBefore(day(1 - 90 + 1)), []), 'not before 90 days');
// relisting clears the clock
const l2 = store.startUsedList(day(89)); store.addUsed(l2, ['a/' + h1]); store.finishUsedList(l2, day(89));
assert(eq(store.objectsUnusedBefore(day(91 - 90)), []), 'back in use keeps it');
// an unfinished list changes nothing and is dropped later
const l3 = store.startUsedList(day(100)); store.addUsed(l3, []);
assert(store.objectsUnusedBefore(day(200)).length === 0, 'unfinished list moved no clock');
assert(store.dropUsedListsBefore(day(101)) === 1, 'abandoned list dropped');
// snapshots and logs never get a clock from the used-list
// retention: 12 db/ records → snapshotsBeyond(10) gives the oldest 2
// backup state on/off: off starts clocks; on doesn't clear them (the next used-list does)
// recovery: setup's codes still recover by code; after replaceRecoveryCodes, old codes fail, a proof recovers once with its keyCopy, the device is detached
// claimDesktop revokes the other desktop and clears detached; a phone is untouched
// spendForKey: returns the copy once, null the second time; recoveryLeft counts down
// an existing cloud.db from before this change (made with the old SCHEMA) opens and gains the columns
```

- [ ] **Step 2: Run it to see it fail**

Run: `bun verify scripts/verify-cloud-backup-store.ts`
Expected: fails on the first missing method.

- [ ] **Step 3: Implement** the additions in `cloud/store.ts`.

- [ ] **Step 4: Run it to see it pass, and the existing store test**

Run: `bun verify scripts/verify-cloud-backup-store.ts && bun verify scripts/verify-cloud-store.ts`
Expected: both `OK` (the existing test may need its `recover` call updated to the object argument; nothing else in it should change).

- [ ] **Step 5: Commit**

```bash
git add cloud/store.ts scripts/verify-cloud-backup-store.ts scripts/verify-cloud-store.ts
git commit -m "feat(cloud): records for stored objects, upload sessions, used-lists, key copies and detached Macs (BOO-125)"
```

---

### Task 3: The backup routes

**Files:**
- Create: `cloud/backupRoutes.ts`
- Modify: `cloud/server.ts` (options `storage?: ObjectStorage`; route `/backup/*`, `/recovery*`, `/this-mac` to the new module; detached guard; `recover` answer; env wiring in `import.meta.main` via `storageConfigFromEnv`)
- Modify: `cloud/README.md` (endpoints, env vars)
- Test: `scripts/verify-cloud-backup-routes.ts`

**Interfaces:**
- Consumes: `ObjectStorage` (Task 1), store methods (Task 2), `OBJECT_NAME`, `PART_PIECES`, `PIECE_SIZE` from `src/lib/cloudBackupProtocol.ts`.
- Produces: `export function backupRoutes(deps: { store: Store; storage: ObjectStorage | null; now: () => Date }): (req: Request, path: string, device: Device) => Promise<Response | null>` (null = not a backup path). All paths below are under `/api/cloud/v1`; all bodies JSON; every name checked against `OBJECT_NAME` (400 otherwise); arrays capped at 1,000 names unless stated.

| Route | Body | Answer |
|---|---|---|
| `POST /backup/exists` | `{ names }` | `{ held: string[] }` |
| `POST /backup/upload` | `{ name, size }` | `{ held: true }` · `{ url, expiresAt }` (size ≤ 16 MiB) · `{ uploadId, partSize }` (multipart; `partSize` = encrypted bytes per part) |
| `POST /backup/upload/parts` | `{ name, uploadId, parts: number[] ≤ 32 }` | `{ urls: { [part]: string }, expiresAt }` |
| `POST /backup/upload/status` | `{ name, uploadId }` | `{ parts: { part, etag, size }[] }` · 404 `unknown_upload` |
| `POST /backup/upload/complete` | `{ name, size, uploadId?, parts?: { part, etag }[] }` | `{ ok: true }` · 409 `size_mismatch` · 409 `missing` (single PUT not there) |
| `POST /backup/download` | `{ names }` | `{ urls: { [name]: string }, expiresAt }` (held names only) |
| `POST /backup/used/start` | `{}` | `{ listId }` |
| `POST /backup/used/add` | `{ listId, names ≤ 5000 }` | `{ ok: true }` · 404 |
| `POST /backup/used/finish` | `{ listId }` | `{ nowUnused, backInUse }` · 404 |
| `GET /backup/snapshots` | — | `{ snapshots: { name, size, uploadedAt, logs: string[] }[] }` newest first |
| `POST /backup/audit` | `{}` | `{ checked, missing }` |
| `GET /backup/state` | — | `{ on, keyCheck, offSince }` |
| `POST /backup/on` | `{ keyCheck }` (32 hex) | `{ ok: true }` · 409 `other_key` when a different key check is set and objects remain |
| `POST /backup/off` | `{}` | `{ ok: true }` |
| `GET /recovery` | — | `{ left, withKey }` |
| `PUT /recovery` | `{ codes: { proof, keyCopy }[] }` (exactly 8, proof 64 hex, keyCopy base64url ≤ 200 chars) | `{ ok: true }` |
| `POST /recovery/key` | `{ proof }` | `{ keyCopy }` · 403 (counts toward sign-in limits) |
| `POST /this-mac` | `{}` | `{ ok: true, signedOut: number }` (detached device only; 409 otherwise) |

  Phones get 403 `desktop_only` on all of these; a detached desktop gets 409 `detached` on all but the read routes listed in the decisions; with no storage, the `/backup/*` routes answer 503 `no_storage` (the recovery and this-mac routes still work).

- [ ] **Step 1: Write the failing test.** `createCloud` in a temp dir with the fake S3 as `storage`, set up with the setup secret to get a desktop token, then over `cloud.fetch`:

```ts
// no storage → 503 no_storage; phone → 403; bad name → 400
// single upload: upload → url; PUT encrypted bytes to it; complete → ok; exists → held; upload again → { held: true }
// complete twice → second is ok and one record
// declared size wrong → 409 size_mismatch and the object is deleted from the fake
// multipart: 2 parts; parts link for part 2 asked twice (first one expired by moving the fake clock 16 min) → second link works; status lists part 1 after it's uploaded; complete → head equals declared size
// download: urls only for held names; ranged GET through a returned url works
// used list in three pages of 5,000 → finish counts
// snapshots: 12 db/ uploads with two logs each → after the 12th complete, list has 10 and the fake holds 10 db/ and 20 log/ objects
// audit: delete one object straight from the fake → audit says missing 1 → exists no longer lists it
// recovery: PUT 8 proofs/copies; old setup code fails at /recover; a proof recovers → { token, keyCopy } and that token is detached
// detached token: /snapshot PUT, /edits POST, /backup/upload, /backup/used/start, PUT /recovery → 409 detached; /backup/exists, /backup/download, /backup/snapshots → 200
// /this-mac with the detached token → the old desktop token is now 401; the new one can upload
// /recovery/key spends the code: second call 403
// never logged: capture console.* during the run; no captured line contains a token, proof, keyCopy or 'X-Amz-Signature'
```

- [ ] **Step 2: Run it to see it fail**

Run: `bun verify scripts/verify-cloud-backup-routes.ts`
Expected: the first backup route answers 404.

- [ ] **Step 3: Implement `cloud/backupRoutes.ts`** and wire it into `cloud/server.ts`: the backup, recovery and this-mac paths are handled before the existing `known` check in `syncEndpoint`; the detached guard sits right after authentication for every `/api/cloud/v1/` path not in the read list; `/recovery/key` is added to `OVERALL` with the recovery route's limit. Update `cloud/README.md`.

- [ ] **Step 4: Run it to see it pass, plus the existing cloud tests that touch the changed paths**

Run: `bun verify scripts/verify-cloud-backup-routes.ts && bun verify scripts/verify-cloud-server.ts && bun verify scripts/verify-cloud-safe-imports.ts && bun run check:cloud`
Expected: all `OK`, type check clean.

- [ ] **Step 5: Commit**

```bash
git add cloud/backupRoutes.ts cloud/server.ts cloud/README.md scripts/verify-cloud-backup-routes.ts
git commit -m "feat(cloud): backup routes hand out short-lived B2 links and keep the object records (BOO-125)"
```

---

### Task 4: Daily housekeeping

**Files:**
- Modify: `cloud/backupRoutes.ts` (export `housekeeping`), `cloud/server.ts` (timer, `backupHousekeeping` on the returned object, cleared in `close`)
- Test: `scripts/verify-cloud-backup-routes.ts` (new section)

**Interfaces:**
- Produces: `export async function housekeeping(deps: { store: Store; storage: ObjectStorage; now: Date }): Promise<{ deleted: number; aborted: number; listsDropped: number }>`; `cloud.backupHousekeeping(now?: Date)` returns the same.

- [ ] **Step 1: Write the failing test section:**

```ts
// object unused since day 0: housekeeping at day 89 deletes nothing; at day 90 + 1 min deletes it from the fake and the records
// object unused since day 0 but relisted on day 89: survives day 91
// a multipart upload started 25 h ago is aborted (fake's uploads empty, store's upload row gone); one started 1 h ago is kept
// an unfinished used-list older than a day is dropped
// backup off for 90 days and nothing left → state's keyCheck cleared
// housekeeping with a storage failure on one delete keeps that record and carries on with the rest
```

- [ ] **Step 2: Run it to see it fail**

Run: `bun verify scripts/verify-cloud-backup-routes.ts`
Expected: `backupHousekeeping is not a function`.

- [ ] **Step 3: Implement** `housekeeping` and the timer (one minute after start, then every 24 h; skipped without storage; a failure is logged with the error message only).

- [ ] **Step 4: Run it to see it pass**

Run: `bun verify scripts/verify-cloud-backup-routes.ts`
Expected: `OK`.

- [ ] **Step 5: Commit**

```bash
git add cloud/backupRoutes.ts cloud/server.ts scripts/verify-cloud-backup-routes.ts
git commit -m "feat(cloud): delete backup objects unused for 90 days and abandoned uploads after a day (BOO-125)"
```

---

### Task 5: Docs

**Files:**
- Modify: `docs/CONTEXT.md` (file map: `cloud/storage.ts`, `cloud/backupRoutes.ts`, `scripts/fake-s3.ts`; a few bullets on the cloud's part in cloud backup: links not bytes, records, detached Macs, the 90-day clock), `cloud/DEPLOY.md` (the five B2 secrets; real values arrive in stage 5)

- [ ] **Step 1: Write the entries.**
- [ ] **Step 2: Commit**

```bash
git add docs/CONTEXT.md cloud/DEPLOY.md
git commit -m "docs: Booth Cloud's storage routes for backup (BOO-125)"
```
