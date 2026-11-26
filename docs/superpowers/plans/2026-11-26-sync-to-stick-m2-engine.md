# Sync to stick, milestone 2: the sync engine — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Given a stick folder and a selection of playlists and folders, make the stick hold exactly that, as a classic rekordbox export with Booth's (or rekordbox's) analysis, copying only what changed and keeping the history the player wrote.

**Architecture:** Pure pieces (desired state from the library, a planner that diffs it against the record Booth keeps on the stick, FAT-safe paths) feed one engine that executes the plan in a fixed order: checks, copy audio, write analysis, rebuild the database with the player's history carried over and swapped in last, remove what's gone, update the record. A `stick` table in Booth's database remembers each stick's selection and what was on it at the last sync. A CLI drives it until milestone 3's screen exists.

**Tech Stack:** Bun, bun:sqlite, ffmpeg (conversion, artwork), the milestone 1 analysis store and ANLZ builder, the spike's PDB writer.

**Spec:** `docs/superpowers/specs/2026-11-24-sync-to-stick-design.md` (milestone 2, Failures, Testing). Read docs/CONTEXT.md "CDJ USB export" and "Booth's analysis in the app" first.

## Global Constraints

- Work on `main`; commit per task with "P-BOO-5" and the trailer `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Don't push.
- Never touch `~/.booth/booth.db`; copy it with `sqlite3 … ".backup …"`. Never write to a real stick: tests write to scratch folders only. Throwaway servers on port 5197 with all `BOOTH_*_PATH` in scratch and `BOOTH_NO_SYNC=1`; kill only your own PIDs.
- Run only the verify scripts this plan names.
- Players find analysis by hashing the audio path on the stick: a track's stick path must not change between syncs.
- The database (`export.pdb`) is rebuilt whole each sync, written beside the old one and renamed over it last. A stick pulled before that rename still has its previous, working set.
- Never run while rekordbox is running (check before starting and again before the database swap).
- Files outside Booth's own (plain folders, a taken-over stick's old rekordbox audio, the player's own analysis of tracks Booth didn't write, the player's settings files) are never deleted.
- Lossless formats a player may not play (FLAC, ALAC in .m4a, anything not MP3/AAC/WAV/AIFF) become AIFF; other unplayable formats become 320 kbps MP3. The library file is never touched.
- No cues, no key this milestone.

## Review Focus

- **The stick is pulled between copying and the database swap:** the stick still parses, and the player sees the previous set; the next sync finishes the job (a half-copied file is detected by size and redone). Test in Task 6.
- **The same file in two playlists, or two library tracks sharing one file:** copied once, one track row, appears in both playlists. Test in Task 3/6.
- **Names that FAT and exFAT can't hold** (`:`, `?`, trailing dots, 300-character titles, emoji, two tracks whose safe names collide): every path is legal, unique, and stable across syncs. Test in Task 2.
- **A history entry pointing at a track that was removed:** dropped, not left dangling; history for kept tracks still points at the right song after renumbering-free rebuilds. Test in Task 6.
- **A stick that rekordbox wrote to since Booth's last sync, or that has a rekordbox export Booth didn't make:** the sync stops with a takeover-needed result unless takeover was confirmed. Test in Task 6.

---

### Task 1: Read the player's history out of a stick database

**Files:** Create `src/lib/server/cdj/pdbRead.ts`; test `scripts/verify-pdb-read.ts`.

**Interfaces — Produces:**
```ts
export function readTableRows(pdb: Uint8Array, type: number): Uint8Array[]   // present rows only (presence flags), raw bytes
export interface HistoryEntry { trackId: number; playlistId: number; entryIndex: number; raw: Uint8Array }
export function readHistory(pdb: Uint8Array): { playlists: Uint8Array[]; entries: HistoryEntry[] }
export function historyEntryRow(e: { trackId: number; playlistId: number; entryIndex: number }): RowBuilder
```
Pages follow each table's chain from the header (first page, then `next_page` until the table's last page). On a data page, row group g (16 rows) sits at `PAGE_SIZE − g·0x24`; presence flags at `base − 4`, offsets at `base − 6 − 2s`; a row's bytes run from its heap offset to the next larger offset of any row on the page (deleted rows included), or to `used_size` (u16 at 0x1e). History entry rows are three little-endian u32s: track id, playlist id, entry index.

- [ ] Test (fail first): build a database with `buildDatabase` holding two history playlists and three history entries (`rawRow` / `historyEntryRow`); `readHistory` returns them; a page with a deleted row (flip a presence bit in the bytes) skips it; when given a path argument (`bun scripts/verify-pdb-read.ts <export.pdb>`), also reads it and prints counts — run it against `~/.booth/stick-backups/SCHTICK2-2026-10-13/files/PIONEER/rekordbox/export.pdb` (read-only) and expect 9 history playlists and the 8 entries of HISTORY 009 that rekordcrate shows.
- [ ] Implement; run; `bun check`; commit `feat(cdj): read the history a player wrote into a stick's database (P-BOO-5)`.

