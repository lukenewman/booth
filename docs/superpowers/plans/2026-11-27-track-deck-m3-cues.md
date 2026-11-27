# Track deck, milestone 3: cues and readiness — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** From the open deck you can set, jump to, rename, recolour, move and delete hot cues A–H and memory cues. Booth's cues are stored per audio file, win over rekordbox's from the first edit, go onto the stick, and are written into managed files with the grid edit. Every track in a gig, playlist or stick shows whether it's ready (grid trusted, at least one cue, or marked ready), and those lists filter to "needs prep".

**Architecture:** Two new per-audio-file tables beside `grid_edit` (Booth's cue set, the ready mark), found by file id or audio fingerprint through one shared lookup, which `grid_edit` moves onto too. A pure readiness rule, shared by server and client, is fed by one server function that reads the edit, analysis, cues and mark per file; track rows and the deck response carry its answer. Cue editing is pure maths on the client, applied at once and saved after a pause, with the grid edit's undo extended to cues. The stick writer and the managed-file tag writer read the same tables.

**Tech Stack:** SvelteKit + Svelte 5 runes, bun:sqlite, taglib-wasm (existing tag writer). Verification: house-style `scripts/verify-*.ts` scripts and headless Chrome over raw CDP.

**Spec:** `docs/superpowers/specs/2026-11-26-track-deck-design.md` (milestone 3, plus "Failures"). Read it, then docs/CONTEXT.md's "Track deck" and "Track deck: fixing the grid" sections (the three clocks), "Sync to stick: the engine" (cues on the stick) and the "Managed files" part of "Takeover" (owned writes).

## Decisions this plan makes (not in the spec)

- **Booth's cues are stored on the decoded-audio clock (clock 1), like grid edits.** You place them against the waveform, which is clock 1. rekordbox's cues are on rekordbox's clock; the first edit copies the cues *as the deck shows them* (already shifted onto clock 1 by the deck route), so the copy-over is the client's shown list, no server conversion. Only the stick writer adds the shift back.
- **A cue set is stored whole** (a JSON list per file), not per cue. The client sends the full list on each save. An empty set is a real state: you deleted every cue, Booth owns that, and rekordbox's don't come back. Undoing the very first edit deletes the set (rekordbox's show again), which is the only use of the cue route's DELETE.
- **Memory cues have no colour** in Booth (the XDJ-700 draws none, and the writer only puts colour on hot cues). Memory cues: rename, move to playhead, delete. Hot cues add recolour.
- **New hot cues have no colour** ("no colour" goes out as rekordbox does, code 0 with green bytes). The recolour menu offers rekordbox's 16 hot cue colours, kept in one shared palette module that the stick writer imports too.
- **Snapping:** a new cue snaps to the nearest beat of the shown grid; with Shift held (click or key) it goes exactly at the playhead. With no grid it always goes at the playhead. "Move to playhead" snaps the same way (Shift-click it for exact).
- **Readiness rule:** `analysing` when the file isn't analysed yet; `gridUnsure` exactly as the deck says it today (Booth's grid shown, confidence known and below 0.35); `noGrid` when no grid is shown at all and it isn't analysing (no steady beat, mix, failed, no beat tracker); `noCues` when the cue count shown is 0. `ready` = marked, or none of the four. A track with no audio file has no readiness (no marker, never in "needs prep").
- **The ready mark is cleared when the file changes on disk** (the local scan sees a new size or mtime and re-reads it) — by file id and by its previous fingerprint, so a copy can't bring it back. Booth's own tag writes refresh the file row, so they never look like a change. A takeover copy finds the mark by fingerprint, like edits.
- **Markers show in gig, playlist and stick lists only,** not the library list, where nearly every track would read "no cues". The stick page gets a "Needs prep (N)" list of the stick's tracks, since it has no track list today.
- **Managed files carry one Booth field, `BOOTH_DECK`:** compact JSON with the grid edit and Booth's cue set (times on clock 1, file-relative, so the tag is right for the file it's in). It's compared by the startup check like every other Booth field, so existing managed copies with grid edits get written on the next start.
- **Read back from tags only where the database knows nothing about that audio** (no grid edit and no cue set for its file id or fingerprint), and never while the track has a tag write waiting. The database stays the truth; the tag is the rebuild path.
- **BOO-157 items folded in** because this milestone rewrites the same code: no flush on page hide, the first burst after a track switch getting no undo step, two saves in flight showing an older state, ⌘Z in the BPM field, edits saved before the file was fingerprinted, and the missing rekordbox-setting stick fixture. The ½/×2 drift stays in BOO-157.

## Global Constraints

- Work on `main`. Commit after each task with "BOO-145" in the subject and the trailer `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Don't push.
- Never touch `~/.booth/booth.db` in tests or scripts. Copy it with `sqlite3 ~/.booth/booth.db ".backup '<scratch>/booth.db'"` (never `cp`: WAL).
- Throwaway servers run on port 5197 with `BOOTH_DB_PATH`, `BOOTH_SETTINGS_PATH`, `BOOTH_BACKUP_PATH`, `BOOTH_RECORDINGS_PATH`, `BOOTH_ANALYSIS_PATH` pointed into scratch, plus `BOOTH_NO_SYNC=1`. Kill only that server's PID, never a broad pkill (Luke's `bun dev` on 5173 must survive). Luke's `bun dev` hot-reloads edited code onto the real DB: migration 035 runs there the moment it's saved (it only adds two tables, fine). Task 5 makes the startup check write `BOOTH_DECK` into managed copies that have grid edits, on Luke's next server start; tell him when committing Task 5.
- Run only the verify scripts this plan names (`bun verify scripts/<name>.ts`). Never loop over `scripts/verify-*`. Never write test cleanups that delete "all X": restore exact ids.
- No new npm dependencies.
- Cue and edit times are stored on the decoded-audio clock with no shift in them. Only the stick writer adds a shift; only the deck route subtracts one, and only from rekordbox's grid and cues.
- Precedence for cues, everywhere (deck, readiness, stick): **Booth's cue set for the file if one exists (even empty), else rekordbox's cues for the track.**
- Per audio file, no foreign keys; found by file id, else by fingerprint; a row whose fingerprint differs from the file's is ignored; saving drops other files' rows for the same fingerprint.
- Laptop only. Booth Cloud reads the new tables if its snapshot has them and ignores them otherwise (guarded with try/catch, like `grid_edit`). Readiness code reachable from `queries.ts` must stay cloud-safe: pure SQL, no `node:fs`, no subprocesses. Check with `bun verify scripts/verify-cloud-safe-imports.ts`.
- Copy in the UI is plain and short, sentence case, no exclamation marks. "Mark ready", "Ready", "Grid unsure", "No cues", "No grid", "Analysing…", "Needs prep (N)".

## Review Focus

1. **A cue edit on a file that's also a managed copy's original (or the other way round)** must show the same cues on both, and saving on one drops the other's set. Test in Task 1 (fingerprint lookup).
2. **Undoing the first cue edit** must bring rekordbox's cues back, not leave an empty Booth set. Test in Task 7.
3. **A rekordbox import after a Booth cue edit** must not change what the deck or the stick shows. Test in Task 2 (deck) and Task 4 (stick key unchanged when the facet changes).
4. **Clearing a grid edit or deleting every cue on a managed file, then a sync before the tag write lands,** must not resurrect them from the tag. Test in Task 5 (restore skips tracks with a pending owned write).
5. **Keys 1–8 and M while typing** (a cue name, the BPM field, search) must type, not set cues. Test in Task 8's CDP run.

---

### Task 1: Per-audio storage for cue sets and ready marks

One lookup for "this file's row, by id or by fingerprint", used by grid edits (moved onto it unchanged), Booth's cue sets and ready marks. Plus the fingerprint backfill from BOO-157.

**Files:**
- Create: `src/lib/server/db/migrations/035_cues_ready.sql`
- Create: `src/lib/server/grid/perAudio.ts`
- Create: `src/lib/server/grid/cues.ts`
- Create: `src/lib/server/grid/ready.ts`
- Modify: `src/lib/server/grid/edits.ts` (use perAudio; add `tracksPlaying`)
- Modify: `src/lib/server/library/fileList.ts` (`writeJob`: backfill fingerprints, clear the ready mark on change)
- Test: `scripts/verify-deck-cues-store.ts`; re-run `scripts/verify-grid-edits.ts`, `scripts/verify-file-list.ts`

**Interfaces:**
- Produces:
  - `type PerAudioTable = 'grid_edit' | 'cue_set' | 'ready_mark'`
  - `rowsByAudio<R extends { file_id: string; fingerprint: string | null }>(db, table: PerAudioTable, files: AudioRef[]): Map<string, R>` (key: the asked file's id)
  - `saveByAudio(db, table, file: AudioRef, cols: Record<string, string | number | null>): void`
  - `clearByAudio(db, table, file: AudioRef): void`
  - `backfillFingerprint(db, fileId: string, fingerprint: string): void`
  - `type AudioRef = { id: string; fingerprint: string | null }` (exported from perAudio.ts)
  - `boothCuesFor(db, files: AudioRef[]): Map<string, DeckCue[]>`, `boothCueSetFor(db, file): DeckCue[] | null`, `saveBoothCues(db, file, cues: DeckCue[])`, `clearBoothCues(db, file)`
  - `readyMarksFor(db, files: AudioRef[]): Set<string>` (file ids), `markReady(db, file)`, `clearReady(db, file)`
  - `tracksPlaying(db, fileId: string): string[]` (in edits.ts)

- [ ] **Step 1: Write the failing test**

```ts
// scripts/verify-deck-cues-store.ts
// Booth's cue sets and ready marks per audio file: found by id, else by fingerprint; ignored when the audio changed.
import { Database } from 'bun:sqlite';
import { runMigrations } from '../src/lib/server/db/migrate';
import { collate } from '../src/lib/server/library/collate';
import { boothCueSetFor, boothCuesFor, clearBoothCues, saveBoothCues } from '../src/lib/server/grid/cues';
import { clearReady, markReady, readyMarksFor } from '../src/lib/server/grid/ready';
import { backfillFingerprint } from '../src/lib/server/grid/perAudio';
import { gridEditFor, saveGridEdit, tracksPlaying } from '../src/lib/server/grid/edits';
import type { DeckCue } from '../src/lib/deck/types';

let failures = 0;
const assert = (c: boolean, m: string) => (c ? console.log('ok:', m) : (console.error('FAIL:', m), failures++));

const db = new Database(':memory:');
db.exec('PRAGMA foreign_keys = ON');
runMigrations(db);
collate(db, 'local', {
	releases: [{ externalId: 'alb', title: 'Album', artist: 'Artist', year: 2020 }],
	tracks: [{ externalId: 'f-one', title: 'one', artist: 'Artist', album: 'Album', position: '1', filePath: '/m/one.mp3', releaseExternalId: 'alb' }],
});
db.prepare(`INSERT INTO audio_file (id, path, fingerprint) VALUES ('f-one', '/m/one.mp3', 'fp1'), ('f-copy', '/booth/one.mp3', 'fp1'), ('f-new', '/m/new.mp3', NULL)`).run();
const trackId = (db.prepare(`SELECT id FROM track`).get() as { id: string }).id;

const cues: DeckCue[] = [
	{ num: 0, ms: 1000, name: 'Intro', rgb: [48, 90, 255] },
	{ num: -1, ms: 64000.5, name: '', rgb: null },
];
const one = { id: 'f-one', fingerprint: 'fp1' };
const copy = { id: 'f-copy', fingerprint: 'fp1' };

assert(boothCueSetFor(db, one) === null, 'no set until an edit');
saveBoothCues(db, one, cues);
assert(JSON.stringify(boothCueSetFor(db, one)) === JSON.stringify(cues), 'round trip');
assert(JSON.stringify(boothCueSetFor(db, copy)) === JSON.stringify(cues), 'a copy (same audio) finds it by fingerprint');
saveBoothCues(db, copy, []);
assert(boothCueSetFor(db, copy)?.length === 0, 'an empty set is a set');
assert(boothCueSetFor(db, one)?.length === 0, "saving on the copy drops the original's set");
assert(boothCueSetFor(db, { id: 'f-one', fingerprint: 'fpOther' }) === null, 'different audio ignores it');
assert(boothCuesFor(db, [one, { id: 'f-new', fingerprint: null }]).size === 1, 'batch: only files with a set');
clearBoothCues(db, one);
assert(boothCueSetFor(db, copy) === null, 'clear removes sets found by fingerprint too');

// Ready marks follow the same rules.
markReady(db, one);
assert(readyMarksFor(db, [one, copy]).size === 2, 'mark found by id and by fingerprint');
clearReady(db, copy);
assert(readyMarksFor(db, [one]).size === 0, 'clear removes it for the same audio everywhere');

// Grid edits still behave (moved onto the shared lookup).
saveGridEdit(db, one, { tempoCenti: 12000, firstBeatMs: 10, firstBeatInBar: 1 }, 'edited', 'booth');
assert(gridEditFor(db, copy)?.tempoCenti === 12000, 'grid edit still found by fingerprint');

// An edit saved before the file was fingerprinted gets the fingerprint when the scan reads it (BOO-157).
const fresh = { id: 'f-new', fingerprint: null };
saveBoothCues(db, fresh, cues);
markReady(db, fresh);
saveGridEdit(db, fresh, { tempoCenti: 12800, firstBeatMs: 0, firstBeatInBar: 1 }, 'edited', 'booth');
backfillFingerprint(db, 'f-new', 'fpN');
db.prepare(`INSERT INTO audio_file (id, path, fingerprint) VALUES ('f-new-copy', '/booth/new.mp3', 'fpN')`).run();
const newCopy = { id: 'f-new-copy', fingerprint: 'fpN' };
assert(boothCueSetFor(db, newCopy)?.length === 2 && readyMarksFor(db, [newCopy]).size === 1 && gridEditFor(db, newCopy)?.tempoCenti === 12800, 'backfilled rows follow a copy');

// Which tracks play a file: the linked track, and any whose file_path key points at it.
assert(tracksPlaying(db, 'f-one').includes(trackId), 'tracksPlaying finds the linked track');

