# Cloud backup, stage 1: the file format and the key — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Everything the Mac needs to turn library files into encrypted, scrambled-name objects and back, and to lock the library key with recovery codes, proven with no cloud at all.

**Architecture:** A new folder `src/lib/server/cloudBackup/` of pure modules (no database, no network): the object format (piece-by-piece AES-GCM), the key and its derived subkeys and names, recovery codes made on the Mac with locked key copies, a key store (macOS Keychain, or memory for tests), and a splitter that cuts a music file into its audio bytes and its tag bytes so the two are stored separately and can be put back together exactly. One small protocol module shared with the cloud holds the object-name rules.

**Tech Stack:** Bun 1.2.21, TypeScript, `node:crypto` (AES-256-GCM, HKDF-SHA256, HMAC-SHA256, scrypt), `ffmpeg` for test fixtures only, `taglib-wasm` via the existing tag writer in tests. Verify scripts: `bun verify scripts/<name>.ts`.

**Spec:** `docs/superpowers/specs/2026-12-03-booth-cloud-backup-design.md` (sections 1 and 3). This is stage 1 of 5; the others are `2026-12-03-cloud-backup-2-cloud-storage.md` … `-5-real-b2.md`.

## Global Constraints

These hold for every stage; later plans repeat them by reference.

- Nothing touches the real library, `~/.booth`, the real database, the login Keychain's real entries, or the live dev server. Verify scripts use `mkdtempSync` temp dirs, `new Database(':memory:')`, the memory key store and the B2 stand-in. Never import a module that calls `getDb()` at import time from a verify script.
- Neither B2 nor the cloud ever sees a fingerprint, a file name, a path, a tag or unencrypted audio. Object names are keyed hashes; only sizes and scrambled names leave the Mac in the clear.
- Library key: 256-bit random, made on the Mac, kept in the macOS Keychain. The cloud alone can never unlock it.
- Recovery codes: eight, made on the Mac when backup is turned on; they replace the cloud's codes. Single-use.
- Objects are encrypted in fixed-size pieces; a truncated, reordered or swapped object must fail to decrypt, never decrypt to wrong bytes. A header carries a format version.
- The repo is public: tests use made-up audio (ffmpeg tones), made-up tags, fake keys and fake credentials.
- Release notes and Linear: as `CLAUDE.md` says (BOO-125 for stages 1–3, BOO-126 for stage 4, both in project P-BOO-4).

## Decisions this stage makes (the spec left them to the builder)