### Task 2: Stick paths and the record Booth keeps on the stick

**Files:** Create `src/lib/server/stick/paths.ts`, `src/lib/server/stick/record.ts`; test `scripts/verify-stick-record.ts`.

**Interfaces — Produces:**
```ts
// paths.ts
export function safeSegment(s: string, max = 80): string   // FAT/exFAT-legal: strips control chars and \/:*?"<>|, trims trailing dots/spaces, NFC, caps UTF-16 length, never empty ("Unknown")
export function stickPathFor(t: { artist: string; album: string | null; fileName: string }, taken: Set<string>): string
  // "/Contents/<artist>/<album>/<file>", case-insensitively unique: "name (2).ext" on collision; adds the result to `taken`
// record.ts — PIONEER/booth/stick.json
export interface StickTrack {
  fileId: string;            // audio_file id in the library
  stickTrackId: number;      // the track's row id in export.pdb; never reused while the record lives
  usbPath: string;
  size: number;              // bytes of the stick copy
  source: { path: string; size: number; mtimeMs: number };
  converted: 'aiff' | 'mp3' | null;
  analysisKey: string;       // what analysis it carries (see Task 5); a change means rewrite analysis only
  anlz: { folder: string; stem: string };
  artworkId: number;         // 0 when none
}
export interface StickRecord { version: 1; stickId: string; writtenAt: string; pdbSha1: string | null; nextTrackId: number; tracks: StickTrack[]; artwork: { id: number; hash: string }[] }
export function readRecord(root: string): StickRecord | null   // null when absent or unreadable
export function writeRecord(root: string, r: StickRecord): void // temp file + rename
export function sha1File(path: string): string | null
```
- [ ] Test (fail first): `safeSegment` on `AC/DC: Live?`, `...`, a 300-char title, `Café` decomposed vs composed (same result), emoji; two tracks whose safe names collide get `x.mp3` and `x (2).mp3`; a record round-trips; a corrupt `stick.json` reads as null.
- [ ] Implement; run; commit `feat(stick): FAT-safe stick paths and the record Booth keeps on a stick (P-BOO-5)`.

### Task 3: What the stick should hold

**Files:** Create `src/lib/server/stick/desired.ts`; test `scripts/verify-stick-desired.ts`.