if (failures) { console.error(`${failures} failed`); process.exit(1); }
console.log('all ok');
```

- [ ] **Step 2: Run it to verify it fails**

Run: `bun verify scripts/verify-deck-cues-store.ts`
Expected: FAIL to import `../src/lib/server/grid/cues`.

- [ ] **Step 3: Write the migration**

```sql
-- src/lib/server/db/migrations/035_cues_ready.sql
-- Booth's cues for an audio file (BOO-145 milestone 3): the whole set as JSON,
-- [{ num: 0-7 hot A-H or -1 memory, ms, name, rgb: [r,g,b] | null }]. Times on
-- the decoded-audio clock, like grid_edit; the stick writer adds the shift.
-- An empty set is a real state (every cue deleted): rekordbox's don't come back.
-- No foreign key: found by fingerprint after a takeover, like grid_edit.
CREATE TABLE cue_set (
  file_id     TEXT PRIMARY KEY,
  fingerprint TEXT,
  cues        TEXT NOT NULL,
  edited_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX cue_set_fingerprint ON cue_set(fingerprint);

-- "Mark ready": you say this file is gig-ready whatever Booth thinks. Cleared
-- when the file changes on disk.
CREATE TABLE ready_mark (
  file_id     TEXT PRIMARY KEY,
  fingerprint TEXT,
  edited_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX ready_mark_fingerprint ON ready_mark(fingerprint);
```

(Both tables use `edited_at` so the shared lookup orders all three tables the same way.)

- [ ] **Step 4: Write the shared lookup**

```ts
// src/lib/server/grid/perAudio.ts
/**
 * Rows kept per audio file (grid edits, Booth's cue sets, ready marks): found by
 * the file's id, else by its audio fingerprint, so a copy Booth made of the file
 * finds them after the original row goes. A row whose fingerprint differs from the
 * file's is ignored: the audio changed and its times would point at the wrong music.
 * One row per piece of audio: saving drops other files' rows with the same
 * fingerprint. Pure SQL (cloud-safe); a Booth Cloud snapshot from an older desktop
 * may lack the tables, so reads are guarded.
 */
import type { Database } from 'bun:sqlite';

export type PerAudioTable = 'grid_edit' | 'cue_set' | 'ready_mark';
export interface AudioRef { id: string; fingerprint: string | null }
type Base = { file_id: string; fingerprint: string | null };

const marks = (n: number) => Array(n).fill('?').join(',');
const sameAudio = (row: string | null, file: string | null) => row == null || file == null || row === file;
const NOW = `strftime('%Y-%m-%dT%H:%M:%fZ','now')`;

export function rowsByAudio<R extends Base>(db: Database, table: PerAudioTable, files: AudioRef[]): Map<string, R> {
	const out = new Map<string, R>();
	if (!files.length) return out;
	try {
		const direct = db.prepare(`SELECT * FROM ${table} WHERE file_id IN (${marks(files.length)})`).all(...files.map((f) => f.id)) as R[];
		const byId = new Map(direct.map((r) => [r.file_id, r]));
		const fps = [...new Set(files.map((f) => f.fingerprint).filter((x): x is string => !!x))];
		const byFp = new Map<string, R>();
		if (fps.length) {
			const rows = db.prepare(`SELECT * FROM ${table} WHERE fingerprint IN (${marks(fps.length)}) ORDER BY edited_at`).all(...fps) as R[];
			for (const r of rows) byFp.set(r.fingerprint!, r); // newest wins
		}
		for (const f of files) {
			const d = byId.get(f.id);
			if (d && sameAudio(d.fingerprint, f.fingerprint)) out.set(f.id, d);
			else if (f.fingerprint && byFp.has(f.fingerprint)) out.set(f.id, byFp.get(f.fingerprint)!);
		}
	} catch {
		// No such table (an older snapshot): nothing kept.
	}
	return out;
}

export function saveByAudio(db: Database, table: PerAudioTable, file: AudioRef, cols: Record<string, string | number | null>): void {
	if (file.fingerprint) db.prepare(`DELETE FROM ${table} WHERE fingerprint = ? AND file_id != ?`).run(file.fingerprint, file.id);
	const names = Object.keys(cols);
	const columns = ['file_id', 'fingerprint', ...names, 'edited_at'];
	const values = ['?', '?', ...names.map(() => '?'), NOW];
	const updates = ['fingerprint', ...names, 'edited_at'].map((n) => `${n} = excluded.${n}`);
	db.prepare(`INSERT INTO ${table} (${columns.join(', ')}) VALUES (${values.join(', ')}) ON CONFLICT (file_id) DO UPDATE SET ${updates.join(', ')}`)
		.run(file.id, file.fingerprint, ...names.map((n) => cols[n]));
}

/** Removes the file's row and any row it would find by fingerprint, so a cleared one can't come back through another copy. */
export function clearByAudio(db: Database, table: PerAudioTable, file: AudioRef): void {
	db.prepare(`DELETE FROM ${table} WHERE file_id = ? OR (? IS NOT NULL AND fingerprint = ?)`).run(file.id, file.fingerprint, file.fingerprint);
}

/** A row saved before its file was fingerprinted takes the fingerprint once the scan reads it, so it can follow a takeover. */
export function backfillFingerprint(db: Database, fileId: string, fingerprint: string): void {
	for (const t of ['grid_edit', 'cue_set', 'ready_mark'] as const) {
		try {
			db.prepare(`UPDATE ${t} SET fingerprint = ? WHERE file_id = ? AND fingerprint IS NULL`).run(fingerprint, fileId);
		} catch {
			// Table not there yet (a hot-reloaded server before its migration).
		}
	}
}
```

(`cols` may be empty: a ready mark has no columns of its own.)

- [ ] **Step 5: Move grid edits onto it, add `tracksPlaying`**

In `src/lib/server/grid/edits.ts`: delete the local `sameAudio`, and replace `gridEditsFor`, `saveGridEdit`, `clearGridEdit` bodies:

```ts
import { clearByAudio, rowsByAudio, saveByAudio } from './perAudio';

export function gridEditsFor(db: Database, files: Pick<PlayingFile, 'id' | 'fingerprint'>[]): Map<string, StoredGridEdit> {
	const out = new Map<string, StoredGridEdit>();
	for (const [id, r] of rowsByAudio<Row>(db, 'grid_edit', files)) out.set(id, toEdit(r));
	return out;
}

/** One edit per piece of audio: saving drops other files' edits for the same fingerprint, so an older one can't win back (say, when a takeover is undone). */
export function saveGridEdit(db: Database, file: Pick<PlayingFile, 'id' | 'fingerprint'>, spec: GridSpec, kind: GridEditKind, base: StoredGridEdit['base']): void {
	saveByAudio(db, 'grid_edit', file, { tempo_centi: spec.tempoCenti, first_beat_ms: spec.firstBeatMs, first_beat_in_bar: spec.firstBeatInBar, kind, base });
}

export function clearGridEdit(db: Database, file: Pick<PlayingFile, 'id' | 'fingerprint'>): void {
	clearByAudio(db, 'grid_edit', file);
}

/** The tracks that play this file (linked, or pointed at it by their file_path key): the ones whose managed copies get rewritten after an edit. */
export function tracksPlaying(db: Database, fileId: string): string[] {
	return (db
		.prepare(
			`SELECT entity_id AS id FROM source_link WHERE entity_kind = 'track' AND source = 'local' AND external_id = ?
			 UNION SELECT mk.entity_id FROM match_key mk JOIN audio_file f ON f.path = mk.key_value
			  WHERE mk.entity_kind = 'track' AND mk.key_type = 'file_path' AND f.id = ?`,
		)
		.all(fileId, fileId) as { id: string }[]).map((r) => r.id);
}
```

Update the module comment to say the per-audio rules live in perAudio.ts.

- [ ] **Step 6: Write the cue and ready modules**

```ts
// src/lib/server/grid/cues.ts
/**
 * Booth's cues per audio file: the whole set, on the decoded-audio clock. Once a
 * file has a set (even an empty one) it is what the deck, readiness and the stick
 * use, and a rekordbox import never touches it. rekordbox's cues stay in the
 * track's facets. Pure SQL (cloud-safe).
 */
import type { Database } from 'bun:sqlite';
import type { DeckCue } from '$lib/deck/types';
import type { Cue } from '../cdj/cues';
import { clearByAudio, rowsByAudio, saveByAudio, type AudioRef } from './perAudio';

interface Row { file_id: string; fingerprint: string | null; cues: string }

const parse = (s: string): DeckCue[] => {
	try {
		const v = JSON.parse(s);
		return Array.isArray(v) ? v : [];
	} catch {
		return [];
	}
};

export function boothCuesFor(db: Database, files: AudioRef[]): Map<string, DeckCue[]> {
	const out = new Map<string, DeckCue[]>();
	for (const [id, r] of rowsByAudio<Row>(db, 'cue_set', files)) out.set(id, parse(r.cues));
	return out;
}

export const boothCueSetFor = (db: Database, file: AudioRef): DeckCue[] | null => boothCuesFor(db, [file]).get(file.id) ?? null;

export function saveBoothCues(db: Database, file: AudioRef, cues: DeckCue[]): void {
	saveByAudio(db, 'cue_set', file, { cues: JSON.stringify(cues) });
}

export function clearBoothCues(db: Database, file: AudioRef): void {
	clearByAudio(db, 'cue_set', file);
}

/** rekordbox's cues for tracks, from its collection export (stored at import), on rekordbox's clock. */
export function rekordboxCuesFor(db: Database, trackIds: string[]): Map<string, Cue[]> {
	const out = new Map<string, Cue[]>();
	if (!trackIds.length) return out;
	const rows = db
		.prepare(`SELECT entity_id, value FROM source_facets WHERE entity_kind = 'track' AND source = 'rekordbox' AND key = 'cues' AND entity_id IN (${trackIds.map(() => '?').join(',')})`)
		.all(...trackIds) as { entity_id: string; value: string }[];
	for (const r of rows) {
		try {
			const v = JSON.parse(r.value);
			if (Array.isArray(v)) out.set(r.entity_id, v);
		} catch {
			/* a broken facet counts as none */
		}
	}
	return out;
}
```

```ts
// src/lib/server/grid/ready.ts
/** "Mark ready" per audio file. Pure SQL (cloud-safe). Cleared when the file changes on disk (the local scan). */
import type { Database } from 'bun:sqlite';
import { clearByAudio, rowsByAudio, saveByAudio, type AudioRef } from './perAudio';

export const readyMarksFor = (db: Database, files: AudioRef[]): Set<string> => new Set(rowsByAudio(db, 'ready_mark', files).keys());
export const markReady = (db: Database, file: AudioRef) => saveByAudio(db, 'ready_mark', file, {});
export const clearReady = (db: Database, file: AudioRef) => clearByAudio(db, 'ready_mark', file);
```

- [ ] **Step 7: Run the new test and the grid edit test**

Run: `bun verify scripts/verify-deck-cues-store.ts && bun verify scripts/verify-grid-edits.ts`
Expected: both print `all ok` (or end with no FAIL lines; match each script's own ending).

- [ ] **Step 8: Hook the scan (fingerprint backfill, ready mark cleared on change)**

In `src/lib/server/library/fileList.ts`, `writeJob`, in the `if (d.row)` branch after the UPDATE:

```ts
    // Rows saved before this file was fingerprinted take its fingerprint now (BOO-157).
    if (d.fingerprint && d.row.fingerprint == null) backfillFingerprint(db, d.row.id, d.fingerprint);
    // The file changed on disk (not just a first fingerprint): "Mark ready" no longer holds,
    // for this file or any copy of its old audio. Booth's own tag writes refresh the row, so they never land here.
    if (!d.fingerprintOnly) clearReady(db, { id: d.row.id, fingerprint: d.row.fingerprint });
```

Imports: `backfillFingerprint` from `../grid/perAudio`, `clearReady` from `../grid/ready`. Check the `Job`/`ReadResult` types: `fingerprintOnly` must be carried onto `d` (`readJob` returns `{ ...job, ... }`, so it is). Confirm `d.row.fingerprint` exists on `DbRow`; if the field is named differently, use that name.

Add to `scripts/verify-file-list.ts`, near its existing "changed file is re-read" case (find it by searching for `utimesSync`): after a file's content and mtime change and `scanFiles` runs again, assert a ready mark saved on that file id before the change is gone:

```ts
// "Mark ready" doesn't survive the file changing on disk.
db.prepare(`INSERT INTO ready_mark (file_id, fingerprint) VALUES (?, ?)`).run(rowBefore.id, rowBefore.fingerprint);
// …change the file and rescan, as the surrounding case already does…
assert(!db.prepare(`SELECT 1 FROM ready_mark WHERE file_id = ?`).get(rowBefore.id), 'a changed file loses its ready mark');
```

Adapt variable names to that case (`rowBefore` = the file row read before the change). Also assert an unchanged rescan keeps a mark on another file.

- [ ] **Step 9: Run**

Run: `bun verify scripts/verify-file-list.ts && bun check`
Expected: pass; `bun check` reports 0 errors.

- [ ] **Step 10: Commit**

```bash
git add src/lib/server/db/migrations/035_cues_ready.sql src/lib/server/grid scripts/verify-deck-cues-store.ts src/lib/server/library/fileList.ts scripts/verify-file-list.ts
git commit -m "feat(deck): cue sets and ready marks per audio file (BOO-145)"
```

---

### Task 2: Readiness, on track rows and in the deck

**Files:**
- Create: `src/lib/deck/prep.ts` (pure rule, shared)
- Create: `src/lib/server/deck/prep.ts` (facts per file → rule)
- Modify: `src/lib/deck/types.ts` (`DeckTrack.cueSource`, `DeckTrack.prep`)
- Modify: `src/lib/server/analysis/grid.ts` (re-export `GRID_UNSURE_BELOW` from the pure module)
- Modify: `src/lib/server/deck/deckData.ts` (Booth's cues first; `prep`)
- Modify: `src/lib/server/library/queries.ts` (`getTracksByIds` rows carry `prep`)
- Modify: `src/lib/stores/playlists.svelte.ts` (`PlaylistTrack.prep?`)
- Test: `scripts/verify-deck-prep.ts`; extend `scripts/verify-deck-data.ts`; `scripts/verify-cloud-safe-imports.ts`

**Interfaces:**
- Consumes: Task 1's `boothCuesFor`, `rekordboxCuesFor`, `readyMarksFor`, `gridEditsFor`, `playingFiles`.
- Produces:
  - `GRID_UNSURE_BELOW = 0.35` (now in `$lib/deck/prep.ts`)
  - `interface PrepFacts { analysing: boolean; gridSource: 'edit' | 'booth' | 'rekordbox' | null; confidence: number | null; cueCount: number; marked: boolean }`
  - `interface Prep { ready: boolean; marked: boolean; analysing: boolean; gridUnsure: boolean; noGrid: boolean; noCues: boolean }`
  - `prepOf(f: PrepFacts): Prep`, `needsPrep(p: Prep | null | undefined): boolean`, `prepSummary(p: Prep): string`, `refreshPrep(t: DeckTrack): Prep`
  - server `prepForTracks(db, trackIds): Map<string, Prep>`
  - `DeckTrack.cueSource: 'booth' | 'rekordbox' | null`, `DeckTrack.prep: Prep | null` (null when there's no file)
  - `TrackRowWithRefs.prep: Prep | null`

- [ ] **Step 1: Write the failing test**

```ts
// scripts/verify-deck-prep.ts
// Readiness: grid trusted (or yours), at least one cue, or marked ready. Same answer on track rows and in the deck.
import { Database } from 'bun:sqlite';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { runMigrations } from '../src/lib/server/db/migrate';
import { collate } from '../src/lib/server/library/collate';
import { setBpmSource } from '../src/lib/server/library/bpm';
import { prepOf, needsPrep, prepSummary } from '../src/lib/deck/prep';
import { prepForTracks } from '../src/lib/server/deck/prep';
import { deckTrack } from '../src/lib/server/deck/deckData';
import { getTracksByIds } from '../src/lib/server/library/queries';
import { saveBoothCues } from '../src/lib/server/grid/cues';
import { markReady } from '../src/lib/server/grid/ready';
import { saveGridEdit } from '../src/lib/server/grid/edits';

let failures = 0;
const assert = (c: boolean, m: string) => (c ? console.log('ok:', m) : (console.error('FAIL:', m), failures++));

// The rule on its own.
const base = { analysing: false, gridSource: 'booth' as const, confidence: 0.9, cueCount: 1, marked: false };
assert(prepOf(base).ready, 'confident grid and a cue: ready');
assert(!prepOf({ ...base, cueCount: 0 }).ready && prepOf({ ...base, cueCount: 0 }).noCues, 'no cues: not ready');
assert(prepOf({ ...base, confidence: 0.2 }).gridUnsure, 'low confidence on Booth’s grid: unsure');
assert(!prepOf({ ...base, confidence: null }).gridUnsure, 'unknown confidence is never flagged');
assert(!prepOf({ ...base, gridSource: 'edit', confidence: 0.2 }).gridUnsure, 'your grid is never unsure');
assert(!prepOf({ ...base, gridSource: 'rekordbox', confidence: 0.2 }).gridUnsure, "rekordbox's grid is never unsure");
assert(prepOf({ ...base, gridSource: null }).noGrid, 'no grid shown: no grid');
const pending = prepOf({ ...base, gridSource: null, analysing: true });
assert(pending.analysing && !pending.noGrid && !pending.ready, 'analysing: not "no grid", not ready');
assert(prepOf({ ...base, gridSource: null, cueCount: 0, marked: true }).ready, 'marked ready overrides');
assert(needsPrep(prepOf({ ...base, cueCount: 0 })) && !needsPrep(null), 'needsPrep');
assert(prepSummary(prepOf({ ...base, confidence: 0.2, cueCount: 0 })) === 'Grid unsure · No cues', 'summary names what’s missing');

// Through the database.
const dir = mkdtempSync(join(tmpdir(), 'booth-prep-'));
const db = new Database(':memory:');
db.exec('PRAGMA foreign_keys = ON');
runMigrations(db);
const names = ['sure', 'unsure', 'pending', 'nopulse', 'rbcues'];
collate(db, 'local', {
	releases: [{ externalId: 'alb', title: 'Album', artist: 'Artist', year: 2020 }],
	tracks: names.map((k, i) => ({ externalId: `f-${k}`, title: k, artist: 'Artist', album: 'Album', position: String(i + 1), filePath: join(dir, `${k}.mp3`), releaseExternalId: 'alb' })),
});
for (const k of names) {
	writeFileSync(join(dir, `${k}.mp3`), k);
	db.prepare(`INSERT INTO audio_file (id, path, fingerprint) VALUES (?, ?, ?)`).run(`f-${k}`, join(dir, `${k}.mp3`), `fp-${k}`);
}
const id = Object.fromEntries((db.prepare(`SELECT id, title FROM track`).all() as { id: string; title: string }[]).map((r) => [r.title, r.id]));
const analysed = db.prepare(
	`INSERT INTO file_analysis (file_id, version, status, duration_ms, bpm, grid_period_ms, grid_offset_ms, grid_bar_phase, grid_shift_ms, has_waveform, grid_confidence)
	 VALUES (?, 2, 'ok', 200000, 120, 500, 120, 1, 0, 1, ?)`,
);
analysed.run('f-sure', 0.9);
analysed.run('f-unsure', 0.2);
analysed.run('f-rbcues', 0.9);
db.prepare(`INSERT INTO file_analysis (file_id, version, status, duration_ms, has_waveform) VALUES ('f-nopulse', 2, 'no_pulse', 90000, 1)`).run();
db.prepare(`INSERT INTO source_facets (entity_kind, entity_id, source, key, value) VALUES ('track', ?, 'rekordbox', 'cues', ?)`)
	.run(id.rbcues, JSON.stringify([{ start: 1.5, num: 0, name: 'A' }]));

setBpmSource('booth');
const p = prepForTracks(db, Object.values(id));
assert(p.get(id.sure)!.noCues && !p.get(id.sure)!.gridUnsure, 'sure grid, no cues');
assert(p.get(id.unsure)!.gridUnsure, 'unsure grid flagged');
assert(p.get(id.pending)!.analysing, 'not analysed yet: analysing');
assert(p.get(id.nopulse)!.noGrid, 'no steady beat: no grid');
assert(p.get(id.rbcues)!.ready, "rekordbox's cues count");

// Booth's set wins over rekordbox's, even empty: a rekordbox import can't undo your deletes.
saveBoothCues(db, { id: 'f-rbcues', fingerprint: 'fp-rbcues' }, []);
assert(prepForTracks(db, [id.rbcues]).get(id.rbcues)!.noCues, "an empty Booth set hides rekordbox's cues");
const d = deckTrack(db, id.rbcues)!;
assert(d.cueSource === 'booth' && d.cues.length === 0, 'the deck shows the empty Booth set');
db.prepare(`UPDATE source_facets SET value = ? WHERE entity_id = ? AND key = 'cues'`).run(JSON.stringify([{ start: 9, num: 1, name: 'new' }]), id.rbcues);
assert(deckTrack(db, id.rbcues)!.cues.length === 0, 'a rekordbox import after a Booth edit changes nothing in the deck');

// Booth's cues come out on the stored clock, unshifted.
saveBoothCues(db, { id: 'f-sure', fingerprint: 'fp-sure' }, [{ num: 2, ms: 5000, name: 'Drop', rgb: null }]);
const sure = deckTrack(db, id.sure)!;
assert(sure.cues[0].ms === 5000 && sure.prep!.ready, 'Booth cue shown as stored; track now ready');

// Your grid clears "unsure"; a mark makes anything ready.
saveGridEdit(db, { id: 'f-unsure', fingerprint: 'fp-unsure' }, { tempoCenti: 12000, firstBeatMs: 120, firstBeatInBar: 1 }, 'confirmed', 'booth');
assert(!prepForTracks(db, [id.unsure]).get(id.unsure)!.gridUnsure, 'confirming the grid clears unsure');
markReady(db, { id: 'f-nopulse', fingerprint: 'fp-nopulse' });
assert(prepForTracks(db, [id.nopulse]).get(id.nopulse)!.ready, 'marked ready');

// Rows and the deck agree.
const rows = getTracksByIds(db, Object.values(id));
for (const k of names) assert(JSON.stringify(rows.get(id[k])!.prep) === JSON.stringify(deckTrack(db, id[k])!.prep), `row and deck agree: ${k}`);

if (failures) { console.error(`${failures} failed`); process.exit(1); }
console.log('all ok');
```

- [ ] **Step 2: Run it to verify it fails**

Run: `bun verify scripts/verify-deck-prep.ts`
Expected: FAIL to import `../src/lib/deck/prep`.

- [ ] **Step 3: Write the pure rule**

```ts
// src/lib/deck/prep.ts
/**
 * Is a track gig-ready? Its grid is trusted (yours, rekordbox's, or Booth's with
 * enough confidence) and it has at least one cue; or you marked it ready. Shared
 * by the server (track rows, the deck) and the deck store (after a local edit).
 */
import type { DeckTrack } from './types';

/** Below this confidence Booth's grid says "grid unsure" (calibrated 2026-11-27, see docs/CONTEXT.md). */
export const GRID_UNSURE_BELOW = 0.35;

export interface PrepFacts {
	/** The file isn't analysed yet. */
	analysing: boolean;
	/** Whose grid is shown, or none. */
	gridSource: 'edit' | 'booth' | 'rekordbox' | null;
	confidence: number | null;
	cueCount: number;
	marked: boolean;
}

export interface Prep { ready: boolean; marked: boolean; analysing: boolean; gridUnsure: boolean; noGrid: boolean; noCues: boolean }

export function prepOf(f: PrepFacts): Prep {
	const gridUnsure = f.gridSource === 'booth' && f.confidence !== null && f.confidence < GRID_UNSURE_BELOW;
	const noGrid = f.gridSource === null && !f.analysing;
	const noCues = f.cueCount === 0;
	return { ready: f.marked || (!f.analysing && !gridUnsure && !noGrid && !noCues), marked: f.marked, analysing: f.analysing, gridUnsure, noGrid, noCues };
}

/** In "needs prep": has a file and isn't ready. */
export const needsPrep = (p: Prep | null | undefined): boolean => !!p && !p.ready;

/** What's missing, for the deck header and row tooltips. */
export function prepSummary(p: Prep): string {
	if (p.marked) return 'Marked ready';
	if (p.ready) return 'Ready';
	return [p.analysing && 'Analysing…', p.noGrid && 'No grid', p.gridUnsure && 'Grid unsure', p.noCues && 'No cues'].filter(Boolean).join(' · ');
}

/** After a local edit in the deck: the same rule over what the deck now shows. */
export function refreshPrep(t: DeckTrack): Prep | null {
	if (!t.prep) return null;
	return prepOf({ analysing: t.prep.analysing, gridSource: t.grid?.source ?? null, confidence: t.confidence, cueCount: t.cues.length, marked: t.prep.marked });
}
```

In `src/lib/server/analysis/grid.ts`, replace `export const GRID_UNSURE_BELOW = 0.35;` with `export { GRID_UNSURE_BELOW } from '../../deck/prep';` (keep the existing comment above it).

In `src/lib/deck/types.ts`: `cueSource: 'booth' | 'rekordbox' | null;` and add to `DeckTrack`:

```ts
	/** Gig-readiness by the shared rule; null when there's no audio file. */
	prep: import('./prep').Prep | null;
```

(Or a top-level `import type { Prep } from './prep';` — prep.ts imports types.ts for `DeckTrack` type-only, which is fine for type imports.)

- [ ] **Step 4: Write the server side**

```ts
// src/lib/server/deck/prep.ts
/**
 * Readiness for tracks, through the file each plays: its grid edit, Booth's
 * analysis (status, grid, confidence), rekordbox's grid (by the analysis setting)
 * and cues, Booth's cue set and the ready mark. Pure SQL so track rows on Booth
 * Cloud can carry it; every table read is guarded for older snapshots.
 */
import type { Database } from 'bun:sqlite';
import { prepOf, type Prep } from '$lib/deck/prep';
import { bpmSource } from '../library/bpm';
import { gridEditsFor, playingFiles } from '../grid/edits';
import { boothCuesFor, rekordboxCuesFor } from '../grid/cues';
import { readyMarksFor } from '../grid/ready';

const marks = (n: number) => Array(n).fill('?').join(',');

export function prepForTracks(db: Database, trackIds: string[]): Map<string, Prep> {
	const out = new Map<string, Prep>();
	const files = playingFiles(db, trackIds);
	if (!files.size) return out;
	const list = [...files.values()];
	const ids = [...new Set(list.map((f) => f.id))];
	const edits = gridEditsFor(db, list);
	const booth = boothCuesFor(db, list);
	const ready = readyMarksFor(db, list);
	const rbCues = rekordboxCuesFor(db, [...files.keys()]);

	let analysis = new Map<string, { status: string; grid_period_ms: number | null; grid_confidence: number | null }>();
	try {
		const rows = db.prepare(`SELECT file_id, status, grid_period_ms, grid_confidence FROM file_analysis WHERE file_id IN (${marks(ids.length)})`).all(...ids) as
			{ file_id: string; status: string; grid_period_ms: number | null; grid_confidence: number | null }[];
		analysis = new Map(rows.map((r) => [r.file_id, r]));
	} catch {
		/* no analysis table: everything reads as analysing */
	}
	const rbGrid = new Set<string>();
	if (bpmSource() === 'rekordbox') {
		const tids = [...files.keys()];
		for (const r of db.prepare(`SELECT entity_id, value FROM source_facets WHERE entity_kind = 'track' AND source = 'rekordbox' AND key = 'grid' AND entity_id IN (${marks(tids.length)})`).all(...tids) as { entity_id: string; value: string }[]) {
			try { if ((JSON.parse(r.value) as unknown[]).length) rbGrid.add(r.entity_id); } catch { /* none */ }
		}
	}

	for (const [trackId, f] of files) {
		const a = analysis.get(f.id);
		const gridSource = edits.has(f.id) ? 'edit' : rbGrid.has(trackId) ? 'rekordbox' : a?.status === 'ok' && a.grid_period_ms != null ? 'booth' : null;
		const cueCount = booth.has(f.id) ? booth.get(f.id)!.length : (rbCues.get(trackId)?.length ?? 0);
		out.set(trackId, prepOf({ analysing: !a, gridSource, confidence: a?.grid_confidence ?? null, cueCount, marked: ready.has(f.id) }));
	}
	return out;
}
```

Note: `analysing: !a` — a file with no analysis row yet. `pending` isn't a stored status; check `analysis/store.ts` for any other "not done" status (e.g. queued) and treat it as analysing too if it exists.

- [ ] **Step 5: Update the deck route**

In `src/lib/server/deck/deckData.ts`:
- `empty` gets `prep: null`.
- Replace the cue block at the end:

```ts
	// Booth's set wins from the first edit (even empty); it's on the decoded-audio clock already.
	const mine = boothCueSetFor(db, file);
	if (mine) {
		out.cueSource = 'booth';
		out.cues = mine;
	} else {
		const cues = facet<Cue[]>(db, trackId, 'cues');
		if (cues?.length) {
			out.cueSource = 'rekordbox';
			const sh = shift();
			out.cues = cues.map((c): DeckCue => ({ ms: c.start * 1000 - sh, num: c.num, name: c.name ?? '', rgb: c.colour ? [c.colour[1], c.colour[2], c.colour[3]] : (c.rgb ?? null) }));
		}
	}
	out.prep = prepOf({
		analysing: !a,
		gridSource: out.grid?.source ?? null,
		confidence: out.confidence,
		cueCount: out.cues.length,
		marked: readyMarksFor(db, [file]).has(file.id),
	});
	return out;
```

- Imports: `boothCueSetFor` from `../grid/cues`, `readyMarksFor` from `../grid/ready`, `prepOf` from `$lib/deck/prep`; `GRID_UNSURE_BELOW` keeps coming from `../analysis/grid` (re-exported).

Note the deck's grid source uses `beatsFromStored` (non-empty beats), and `prepForTracks` uses `grid_period_ms != null`; these agree for any analysed file with a duration. The "rows and the deck agree" assertion pins it.

- [ ] **Step 6: Carry it on rows**

In `src/lib/server/library/queries.ts`, `TrackRowWithRefs` gains `prep: Prep | null;` and `getTracksByIds` sets `prep: prepMap.get(r.id) ?? null` with `const prepMap = prepForTracks(db, ids);` beside `bpmMap`. Import `prepForTracks` from `../deck/prep` and `type Prep` from `$lib/deck/prep`. Don't add it to `listTracks` (library list) or release detail.

In `src/lib/stores/playlists.svelte.ts`, `PlaylistTrack` gains `prep?: Prep | null;` (type import from `$lib/deck/prep`).

- [ ] **Step 7: Extend the deck data test**

In `scripts/verify-deck-data.ts`, wherever it asserts `cueSource === 'rekordbox'`, the assertion stays; add `assert(one.prep !== null, 'a track with a file has readiness')` and, for a track with no file (if the script has one; else skip), `prep === null`.

- [ ] **Step 8: Run**

Run: `bun verify scripts/verify-deck-prep.ts && bun verify scripts/verify-deck-data.ts && bun verify scripts/verify-cloud-safe-imports.ts && bun check`
Expected: all pass, 0 type errors. If the cloud check flags `analysis/grid.ts` or anything else reached from `queries.ts`, the fix is an import from the pure module, not a change to the check's list.

- [ ] **Step 9: Commit**

```bash
git add src/lib/deck/prep.ts src/lib/deck/types.ts src/lib/server/deck src/lib/server/analysis/grid.ts src/lib/server/library/queries.ts src/lib/stores/playlists.svelte.ts scripts/verify-deck-prep.ts scripts/verify-deck-data.ts
git commit -m "feat(deck): gig-readiness per track, Booth's cues win in the deck (BOO-145)"
```

---

### Task 3: Routes for cues and the ready mark; edits queue tag writes

**Files:**
- Create: `src/lib/server/deck/target.ts` (shared "the file this request edits")
- Create: `src/routes/api/deck/track/[trackId]/cues/+server.ts`
- Create: `src/routes/api/deck/track/[trackId]/ready/+server.ts`
- Modify: `src/routes/api/deck/track/[trackId]/grid/+server.ts` (use `target`, queue tag writes)
- Create: `src/lib/deck/cueEdit.ts` — only `validCues` and constants in this task (Task 6 adds the editing functions)
- Test: `scripts/verify-deck-routes.ts`

**Interfaces:**
- Consumes: Task 1 store functions, `tracksPlaying`; `writeTracksSoon(db, trackIds)` from `src/lib/server/library/ownedWritesLive.ts`.
- Produces:
  - `editTarget(db, trackId, fileId | null): { file: PlayingFile; before: DeckTrack }` (throws SvelteKit 404/409)
  - `PUT /api/deck/track/:id/cues` body `{ fileId, cues: DeckCue[] }` → `DeckTrack`; `DELETE …/cues?file=` → `DeckTrack` (removes Booth's set)
  - `PUT /api/deck/track/:id/ready` body `{ fileId }` → `DeckTrack`; `DELETE …/ready?file=` → `DeckTrack`
  - `validCues(list: unknown): list is DeckCue[]`, `MAX_MEMORY_CUES = 64`, `MAX_CUE_NAME = 64`

- [ ] **Step 1: Write the failing test**

The routes are thin; test the pieces they call by importing the route handlers directly, as other `verify-*-api` scripts do. Find one (e.g. `scripts/verify-sticks-api.ts`) and copy how it builds a request event and points `getDb()` at a temp database (likely `BOOTH_DB_PATH` set before importing). Then:

```ts
// scripts/verify-deck-routes.ts
// The deck's cue and ready routes: save on the playing file, refuse bad input and uneditable files.
// Set up a temp DB as verify-deck-prep.ts does, with two tracks: 'f-one' (written to disk, analysed 'ok' with
// has_waveform = 1, so the deck calls it editable) and 'f-other-track' (the other track's file). Use the env-var +
// dynamic import pattern from verify-sticks-api.ts so getDb() opens the temp DB; `db` and `trackId` (f-one's track) below.
const cuesRoute = await import('../src/routes/api/deck/track/[trackId]/cues/+server');
const readyRoute = await import('../src/routes/api/deck/track/[trackId]/ready/+server');
const { validCues } = await import('../src/lib/deck/cueEdit');

assert(validCues([{ num: 0, ms: 10, name: '', rgb: null }, { num: -1, ms: 20, name: 'x', rgb: null }]), 'a hot and a memory cue');
assert(!validCues([{ num: 0, ms: 10, name: '', rgb: null }, { num: 0, ms: 20, name: '', rgb: null }]), 'two cues on pad A refused');
assert(!validCues([{ num: 8, ms: 10, name: '', rgb: null }]), 'pad past H refused');
assert(!validCues([{ num: -1, ms: -5, name: '', rgb: null }]), 'negative time refused');
assert(!validCues([{ num: 0, ms: 10, name: 'x'.repeat(65), rgb: null }]), 'long name refused');
assert(!validCues([{ num: 0, ms: 10, name: '', rgb: [1, 2, 3] }]), 'colour outside the palette refused');
assert(!validCues([{ num: -1, ms: 10, name: '', rgb: [48, 90, 255] }]), 'memory cues have no colour');

const put = (route: typeof cuesRoute, body: unknown) => route.PUT({ params: { trackId }, request: new Request('http://x', { method: 'PUT', body: JSON.stringify(body) }) } as never);
const r1 = await put(cuesRoute, { fileId: 'f-one', cues: [{ num: 0, ms: 1000, name: 'Intro', rgb: null }] });
const t1 = await r1.json();
assert(t1.cueSource === 'booth' && t1.cues.length === 1 && t1.prep.noCues === false, 'save returns the deck view with Booth’s cue');
assert(!!db.prepare(`SELECT 1 FROM owned_write WHERE track_id = ?`).get(trackId), 'a cue edit queues the track’s tag write');
const del = await cuesRoute.DELETE({ params: { trackId }, url: new URL(`http://x?file=f-one`) } as never);
assert((await del.json()).cueSource !== 'booth', "DELETE brings rekordbox's (or no) cues back");
const r2 = await put(readyRoute, { fileId: 'f-one' });
assert((await r2.json()).prep.marked === true, 'mark ready');
let threw = 0;
try { await put(cuesRoute, { fileId: 'f-other-track', cues: [] }); } catch (e) { threw = (e as { status: number }).status; }
assert(threw === 404, "another track's file is refused");
try { await put(cuesRoute, { fileId: 'f-one', cues: [{ num: 9, ms: 0, name: '', rgb: null }] }); } catch (e) { threw = (e as { status: number }).status; }
assert(threw === 400, 'bad cues refused');
```

(Clean up the `owned_write` row isn't needed: temp DB. The owned-write flush timer may fire after 1.5 s and try to write; the file isn't Booth-owned, so it's skipped. End the script with `process.exit(failures ? 1 : 0)` so the timer doesn't hold it open.)

- [ ] **Step 2: Run it to verify it fails**

Run: `bun verify scripts/verify-deck-routes.ts`
Expected: FAIL to import the cues route.

- [ ] **Step 3: Write `validCues`**

```ts
// src/lib/deck/cueEdit.ts
/** Booth's cues as pure data: checks here; the editing maths is added with the deck controls. */
import type { DeckCue } from './types';
import { HOT_CUE_PALETTE } from './cuePalette';

export const HOT_CUES = 8;
export const MAX_MEMORY_CUES = 64;
export const MAX_CUE_NAME = 64;

const inPalette = (rgb: [number, number, number]) => HOT_CUE_PALETTE.some((p) => p.rgb[0] === rgb[0] && p.rgb[1] === rgb[1] && p.rgb[2] === rgb[2]);

export function validCues(list: unknown): list is DeckCue[] {
	if (!Array.isArray(list)) return false;
	const pads = new Set<number>();
	let memory = 0;
	for (const c of list as DeckCue[]) {
		if (!c || typeof c !== 'object') return false;
		if (!Number.isInteger(c.num) || c.num < -1 || c.num >= HOT_CUES) return false;
		if (!Number.isFinite(c.ms) || c.ms < 0 || c.ms > 6 * 3600_000) return false;
		if (typeof c.name !== 'string' || c.name.length > MAX_CUE_NAME) return false;
		if (c.rgb !== null && !(Array.isArray(c.rgb) && c.rgb.length === 3 && c.num >= 0 && inPalette(c.rgb))) return false;
		if (c.num >= 0) { if (pads.has(c.num)) return false; pads.add(c.num); }
		else if (++memory > MAX_MEMORY_CUES) return false;
	}
	return true;
}
```

Create the shared palette, and make the stick writer use it:

```ts
// src/lib/deck/cuePalette.ts
/**
 * rekordbox's 16 hot cue colours: its colour code, the colour its XML export
 * gives (what Booth stores and draws) and the bytes players use. Shared by the
 * deck and the stick writer, so a colour means the same on newer players.
 */
export interface HotCueColour { code: number; rgb: [number, number, number]; bytes: [number, number, number] }
export const HOT_CUE_PALETTE: HotCueColour[] = [
	{ code: 0x01, rgb: [48, 90, 255], bytes: [0x00, 0x00, 0xff] },
	{ code: 0x05, rgb: [80, 180, 255], bytes: [0x00, 0x70, 0xff] },
	{ code: 0x09, rgb: [0, 224, 255], bytes: [0x00, 0xe0, 0xff] },
	{ code: 0x0e, rgb: [31, 163, 146], bytes: [0x00, 0xff, 0xa3] },
	{ code: 0x12, rgb: [16, 177, 118], bytes: [0x00, 0xff, 0x47] },
	{ code: 0x16, rgb: [40, 226, 20], bytes: [0x1a, 0xff, 0x00] },
	{ code: 0x1a, rgb: [165, 225, 22], bytes: [0x80, 0xff, 0x00] },
	{ code: 0x1e, rgb: [180, 190, 4], bytes: [0xe6, 0xff, 0x00] },
	{ code: 0x20, rgb: [195, 175, 4], bytes: [0xff, 0xe8, 0x00] },
	{ code: 0x26, rgb: [224, 100, 27], bytes: [0xff, 0x5e, 0x00] },
	{ code: 0x2a, rgb: [230, 40, 40], bytes: [0xff, 0x00, 0x00] },
	{ code: 0x2d, rgb: [255, 18, 123], bytes: [0xff, 0x00, 0x45] },
	{ code: 0x31, rgb: [222, 68, 207], bytes: [0xff, 0x00, 0xa1] },
	{ code: 0x38, rgb: [180, 50, 255], bytes: [0xb3, 0x00, 0xff] },
	{ code: 0x3c, rgb: [170, 114, 255], bytes: [0x4d, 0x00, 0xff] },
	{ code: 0x3e, rgb: [100, 115, 255], bytes: [0x1a, 0x00, 0xff] },
];
```

In `src/lib/server/cdj/cues.ts`, replace the `HOT_CUE_COLOURS` table with `const HOT_CUE_COLOURS = HOT_CUE_PALETTE.map((c) => [c.code, c.rgb, c.bytes] as [number, [number, number, number], [number, number, number]]);` (import from `../../deck/cuePalette`), so the rest of the file is unchanged. Run `bun verify scripts/verify-stick-trackfiles.ts` afterwards to confirm the bytes didn't move (it reads cues back).

- [ ] **Step 4: Write the shared target and the routes**

```ts
// src/lib/server/deck/target.ts
/** The file a deck edit applies to: this track's, and editable (reachable, analysed, with a waveform). */
import { error } from '@sveltejs/kit';
import type { Database } from 'bun:sqlite';
import { deckTrack } from './deckData';
import { fileBelongsTo, playingFile } from '../grid/edits';

export function editTarget(db: Database, trackId: string, fileId: string | null) {
	if (!fileId || !fileBelongsTo(db, trackId, fileId)) throw error(404, 'Not this track’s file');
	const before = deckTrack(db, trackId, fileId);
	if (!before) throw error(404, 'Track not found');
	if (!before.editable) throw error(409, 'Editing is off for this file');
	return { file: playingFile(db, trackId, fileId)!, before };
}
```

```ts
// src/routes/api/deck/track/[trackId]/cues/+server.ts
import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { deckTrack } from '$lib/server/deck/deckData';
import { editTarget } from '$lib/server/deck/target';
import { clearBoothCues, saveBoothCues } from '$lib/server/grid/cues';
import { tracksPlaying } from '$lib/server/grid/edits';
import { writeTracksSoon } from '$lib/server/library/ownedWritesLive';
import { validCues } from '$lib/deck/cueEdit';

/** Booth's whole cue set for the file. The first save is the copy-over: the client sends what it showed (rekordbox's, on the decoded-audio clock) with your change. */
export const PUT: RequestHandler = async ({ params, request }) => {
	const body = (await request.json().catch(() => null)) as { fileId?: string; cues?: unknown } | null;
	if (!body || !validCues(body.cues)) throw error(400, 'cues out of range');
	const db = getDb();
	const { file } = editTarget(db, params.trackId, body.fileId ?? null);
	saveBoothCues(db, file, body.cues.map((c) => ({ num: c.num, ms: Math.round(c.ms * 10) / 10, name: c.name.trim(), rgb: c.rgb })));
	writeTracksSoon(db, tracksPlaying(db, file.id));
	return json(deckTrack(db, params.trackId, file.id));
};

/** Undoing the first edit: Booth's set goes and rekordbox's cues show again. */
export const DELETE: RequestHandler = ({ params, url }) => {
	const db = getDb();
	const { file } = editTarget(db, params.trackId, url.searchParams.get('file'));
	clearBoothCues(db, file);
	writeTracksSoon(db, tracksPlaying(db, file.id));
	return json(deckTrack(db, params.trackId, file.id));
};
```

```ts
// src/routes/api/deck/track/[trackId]/ready/+server.ts
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { deckTrack } from '$lib/server/deck/deckData';
import { editTarget } from '$lib/server/deck/target';
import { clearReady, markReady } from '$lib/server/grid/ready';

export const PUT: RequestHandler = async ({ params, request }) => {
	const body = (await request.json().catch(() => null)) as { fileId?: string } | null;
	const db = getDb();
	const { file } = editTarget(db, params.trackId, body?.fileId ?? null);
	markReady(db, file);
	return json(deckTrack(db, params.trackId, file.id));
};

export const DELETE: RequestHandler = ({ params, url }) => {
	const db = getDb();
	const { file } = editTarget(db, params.trackId, url.searchParams.get('file'));
	clearReady(db, file);
	return json(deckTrack(db, params.trackId, file.id));
};
```

Is "Mark ready" allowed on a non-editable file (say, a missing file)? `editTarget` refuses it. That's acceptable: you can't check a track you can't hear. Keep it.

In the grid route, replace its local `target` with `editTarget` and add `writeTracksSoon(db, tracksPlaying(db, file.id));` after `saveGridEdit` and after `clearGridEdit` (the shown tempo and, from Task 5, the `BOOTH_DECK` field change).

- [ ] **Step 5: Run**

Run: `bun verify scripts/verify-deck-routes.ts && bun verify scripts/verify-deck-gridedit.ts && bun verify scripts/verify-stick-trackfiles.ts && bun check`
Expected: pass.

- [ ] **Step 6: Commit**

```bash
git add src/lib/server/deck/target.ts src/routes/api/deck src/lib/deck/cueEdit.ts src/lib/deck/cuePalette.ts src/lib/server/cdj/cues.ts scripts/verify-deck-routes.ts
git commit -m "feat(deck): cue and ready routes; deck edits save into managed files (BOO-145)"
```

---

### Task 4: The stick gets Booth's cues

**Files:**
- Modify: `src/lib/server/stick/trackFiles.ts`
- Test: `scripts/verify-stick-trackfiles.ts` (extend)

**Interfaces:**
- Consumes: `boothCueSetFor`, `rekordboxCuesFor` (Task 1); the existing `shiftOf`, `editOf`.
- Produces: `stickCues(db, fileId, trackId, path): { cues: Cue[]; key: string | null }` (exported for the test). `cuesFor` is removed; grep for other callers (`rg "cuesFor\(" src scripts`) and move them to `rekordboxCuesFor` or `stickCues`.

- [ ] **Step 1: Write the failing assertions**

Append to `scripts/verify-stick-trackfiles.ts`, reusing its MP3 fixture, DB and track/file ids (read the script first; names below are placeholders for the ones it uses):

```ts
// Booth's cues go on the stick instead of rekordbox's, shifted onto rekordbox's clock.
const { saveBoothCues, clearBoothCues } = await import('../src/lib/server/grid/cues');
const { stickCues } = await import('../src/lib/server/stick/trackFiles');
const rbKey = analysisKeyFor(db, fileId, trackId, mp3, durationMs, new Map());
saveBoothCues(db, { id: fileId, fingerprint: null }, [{ num: 1, ms: 2000, name: 'Drop', rgb: [230, 40, 40] }, { num: -1, ms: 500, name: '', rgb: null }]);
const sc = stickCues(db, fileId, trackId, mp3);
const shift = sc.cues.find((c) => c.num === 1)!.start * 1000 - 2000;
assert(sc.cues.length === 2 && shift > 0 && shift < 100, 'Booth cues shifted onto rekordbox’s clock (MP3: encoder delay + 19.6 ms)');
const boothKey = analysisKeyFor(db, fileId, trackId, mp3, durationMs, new Map());
assert(boothKey !== rbKey && boothKey.includes(':bcues:'), 'a Booth cue edit changes the analysis key');
// A rekordbox import after the edit changes nothing on the stick.
db.prepare(`UPDATE source_facets SET value = ? WHERE entity_id = ? AND source = 'rekordbox' AND key = 'cues'`).run(JSON.stringify([{ start: 30, num: 0, name: 'new' }]), trackId);
assert(analysisKeyFor(db, fileId, trackId, mp3, durationMs, new Map()) === boothKey, 'rekordbox cue changes leave a Booth-cued track alone');
// The files carry them: read back the .EXT and find pad B in red at the shifted time.
const files = analysisFiles(/* same call the script already makes for this track, with the key above */);
const back = readCues(files.ext);
assert(back.some((c) => c.num === 1 && c.name === 'Drop' && c.colour?.[0] === 0x2a), 'pad B, red, named, in the .EXT');
// Every cue deleted: an empty set goes out as no cues (and the key changes once).
saveBoothCues(db, { id: fileId, fingerprint: null }, []);
assert(stickCues(db, fileId, trackId, mp3).cues.length === 0, 'an empty Booth set: no cues on the stick');
clearBoothCues(db, { id: fileId, fingerprint: null });
assert(analysisKeyFor(db, fileId, trackId, mp3, durationMs, new Map()) === rbKeyAfterImport, 'cleared: back to rekordbox’s cues and its key');
```

(`rbKeyAfterImport` = the key computed with no Booth set after the facet update; compute it there.)

Also add the BOO-157 fixture: with `setBpmSource('rekordbox')` and a fake rekordbox analysis dir for this file (the script may already build one for the rekordbox path — reuse it), save a grid edit and assert the `.DAT`'s beat grid starts at the edit's first beat plus the shift and the key carries `:grid:`. If the script has no rekordbox-analysis fixture, build one by copying Booth's built `.DAT`/`.EXT` into a temp `PIONEER/USBANLZ/...` dir, giving `rekordboxFor` a one-entry index keyed by the file's basename.

- [ ] **Step 2: Run it to verify it fails**

Run: `bun verify scripts/verify-stick-trackfiles.ts`
Expected: FAIL importing `stickCues`.

- [ ] **Step 3: Implement**

In `src/lib/server/stick/trackFiles.ts`, replace `cuesFor` and the cue part of `analysisKeyFor` and `withTrackCues`:

```ts
const hash12 = (v: unknown) => createHash('sha1').update(JSON.stringify(v)).digest('hex').slice(0, 12);

/**
 * The cues a track's stick files carry: Booth's set for the file where one exists
 * (even empty), shifted onto rekordbox's clock here and only here; else rekordbox's
 * from its collection export. The key changes whenever what goes out does.
 * rekordbox's keep their old key form, so tracks nobody edited aren't rewritten.
 */
export function stickCues(db: Database, fileId: string, trackId: string, path: string): { cues: Cue[]; key: string | null } {
	const f = db.prepare(`SELECT id, fingerprint FROM audio_file WHERE id = ?`).get(fileId) as { id: string; fingerprint: string | null } | null;
	const mine = f ? boothCueSetFor(db, f) : null;
	if (mine) {
		const shift = mine.length ? shiftOf(db, fileId, path) : 0;
		const cues = mine.map((c): Cue => ({ start: (c.ms + shift) / 1000, num: c.num, name: c.name, ...(c.rgb ? { rgb: c.rgb } : {}) }));
		return { cues, key: `bcues:${hash12([mine, shift.toFixed(1)])}` };
	}
	const cues = rekordboxCuesFor(db, [trackId]).get(trackId) ?? [];
	return { cues, key: cues.length ? `cues:${hash12(cues)}` : null };
}
```

`analysisKeyFor`'s tail becomes:

```ts
	if (base === 'none') return base;
	const c = stickCues(db, fileId, trackId, path);
	return c.key ? `${base}:${c.key}` : base;
```

Check the old rekordbox key hashed `JSON.stringify(cues)` with the same 12-char slice — `hash12(cues)` is byte-identical, so existing sticks don't rewrite. Assert that in the test: compute the old formula inline for a rekordbox-cued track and compare.

`withTrackCues` takes `t.fileId` and `t.desired.path` and calls `stickCues(db, t.fileId, t.desired.trackId, t.desired.path).cues`. Imports: `boothCueSetFor`, `rekordboxCuesFor` from `../grid/cues`. Update the module comment ("Either way the track carries Booth's cues where you've set any, else rekordbox's…").

- [ ] **Step 4: Run**

Run: `bun verify scripts/verify-stick-trackfiles.ts && bun verify scripts/verify-stick-engine.ts && bun check`
Expected: pass.

- [ ] **Step 5: Commit**

```bash
git add src/lib/server/stick/trackFiles.ts scripts/verify-stick-trackfiles.ts
git commit -m "feat(stick): sticks carry Booth's cues (BOO-145)"
```

---

### Task 5: Managed files carry the grid edit and Booth's cues

**Files:**
- Create: `src/lib/server/grid/deckTag.ts` (pure encode/decode)
- Create: `src/lib/server/grid/restore.ts` (read back after a local sync)
- Modify: `src/lib/server/library/tag_schema.ts` (`BOOTH_KEYS.deck`, `BoothTrackFacts.deck`, `toTagWrite`)
- Modify: `src/lib/server/takeover/engine.ts` (`factsForTrack` adds `deck`)
- Modify: `src/lib/server/takeover/rebuild.ts` (`tagDifferences` compares it)
- Modify: `src/lib/server/library/sync_run.ts` (call restore after a local collate)
- Test: `scripts/verify-deck-tags.ts`; re-run `scripts/verify-tag-schema.ts`, `scripts/verify-owned-writes.ts`, `scripts/verify-tag-writer.ts`

**Interfaces:**
- Consumes: `gridEditFor`, `saveGridEdit`, `boothCueSetFor`, `saveBoothCues`, `playingFile`, `rowsByAudio`.
- Produces:
  - `encodeDeckTag(grid: StoredGridEdit | null, cues: DeckCue[] | null): string | undefined`
  - `decodeDeckTag(s: string | undefined): { grid: (GridSpec & { kind: GridEditKind; base: StoredGridEdit['base'] }) | null; cues: DeckCue[] | null } | null`
  - `restoreDeckFromTags(db): number` (files restored)
  - `BoothTrackFacts.deck?: string`

- [ ] **Step 1: Write the failing test**

```ts
// scripts/verify-deck-tags.ts
// The grid edit and Booth's cues in a managed file's BOOTH_DECK field: written with the other facts, compared by
// the startup check, and read back into an empty library (a rebuild from the files).
import { Database } from 'bun:sqlite';
import { runMigrations } from '../src/lib/server/db/migrate';
import { collate } from '../src/lib/server/library/collate';
import { decodeDeckTag, encodeDeckTag } from '../src/lib/server/grid/deckTag';
import { restoreDeckFromTags } from '../src/lib/server/grid/restore';
import { toTagWrite, BOOTH_KEYS } from '../src/lib/server/library/tag_schema';
import { tagDifferences } from '../src/lib/server/takeover/rebuild';
import { factsForTrack } from '../src/lib/server/takeover/engine';
import { gridEditFor, saveGridEdit, clearGridEdit } from '../src/lib/server/grid/edits';
import { boothCueSetFor, saveBoothCues } from '../src/lib/server/grid/cues';

let failures = 0;
const assert = (c: boolean, m: string) => (c ? console.log('ok:', m) : (console.error('FAIL:', m), failures++));

const edit = { tempoCenti: 12450, firstBeatMs: 123.4567, firstBeatInBar: 3, kind: 'edited' as const, base: 'booth' as const, editedAt: 'x' };
const cues = [{ num: 0, ms: 1000.04, name: 'In "quotes"', rgb: [48, 90, 255] as [number, number, number] }, { num: -1, ms: 64000, name: '', rgb: null }];
const s = encodeDeckTag(edit, cues)!;
const d = decodeDeckTag(s)!;
assert(d.grid!.tempoCenti === 12450 && d.grid!.firstBeatInBar === 3 && Math.abs(d.grid!.firstBeatMs - 123.457) < 1e-9 && d.grid!.kind === 'edited', 'grid round trip (first beat to 0.001 ms)');
assert(d.cues!.length === 2 && d.cues![0].name === 'In "quotes"' && d.cues![0].rgb![2] === 255 && d.cues![0].ms === 1000, 'cues round trip (0.1 ms)');
assert(encodeDeckTag(null, null) === undefined, 'nothing to carry: no field');
assert(decodeDeckTag(encodeDeckTag(null, [])!)!.cues!.length === 0, 'an empty set is carried (every cue deleted)');
assert(encodeDeckTag(d.grid ? { ...d.grid, editedAt: 'y' } : null, d.cues) === s, 'encoding is stable, so the startup check settles');
assert(decodeDeckTag('not json') === null && decodeDeckTag('{"v":99}') === null, 'junk and unknown versions ignored');

// Written with the other facts; removed when the write states everything and there's nothing to carry.
assert(toTagWrite({ starred: false, deck: s }).custom[BOOTH_KEYS.deck] === s, 'written');
assert(toTagWrite({ starred: false }).remove.includes(BOOTH_KEYS.deck), 'removed when gone');

// A managed copy in a library.
const db = new Database(':memory:');
db.exec('PRAGMA foreign_keys = ON');
runMigrations(db);
collate(db, 'local', {
	releases: [{ externalId: 'alb', title: 'Album', artist: 'Artist', year: 2020 }],
	tracks: [{ externalId: 'f-copy', title: 'one', artist: 'Artist', album: 'Album', position: '1', filePath: '/booth/one.mp3', releaseExternalId: 'alb' }],
});
const tagsWith = (deck: string | undefined) => JSON.stringify({ title: 'one', artist: 'Artist', booth: deck ? { DECK: deck } : {} });
db.prepare(`INSERT INTO audio_file (id, path, fingerprint, ownership, present, tags) VALUES ('f-copy', '/booth/one.mp3', 'fp1', 'booth', 1, ?)`).run(tagsWith(s));
const trackId = (db.prepare(`SELECT id FROM track`).get() as { id: string }).id;
const file = { id: 'f-copy', fingerprint: 'fp1' };

// Rebuild: the library knows nothing about this audio, the file does.
assert(restoreDeckFromTags(db) === 1, 'one file restored');
assert(gridEditFor(db, file)?.tempoCenti === 12450 && boothCueSetFor(db, file)?.length === 2, 'grid edit and cues back from the tag');
assert(restoreDeckFromTags(db) === 0, 'nothing to do the second time');

// Facts and the startup check agree once restored.
const facts = factsForTrack(db, trackId);
assert(facts.deck === s, 'facts carry the same field');
assert(!tagDifferences(facts, { ...JSON.parse(tagsWith(s)) }).some((x) => x.field === 'deck'), 'tag matches: no rewrite');
saveBoothCues(db, file, []);
assert(tagDifferences(factsForTrack(db, trackId), JSON.parse(tagsWith(s))).some((x) => x.field === 'deck'), 'an edit makes the tag out of date');

// The database is the truth: a stale tag never overrides it, and a cleared edit waiting to be written isn't resurrected.
clearGridEdit(db, file);
db.prepare(`INSERT INTO owned_write (track_id) VALUES (?)`).run(trackId);
db.prepare(`DELETE FROM cue_set WHERE file_id = 'f-copy'`).run(); // nothing left in the DB for this audio…
assert(restoreDeckFromTags(db) === 0 && gridEditFor(db, file) === null, '…but a write is waiting: the tag is not read back');

if (failures) { console.error(`${failures} failed`); process.exit(1); }
console.log('all ok');
```

Check the `FileTags` shape in `src/lib/server/library/tags.ts` before running: `tagDifferences` needs `booth` as a record of stripped keys, so `booth.DECK` is right if the reader strips `BOOTH_`. Add whatever other required fields `FileTags` has to `tagsWith` to keep the types happy (a cast through `as FileTags` is fine in a test).

- [ ] **Step 2: Run it to verify it fails**

Run: `bun verify scripts/verify-deck-tags.ts`
Expected: FAIL to import `deckTag`.

- [ ] **Step 3: Encode and decode**

```ts
// src/lib/server/grid/deckTag.ts
/**
 * The grid edit and Booth's cues as one Booth tag field (BOOTH_DECK), so a library
 * rebuilt from managed files keeps them. Compact JSON, times on the decoded-audio
 * clock (file-relative: right for the file it's in). Rounded and ordered so the
 * same state always encodes to the same string, which is what lets the startup
 * check compare it like any other field.
 *   {"v":1,"g":[tempoCenti, firstBeatMs, firstBeatInBar, "e"|"c", "b"|"r"|"n"],"c":[[num, ms, name, "rrggbb"|""], …]}
 * "g" absent: no grid edit. "c" absent: no Booth cue set ("c":[] is every cue deleted).
 */
import type { DeckCue, GridEditKind, GridSpec } from '$lib/deck/types';
import type { StoredGridEdit } from './edits';

const KIND = { edited: 'e', confirmed: 'c' } as const;
const BASE = { booth: 'b', rekordbox: 'r', none: 'n' } as const;
const r = (n: number, places: number) => Math.round(n * 10 ** places) / 10 ** places;
const hex = (rgb: [number, number, number] | null) => (rgb ? rgb.map((x) => x.toString(16).padStart(2, '0')).join('') : '');
const unhex = (s: string): [number, number, number] | null => (/^[0-9a-f]{6}$/.test(s) ? [0, 2, 4].map((i) => parseInt(s.slice(i, i + 2), 16)) as [number, number, number] : null);
const sorted = (cues: DeckCue[]) => [...cues].sort((a, b) => (a.num < 0) !== (b.num < 0) ? (a.num < 0 ? 1 : -1) : a.num >= 0 ? a.num - b.num : a.ms - b.ms);

export function encodeDeckTag(grid: Pick<StoredGridEdit, 'tempoCenti' | 'firstBeatMs' | 'firstBeatInBar' | 'kind' | 'base'> | null, cues: DeckCue[] | null): string | undefined {
	if (!grid && !cues) return undefined;
	const out: { v: 1; g?: unknown[]; c?: unknown[] } = { v: 1 };
	if (grid) out.g = [grid.tempoCenti, r(grid.firstBeatMs, 3), grid.firstBeatInBar, KIND[grid.kind], BASE[grid.base]];
	if (cues) out.c = sorted(cues).map((c) => [c.num, r(c.ms, 1), c.name, hex(c.rgb)]);
	return JSON.stringify(out);
}

export function decodeDeckTag(s: string | undefined): { grid: (GridSpec & { kind: GridEditKind; base: StoredGridEdit['base'] }) | null; cues: DeckCue[] | null } | null {
	if (!s) return null;
	try {
		const v = JSON.parse(s);
		if (v?.v !== 1) return null;
		const kind = (Object.entries(KIND).find(([, x]) => x === v.g?.[3])?.[0] ?? 'edited') as GridEditKind;
		const base = (Object.entries(BASE).find(([, x]) => x === v.g?.[4])?.[0] ?? 'none') as StoredGridEdit['base'];
		const grid = Array.isArray(v.g) ? { tempoCenti: Number(v.g[0]), firstBeatMs: Number(v.g[1]), firstBeatInBar: Number(v.g[2]), kind, base } : null;
		const cues = Array.isArray(v.c) ? (v.c as unknown[][]).map((c) => ({ num: Number(c[0]), ms: Number(c[1]), name: String(c[2] ?? ''), rgb: unhex(String(c[3] ?? '')) })) : null;
		return { grid, cues };
	} catch {
		return null;
	}
}
```

- [ ] **Step 4: Restore**

```ts
// src/lib/server/grid/restore.ts
/**
 * After a local sync: managed copies whose BOOTH_DECK field holds a grid edit or
 * cues the library knows nothing about (a library rebuilt from the files) get
 * them back. The database stays the truth: only audio with no grid edit and no
 * cue set gets restored, and never while the track has a tag write waiting (a
 * cleared edit not yet written out would otherwise come back).
 */
import type { Database } from 'bun:sqlite';
import { validSpec } from '$lib/deck/gridEdit';
import { validCues } from '$lib/deck/cueEdit';
import { decodeDeckTag } from './deckTag';
import { rowsByAudio } from './perAudio';
import { saveGridEdit } from './edits';
import { saveBoothCues } from './cues';

export function restoreDeckFromTags(db: Database): number {
	let rows: { id: string; fingerprint: string | null; tags: string }[];
	try {
		rows = db
			.prepare(
				`SELECT f.id, f.fingerprint, f.tags FROM audio_file f
				  WHERE f.ownership = 'booth' AND f.present = 1 AND f.tags LIKE '%"DECK"%'
				    AND NOT EXISTS (SELECT 1 FROM source_link sl JOIN owned_write w ON w.track_id = sl.entity_id
				                     WHERE sl.source = 'local' AND sl.entity_kind = 'track' AND sl.external_id = f.id)`,
			)
			.all() as typeof rows;
	} catch {
		return 0;
	}
	let n = 0;
	for (const f of rows) {
		if (rowsByAudio(db, 'grid_edit', [f]).size || rowsByAudio(db, 'cue_set', [f]).size) continue;
		let deck: string | undefined;
		try { deck = JSON.parse(f.tags)?.booth?.DECK; } catch { continue; }
		const d = decodeDeckTag(deck);
		if (!d) continue;
		const grid = d.grid && validSpec(d.grid) ? d.grid : null;
		const cues = d.cues && validCues(d.cues) ? d.cues : null;
		if (!grid && !cues) continue;
		db.transaction(() => {
			if (grid) saveGridEdit(db, f, grid, grid.kind, grid.base);
			if (cues) saveBoothCues(db, f, cues);
		})();
		n++;
	}
	return n;
}
```

`validSpec` checks `firstBeatMs < period`; the tag's 0.001 rounding can push a first beat a hair over. Run the grid through `normalize(firstBeatMs, firstBeatInBar, tempoCenti)` from `$lib/deck/gridEdit` before `validSpec`, keeping kind and base.

In `src/lib/server/library/sync_run.ts`, after the rekordbox import block for `sourceId === 'local'`, add:

```ts
    // Grid edits and cues kept in managed files come back into a library that lost them (a rebuild from the files).
    if (sourceId === 'local') {
      const restored = restoreDeckFromTags(db);
      if (restored) console.log(`[deck] restored grid edits and cues for ${restored} file${restored === 1 ? '' : 's'} from their tags`);
    }
```

- [ ] **Step 5: Write it with the other facts**

- `tag_schema.ts`: `BOOTH_KEYS.deck: 'BOOTH_DECK'`; `BoothTrackFacts.deck?: string` with a comment ("The grid edit and Booth's cues, as `encodeDeckTag` writes them. Booth-private: no other app reads cues from tags in this form."); in `toTagWrite`, `put(BOOTH_KEYS.deck, facts.deck);` and add `[BOOTH_KEYS.deck, facts.deck]` to the `known` list so a write that states the star removes it when there's nothing to carry.
- `takeover/engine.ts` `factsForTrack`: the file the track plays (`playingFile(db, trackId)` from `../grid/edits`), then `deck: f ? encodeDeckTag(gridEditFor(db, f), boothCueSetFor(db, f)) : undefined`.
- `takeover/rebuild.ts` `tagDifferences`: `cmp('deck', facts.deck, b[strip(BOOTH_KEYS.deck)]);` — unconditional, like `starred`, so an edit being cleared is caught too.

Note for the takeover itself: copies are written from `factsForTrack` before the release flips, when the track still plays the original — that's fine, the original's edit is found and written into the copy, which has the same audio.

- [ ] **Step 6: Run**

Run: `bun verify scripts/verify-deck-tags.ts && bun verify scripts/verify-tag-schema.ts && bun verify scripts/verify-owned-writes.ts && bun verify scripts/verify-tag-writer.ts && bun check`
Expected: pass. If `verify-tag-writer.ts` round-trips real files with taglib-wasm, add one case there writing a `BOOTH_DECK` value containing quotes and reading it back through `readTags` on an MP3 and an M4A, since MP4 custom fields are where taglib-wasm has dropped things before.

- [ ] **Step 7: Commit, and tell Luke**

```bash
git add src/lib/server/grid/deckTag.ts src/lib/server/grid/restore.ts src/lib/server/library/tag_schema.ts src/lib/server/takeover/engine.ts src/lib/server/takeover/rebuild.ts src/lib/server/library/sync_run.ts scripts/verify-deck-tags.ts scripts/verify-tag-writer.ts
git commit -m "feat(grid): managed files carry the grid edit and Booth's cues (BOO-145)"
```

Tell Luke: on the next server start, managed copies of tracks with grid edits are rewritten once to add the field.

---

### Task 6: Cue editing maths (client, pure)

**Files:**
- Modify: `src/lib/deck/cueEdit.ts`
- Test: `scripts/verify-deck-cueedit.ts`

**Interfaces:**
- Consumes: `nearestBeat` from `$lib/deck/gridEdit`, `GridSpec`, `DeckCue`.
- Produces (all return a new sorted list; never mutate):
  - `type CueRef = { num: number; ms: number }` (hot: by `num`; memory: `num: -1` and its `ms`)
  - `cueAt(cues, ref): DeckCue | undefined`
  - `placeMs(grid: GridSpec | null, ms: number, exact: boolean): number`
  - `setHot(cues, num, ms): DeckCue[]`
  - `addMemory(cues, ms): DeckCue[]` (no-op if one is within 1 ms, or at the cap)
  - `renameCue(cues, ref, name): DeckCue[]`, `recolourCue(cues, ref, rgb | null): DeckCue[]` (hot only), `moveCue(cues, ref, ms): DeckCue[]`, `deleteCue(cues, ref): DeckCue[]`
  - `sortCues(cues): DeckCue[]`, `hotLetter(num): string`, `memoryCues(cues): DeckCue[]`, `hotCue(cues, num): DeckCue | undefined`

- [ ] **Step 1: Write the failing test**

```ts
// scripts/verify-deck-cueedit.ts
// The deck's cue edits as pure functions: set, add, rename, recolour, move, delete; snapping to the beat.
import { addMemory, cueAt, deleteCue, hotLetter, memoryCues, moveCue, placeMs, recolourCue, renameCue, setHot, validCues } from '../src/lib/deck/cueEdit';
import type { DeckCue } from '../src/lib/deck/types';

let failures = 0;
const assert = (c: boolean, m: string) => (c ? console.log('ok:', m) : (console.error('FAIL:', m), failures++));

const grid = { tempoCenti: 12000, firstBeatMs: 100, firstBeatInBar: 1 }; // a beat every 500 ms from 100
assert(placeMs(grid, 1320, false) === 1100, 'snaps to the nearest beat');
assert(placeMs(grid, 1320, true) === 1320, 'exact with Shift');
assert(placeMs(null, 1320, false) === 1320, 'no grid: at the playhead');
assert(placeMs(grid, 20, false) === 100, 'never before zero');

const rb: DeckCue[] = [{ num: 0, ms: 1000, name: 'A', rgb: null }, { num: -1, ms: 3000, name: '', rgb: null }]; // as the deck shows rekordbox's
let c = setHot(rb, 2, 5000);
assert(c.length === 3 && cueAt(c, { num: 2, ms: 0 })?.ms === 5000, 'set pad C; the others carried over (the copy-over)');
assert(rb.length === 2, 'never mutates');
c = setHot(c, 2, 6000);
assert(c.filter((x) => x.num === 2).length === 1 && cueAt(c, { num: 2, ms: 0 })!.ms === 6000, 'setting a set pad replaces it');
c = addMemory(c, 2000);
assert(memoryCues(c).map((x) => x.ms).join() === '2000,3000', 'memory cues in time order');
assert(addMemory(c, 2000.5).length === c.length, 'no second memory cue on the same spot');
c = renameCue(c, { num: -1, ms: 2000 }, '  Break  ');
assert(cueAt(c, { num: -1, ms: 2000 })!.name === 'Break', 'rename trims');
c = recolourCue(c, { num: 0, ms: 0 }, [230, 40, 40]);
assert(cueAt(c, { num: 0, ms: 0 })!.rgb![0] === 230, 'recolour a hot cue');
assert(recolourCue(c, { num: -1, ms: 2000 }, [230, 40, 40]) === c || cueAt(recolourCue(c, { num: -1, ms: 2000 }, [230, 40, 40]), { num: -1, ms: 2000 })!.rgb === null, 'memory cues stay colourless');
c = moveCue(c, { num: -1, ms: 3000 }, 2000.4);
assert(memoryCues(c).length === 2, 'moving a memory cue onto another is refused (unchanged)');
c = moveCue(c, { num: -1, ms: 3000 }, 4000);
assert(memoryCues(c).map((x) => x.ms).join() === '2000,4000', 'move');
c = deleteCue(c, { num: 2, ms: 0 });
assert(!cueAt(c, { num: 2, ms: 0 }), 'delete');
assert(validCues(c), 'still valid');
assert(hotLetter(0) === 'A' && hotLetter(7) === 'H', 'letters');

if (failures) { console.error(`${failures} failed`); process.exit(1); }
console.log('all ok');
```

- [ ] **Step 2: Run it to verify it fails**

Run: `bun verify scripts/verify-deck-cueedit.ts`
Expected: FAIL (missing exports).

- [ ] **Step 3: Implement** (append to `src/lib/deck/cueEdit.ts`)

```ts
import type { GridSpec } from './types';
import { nearestBeat } from './gridEdit';

export type CueRef = { num: number; ms: number };
const SAME_SPOT_MS = 1;

export const hotLetter = (num: number) => 'ABCDEFGH'[num] ?? '?';
const isRef = (c: DeckCue, ref: CueRef) => (ref.num >= 0 ? c.num === ref.num : c.num < 0 && Math.abs(c.ms - ref.ms) < 1e-6);
export const cueAt = (cues: DeckCue[], ref: CueRef) => cues.find((c) => isRef(c, ref));
export const hotCue = (cues: DeckCue[], num: number) => cues.find((c) => c.num === num);
export const memoryCues = (cues: DeckCue[]) => cues.filter((c) => c.num < 0).sort((a, b) => a.ms - b.ms);
export const sortCues = (cues: DeckCue[]) => [...cues.filter((c) => c.num >= 0).sort((a, b) => a.num - b.num), ...memoryCues(cues)];

/** Where a new or moved cue goes: the nearest beat of the shown grid, or exactly here with Shift or without a grid. */
export function placeMs(grid: GridSpec | null, ms: number, exact: boolean): number {
	const at = Math.max(0, ms);
	if (exact || !grid) return at;
	const b = nearestBeat(grid, at).ms;
	return b < 0 ? b + 6_000_000 / grid.tempoCenti : b;
}

const memoryTaken = (cues: DeckCue[], ms: number, except?: CueRef) => cues.some((c) => c.num < 0 && Math.abs(c.ms - ms) < SAME_SPOT_MS && !(except && isRef(c, except)));

export function setHot(cues: DeckCue[], num: number, ms: number): DeckCue[] {
	const old = hotCue(cues, num);
	return sortCues([...cues.filter((c) => c.num !== num), { num, ms, name: old?.name ?? '', rgb: old?.rgb ?? null }]);
}

export function addMemory(cues: DeckCue[], ms: number): DeckCue[] {
	if (memoryTaken(cues, ms) || memoryCues(cues).length >= MAX_MEMORY_CUES) return cues;
	return sortCues([...cues, { num: -1, ms, name: '', rgb: null }]);
}

const change = (cues: DeckCue[], ref: CueRef, f: (c: DeckCue) => DeckCue) => sortCues(cues.map((c) => (isRef(c, ref) ? f(c) : c)));

export const renameCue = (cues: DeckCue[], ref: CueRef, name: string) => change(cues, ref, (c) => ({ ...c, name: name.trim().slice(0, MAX_CUE_NAME) }));
export const recolourCue = (cues: DeckCue[], ref: CueRef, rgb: DeckCue['rgb']) => (ref.num < 0 ? cues : change(cues, ref, (c) => ({ ...c, rgb })));
export function moveCue(cues: DeckCue[], ref: CueRef, ms: number): DeckCue[] {
	if (ref.num < 0 && memoryTaken(cues, ms, ref)) return cues;
	return change(cues, ref, (c) => ({ ...c, ms }));
}
export const deleteCue = (cues: DeckCue[], ref: CueRef) => cues.filter((c) => !isRef(c, ref));
```

Note `setHot` keeps the old name and colour when re-placing a set pad — but the UI never re-places a set pad by click (click jumps); only "Move to playhead" does, via `moveCue`. Keep `setHot`'s replace behaviour for the key path anyway; the test pins it.

- [ ] **Step 4: Run**

Run: `bun verify scripts/verify-deck-cueedit.ts && bun check`
Expected: pass.

- [ ] **Step 5: Commit**

```bash
git add src/lib/deck/cueEdit.ts scripts/verify-deck-cueedit.ts
git commit -m "feat(deck): cue edit maths (BOO-145)"
```

---

### Task 7: Deck store — cue edits, undo across grid and cues, ready mark, BOO-157 save fixes

**Files:**
- Modify: `src/lib/deck/editHistory.ts` (generic history and saver; in-flight ordering)
- Modify: `src/lib/stores/deck.svelte.ts`
- Test: `scripts/verify-deck-edithistory.ts` (extend)

**Interfaces:**
- Consumes: Task 6 functions, Task 3 routes, `refreshPrep`.
- Produces on `deck`:
  - `hotCue(num: number, exact: boolean): void` — jump if set, else set at the (snapped) playhead
  - `addMemoryHere(exact: boolean): void`
  - `renameCue(ref, name)`, `recolourCue(ref, rgb)`, `moveCueHere(ref, exact)`, `deleteCue(ref)`, `jumpTo(ms)`
  - `toggleReady(): Promise<void>`, `readyBusy: boolean`
  - `flushNow(): void` (page hide)
  - `history<T>(limit)`, `saver<T>(send, idleMs)` with `send(key, value, seq)` and `isLatest(key, seq)`

- [ ] **Step 1: Write the failing test**

Append to `scripts/verify-deck-edithistory.ts` (read it first; it already tests `history` and `saver` with `EditState`):

```ts
// Generic: the same history holds grid steps and cue steps.
const h = history<{ kind: string }>(3);
h.push({ kind: 'grid' }); h.push({ kind: 'cues' });
assert(h.pop()?.kind === 'cues' && h.size === 1, 'mixed steps, last first');

// Two saves in flight: only the newest response may land (BOO-157).
const landed: number[] = [];
const sv = saver<number>(async (key, value, seq) => {
	await new Promise((ok) => setTimeout(ok, value === 1 ? 60 : 5)); // the first save is slow
	if (sv.isLatest(key, seq)) landed.push(value);
}, 1);
sv.schedule('f', 1);
await new Promise((ok) => setTimeout(ok, 10)); // first fires
sv.schedule('f', 2);
await new Promise((ok) => setTimeout(ok, 100));
assert(landed.join() === '2', 'a slow older save never overwrites a newer one');

// flush sends what's pending now (page hide).
let sent = 0;
const sv2 = saver<number>(async () => { sent++; }, 10_000);
sv2.schedule('a', 1); sv2.schedule('b', 2);
await sv2.flush();
assert(sent === 2 && !sv2.pending('a'), 'flush sends everything waiting');
```

- [ ] **Step 2: Run it to verify it fails**

Run: `bun verify scripts/verify-deck-edithistory.ts`
Expected: FAIL (`history` isn't generic / `isLatest` missing — a type error at runtime shows as `sv.isLatest is not a function`).

- [ ] **Step 3: Make history and saver generic**

```ts
// src/lib/deck/editHistory.ts
/** Undo steps and debounced saves for the deck's edits (grid and cues). Plain TS so Bun can test it. */
import type { GridEditKind, GridSpec } from './types';

/** `trackId` rides along with a save so a flush after switching track still names the right track. */
export interface EditState { spec: GridSpec | null; kind: GridEditKind | null; trackId?: string }

export function history<T>(limit = 20) {
	let steps: T[] = [];
	return {
		push(s: T) { steps = [...steps, s].slice(-limit); },
		pop() { return steps.pop(); },
		clear() { steps = []; },
		get size() { return steps.length; },
	};
}

/**
 * Debounced saves, latest value per key; `flush()` sends what's pending now.
 * Each send gets a sequence number; `isLatest(key, seq)` says whether a response
 * is still the newest for that key, so a slow older save can't land over a newer one.
 */
export function saver<T>(send: (key: string, value: T, seq: number) => Promise<void>, idleMs = 400) {
	const waiting = new Map<string, { value: T; timer: ReturnType<typeof setTimeout> }>();
	const latest = new Map<string, number>();
	let next = 0;
	const fire = (key: string) => {
		const w = waiting.get(key);
		if (!w) return Promise.resolve();
		clearTimeout(w.timer);
		waiting.delete(key);
		const seq = ++next;
		latest.set(key, seq);
		return send(key, w.value, seq);
	};
	return {
		schedule(key: string, value: T) {
			const w = waiting.get(key);
			if (w) clearTimeout(w.timer);
			waiting.set(key, { value, timer: setTimeout(() => void fire(key), idleMs) });
		},
		async flush() { await Promise.all([...waiting.keys()].map(fire)); },
		pending: (key: string) => waiting.has(key),
		isLatest: (key: string, seq: number) => latest.get(key) === seq && !waiting.has(key),
	};
}
```

Fix the existing assertions in the script that call `history()` / `saver()` with the old signature (`send(fileId, s)` still works: the extra `seq` argument is ignored).

- [ ] **Step 4: Rework the deck store**

In `src/lib/stores/deck.svelte.ts`:

1. Types and fields:

```ts
import type { DeckCue, DeckTrack } from '$lib/deck/types';
import { addMemory, cueAt, deleteCue as dropCue, hotCue as findHot, moveCue, placeMs, recolourCue as recolour, renameCue as rename, setHot, type CueRef } from '$lib/deck/cueEdit';
import { refreshPrep } from '$lib/deck/prep';

interface CueState { cues: DeckCue[]; source: DeckTrack['cueSource']; trackId?: string }
type Step = { grid: EditState } | { cues: CueState };

	private undoSteps = history<Step>(20);
	private gridSaves = saver<EditState>((fileId, s, seq) => this.sendGrid(fileId, s, seq));
	private cueSaves = saver<CueState>((fileId, s, seq) => this.sendCues(fileId, s, seq));
	readyBusy = $state(false);
```

Rename the old `saves` to `gridSaves` and `send` to `sendGrid` throughout. Every `pending(fileId)` check becomes `this.gridSaves.pending(fileId) || this.cueSaves.pending(fileId)`.

2. A shared "take the server's view" helper, used by both senders, with in-flight ordering:

```ts
	/** Take the server's answer only if it's still this file, this save is the newest, and nothing newer waits. */
	private accept(r: Response, trackId: string, fileId: string, ok: boolean) {
		this.saveError = !r.ok;
		if (!r.ok || !ok) return;
		return r.json().then((t: DeckTrack) => {
			if (this.track?.trackId === trackId && this.track.fileId === fileId && !this.gridSaves.pending(fileId) && !this.cueSaves.pending(fileId)) this.track = t;
		});
	}

	private async sendGrid(fileId: string, s: EditState, seq: number) {
		const trackId = s.trackId ?? this.track?.trackId;
		if (!trackId) return;
		const url = `/api/deck/track/${encodeURIComponent(trackId)}/grid`;
		try {
			const r = s.spec
				? await fetch(url, { method: 'PUT', keepalive: true, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ fileId, spec: s.spec, kind: s.kind }) })
				: await fetch(`${url}?file=${encodeURIComponent(fileId)}`, { method: 'DELETE', keepalive: true });
			await this.accept(r, trackId, fileId, this.gridSaves.isLatest(fileId, seq));
		} catch { this.saveError = true; }
	}

	private async sendCues(fileId: string, s: CueState, seq: number) {
		const trackId = s.trackId ?? this.track?.trackId;
		if (!trackId) return;
		const url = `/api/deck/track/${encodeURIComponent(trackId)}/cues`;
		try {
			// Back to no Booth set (undoing the first edit): rekordbox's cues show again.
			const r = s.source === 'booth'
				? await fetch(url, { method: 'PUT', keepalive: true, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ fileId, cues: s.cues }) })
				: await fetch(`${url}?file=${encodeURIComponent(fileId)}`, { method: 'DELETE', keepalive: true });
			await this.accept(r, trackId, fileId, this.cueSaves.isLatest(fileId, seq));
		} catch { this.saveError = true; }
	}