- **Piece size 512 KiB** of plaintext. Each piece is AES-256-GCM with a 16-byte tag, so encrypted size = `32 + 16 × pieces + plaintextLength`, `pieces = max(1, ceil(len / 524288))`.
- **Object header (32 bytes):** ASCII `BOOTHOBJ` (8), version `1` (1 byte), three zero bytes, piece size as u32 big-endian (4), random salt (16).
- **Per-object key** = HKDF-SHA256(`encKey`, salt, info `booth/object/v1|<object name>`, 32 bytes). Binding the name into the key is what makes a swapped object fail. **Nonce** per piece = piece index as u64 big-endian (8 bytes) ‖ u32 big-endian `1` for the last piece, else `0`. **AAD** = the 32 header bytes. A missing last piece, a reordered piece, a changed header or trailing bytes all fail authentication.
- **The salt is random per upload and recorded locally while an upload is in progress** (stage 3), so a resumed multipart upload re-encrypts identically. It is never derived from content: a file that changed mid-read must not reuse a nonce under the same key.
- **Subkeys from the library key** via HKDF-SHA256 with empty salt: `booth/enc/v1` → `encKey`; `booth/name/v1` → `nameKey`; `booth/check/v1` → 16 bytes, hex, the **key check** the cloud stores so a Mac can tell whether a key in its Keychain belongs to this backup.
- **Object names** (shared regex in the protocol module): `a/<hex>` audio bytes, `w/<hex>` whole file, `t/<hex>` tag bytes, `f/<hex>` a Booth-made file (cover, waveform), where `<hex>` = HMAC-SHA256(`nameKey`, `<kind>\0<sha256 hex of the plaintext it names>`); `db/<ULID>` a database snapshot; `log/<ULID>-a` and `log/<ULID>-p` the annotations and playlists logs taken with that snapshot.
- **Audio identity is the hash of the file's audio bytes, the same span the fingerprint covers.** The spec names the fingerprint; in practice the audio object is named by the sha256 of the audio bytes the splitter cuts out (frames for MP3 and FLAC, the `mdat` payload for MP4, the `SSND` data for AIFF). It has the property the spec wants (tag edits never change it, so retags never re-upload; true duplicates share it) and adds one: putting a file back together from that object and its tag bytes gives exactly the original file, byte for byte, so restore can check a whole-file sha256 as well as the fingerprint. Two files with the same fingerprint but different audio bytes (rare: same stream, different framing) are stored twice, correctly, instead of one restoring onto the other's layout. The fingerprint is still recorded and checked at restore.
- **Tag bytes object** (`t/…`) plaintext = one line of JSON `{"v":1,"format":"mp3","audioLength":N,"audioSha256":"…"}` + `\n` + head bytes + tail bytes, with `headLength` and `tailLength` in the JSON. It is named by its own content hash, so an unchanged file's tag object is never uploaded twice.
- **Files the splitter doesn't handle are stored whole** (`w/…`, named by whole-file sha256): WAV (as the spec says), OGG, anything unrecognised, and any MP3/FLAC/MP4/AIFF whose structure doesn't parse cleanly (more than one `mdat`, a chunk running past the end, no audio found). A whole file is re-uploaded when its bytes change, as the spec allows for unfingerprintable files.
- **Recovery codes:** 16 characters from `ABCDEFGHIJKLMNOPQRSTUVWXYZ234567` (80 bits), the same shape the cloud makes today, so the panel's grouping helper keeps working. Normalised by uppercasing and dropping spaces and dashes.
- **Slow derivation:** scrypt(normalised code, salt `booth-recovery-v1`, N = 2^17, r = 8, p = 1, 64 bytes, maxmem 256 MiB), run with the async `crypto.scrypt`. First 32 bytes, hex → the **proof** sent to the cloud (the cloud stores its sha256). Last 32 bytes → the **wrap key**. A constant salt is fine: codes are 80-bit random, and the slowness is against guessing, not precomputation.
- **Locked key copy** = base64url(12-byte random nonce ‖ AES-256-GCM(wrapKey, nonce, libraryKey, AAD `booth-key-copy-v1`) ‖ tag).
- **Keychain access through `security -i`, with commands on stdin**, so the key never appears in a process list. Service `Booth library key`; account `<cloud URL> <data folder>` (the data folder is the database's folder), so the sandbox app's key never collides with the real app's.

## Review Focus

1. **A file whose tag block grows across a retag in place** (taglib rewriting the ID3v2 header with padding, MP4 `moov` before `mdat` growing and shifting `mdat`): the audio bytes' hash stays the same. Pinned in Task 3.
2. **MP4 with `moov` after `mdat`, and with chunk offsets that point into `mdat`:** reassembly is byte-identical, so the offsets still point at the right samples. Pinned in Task 3.
3. **A zero-length or a one-byte object, and an object exactly one piece long:** encrypt and decrypt round-trip; removing the last piece fails. Pinned in Task 1.
4. **A recovery code typed lower-case, with dashes or spaces:** unlocks the same key copy. Pinned in Task 2.
5. **An MP3 with both an ID3v2 head and an APEv2 + ID3v1 tail** (common from older taggers): both tails land in the tag object and the audio span excludes them. Pinned in Task 3.

---

### Task 1: Object encryption, subkeys and names

**Files:**
- Create: `src/lib/cloudBackupProtocol.ts` (pure; the cloud imports it too)
- Create: `src/lib/server/cloudBackup/keys.ts`
- Create: `src/lib/server/cloudBackup/format.ts`
- Test: `scripts/verify-cloud-backup-format.ts`

**Interfaces:**
- Produces, in `src/lib/cloudBackupProtocol.ts`:
  - `export const OBJECT_NAME: RegExp` = `/^(?:[atwf]\/[0-9a-f]{64}|db\/[0-9A-HJKMNP-TV-Z]{26}|log\/[0-9A-HJKMNP-TV-Z]{26}-[ap])$/`
  - `export const PIECE_SIZE = 524288`, `export const HEADER_SIZE = 32`, `export const TAG_SIZE = 16`
  - `export function encryptedSize(plainLength: number): number`
  - `export const PART_PIECES = 32` (pieces per multipart part, about 16 MiB; used from stage 2 on)
- Produces, in `keys.ts`:
  - `export interface LibraryKeys { key: Uint8Array; encKey: Uint8Array; nameKey: Uint8Array; check: string }`
  - `export function newLibraryKey(): Uint8Array` (32 random bytes)
  - `export function deriveKeys(key: Uint8Array): LibraryKeys`
  - `export type NamedKind = 'a' | 'w' | 't' | 'f'`
  - `export function objectName(keys: LibraryKeys, kind: NamedKind, plainSha256Hex: string): string`
  - `export function snapshotName(id: string): string` → `db/<id>`; `export function logName(id: string, which: 'a' | 'p'): string`
- Produces, in `format.ts`:
  - `export class ObjectFormatError extends Error {}`
  - `export function newSalt(): Uint8Array`
  - `export function encryptPieces(keys: LibraryKeys, name: string, salt: Uint8Array, plain: AsyncIterable<Uint8Array> | Uint8Array, opts?: { fromPiece?: number; toPiece?: number; totalLength: number }): AsyncIterable<Uint8Array>` — yields the header (only when `fromPiece` is 0) then encrypted pieces in order. `fromPiece`/`toPiece` let stage 3 encrypt one multipart part on its own; the caller feeds plaintext starting at `fromPiece × PIECE_SIZE`.
  - `export async function encryptBytes(keys, name, plain: Uint8Array): Promise<Uint8Array>` (small objects)
  - `export function decryptPieces(keys, name, encrypted: AsyncIterable<Uint8Array>): AsyncIterable<Uint8Array>` — throws `ObjectFormatError` on any failure, after yielding only pieces that authenticated. Callers must write to a temporary file and discard it on error.
  - `export async function decryptBytes(keys, name, encrypted: Uint8Array): Promise<Uint8Array>`
  - `export function pieceRange(index: number): { start: number; end: number }` (byte range in the encrypted object, for later ranged reads)

- [ ] **Step 1: Write the failing test** `scripts/verify-cloud-backup-format.ts`, header comment listing its claims, same `fail`/`assert` helpers as `verify-library-backup.ts`. Cases:

```ts
const keys = deriveKeys(new Uint8Array(32).fill(7));
const other = deriveKeys(new Uint8Array(32).fill(8));
// names: stable, keyed, valid
const n1 = objectName(keys, 'a', 'ab'.repeat(32));
assert(n1 === objectName(keys, 'a', 'ab'.repeat(32)), 'names are stable');
assert(n1 !== objectName(other, 'a', 'ab'.repeat(32)), 'names depend on the key');
assert(n1 !== objectName(keys, 't', 'ab'.repeat(32)), 'names depend on the kind');
assert(OBJECT_NAME.test(n1) && !n1.includes('abab'), 'name is valid and hides the hash');
assert(OBJECT_NAME.test(snapshotName(ulid())) && OBJECT_NAME.test(logName(ulid(), 'p')), 'snapshot and log names are valid');
assert(!OBJECT_NAME.test('a/../x') && !OBJECT_NAME.test('db/x'), 'bad names refused');
assert(keys.check.length === 32 && keys.check !== other.check, 'key check is 16 bytes hex and per key');
// round trips at the edges
for (const len of [0, 1, PIECE_SIZE - 1, PIECE_SIZE, PIECE_SIZE + 1, 3 * PIECE_SIZE + 5]) {
  const plain = crypto.getRandomValues(new Uint8Array(len)); // chunked fill for len > 65536
  const enc = await encryptBytes(keys, n1, plain);
  assert(enc.length === encryptedSize(len), `size for ${len}`);
  assert(Buffer.compare(await decryptBytes(keys, n1, enc), plain) === 0, `round trip ${len}`);
}
// failures (each must throw ObjectFormatError)
const plain = random(2 * PIECE_SIZE + 10); const enc = await encryptBytes(keys, n1, plain);
await refuses(enc.slice(0, enc.length - (10 + TAG_SIZE)), 'last piece removed');
await refuses(swapPieces(enc, 0, 1), 'pieces reordered');
await refuses(flipByte(enc, HEADER_SIZE + 100), 'piece altered');
await refuses(flipByte(enc, 12), 'header altered');
await refuses(concat(enc, new Uint8Array([0])), 'trailing byte');
await refusesWith(keys, objectName(keys, 'a', 'cd'.repeat(32)), enc, 'swapped object (other name)');
await refusesWith(other, n1, enc, 'other key');
// a part encrypted on its own equals the same span of the whole
const salt = newSalt();
const whole = await collect(encryptPieces(keys, n1, salt, plain, { totalLength: plain.length }));
const part1 = await collect(encryptPieces(keys, n1, salt, plain.subarray(PIECE_SIZE), { fromPiece: 1, toPiece: 3, totalLength: plain.length }));
assert(Buffer.compare(whole.subarray(pieceRange(1).start), part1) === 0, 'parts encrypt independently and identically');
// streaming decrypt yields only authenticated pieces before failing
```

- [ ] **Step 2: Run it to see it fail**

Run: `bun verify scripts/verify-cloud-backup-format.ts`
Expected: fails to import `src/lib/cloudBackupProtocol.ts`.

- [ ] **Step 3: Implement** `cloudBackupProtocol.ts`, `keys.ts` and `format.ts` to the interfaces and the decisions above (`hkdfSync`, `createHmac`, `createCipheriv('aes-256-gcm', …)` with `setAAD` and `getAuthTag`). `encryptPieces` buffers incoming chunks into exact 512 KiB pieces; it knows which piece is last from `totalLength`. `decryptPieces` reads the header first, refuses an unknown magic or version, then reads `pieceSize + 16` bytes at a time; a piece is "last" when the stream ends after it.

- [ ] **Step 4: Run it to see it pass**

Run: `bun verify scripts/verify-cloud-backup-format.ts`
Expected: `OK` line, exit 0.

- [ ] **Step 5: Commit**

```bash
git add src/lib/cloudBackupProtocol.ts src/lib/server/cloudBackup/keys.ts src/lib/server/cloudBackup/format.ts scripts/verify-cloud-backup-format.ts
git commit -m "feat(cloud-backup): encrypted object format, library key and scrambled names (BOO-125)"
```

---

### Task 2: Recovery codes, locked key copies and the key store

**Files:**
- Create: `src/lib/server/cloudBackup/recovery.ts`
- Create: `src/lib/server/cloudBackup/keystore.ts`
- Test: `scripts/verify-cloud-backup-recovery.ts`

**Interfaces:**
- Consumes: `newLibraryKey`, `deriveKeys` (Task 1).
- Produces, in `recovery.ts`:
  - `export function makeRecoveryCodes(): string[]` (eight)
  - `export function normaliseCode(code: string): string`
  - `export async function deriveFromCode(code: string): Promise<{ proof: string; wrapKey: Uint8Array }>`
  - `export function lockKey(key: Uint8Array, wrapKey: Uint8Array): string` (base64url)
  - `export function unlockKey(copy: string, wrapKey: Uint8Array): Uint8Array` — throws `RecoveryError` on a wrong code or damaged copy
  - `export async function codesForKey(key: Uint8Array): Promise<{ codes: string[]; upload: { proof: string; keyCopy: string }[] }>` (codes shown once; `upload` is what goes to the cloud)
  - `export class RecoveryError extends Error {}`
- Produces, in `keystore.ts`:
  - `export interface KeyStore { get(account: string): Promise<Uint8Array | null>; set(account: string, key: Uint8Array): Promise<void>; delete(account: string): Promise<void> }`
  - `export function memoryKeyStore(): KeyStore`
  - `export function keychainKeyStore(service?: string): KeyStore` (default service `Booth library key`)
  - `export function keyAccount(cloudUrl: string, dataDir: string): string`

- [ ] **Step 1: Write the failing test**

```ts
const codes = makeRecoveryCodes();
assert(codes.length === 8 && new Set(codes).size === 8 && codes.every((c) => /^[A-Z2-7]{16}$/.test(c)), 'eight distinct 80-bit codes');
const key = newLibraryKey();
const { codes: shown, upload } = await codesForKey(key);
assert(upload.length === 8 && upload.every((u) => /^[0-9a-f]{64}$/.test(u.proof)), 'proofs are hex');
assert(!upload.some((u) => shown.some((c) => u.proof.includes(c) || u.keyCopy.includes(c))), 'nothing sent contains a code');
const typed = shown[3].toLowerCase().replace(/(.{4})/g, '$1-').slice(0, -1); // "abcd-efgh-…"
const d = await deriveFromCode(typed);
assert(d.proof === upload[3].proof, 'typed with dashes and lower case gives the same proof');
assert(Buffer.compare(unlockKey(upload[3].keyCopy, d.wrapKey), key) === 0, 'code unlocks its copy');
assertThrows(() => unlockKey(upload[4].keyCopy, d.wrapKey), RecoveryError, 'a code does not unlock another code’s copy');
assertThrows(() => unlockKey(flipChar(upload[3].keyCopy), d.wrapKey), RecoveryError, 'a damaged copy is refused');
const t0 = performance.now(); await deriveFromCode(shown[0]); const ms = performance.now() - t0;
assert(ms > 50, `derivation is deliberately slow (${ms.toFixed(0)} ms)`);
// memory store
const ks = memoryKeyStore(); await ks.set('acct', key);
assert(Buffer.compare((await ks.get('acct'))!, key) === 0 && (await ks.get('other')) === null, 'memory store');
assert(keyAccount('https://x.fly.dev', '/Users/a/.booth') !== keyAccount('https://x.fly.dev', '/Users/a/.booth-sandbox'), 'sandbox and real app use different accounts');
// Keychain round trip, only with --keychain, under a throwaway service, deleted after
if (process.argv.includes('--keychain')) {
  const kc = keychainKeyStore(`Booth test key ${crypto.randomUUID()}`);
  await kc.set('acct', key);
  assert(Buffer.compare((await kc.get('acct'))!, key) === 0, 'keychain round trip');
  await kc.delete('acct');
  assert((await kc.get('acct')) === null, 'keychain delete');
}
```

- [ ] **Step 2: Run it to see it fail**

Run: `bun verify scripts/verify-cloud-backup-recovery.ts`
Expected: import error for `recovery.ts`.

- [ ] **Step 3: Implement** `recovery.ts` to the decisions (alphabet indexing with rejection sampling so every letter is equally likely; async `scrypt`). Implement `keystore.ts`: `keychainKeyStore` spawns `security -i` and writes `add-generic-password -U -s "<service>" -a "<account>" -w <hex>\n` (or `find-generic-password … -w`, `delete-generic-password …`) to stdin; quote service and account with double quotes and refuse either if it contains a double quote or newline. A "could not be found" answer from `find` is `null`; any other failure throws.

- [ ] **Step 4: Run it to see it pass**

Run: `bun verify scripts/verify-cloud-backup-recovery.ts` then `bun verify scripts/verify-cloud-backup-recovery.ts --keychain`
Expected: both `OK`. The second may show a one-time Keychain prompt; the test entry is deleted afterwards.

- [ ] **Step 5: Commit**

```bash
git add src/lib/server/cloudBackup/recovery.ts src/lib/server/cloudBackup/keystore.ts scripts/verify-cloud-backup-recovery.ts
git commit -m "feat(cloud-backup): recovery codes made on the Mac lock the library key (BOO-125)"
```

---

### Task 3: Splitting a music file into audio bytes and tag bytes

**Files:**
- Create: `src/lib/server/cloudBackup/split.ts`
- Test: `scripts/verify-cloud-backup-split.ts`

**Interfaces:**
- Consumes: `writeTags` from `src/lib/server/library/tag_writer.ts`, `audioFingerprint` from `library/fingerprint.ts` (tests only).
- Produces:
  - `export type Layout = { kind: 'split'; format: 'mp3' | 'flac' | 'mp4' | 'aiff'; size: number; audioStart: number; audioLength: number } | { kind: 'whole'; size: number; reason: string }`
  - `export async function layoutOf(path: string): Promise<Layout>` — reads only the head and the last 64 KiB plus whatever atom/chunk headers it walks; never the whole file.
  - `export async function hashSpan(path: string, start: number, length: number): Promise<string>` (sha256 hex, streamed)
  - `export async function tagObject(path: string, layout: Extract<Layout, { kind: 'split' }>, audioSha256: string): Promise<Uint8Array>` — the plaintext described in the decisions
  - `export function parseTagObject(bytes: Uint8Array): { format: string; audioLength: number; audioSha256: string; head: Uint8Array; tail: Uint8Array }` — throws on a malformed object
  - `export async function reassemble(tagObj: ReturnType<typeof parseTagObject>, audioPath: string, out: string): Promise<void>` — writes head ‖ audio ‖ tail to `out`, refusing when the audio file's length or sha256 differ from what the tag object says
- Parsing rules (the algorithm the tests don't fully determine):
  - **MP3:** head = every consecutive ID3v2 tag at offset 0 (10-byte header, syncsafe size, +10 when the footer flag is set). Tail, peeled from the end in a loop: ID3v1 (`TAG` at size−128), Lyrics3v2 (`LYRICS200` before ID3v1, 6-digit size), APEv2 (`APETAGEX` footer, size field + 32 when the header flag is set). Audio = what's between; must start with an MPEG frame sync (`0xFFE`), else whole.
  - **FLAC:** optional leading ID3v2, then `fLaC` and metadata blocks until the last-block flag; audio = from there to end minus a trailing ID3v1 if present; first audio bytes must be a frame sync (`0xFFF8` or `0xFFF9`).
  - **MP4/M4A:** walk top-level atoms (32-bit size, 64-bit when size is 1, to end when 0); exactly one `mdat`, else whole. Audio = the `mdat` payload (after its 8- or 16-byte header).
  - **AIFF/AIFC:** `FORM` container; exactly one `SSND` chunk; audio = the chunk's data after its 8-byte offset/blockSize fields plus `offset`; chunk sizes padded to even.
  - Anything else, or any size running past the end of the file: `{ kind: 'whole', reason }`.

- [ ] **Step 1: Write the failing test.** Fixtures made with ffmpeg in a temp dir (skip with a clear message if ffmpeg is missing, like the analysis scripts): a 3 s 440 Hz tone as MP3, FLAC, M4A (`-movflags +faststart` for `moov` first, and a second M4A without it for `moov` last), AIFF and WAV, each with ffmpeg-written title/artist and an embedded cover. Then:

```ts
for (const f of [mp3, flac, m4aFast, m4aLate, aiff]) {
  const before = await layoutOf(f);
  assert(before.kind === 'split', `${f} splits`);
  const sha = await hashSpan(f, before.audioStart, before.audioLength);
  const fp = await audioFingerprint(f);
  // retag in place through Booth's own writer, with a big comment so the tag block must grow
  await writeTags(f, { comment: 'x'.repeat(20_000), starred: true /* … made-up facts */ }, { destination: f });
  const after = await layoutOf(f) as Extract<Layout, { kind: 'split' }>;
  assert(await hashSpan(f, after.audioStart, after.audioLength) === sha, `${f}: retag leaves the audio bytes alone`);
  assert(await audioFingerprint(f) === fp, `${f}: fingerprint unchanged (sanity)`);
  // reassemble from the tag object + a separate audio file = the original, byte for byte
  const tobj = parseTagObject(await tagObject(f, after, sha));
  const audioOnly = join(tmp, 'audio.bin'); await writeSpan(f, after.audioStart, after.audioLength, audioOnly);
  await reassemble(tobj, audioOnly, join(tmp, 'out'));
  assert(sha256(readFileSync(join(tmp, 'out'))) === sha256(readFileSync(f)), `${f}: byte-identical`);
}
assert((await layoutOf(wav)).kind === 'whole', 'WAV is stored whole');
// MP3 with ID3v2 + APEv2 + ID3v1: build by appending a hand-made APE footer and a TAG block to the fixture
assertTailCovers(mp3WithApeAndV1);
// broken files fall back to whole instead of throwing
assert((await layoutOf(truncatedM4a)).kind === 'whole', 'mdat running past the end is whole');
assert((await layoutOf(twoMdat)).kind === 'whole', 'two mdat atoms is whole');
assert((await layoutOf(emptyFile)).kind === 'whole', 'empty file is whole');
// reassemble refuses an audio file that doesn't match
await assertRejects(() => reassemble(tobj, otherAudio, join(tmp, 'bad')), 'wrong audio refused');
// duplicates: a copy of the MP3 with different tags has the same audio sha and a different tag object
```

(Use whatever `writeTags` signature the tag writer actually exposes; the point is a real Booth write onto a temp copy.)

- [ ] **Step 2: Run it to see it fail**

Run: `bun verify scripts/verify-cloud-backup-split.ts`
Expected: import error for `split.ts`.

- [ ] **Step 3: Implement `split.ts`** to the parsing rules above, reading with `Bun.file(path).slice(a, b)`.

- [ ] **Step 4: Run it to see it pass**

Run: `bun verify scripts/verify-cloud-backup-split.ts`
Expected: `OK`.

- [ ] **Step 5: Measure on real files, read-only.** Write a throwaway probe in the scratchpad (not committed) that runs `layoutOf` over a deterministic spread of 300 real library files (paths from a `sqlite3 .backup` copy of the database, opened read-only; the files are only read) and prints counts by format and by `split`/`whole` reason. Record the counts (no names) in the commit message. Any format with more than 2% `whole` for a parse reason is a bug to fix before moving on.

- [ ] **Step 6: Commit**

```bash
git add src/lib/server/cloudBackup/split.ts scripts/verify-cloud-backup-split.ts
git commit -m "feat(cloud-backup): split music files into audio bytes and tag bytes, put back byte for byte (BOO-125)"
```

---

### Task 4: Docs

**Files:**
- Modify: `docs/CONTEXT.md` (file map entries for the new modules; a short "Cloud backup: format and key" subsection under the Booth Cloud sections with the decisions above in two or three bullets)

- [ ] **Step 1: Write the entries.** Plain language, the why, not the code. Include the measured split counts from Task 3.
- [ ] **Step 2: Commit**

```bash
git add docs/CONTEXT.md
git commit -m "docs(context): cloud backup's object format, names and recovery codes (BOO-125)"
```