**Interfaces — Consumes:** `getPlaylist` (`library/playlists.ts`: smart playlists resolve to current tracks; gigs give sections), `listFolders`, the `playlist` table's `folder_id`.
**Produces:**
```ts
export interface StickSelection { folderIds: string[]; playlistIds: string[] }
export interface DesiredTrack { trackId: string; fileId: string; path: string; title: string; artist: string; album: string | null; year: number | null; genre: string | null; durationMs: number | null; trackNumber: number | null }
export type DesiredNode =
  | { kind: 'folder'; name: string; children: DesiredNode[] }
  | { kind: 'playlist'; name: string; fileIds: string[] };
export interface DesiredState { tree: DesiredNode[]; tracks: Map<string, DesiredTrack>; /* by fileId */ skipped: { label: string; reason: 'no file' | 'missing' }[]; playlistKeys: Record<string, string> /* playlist id → content hash, for "behind" */ }
export function desiredState(db: Database, sel: StickSelection): DesiredState
```
Rules: a ticked folder includes everything under it now (sub-folders and playlists, recursively); a ticked playlist outside ticked folders appears at the top level; the stick tree mirrors Booth's folder tree for what's included (empty folders dropped). A gig becomes a folder named after it: one playlist per non-empty section in order (Unsorted only when it has tracks), then a playlist named after the gig with the whole set in order. A track's file is its local `source_link` → `audio_file` (present, on disk); without one it's skipped with a reason. One file in two playlists (or two tracks on one file) is one `DesiredTrack`. `playlistKeys` hashes each included playlist's name + ordered file ids + folder path.
- [ ] Test (fail first): in-memory DB with migrations, a folder tree (A/B), plain playlists in each, a smart playlist, a gig with two sections and an empty Unsorted, a Discogs-only track, a track whose file is missing on disk, and one file used by two playlists. Assert the tree shape and names, that the shared file appears once in `tracks`, the skipped list, and that changing a playlist's order changes only its key.
- [ ] Implement; run; commit `feat(stick): what a stick should hold, from ticked folders and playlists (P-BOO-5)`.

### Task 4: The sync planner

**Files:** Create `src/lib/server/stick/plan.ts`; test `scripts/verify-stick-plan.ts`.

**Interfaces — Produces:**
```ts
export interface PlannedTrack { fileId: string; desired: DesiredTrack; usbPath: string; stickTrackId: number; convert: 'aiff' | 'mp3' | null; analysisKey: string }
export interface SyncPlan {
  copy: PlannedTrack[];          // new, or source changed, or stick copy wrong size (half-copied)
  reanalyse: PlannedTrack[];     // audio fine, analysisKey differs
  keep: PlannedTrack[];
  remove: StickTrack[];          // in the record, not desired
  bytesToCopy: number; bytesFreed: number;
  conversions: number;
}
export function conversionFor(path: string, codec: string | null): 'aiff' | 'mp3' | null  // mp3/aac(m4a)/wav/aiff → null; flac/alac → 'aiff'; else 'mp3'
export function planSync(record: StickRecord | null, desired: DesiredState, opts: {
  analysisKeyFor: (fileId: string) => string;
  codecOf: (path: string) => string | null;          // ffprobe codec_name
  stickSize: (usbPath: string) => number | null;     // current size on the stick, null if absent
  sourceStat: (path: string) => { size: number; mtimeMs: number };
}): SyncPlan
```
Kept tracks keep their `usbPath` and `stickTrackId`; new ones get `stickPathFor` (avoiding every path in the record) and `record.nextTrackId++`. A converted track's stick extension is `.aif` or `.mp3`.
- [ ] Test (fail first): fresh stick → all copy; second plan with nothing changed → all keep; one source touched → that one copies with the same path and id; one playlist dropped → its tracks not used elsewhere are removed, a shared one is kept; analysis key changed → reanalyse only; stick copy truncated → copy; a `.flac` plans `aiff` with an `.aif` path.
- [ ] Implement; run; commit `feat(stick): plan a sync as the difference from what the stick holds (P-BOO-5)`.

### Task 5: A track's files for the stick: audio and analysis

**Files:** Create `src/lib/server/stick/trackFiles.ts`; test `scripts/verify-stick-trackfiles.ts`.