```

`keepalive: true` lets a save started on page hide finish (BOO-157); bodies are far under the 64 KB keepalive limit.

3. Undo steps for both kinds. Replace `apply` / `show` / `undo`:

```ts
	private step(s: Step, burst: boolean) {
		if (!burst || !this.burstOpen) { this.undoSteps.push(s); this.canUndo = true; }
		if (burst) {
			this.burstOpen = true;
			if (this.burstTimer) clearTimeout(this.burstTimer);
			this.burstTimer = setTimeout(() => (this.burstOpen = false), 400);
		} else this.burstOpen = false;
	}

	/** Apply a grid change locally now, save after a pause. A burst (drag, held key) is one undo step. */
	private apply(next: EditState, burst = false) {
		if (!this.canEdit) return;
		this.step({ grid: this.current() }, burst);
		this.showGrid(next);
		this.gridSaves.schedule(this.track!.fileId!, { ...next, trackId: this.track!.trackId });
	}

	private showGrid(s: EditState) {
		const t = this.track!;
		const next = { ...t, edit: s.kind, grid: s.spec ? toDeckGrid(s.spec, 'edit') : t.base, gridUnsure: s.spec ? false : t.gridUnsure };
		this.track = { ...next, prep: refreshPrep(next) };
	}

	/** A cue change: the first one copies what's shown (rekordbox's) over, since `cues` is the shown list with the change. */
	private applyCues(cues: DeckCue[]) {
		if (!this.canEdit) return;
		const t = this.track!;
		this.step({ cues: { cues: t.cues, source: t.cueSource } }, false);
		this.showCues({ cues, source: 'booth' });
		this.cueSaves.schedule(t.fileId!, { cues, source: 'booth', trackId: t.trackId });
	}

	private showCues(s: CueState) {
		const t = this.track!;
		const next = { ...t, cues: s.cues, cueSource: s.source };
		this.track = { ...next, prep: refreshPrep(next) };
	}

	undo() {
		const prev = this.undoSteps.pop();
		this.canUndo = this.undoSteps.size > 0;
		this.burstOpen = false;
		if (!prev || !this.canEdit) return;
		const t = this.track!;
		if ('grid' in prev) {
			this.showGrid(prev.grid);
			this.gridSaves.schedule(t.fileId!, { ...prev.grid, trackId: t.trackId });
		} else {
			this.showCues(prev.cues);
			this.cueSaves.schedule(t.fileId!, { ...prev.cues, trackId: t.trackId });
		}
	}
```

Undoing the first cue edit shows the earlier list with `source: 'rekordbox'` (or `null`), and its save is a DELETE, so the server agrees.

4. Cue actions:

```ts
	private shownSpec() { return this.track?.grid ? specOf(this.track.grid) : null; }
	jumpTo(ms: number) { player.seekTo(ms / 1000); }

	/** A pad: jump if it's set, else set it at the playhead (snapped to the beat unless `exact`). */
	hotCue(num: number, exact: boolean) {
		const t = this.track;
		if (!t) return;
		const set = findHot(t.cues, num);
		if (set) { this.jumpTo(set.ms); return; }
		this.applyCues(setHot(t.cues, num, placeMs(this.shownSpec(), this.here(), exact)));
	}
	addMemoryHere(exact: boolean) {
		const t = this.track;
		if (!t) return;
		const next = addMemory(t.cues, placeMs(this.shownSpec(), this.here(), exact));
		if (next !== t.cues) this.applyCues(next);
	}
	renameCue(ref: CueRef, name: string) { const t = this.track; if (t && cueAt(t.cues, ref)?.name !== name.trim()) this.applyCues(rename(t.cues, ref, name)); }
	recolourCue(ref: CueRef, rgb: DeckCue['rgb']) { const t = this.track; if (t) this.applyCues(recolour(t.cues, ref, rgb)); }
	moveCueHere(ref: CueRef, exact: boolean) { const t = this.track; if (t) this.applyCues(moveCue(t.cues, ref, placeMs(this.shownSpec(), this.here(), exact))); }
	deleteCue(ref: CueRef) { const t = this.track; if (t) this.applyCues(dropCue(t.cues, ref)); }