**Interfaces — Consumes:** `loadAnalysis` (milestone 1), `beatsFromStored`, `buildAnalysisFiles`, `vbrIndex`, `withPath` + `indexLocalAnalysis` (rekordbox's files), `bpmSource()`.
**Produces:**
```ts
export function analysisKeyFor(db: Database, fileId: string, path: string, rbIndex: Map<string, LocalAnalysis[]>): string
  // 'rekordbox:<anlz dir>:<DAT mtime>' when the setting is rekordbox and rekordbox has a unique analysis for the file name;
  // 'booth:<version>:<analysed_at>' when Booth has analysed it; 'none' otherwise
export async function copyAudio(src: string, dest: string, convert: 'aiff' | 'mp3' | null): Promise<void>
  // copy to dest + '.part', then rename; ffmpeg for conversions (-map_metadata 0, AIFF: -c:a pcm_s16be -write_id3v2 1; MP3: -c:a libmp3lame -b:a 320k -id3v2_version 3), keeping embedded artwork where the container allows
export function analysisFiles(db: Database, t: PlannedTrack, stickFile: string, rbIndex: Map<string, LocalAnalysis[]>): { dat: Uint8Array; ext: Uint8Array; tempoCenti: number } | null
  // rekordbox key → rekordbox's DAT/EXT with PPTH rewritten; booth key → built from the stored grid and waveforms, PVBR from the stick file; 'none' → null
```
- [ ] Test (fail first): generate a 20 s sine MP3 and FLAC with ffmpeg into scratch; FLAC converts to an AIFF ffprobe reads as `pcm_s16be` with the title tag kept; a copy leaves no `.part`; with a stored Booth analysis row + waveform file for the MP3's file id, `analysisFiles` returns files whose PPTH is the stick path and whose PQTZ tempo equals the stored BPM; with no analysis, null.
- [ ] Implement; run; commit `feat(stick): a track's audio and analysis files for the stick (P-BOO-5)`.

### Task 6: The engine

**Files:** Create `src/lib/server/stick/engine.ts`; test `scripts/verify-stick-engine.ts`.

**Interfaces — Produces:**
```ts
export type SyncProblem =
  | { kind: 'rekordbox-running' } | { kind: 'not-writable' } | { kind: 'no-space'; needed: number; free: number }
  | { kind: 'too-big'; files: string[] } | { kind: 'takeover-needed'; reason: 'rekordbox-export' | 'rekordbox-changed' };
export interface SyncProgress { phase: 'checking' | 'copying' | 'analysis' | 'database' | 'cleaning' | 'done'; done: number; total: number; current?: string }
export interface SyncResult { ok: true; copied: number; reanalysed: number; removed: number; kept: number; skipped: DesiredState['skipped']; failed: { label: string; reason: string }[]; playlistKeys: Record<string, string> }
export async function syncStick(db: Database, root: string, sel: StickSelection, opts?: {
  confirmTakeover?: boolean; onProgress?: (p: SyncProgress) => void; signal?: AbortSignal;
  rekordboxRunning?: () => boolean;   // default: pgrep -x rekordbox
  freeBytes?: (root: string) => number; // default: statfs
}): Promise<SyncResult | { ok: false; problem: SyncProblem }>
```
Order (spec): checks → copy (each to `.part`, renamed) → analysis files into `anlzFolder(usbPath)` with `AnlzSlots`-style stems (stems come from the record for kept tracks) → build `export.pdb` (track rows from `DesiredTrack` + stick facts, artists/albums/genres/artwork, playlist tree from `DesiredNode`, the player's history playlists and the entries whose track ids are still on the stick, `STATIC_ROWS`) and `exportExt.pdb`, write both as `.tmp`, re-check rekordbox, rename → remove dropped tracks' audio and analysis → write the record (with the new database's sha1). Artwork: embedded picture thumbnails, reused when the record has the same hash. A track whose analysis is `none` goes on with no analysis files (players analyse it themselves) and is listed in `failed` only if decoding failed. Takeover: `export.pdb` exists and (no record, or record `pdbSha1` ≠ current sha1) → `takeover-needed` unless confirmed. FAT32 (`statfs` type or `diskutil info` when available) refuses files over 4 GB.
- [ ] Tests (fail first), on a scratch "stick" folder with a scratch library DB (in-memory, migrations, generated sine files, stored Booth analysis rows):
  - first sync writes audio, analysis, both databases and the record; `scripts/cdj-validate.sh` passes on it;
  - second sync with nothing changed copies nothing (audio mtimes unchanged) and the database lists the same track ids;
  - drop a playlist → its unshared tracks' audio and analysis files are gone, a plain folder planted on the stick (`Music/x.mp3`) and a planted `PIONEER/USBANLZ/P999/ABC/ANLZ0000.DAT` not in the record survive;
  - plant history (rewrite `export.pdb` with two history entries, one for a kept track id, one for the removed track's id) → after a sync, `readHistory` shows the kept entry only, still pointing at the same track id;
  - abort via `signal` after the first copy → the stick still parses with the previous set; the next sync completes;
  - `rekordboxRunning: () => true` → `rekordbox-running`, nothing written; a stick with an `export.pdb` and no record → `takeover-needed`; with `confirmTakeover` it syncs; then modify `export.pdb` bytes → `takeover-needed` with reason `rekordbox-changed`;
  - `freeBytes: () => 0` → `no-space`.
- [ ] Implement; run all; commit `feat(stick): sync a stick: copy what changed, keep the player's history (P-BOO-5)`.

### Task 7: Sticks in Booth's database, the CLI, and stick files first in the analysis queue

**Files:** Create `src/lib/server/db/migrations/032_sticks.sql`, `src/lib/server/stick/sticks.ts`, `scripts/sync-stick.ts`; modify `src/hooks.server.ts` (register the queue's priority provider); test `scripts/verify-sticks.ts`.

**Interfaces — Produces:**
```sql
CREATE TABLE stick (
  id TEXT PRIMARY KEY,                -- the stickId in the stick's record
  name TEXT NOT NULL,
  selection TEXT NOT NULL DEFAULT '{"folderIds":[],"playlistIds":[]}',
  last_synced_at TEXT, last_playlist_keys TEXT, last_result TEXT,
  ignored INTEGER NOT NULL DEFAULT 0,  -- "Not a DJ stick" (milestone 3 uses it for volumes too)
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE ignored_volume (volume_uuid TEXT PRIMARY KEY);
```
```ts
export interface Stick { id: string; name: string; selection: StickSelection; lastSyncedAt: string | null; lastPlaylistKeys: Record<string, string> | null; lastResult: unknown }
export function listSticks(db): Stick[]; export function getStick(db, id): Stick | null
export function createStick(db, name: string, id?: string): Stick; export function renameStick(db, id, name): void
export function setSelection(db, id, sel: StickSelection): void; export function deleteStick(db, id): void
export function recordSync(db, id, result: SyncResult): void
export function behindBy(db, s: Stick): { playlists: number; changed: string[] }  // playlists whose current key differs from last synced, plus added/removed ones
export function stickPriorityFiles(db): string[]  // file ids of every stick's desired tracks
```
CLI: `bun scripts/sync-stick.ts --root DIR [--name NAME] [--playlist NAME ...] [--folder NAME ...] [--confirm-takeover] [--db PATH]` prints progress and the result; refuses a root under `/Volumes` unless `--real-stick` is given (so tests can't hit a real stick by accident).
- [ ] Test (fail first): create/rename/select/delete; `behindBy` after a sync is 0; after reordering one playlist 1; after adding a playlist to a ticked folder 1; `stickPriorityFiles` returns the desired file ids.
- [ ] Implement; run; `bun check`; run the CLI against a scratch folder with a DB copy and two of Luke's playlists, then `scripts/cdj-validate.sh` on it; update docs/CONTEXT.md (new "Sync to stick: the engine" section: record format, order of operations, history carry-over, takeover detection, conversions); commit `feat(stick): remember sticks, a CLI to sync one, stick tracks analysed first (P-BOO-5)`.