```

(`spec()` already exists and does the same as `shownSpec()`; use `spec()` and drop `shownSpec`.)

5. Ready mark (immediate, no debounce, no undo — it's a toggle you can press again):

```ts
	async toggleReady() {
		const t = this.track;
		if (!t?.fileId || !t.prep || !this.canEdit || this.readyBusy) return;
		this.readyBusy = true;
		const url = `/api/deck/track/${encodeURIComponent(t.trackId)}/ready`;
		try {
			const r = t.prep.marked
				? await fetch(`${url}?file=${encodeURIComponent(t.fileId)}`, { method: 'DELETE' })
				: await fetch(url, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ fileId: t.fileId }) });
			this.saveError = !r.ok;
			if (r.ok) {
				const fresh = (await r.json()) as DeckTrack;
				// Keep local edits still waiting to save; take only the mark.
				if (this.track?.trackId === t.trackId && fresh.prep) this.track = { ...this.track, prep: refreshPrep({ ...this.track, prep: fresh.prep }) };
			}
		} catch { this.saveError = true; } finally { this.readyBusy = false; }
	}

	/** On page hide: send what's waiting now (keepalive lets it finish after the page goes). */
	flushNow() { void this.gridSaves.flush(); void this.cueSaves.flush(); }
```

6. `load()`: on a key change, flush both savers, and reset the burst (BOO-157: the new track's first burst gets its own undo step):

```ts
			void this.gridSaves.flush();
			void this.cueSaves.flush();
			this.burstOpen = false;
			if (this.burstTimer) { clearTimeout(this.burstTimer); this.burstTimer = null; }
```

and the "reload of the same track" merge keeps local cues too:

```ts
			const waiting = t.fileId && local?.fileId === t.fileId && (this.gridSaves.pending(t.fileId) || this.cueSaves.pending(t.fileId));
			this.track = waiting && local ? { ...t, grid: local.grid, edit: local.edit, gridUnsure: local.gridUnsure, cues: local.cues, cueSource: local.cueSource, prep: local.prep } : t;
```

- [ ] **Step 5: Run**

Run: `bun verify scripts/verify-deck-edithistory.ts && bun verify scripts/verify-deck-store.ts && bun check`
Expected: pass.

- [ ] **Step 6: Commit**

```bash
git add src/lib/deck/editHistory.ts src/lib/stores/deck.svelte.ts scripts/verify-deck-edithistory.ts
git commit -m "feat(deck): cue edits and ready mark in the deck store; saves survive page hide and land in order (BOO-145, BOO-157)"
```

---

### Task 8: Deck UI — pads, memory cues, cue menu, keys, readiness in the header

**Files:**
- Create: `src/lib/components/deck/CuePads.svelte`
- Create: `src/lib/components/deck/MemoryCues.svelte`
- Create: `src/lib/components/deck/CueMenu.svelte`
- Modify: `src/lib/components/deck/Deck.svelte` (height, cue row, header status, Mark ready, page-hide flush)
- Modify: `src/lib/keyboard.svelte.ts` (1–8, M; ⌘Z in a text field)
- Modify: `src/routes/+page.svelte` (wire the actions)
- Modify: `src/lib/components/ShortcutOverlay.svelte` (list the keys)
- Test: CDP run (below); `bun check`

**Interfaces:**
- Consumes: Task 7's `deck.*` cue actions, `deck.toggleReady`, `deck.readyBusy`; `HOT_CUE_PALETTE`; `hotLetter`, `memoryCues`, `hotCue`; `prepSummary`.
- Produces: keyboard actions `hotCue(num: number, exact: boolean)`, `addMemoryCue(exact: boolean)`.

- [ ] **Step 1: Cue menu**

```svelte
<!-- src/lib/components/deck/CueMenu.svelte -->
<script lang="ts">
  /**
   * A cue's context menu: rename, recolour (hot cues), move to the playhead,
   * delete. Opens at the pointer; Esc or a click outside closes it. Keys typed in
   * the name field never reach the app's shortcuts.
   */
  import { deck } from '$lib/stores/deck.svelte';
  import { HOT_CUE_PALETTE } from '$lib/deck/cuePalette';
  import { cueAt, hotLetter, type CueRef } from '$lib/deck/cueEdit';

  let { at, x, y, onClose }: { at: CueRef; x: number; y: number; onClose: () => void } = $props();
  const cue = $derived(deck.track ? cueAt(deck.track.cues, at) : undefined);
  let name = $state('');
  $effect(() => { name = cue?.name ?? ''; });
  const same = (a: [number, number, number] | null, b: [number, number, number] | null) => !!a && !!b && a.every((v, i) => v === b[i]);
  const commitName = () => { if (cue) deck.renameCue(at, name); };
  function onKey(e: KeyboardEvent) {
    e.stopPropagation();
    if (e.key === 'Enter') { commitName(); onClose(); }
    if (e.key === 'Escape') onClose();
  }
  $effect(() => {
    const away = (e: PointerEvent) => { if (!(e.target as HTMLElement).closest('.cue-menu')) { commitName(); onClose(); } };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('pointerdown', away, true);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('pointerdown', away, true); document.removeEventListener('keydown', esc); };
  });
</script>

{#if cue}
  <div class="cue-menu" role="menu" style:left="{x}px" style:top="{y}px">
    <div class="head">{cue.num >= 0 ? `Hot cue ${hotLetter(cue.num)}` : 'Memory cue'}</div>
    <!-- svelte-ignore a11y_autofocus -->
    <input class="name" placeholder="Name" maxlength="64" bind:value={name} onkeydown={onKey} autofocus aria-label="Cue name" />
    {#if cue.num >= 0}
      <div class="swatches" role="group" aria-label="Colour">
        <button type="button" class="swatch none" class:on={!cue.rgb} onclick={() => deck.recolourCue(at, null)} title="No colour" aria-label="No colour"></button>
        {#each HOT_CUE_PALETTE as p (p.code)}
          <button type="button" class="swatch" class:on={same(cue.rgb, p.rgb)} style:background="rgb({p.rgb.join(',')})" onclick={() => deck.recolourCue(at, p.rgb)} aria-label="Colour {p.code}"></button>
        {/each}
      </div>
    {/if}
    <button type="button" role="menuitem" onclick={(e) => { deck.moveCueHere(at, e.shiftKey); onClose(); }} title="Snaps to the beat; ⇧ for exactly here">Move to playhead</button>
    <button type="button" role="menuitem" class="danger" onclick={() => { deck.deleteCue(at); onClose(); }}>Delete</button>
  </div>
{/if}

<style>
  .cue-menu {
    position: fixed; z-index: 50; transform: translateY(-100%);
    display: flex; flex-direction: column; gap: 4px; padding: 8px; min-width: 180px;
    background: var(--bg-raised, var(--bg)); border: 1px solid var(--border-strong); border-radius: var(--radius-sm);
    box-shadow: 0 6px 24px rgb(0 0 0 / 0.4); font-size: 12px;
  }
  .head { color: var(--text-muted); font-size: 11px; }
  .name { height: 22px; padding: 0 6px; background: var(--bg); color: var(--text); border: 1px solid var(--border-strong); border-radius: var(--radius-sm); }
  .swatches { display: grid; grid-template-columns: repeat(9, 16px); gap: 3px; }
  .swatch { width: 16px; height: 16px; border-radius: 3px; border: 1px solid transparent; padding: 0; }
  .swatch.on { border-color: var(--text); }
  .swatch.none { background: transparent; border-color: var(--border-strong); }
  button[role='menuitem'] { text-align: left; background: transparent; border: 0; color: var(--text); padding: 3px 4px; border-radius: 3px; }
  button[role='menuitem']:hover { background: var(--bg-sunken); }
  .danger { color: var(--warn); }
</style>
```

Check `--bg-raised` exists in `app.css`; if not, use the token the other popovers use (grep `PlaylistPicker.svelte` for its background).

- [ ] **Step 2: Pads and memory list**

```svelte
<!-- src/lib/components/deck/CuePads.svelte -->
<script lang="ts">
  /** Hot cues A–H. An empty pad sets a cue at the playhead (snapped; ⇧ for exact); a set one jumps; right-click edits. Keys 1–8 do the same. */
  import { deck } from '$lib/stores/deck.svelte';
  import { hotCue, hotLetter, type CueRef } from '$lib/deck/cueEdit';

  let { onMenu }: { onMenu: (at: CueRef, x: number, y: number) => void } = $props();
  const cues = $derived(deck.track?.cues ?? []);
  const off = $derived(!deck.canEdit);
  const colour = (rgb: [number, number, number] | null) => (rgb ? `rgb(${rgb.join(',')})` : 'var(--cue-default, #28e214)');
  const fmt = (ms: number) => `${Math.floor(ms / 60000)}:${String(Math.floor((ms % 60000) / 1000)).padStart(2, '0')}`;
</script>

<div class="pads" role="group" aria-label="Hot cues">
  {#each Array(8) as _, n}
    {@const c = hotCue(cues, n)}
    <button
      type="button"
      class="pad"
      class:set={!!c}
      style:--c={c ? colour(c.rgb) : undefined}
      disabled={!c && off}
      onclick={(e) => deck.hotCue(n, e.shiftKey)}
      oncontextmenu={(e) => { if (!c || off) return; e.preventDefault(); onMenu({ num: n, ms: c.ms }, e.clientX, e.clientY); }}
      title={c ? `${hotLetter(n)}${c.name ? ` · ${c.name}` : ''} · ${fmt(c.ms)} (${n + 1}; right-click to edit)` : `Set ${hotLetter(n)} at the playhead (${n + 1}; ⇧ for exactly here)`}
      aria-label={c ? `Jump to hot cue ${hotLetter(n)}` : `Set hot cue ${hotLetter(n)}`}
    >
      <span class="letter">{hotLetter(n)}</span>{#if c?.name}<span class="nm">{c.name}</span>{/if}
    </button>
  {/each}
</div>

<style>
  .pads { display: grid; grid-template-columns: repeat(8, minmax(0, 1fr)); gap: 4px; flex: 1; min-width: 0; }
  .pad {
    height: 22px; display: flex; align-items: center; gap: 4px; padding: 0 6px; min-width: 0;
    background: transparent; border: 1px dashed var(--border-strong); border-radius: var(--radius-sm);
    color: var(--text-subtle); font-size: 11px;
  }
  .pad.set { border-style: solid; border-color: var(--c); background: color-mix(in srgb, var(--c) 22%, transparent); color: var(--text); }
  .pad:disabled { opacity: 0.4; }
  .letter { font-family: var(--font-mono); font-weight: 600; }
  .nm { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
</style>
```

```svelte
<!-- src/lib/components/deck/MemoryCues.svelte -->
<script lang="ts">
  /** Memory cues: "+ at playhead" (M), then each as time and name; click jumps, right-click edits. */
  import { deck } from '$lib/stores/deck.svelte';
  import { memoryCues, type CueRef } from '$lib/deck/cueEdit';

  let { onMenu }: { onMenu: (at: CueRef, x: number, y: number) => void } = $props();
  const list = $derived(memoryCues(deck.track?.cues ?? []));
  const fmt = (ms: number) => `${Math.floor(ms / 60000)}:${String(Math.floor((ms % 60000) / 1000)).padStart(2, '0')}.${Math.floor((ms % 1000) / 100)}`;
</script>

<div class="memory" aria-label="Memory cues">
  <button type="button" class="add" disabled={!deck.canEdit} onclick={(e) => deck.addMemoryHere(e.shiftKey)} title="Add a memory cue at the playhead (M; ⇧ for exactly here)">+ Memory</button>
  <div class="list">
    {#each list as c (c.ms)}
      <button
        type="button"
        class="mem"
        onclick={() => deck.jumpTo(c.ms)}
        oncontextmenu={(e) => { if (!deck.canEdit) return; e.preventDefault(); onMenu({ num: -1, ms: c.ms }, e.clientX, e.clientY); }}
        title="Jump here (right-click to edit)"
      ><span class="t">{fmt(c.ms)}</span>{#if c.name}<span class="nm">{c.name}</span>{/if}</button>
    {/each}
  </div>
</div>

<style>
  .memory { display: flex; align-items: center; gap: 6px; min-width: 0; flex: 1; }
  .add { height: 22px; padding: 0 8px; background: transparent; border: 1px solid var(--border-strong); border-radius: var(--radius-sm); color: var(--text-muted); font-size: 11px; white-space: nowrap; }
  .add:disabled { opacity: 0.4; }
  .list { display: flex; gap: 4px; overflow-x: auto; min-width: 0; scrollbar-width: thin; }
  .mem { height: 22px; display: flex; gap: 4px; align-items: center; padding: 0 6px; background: transparent; border: 1px solid var(--border); border-radius: var(--radius-sm); color: var(--text-muted); font-size: 11px; white-space: nowrap; }
  .mem:hover { color: var(--text); }
  .t { font-family: var(--font-mono); }
</style>
```

- [ ] **Step 3: Deck: cue row, header, Mark ready, page hide**

In `Deck.svelte`:

- `const DECK_H = '272px';` (adds a 22 px cue row plus its gap).
- Replace the `t.cueSource === 'rekordbox'` status part with:

```ts
    if (t.cueSource === 'rekordbox' && t.cues.length) parts.push({ text: `${t.cues.length} ${t.cues.length === 1 ? 'cue' : 'cues'} from rekordbox` });
    if (t.prep && !t.prep.ready && !t.prep.analysing) parts.push({ text: prepSummary(t.prep), unsure: true });
```

  and drop the separate `grid unsure` push (it's in the summary now). Keep `couldn't save`.
- In the header, before the close button:

```svelte
      {#if t?.prep}
        <button type="button" class="ready" class:on={t.prep.ready} disabled={!deck.canEdit || deck.readyBusy}
          onclick={() => deck.toggleReady()} aria-pressed={t.prep.marked}
          title={t.prep.marked ? 'You marked this ready. Click to unmark.' : t.prep.ready ? 'Ready: grid checked and has a cue. Mark it to keep it ready whatever changes.' : 'Mark ready anyway'}>
          {t.prep.marked ? '✓ Marked ready' : t.prep.ready ? '✓ Ready' : 'Mark ready'}
        </button>
      {/if}
```

- Between the overview `WaveCanvas` and the footer:

```svelte
    <div class="cues">
      <CuePads onMenu={(at, x, y) => (menu = { at, x, y })} />
      <MemoryCues onMenu={(at, x, y) => (menu = { at, x, y })} />
    </div>
    {#if menu}<CueMenu at={menu.at} x={menu.x} y={menu.y} onClose={() => (menu = null)} />{/if}
```

  with `let menu = $state<{ at: CueRef; x: number; y: number } | null>(null);` and the menu reset when the track changes (`$effect(() => { deck.track?.trackId; menu = null; })` — read the id so the effect tracks it).
- Page hide (BOO-157):

```ts
  $effect(() => {
    const hide = () => deck.flushNow();
    window.addEventListener('pagehide', hide);
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') hide(); });
    return () => window.removeEventListener('pagehide', hide);
  });
```

  (Keep a named handler for `visibilitychange` too and remove it in the cleanup.)
- Styles: `.cues { display: flex; gap: 12px; align-items: center; min-width: 0; }` and a `.ready` button styled like the grid controls' text buttons, `.ready.on { color: var(--ok, var(--text)); border-color: currentColor; }` (check for an `--ok`/success token in `app.css`; use it if present).
- Imports: `CuePads`, `MemoryCues`, `CueMenu`, `prepSummary`, `type CueRef`.

WaveCanvas already draws hot cue flags from `rgb`; a hot cue with `rgb: null` currently falls to its default colour — check `cueColour` and make null hot cues draw in the same default as the pads (rekordbox's "no colour" green, `#28e214`).

- [ ] **Step 4: Keys**

In `src/lib/keyboard.svelte.ts`, extend the actions type with `hotCue(num: number, exact: boolean): void; addMemoryCue(exact: boolean): void;`. In the ⌘Z branch, let a focused text field keep its own undo (BOO-157):

```ts
    if ((e.metaKey || e.ctrlKey) && (e.key === 'z' || e.key === 'Z')) {
      // In a text field ⌘Z undoes the typing (the deck's BPM field, a cue name, search).
      if (inEditable) return;
      e.preventDefault();
      actions.undoLast();
      return;
    }
```

Find the existing early return for bare keys inside editable fields (the shortcuts below it must already skip `inEditable`; confirm `,` `.` and `d` are guarded the same way). Next to the `d`/`+`/`-` lines add:

```ts
    // e.code, so ⇧1 (which types "!") still means pad A, exactly at the playhead.
    const pad = /^Digit([1-8])$/.exec(e.code);
    if (pad)                                                { e.preventDefault(); actions.hotCue(Number(pad[1]) - 1, e.shiftKey); return; }
    if (e.key === 'm' || e.key === 'M')                     { e.preventDefault(); actions.addMemoryCue(e.shiftKey); return; }
```

In `+page.svelte`'s actions:

```ts
        // Cue keys only mean something while the deck is showing.
        hotCue: (num, exact) => { if (deck.open) deck.hotCue(num, exact); },
        addMemoryCue: (exact) => { if (deck.open) deck.addMemoryHere(exact); },
```

Update `ShortcutOverlay.svelte` with `1–8` hot cues (⇧ exact), `M` memory cue. Check nothing else uses bare `m` or digits (`rg "e.key === 'm'|Digit" src`).

- [ ] **Step 5: Type-check**

Run: `bun check`
Expected: 0 errors.

- [ ] **Step 6: Drive it over CDP**

Start a throwaway server on 5197 per Global Constraints, against a `.backup` copy of the real DB with the real analysis folder copied (or `BOOTH_ANALYSIS_PATH` pointed at a copy, since the deck needs waveforms). Write the harness in the scratchpad (see the CDP memory note: `--window-size=1400,900`, filter `type === 'page'`, hard-kill timeout). Pick an analysed track that has rekordbox cues and a managed one if the copy has any.

Observe and record as JSON, before (at `HEAD~` with `git stash`, which has no pads) and after:
1. Open the track, press `d`: deck height, pads A–H present, "+ Memory" present.
2. With the playhead mid-track, press `3`: pad C becomes set; its title time equals the nearest beat; the previous rekordbox cues still show (copy-over); the header says no "from rekordbox".
3. Press `3` again: the playhead jumps to pad C's time.
4. Press `⇧4`: pad D set at the exact playhead (not on a beat).
5. Press `m`: one memory cue in the list.
6. Right-click pad C → type a name → Enter: the pad shows the name; pick a colour: the pad's border colour changes.
7. Focus the BPM field and the cue-name field, type `1` and `m`: they type; no cue is set (Review Focus 5). ⌘Z in the BPM field undoes the typing, not a cue.
8. Press `⌘Z` repeatedly with focus on the body: steps back through D, the memory cue, the rename, C; the last undo brings rekordbox's cues back and the header shows "from rekordbox" again (Review Focus 2). After 1 s, `GET /api/deck/track/<id>` agrees (`cueSource: 'rekordbox'`).
9. Mark ready: the header button shows "✓ Marked ready"; reload: still marked; unmark.
10. Screenshots of the open deck at 1400 px and 760 px widths.

Restore exactly what you changed: the throwaway DB is a copy, so nothing on the real one. Kill only the 5197 server's PID.

- [ ] **Step 7: Commit**

```bash
git add src/lib/components/deck src/lib/keyboard.svelte.ts src/routes/+page.svelte src/lib/components/ShortcutOverlay.svelte
git commit -m "feat(deck): hot cue pads, memory cues, cue menu and Mark ready (BOO-145, BOO-157)"
```

---

### Task 9: Readiness in gig, playlist and stick lists

**Files:**
- Create: `src/lib/components/PrepMarker.svelte`
- Create: `src/lib/deck/livePrep.svelte.ts` (the deck's fresher answer for the loaded track)
- Modify: `src/lib/components/PlaylistView.svelte`, `src/lib/components/GigView.svelte` (marker column, "Needs prep (N)" toggle)
- Modify: `src/lib/server/stick/service.ts` (`stickPage` adds `prep`)
- Modify: `src/lib/components/StickView.svelte` ("Needs prep (N)" list)
- Test: `scripts/verify-sticks-api.ts` (extend); CDP run

**Interfaces:**
- Consumes: `TrackRowWithRefs.prep`, `needsPrep`, `prepSummary`, `deck.track`.
- Produces:
  - `livePrep(t: { id: string; prep?: Prep | null }): Prep | null`
  - `stickPage(...).prep: { needs: number; tracks: TrackRowWithRefs[] }` (tracks that need prep, in artist/title order)

- [ ] **Step 1: Marker and live readiness**

```ts
// src/lib/deck/livePrep.svelte.ts
/** A row's readiness, but the deck's answer for the track it has open: edits there show in the list at once, without a refetch. */
import { deck } from '$lib/stores/deck.svelte';
import type { Prep } from './prep';

export function livePrep(t: { id: string; prep?: Prep | null }): Prep | null {
	return deck.track?.trackId === t.id && deck.track.prep ? deck.track.prep : (t.prep ?? null);
}
```

```svelte
<!-- src/lib/components/PrepMarker.svelte -->
<script lang="ts">
  /** A track row's gig-readiness: ✓ ready, or what's missing. Nothing for a track with no audio file. */
  import { prepSummary, type Prep } from '$lib/deck/prep';
  let { prep }: { prep: Prep | null } = $props();
  const label = $derived(!prep ? '' : prep.ready ? '✓' : prep.analysing ? '…' : prep.noGrid ? 'No grid' : prep.gridUnsure ? 'Grid?' : 'No cues');
</script>

{#if prep}
  <span class="prep" class:ready={prep.ready} class:warn={!prep.ready && !prep.analysing} title={prepSummary(prep)} aria-label={prepSummary(prep)}>{label}</span>
{:else}
  <span class="prep"></span>
{/if}

<style>
  .prep { font-size: 10.5px; white-space: nowrap; color: var(--text-subtle); text-align: center; }
  .ready { color: var(--ok, var(--text-muted)); }
  .warn { color: var(--warn); }
</style>
```

(Only the most important missing thing shows in the row; the tooltip has the rest.)

- [ ] **Step 2: Playlists and gigs**

In `PlaylistView.svelte`:
- `const anyPrep = $derived((open?.tracks ?? []).some((t) => t.prep));`, `let prepOnly = $state(false);`, reset `prepOnly = false` when the open playlist id changes.
- `const needsCount = $derived((open?.tracks ?? []).filter((t) => needsPrep(livePrep(t))).length);`
- In the header's action row, when `anyPrep`: `<button type="button" class="prep-filter" class:on={prepOnly} aria-pressed={prepOnly} onclick={() => (prepOnly = !prepOnly)}>Needs prep ({needsCount})</button>`.
- Row loop: skip rows where `prepOnly && !needsPrep(livePrep(entry.track))` (entries with no track are hidden when filtering). Keep the play context (`playlistCtx`, the queue) on the full list — the filter is a view.
- Add a marker cell `<PrepMarker prep={livePrep(t)} />` before the BPM cell, and widen the row's grid template by one `56px` column where `anyPrep`, matching how `anyBpm` adds its column (find the `grid-template-columns` rule and the header row's spacer spans and add one for prep in the same conditional way).

Do the same in `GigView.svelte`, per section (the section's count and run time stay for the whole section; a section whose rows are all hidden shows a muted "All ready" line instead of its rows, so the sketch structure stays visible).

While filtering, a deck edit that makes the loaded track ready leaves it in the list until the filter is toggled or the playlist reloads (so the row you're working on doesn't vanish under you): compute the hidden set from `t.prep` (the loaded value), not `livePrep`, and the count from `livePrep`. Pin that in the CDP run.

- [ ] **Step 3: Stick page — failing assertion first**

In `scripts/verify-sticks-api.ts`, after it sets up a stick whose selection holds a playlist with tracks (read the script; reuse its fixture), add:

```ts
const page = stickPage(db, stick.id)!;
assert(typeof page.prep.needs === 'number' && page.prep.tracks.every((t) => t.prep && !t.prep.ready), 'stick page lists the tracks that need prep');
assert(page.prep.needs === page.prep.tracks.length, 'count matches the list');
```

Run: `bun verify scripts/verify-sticks-api.ts` → FAIL (`page.prep` undefined).

- [ ] **Step 4: Stick page — server and view**

In `src/lib/server/stick/service.ts` `stickPage`, after `preview`:

```ts
	// What on this stick still needs prep: works unplugged, from what the selection puts on it.
	const desired = desiredState(db, stick.selection);
	const trackIds = [...new Set([...desired.tracks.values()].map((t) => t.trackId))];
	const prepMap = prepForTracks(db, trackIds);
	const needIds = trackIds.filter((id) => needsPrep(prepMap.get(id)));
	const rows = getTracksByIds(db, needIds);
	const tracks = needIds.flatMap((id) => (rows.has(id) ? [rows.get(id)!] : []))
		.sort((a, b) => a.artist.localeCompare(b.artist) || a.title.localeCompare(b.title));
```

and return `prep: { needs: tracks.length, tracks }`. Imports: `desiredState` from `./desired`, `prepForTracks` from `../deck/prep`, `needsPrep` from `$lib/deck/prep`, `getTracksByIds` from `../library/queries`. `getTracksByIds` computes `prep` itself; the extra `prepForTracks` call is the filter. The page refreshes every 1.5–5 s; if `desiredState` turns out slow on Luke's library copy (time it: under 50 ms is fine), cache the prep part per selection key for 10 s.

In `StickView.svelte`, under the next-sync summary:

```svelte
{#if page.prep.needs}
  <section class="needs-prep">
    <h3>Needs prep ({page.prep.needs})</h3>
    <div class="body">
      {#each page.prep.tracks as t (t.id)}
        <button type="button" class="row-btn" data-track-id={t.canPlay ? t.id : undefined}
          ondblclick={() => { if (t.canPlay) player.playFrom({ kind: 'playlist', playlistId: `stick:${page.stick.id}`, ids: page.prep.tracks.filter((x) => x.canPlay).map((x) => x.id) }, t.id, { trackId: t.id, title: t.title, artist: t.artist, thumbUrl: t.thumb_url, releaseId: t.release_id, bpm: t.bpm ?? null }); }}>
          <span class="title">{t.title}</span><span class="artist">{t.artist}</span><PrepMarker prep={livePrep(t)} />
        </button>
      {/each}
    </div>
  </section>
{:else if page.preview || page.prep}
  <p class="muted">Every track on this stick is ready.</p>
{/if}
```

The rows use `.body button.row-btn` so ↑/↓ walk them and the open deck follows focus (the deck's rule: rows with `data-track-id`). Style rows as a simple two-column list matching the page. Add the page type's `prep` field in StickView's local type.

- [ ] **Step 5: Run**

Run: `bun verify scripts/verify-sticks-api.ts && bun check`
Expected: pass.

- [ ] **Step 6: Drive it over CDP**

On the throwaway server: open a gig with mixed tracks → markers present, "Needs prep (N)" toggles rows, N matches the count of non-✓ markers; open the deck on a "No cues" row, press `1` → the row's marker turns ✓ at once and N drops by one, the row stays visible until the filter is toggled; open a stick (with `BOOTH_FAKE_VOLUMES` if none is plugged in) → "Needs prep" list, ↓ walks it and the open deck loads each. Screenshot gig and stick views.

- [ ] **Step 7: Commit**

```bash
git add src/lib/components/PrepMarker.svelte src/lib/deck/livePrep.svelte.ts src/lib/components/PlaylistView.svelte src/lib/components/GigView.svelte src/lib/server/stick/service.ts src/lib/components/StickView.svelte scripts/verify-sticks-api.ts
git commit -m "feat(deck): needs-prep markers and filter in gigs, playlists and sticks (BOO-145)"
```

---

### Task 10: Docs, Linear, final checks

**Files:**
- Modify: `docs/CONTEXT.md`
- Linear: BOO-145, BOO-157, BOO-149, project "Sync to stick" status update

- [ ] **Step 1: Whole-milestone checks**

Run: `bun check && bun verify scripts/verify-cloud-safe-imports.ts && bun verify scripts/verify-deck-cues-store.ts && bun verify scripts/verify-deck-prep.ts && bun verify scripts/verify-deck-routes.ts && bun verify scripts/verify-deck-cueedit.ts && bun verify scripts/verify-deck-edithistory.ts && bun verify scripts/verify-deck-tags.ts && bun verify scripts/verify-deck-data.ts && bun verify scripts/verify-grid-edits.ts && bun verify scripts/verify-stick-trackfiles.ts && bun verify scripts/verify-sticks-api.ts && bun verify scripts/verify-file-list.ts && bun verify scripts/verify-owned-writes.ts && bun verify scripts/verify-tag-schema.ts`
Expected: all pass. Also `bun run check:cloud` (the cloud build's type-check), since rows gained a field.

- [ ] **Step 2: CONTEXT.md**

Add "### Track deck: cues and readiness (BOO-145 milestone 3, 2026-11-2x)" after the grid section, in the house style (plain, the why for anything non-obvious): Booth's cue sets per file (whole set, clock 1, empty set means owned, undoing the first edit deletes it), precedence, the shared per-audio lookup, the readiness rule and where it's computed (one server function, the same pure rule on the client after local edits, `livePrep` for rows), the ready mark and when it's cleared, markers only in prep lists, the stick's `bcues:` key and why rekordbox keys kept their form, `BOOTH_DECK` (format, stable encoding so the startup check settles, restore only into an empty library and never with a write waiting), the keys. Update: the grid section's "Not yet written to managed files' tags (milestone 3)" sentence; the Takeover paragraph's "Not yet: rekordbox's grids and cues in a Booth field (with in-Booth grid editing)"; the Data model entry for migration 035; the Keyboard shortcuts list (1–8, M, ⌘Z in text fields); the file map's `components/deck/` line if it lists files; the "Known gaps" `Cmd+Z` line (it now undoes the field's typing by design).

- [ ] **Step 3: Commit**

```bash
git add docs/CONTEXT.md
git commit -m "docs: track deck cues and readiness (BOO-145)"
```

- [ ] **Step 4: Linear** (check `get_workspace` says `booth` first)

- BOO-145: if the spec's milestones are all done, move to Done with a short comment naming the milestone 3 commits; else leave In Progress with the comment. The spec's hardware check (a Booth-edited grid and Booth-set cues on the XDJ-700) belongs in BOO-149: add it to BOO-149's description if it isn't there.
- BOO-157: rewrite the description to what's left (the ½/×2 drift, plus anything this milestone didn't get to), comment naming the commits that fixed the rest.
- File follow-ups as short tickets for anything found on the way (e.g. memory cue colours for newer players, if it came up).
- Post or edit today's "Sync to stick" project status update: what's done (cues and readiness in the deck, cues on sticks, edits in managed files), what's next (XDJ-700 hardware check, BOO-146), what's risky (cues untested on a player), health honestly.
