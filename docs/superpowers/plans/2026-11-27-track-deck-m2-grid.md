# Track deck, milestone 2: fix the grid — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** From the open deck you can nudge the grid, halve or double it, type a BPM, put bar 1 at the playhead, confirm a grid or throw your edit away, with undo. The edit is stored per audio file and wins everywhere: the deck, the shown BPM and the stick. Booth's analysis keeps a confidence number per grid, and low-confidence grids say "grid unsure".

**Architecture:** A per-file grid edit (whole grid: tempo in hundredths, first beat, bar place) lives in a new table beside Booth's analysis, which is never touched by edits. One server module chooses each track's audio file and finds its edit (by file id, else by audio fingerprint). The deck route, the BPM resolver and the stick writer all go through it. The client does the edit maths in a pure module, applies changes instantly, and saves them after a short pause.

**Tech Stack:** SvelteKit + Svelte 5 runes, bun:sqlite, canvas 2D. Verification: house-style `scripts/verify-*.ts` scripts and headless Chrome over raw CDP.

**Spec:** `docs/superpowers/specs/2026-11-26-track-deck-design.md` (milestone 2, plus "Failures" for files that change or move). Read it, then docs/CONTEXT.md's "Track deck", "Booth's analysis in the app", "Sync to stick: the engine" and "Beat grids" sections.

## The clock grid edits are stored on (decided)

There are three clocks in play:

1. **The decoded-audio clock.** Time into the audio as ffmpeg and the browser decode it, after the encoder delay a file declares is dropped. Booth's analysis grid (before its shift), the stored waveforms and the browser decode all sit on it; M1 measured them lining up to the column for MP3, M4A and WAV.
2. **rekordbox's clock.** The decoded-audio clock plus the file's shift: its encoder delay, plus 19.6 ms for MP3 and −1 ms for AAC (`rekordboxShiftMs`). Sticks, rekordbox's grids and rekordbox's cues use it.
3. **The heard clock.** Where the audio element says it is, and later what actually comes out of the speakers. BOO-153 (ear check) asks whether the element matches clock 1. BOO-156 adds an output-latency offset.

**Edits are stored on clock 1, the decoded-audio clock, and carry no shift.** That's the clock you edit against: you line grid lines up with peaks in the waveform, and the waveform is clock 1. It's also where Booth's own grid already lives. Each pending correction then has exactly one place to go, and none of them is a stored edit:

- **BOO-153 changes the MP3 (or any) rekordbox offset:** this changes only the conversion from clock 1 to clock 2. This plan makes that a one-line change: analysis stores the file's encoder delay (a fact about the file), and the format adjustment is applied whenever a shift is needed. Edits don't move on the deck. On the stick they land at edit + new shift, which is where the user saw them in the audio. rekordbox's own cues and grid move on the deck, which is correct, because they're facts on clock 2.
- **BOO-153 finds the audio element itself early or late for a format,** or **BOO-156 adds a latency offset:** these move only the drawn playhead (clock 3 → clock 1). Never stored times.
- **BOO-153 finds Booth's tracker biased** (every grid early by a few ms on every format): that's a correction to the analysis grid, made at analysis time. Edits are absolute grids stored separately, so they don't move.

Rejected: storing on rekordbox's clock would bake today's 19.6 ms into every edit, so a corrected constant would move every MP3 edit while Booth's own grids stayed put. Storing on the heard clock would bake in whatever speakers were plugged in. One caution until BOO-156 lands: nudge by eye at deep zoom, not by ear while it plays, or the output latency gets baked into the edit. The CONTEXT note says so.

## Global Constraints

- Work on `main`. Commit after each task with "BOO-145" in the subject and the trailer `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Don't push.
- Never touch `~/.booth/booth.db` in tests or scripts. Copy it with `sqlite3 ~/.booth/booth.db ".backup '<scratch>/booth.db'"` (never `cp`: WAL).
- Throwaway servers run on port 5197 with `BOOTH_DB_PATH`, `BOOTH_SETTINGS_PATH`, `BOOTH_BACKUP_PATH`, `BOOTH_RECORDINGS_PATH`, `BOOTH_ANALYSIS_PATH` pointed into scratch, plus `BOOTH_NO_SYNC=1`. Kill only that server's PID, never a broad pkill (Luke's `bun dev` on 5173 must survive). Luke's `bun dev` hot-reloads edited code onto the real DB: the new migration will run there the moment it's saved. That's fine (it only adds a table and columns), but the analysis version bump in Task 5 starts re-analysing his library as soon as it reloads. Tell him before committing Task 5.
- Run only the verify scripts this plan names. Never loop over `scripts/verify-*`. Never write test cleanups that delete "all X": restore exact ids.
- No new npm dependencies.
- **Edits are stored on the decoded-audio clock with no shift in them** (see above). The only code that adds a shift to an edit is the stick writer. The only code that subtracts one is the deck route, and only for rekordbox's grid and cues.
- **Tempo is stored in hundredths of a BPM (an integer).** That's what a stick carries, so "the deck shows exactly what the stick gets" holds by construction. Period = 6 000 000 / tempoCenti ms. Valid tempos are 20.00–400.00 BPM (2000–40000), the range the BPM resolver already accepts.
- Precedence, everywhere: **your edit, then** (setting `rekordbox` and rekordbox has a grid) **rekordbox's grid, else Booth's grid.** This is M1's deck rule with the edit on top. The BPM resolver puts the edit tier first and leaves the rest of its ladder as it is.
- Edits are per audio file. Rows survive the file's row being deleted (no foreign key), so after Booth takes over a release the managed copy finds the edit by fingerprint.
- Laptop only. Booth Cloud reads the table if the snapshot has it and ignores it otherwise (guarded like `file_analysis`). There are no edit routes there.
- Talk to Luke at the level of the problem in reports.

## Review Focus

- **Re-analysis lands after an edit** (the Task 5 version bump re-analyses the whole library, and so will any later bump): the edit is unchanged, and "↺" returns to the new analysis grid. Test in Task 3.
- **The rekordbox offset or the playback offset changes later** (BOO-153, BOO-156): the edit's grid on the deck doesn't move, rekordbox's cues do, and the stick gets edit + current shift. Tests in Tasks 3 and 7.
- **A file that's re-tagged, replaced or taken over:** same audio keeps the edit (matched by fingerprint even when the original file's row is gone), different audio drops it, and "↺" on a copy also clears the edit found through the original. Test in Task 2.
- **Dragging or holding `.`** (dozens of changes a second), **then switching track mid-burst:** one save after the pause, sent for the right file, and one undo step for the whole burst. Test in Task 8.
- **Halve, double or a typed BPM on a grid that's right where you're looking:** the bar line nearest the playhead stays put, out-of-range tempos are refused rather than stored, and typing a BPM on a "no steady beat" track creates a grid with bar 1 at the playhead. Tests in Task 1, server validation in Task 3.

---

### Task 1: Grid edit maths

Pure functions the deck store and the server share. No I/O.

**Files:**
- Modify: `src/lib/deck/types.ts`
- Create: `src/lib/deck/gridEdit.ts`
- Test: `scripts/verify-deck-gridedit.ts`

**Interfaces:**
- Produces (in `types.ts`):
  ```ts
  /** A grid as an edit stores it: tempo in hundredths of a BPM, first beat at or after zero on the decoded-audio clock. */
  export interface GridSpec { tempoCenti: number; firstBeatMs: number; firstBeatInBar: number }
  export type GridEditKind = 'edited' | 'confirmed';
  ```
  `DeckGrid` gains `tempoCenti: number`, and `source` becomes `'booth' | 'rekordbox' | 'edit'`.
- Produces (in `gridEdit.ts`): `MIN_CENTI`, `MAX_CENTI`, `periodOf(centi)`, `normalize(beatMs, beatInBar, tempoCenti): GridSpec`, `validSpec(s): boolean`, `specOf(g: DeckGrid): GridSpec`, `toDeckGrid(s, source): DeckGrid`, `nudge(s, deltaMs)`, `nearestBeat(s, ms): { ms: number; inBar: number }`, `halve(s, aroundMs): GridSpec | null`, `double(s, aroundMs): GridSpec | null`, `withBpm(s | null, bpm, aroundMs): GridSpec | null`, `barOneAt(s, ms): GridSpec`.

- [ ] **Step 1: Write the failing test**

```ts
// scripts/verify-deck-gridedit.ts
// The deck's grid edits: nudge, halve, double, typed BPM, bar 1 here. Pure maths, shared with the server.
import { barOneAt, double, halve, nearestBeat, normalize, nudge, periodOf, toDeckGrid, validSpec, withBpm } from '../src/lib/deck/gridEdit';
import { beatsIn } from '../src/lib/deck/geometry';

let failures = 0;
const assert = (c: boolean, m: string) => (c ? console.log('ok:', m) : (console.error('FAIL:', m), failures++));
const near = (a: number, b: number, tol = 0.001) => Math.abs(a - b) <= tol;
const bars = (s: ReturnType<typeof normalize>, from: number, to: number) => beatsIn(toDeckGrid(s, 'edit'), from, to).filter((b) => b.bar).map((b) => b.ms);

// 120.00 BPM, a bar line at 100 ms.
const g = normalize(100, 1, 12000);
assert(g.firstBeatMs === 100 && g.firstBeatInBar === 1 && near(periodOf(12000), 500), 'normalize keeps a first beat already in range');
const back = normalize(100 - 500 * 7, 2, 12000);
assert(near(back.firstBeatMs, 100) && back.firstBeatInBar === 1, 'normalize moves to the first beat at or after zero, carrying the bar place');

// Nudge: later by 30, earlier by 130 wraps to the previous beat and its bar place.
assert(near(nudge(g, 30).firstBeatMs, 130), 'nudge later');
const early = nudge(g, -130);
assert(near(early.firstBeatMs, 470) && early.firstBeatInBar === 2, 'nudge earlier past zero wraps (bar 1 is now at −30, so 470 is beat 2)');
assert(near(bars(early, 0, 5000)[0], 1970), 'bar lines move with the nudge');

// Halve around 10 s: the bar line nearest 10 s stays put; tempo halves.
const nb = nearestBeat(g, 10_020);
assert(near(nb.ms, 10_100) && nb.inBar === 1, 'nearest beat and its place');
const h = halve(g, 10_020)!;
assert(h.tempoCenti === 6000 && bars(h, 9000, 11000).some((ms) => near(ms, 10_100)), 'halve keeps the nearest bar line');
const d = double(g, 10_020)!;
assert(d.tempoCenti === 24000 && bars(d, 9000, 11000).some((ms) => near(ms, 10_100)), 'double keeps the nearest bar line');
assert(halve(normalize(0, 1, 3000), 0) === null && double(normalize(0, 1, 30000), 0) === null, 'halve/double refuse to leave 20–400 BPM');

// Typed BPM: the beat nearest the playhead stays put, with its bar place.
const t = withBpm(g, 124, 20_050)!;
assert(t.tempoCenti === 12400, 'typed bpm in hundredths');
assert(beatsIn(toDeckGrid(t, 'edit'), 20_000, 20_200).some((b) => near(b.ms, 20_100)), 'typed bpm keeps the beat nearest the playhead');
assert(withBpm(g, 124.567, 0)!.tempoCenti === 12457, 'typed bpm rounds to hundredths');
assert(withBpm(g, 500, 0) === null && withBpm(g, Number.NaN, 0) === null, 'typed junk refused');
// No grid yet (no steady beat): bar 1 at the playhead.
const fresh = withBpm(null, 90, 12_345)!;
assert(bars(fresh, 12_000, 13_000).some((ms) => near(ms, 12_345)), 'typing a bpm with no grid puts bar 1 at the playhead');

// Bar 1 here: the grid shifts so a bar line sits exactly at the playhead.
const b1 = barOneAt(g, 7_330);
assert(bars(b1, 7_000, 8_000).some((ms) => near(ms, 7_330)), 'bar 1 lands on the playhead');
assert(b1.tempoCenti === g.tempoCenti, 'bar 1 keeps the tempo');

assert(validSpec(g) && !validSpec({ tempoCenti: 12000, firstBeatMs: 600, firstBeatInBar: 1 }) && !validSpec({ tempoCenti: 12000, firstBeatMs: 1, firstBeatInBar: 5 }) && !validSpec({ tempoCenti: 120.5, firstBeatMs: 1, firstBeatInBar: 1 }), 'validSpec');

if (failures) process.exit(1);
console.log('all ok');
```

- [ ] **Step 2: Run it to see it fail**

Run: `bun scripts/verify-deck-gridedit.ts`
Expected: fails to import `../src/lib/deck/gridEdit`.

- [ ] **Step 3: Types**

In `src/lib/deck/types.ts`, add `GridSpec` and `GridEditKind` as in Interfaces. Add `tempoCenti: number;` to `DeckGrid` and widen `source` to `'booth' | 'rekordbox' | 'edit'`. Update the file's top comment: "Every time here is in ms on the decoded-audio clock, which is what the audio element plays (see docs/CONTEXT.md, 'Track deck': the clocks)."

- [ ] **Step 4: Implement**

```ts
// src/lib/deck/gridEdit.ts
/**
 * Grid edits as pure maths, shared by the deck store and the server. A grid is
 * one fixed tempo in hundredths of a BPM (what a stick carries) and its first
 * beat at or after zero, on the decoded-audio clock.
 */
import type { DeckGrid, GridSpec } from './types';

/** The BPM resolver's plausible range, 20–400 BPM. */
export const MIN_CENTI = 2000;
export const MAX_CENTI = 40000;

export const periodOf = (tempoCenti: number) => 6_000_000 / tempoCenti;
const mod = (n: number, m: number) => ((n % m) + m) % m;

/** Any beat on a grid, with its place in the bar, moved to the first beat at or after zero. */
export function normalize(beatMs: number, beatInBar: number, tempoCenti: number): GridSpec {
	const p = periodOf(tempoCenti);
	const k = Math.ceil(-beatMs / p - 1e-9);
	return { tempoCenti, firstBeatMs: beatMs + k * p, firstBeatInBar: mod(beatInBar - 1 + k, 4) + 1 };
}

export function validSpec(s: GridSpec): boolean {
	return Number.isInteger(s.tempoCenti) && s.tempoCenti >= MIN_CENTI && s.tempoCenti <= MAX_CENTI
		&& Number.isFinite(s.firstBeatMs) && s.firstBeatMs >= 0 && s.firstBeatMs < periodOf(s.tempoCenti) + 1e-6
		&& Number.isInteger(s.firstBeatInBar) && s.firstBeatInBar >= 1 && s.firstBeatInBar <= 4;
}

export const specOf = (g: DeckGrid): GridSpec => ({ tempoCenti: g.tempoCenti, firstBeatMs: g.firstBeatMs, firstBeatInBar: g.firstBeatInBar });

export const toDeckGrid = (s: GridSpec, source: DeckGrid['source']): DeckGrid => ({
	periodMs: periodOf(s.tempoCenti), firstBeatMs: s.firstBeatMs, firstBeatInBar: s.firstBeatInBar, bpm: s.tempoCenti / 100, tempoCenti: s.tempoCenti, source,
});

export const nudge = (s: GridSpec, deltaMs: number): GridSpec => normalize(s.firstBeatMs + deltaMs, s.firstBeatInBar, s.tempoCenti);

export function nearestBeat(s: GridSpec, ms: number): { ms: number; inBar: number } {
	const p = periodOf(s.tempoCenti);
	const k = Math.round((ms - s.firstBeatMs) / p);
	return { ms: s.firstBeatMs + k * p, inBar: mod(s.firstBeatInBar - 1 + k, 4) + 1 };
}

/** The bar line nearest `ms`. */
function nearestBar(s: GridSpec, ms: number): number {
	const p = periodOf(s.tempoCenti);
	const b = nearestBeat(s, ms);
	const back = b.ms - (b.inBar - 1) * p; // the bar line this beat belongs to
	return ms - back > 2 * p ? back + 4 * p : back;
}

/** A new tempo anchored at a bar line, kept in range; null when it would leave 20–400 BPM. */
function retempo(tempoCenti: number, barMs: number): GridSpec | null {
	const c = Math.round(tempoCenti);
	if (!(c >= MIN_CENTI && c <= MAX_CENTI)) return null;
	return normalize(barMs, 1, c);
}

export const halve = (s: GridSpec, aroundMs: number) => retempo(s.tempoCenti / 2, nearestBar(s, aroundMs));
export const double = (s: GridSpec, aroundMs: number) => retempo(s.tempoCenti * 2, nearestBar(s, aroundMs));

/** A typed tempo, keeping the beat nearest the playhead (and its bar place) where it is. With no grid, bar 1 goes at the playhead. */
export function withBpm(s: GridSpec | null, bpm: number, aroundMs: number): GridSpec | null {
	if (!Number.isFinite(bpm)) return null;
	const c = Math.round(bpm * 100);
	if (!(c >= MIN_CENTI && c <= MAX_CENTI)) return null;
	if (!s) return normalize(aroundMs, 1, c);
	const b = nearestBeat(s, aroundMs);
	return normalize(b.ms, b.inBar, c);
}

/** Shift the grid so a beat sits exactly at `ms`, and make that beat bar 1. */
export function barOneAt(s: GridSpec, ms: number): GridSpec {
	return normalize(ms, 1, s.tempoCenti);
}
```

Note `nearestBar`: from the nearest beat, step back to its bar line. If that's more than two beats behind `ms`, the next bar line is nearer.

- [ ] **Step 5: Run the test**

Run: `bun scripts/verify-deck-gridedit.ts`
Expected: `all ok`. Also run `bun scripts/verify-deck-geometry.ts` and `bun run check`. Adding `tempoCenti` to `DeckGrid` breaks `deckData.ts` until Task 3. Add `tempoCenti` there now (in `gridFrom`, pass `Math.round(bpm * 100)`) so the tree type-checks.

- [ ] **Step 6: Commit**

```bash
git add src/lib/deck/types.ts src/lib/deck/gridEdit.ts src/lib/server/deck/deckData.ts scripts/verify-deck-gridedit.ts
git commit -m "feat(deck): grid edit maths (BOO-145)"
```

---

### Task 2: Where edits live, and which file a track plays

**Files:**
- Create: `src/lib/server/db/migrations/033_grid_edit.sql`
- Create: `src/lib/server/grid/edits.ts`
- Test: `scripts/verify-grid-edits.ts`

**Interfaces:**
- Consumes: `GridSpec`, `GridEditKind`, `validSpec` (Task 1).
- Produces (`grid/edits.ts`, pure SQL, cloud-safe: no fs, no env, no subprocess):
  ```ts
  export interface PlayingFile { id: string; path: string; present: number; fingerprint: string | null }
  export interface StoredGridEdit extends GridSpec { kind: GridEditKind; base: 'booth' | 'rekordbox' | 'none'; editedAt: string }
  export function playingFile(db, trackId: string, fileId?: string): PlayingFile | null
  export function playingFiles(db, trackIds: string[]): Map<string, PlayingFile>
  export function gridEditFor(db, file: Pick<PlayingFile, 'id' | 'fingerprint'>): StoredGridEdit | null
  export function gridEditsFor(db, files: Pick<PlayingFile, 'id' | 'fingerprint'>[]): Map<string, StoredGridEdit> // by file id
  export function saveGridEdit(db, file: Pick<PlayingFile, 'id' | 'fingerprint'>, spec: GridSpec, kind: GridEditKind, base: StoredGridEdit['base']): void
  export function clearGridEdit(db, file: Pick<PlayingFile, 'id' | 'fingerprint'>): void
  export function fileBelongsTo(db, trackId: string, fileId: string): boolean
  ```
- The migration also adds `file_analysis.start_ms` and `file_analysis.grid_confidence` (filled in Task 5), so there's one migration for the milestone.

- [ ] **Step 1: Write the failing test**

```ts
// scripts/verify-grid-edits.ts
// Grid edits per audio file: found by file id, else by fingerprint; dropped when the audio changes.
import { Database } from 'bun:sqlite';
import { runMigrations } from '../src/lib/server/db/migrate';
import { collate } from '../src/lib/server/library/collate';
import { clearGridEdit, fileBelongsTo, gridEditFor, gridEditsFor, playingFile, playingFiles, saveGridEdit } from '../src/lib/server/grid/edits';

let failures = 0;
const assert = (c: boolean, m: string) => (c ? console.log('ok:', m) : (console.error('FAIL:', m), failures++));

const db = new Database(':memory:');
db.exec('PRAGMA foreign_keys = ON');
runMigrations(db);
collate(db, 'local', {
	releases: [{ externalId: 'alb', title: 'Album', artist: 'Artist', year: 2020 }],
	tracks: ['one', 'two'].map((k, i) => ({ externalId: `f-${k}`, title: k, artist: 'Artist', album: 'Album', position: String(i + 1), filePath: `/m/${k}.mp3`, releaseExternalId: 'alb' })),
});
db.prepare(`INSERT INTO audio_file (id, path, fingerprint) VALUES ('f-one', '/m/one.mp3', 'fp1'), ('f-two', '/m/two.mp3', NULL)`).run();
const id = Object.fromEntries((db.prepare(`SELECT id, title FROM track`).all() as { id: string; title: string }[]).map((r) => [r.title, r.id]));
const spec = { tempoCenti: 12400, firstBeatMs: 123.4, firstBeatInBar: 2 };

// Which file a track plays: the linked file; a file_path match key wins (a takeover points it at the managed copy).
assert(playingFile(db, id.one)?.id === 'f-one', 'linked file');
assert(playingFiles(db, [id.one, id.two]).get(id.two)?.id === 'f-two', 'batch agrees');
db.prepare(`INSERT INTO audio_file (id, path, fingerprint) VALUES ('f-copy', '/booth/one.mp3', 'fp1')`).run();
db.prepare(`DELETE FROM match_key WHERE entity_kind = 'track' AND entity_id = ? AND key_type = 'file_path'`).run(id.one);
db.prepare(`INSERT INTO match_key (entity_kind, entity_id, key_type, key_value) VALUES ('track', ?, 'file_path', '/booth/one.mp3')`).run(id.one);
assert(playingFile(db, id.one)?.id === 'f-copy' && playingFiles(db, [id.one]).get(id.one)?.id === 'f-copy', 'match key wins, single and batch');
assert(playingFile(db, id.one, 'f-one')?.id === 'f-one', 'a chosen file wins');
assert(fileBelongsTo(db, id.one, 'f-one') && fileBelongsTo(db, id.one, 'f-copy') && !fileBelongsTo(db, id.one, 'f-two'), 'fileBelongsTo');

// Save and read back.
const one = { id: 'f-one', fingerprint: 'fp1' };
saveGridEdit(db, one, spec, 'edited', 'booth');
const e = gridEditFor(db, one);
assert(e?.tempoCenti === 12400 && e.firstBeatMs === 123.4 && e.firstBeatInBar === 2 && e.kind === 'edited' && e.base === 'booth', 'round trip');
saveGridEdit(db, one, { ...spec, firstBeatMs: 130 }, 'confirmed', 'booth');
assert(gridEditFor(db, one)?.firstBeatMs === 130 && gridEditFor(db, one)?.kind === 'confirmed', 'save replaces');

// Same audio elsewhere (the managed copy) finds it by fingerprint, even once the original's row is gone.
assert(gridEditFor(db, { id: 'f-copy', fingerprint: 'fp1' })?.firstBeatMs === 130, 'copy finds the edit by fingerprint');
db.prepare(`DELETE FROM source_link WHERE external_id = 'f-one'`).run();
db.prepare(`DELETE FROM audio_file WHERE id = 'f-one'`).run();
assert(gridEditFor(db, { id: 'f-copy', fingerprint: 'fp1' })?.firstBeatMs === 130, 'edit survives the original row being deleted');
assert(gridEditsFor(db, [{ id: 'f-copy', fingerprint: 'fp1' }]).get('f-copy')?.firstBeatMs === 130, 'batch finds it too');

// Different audio: the file's fingerprint changed, so the old times point at the wrong music.
saveGridEdit(db, { id: 'f-two', fingerprint: 'fpA' }, spec, 'edited', 'booth');
assert(gridEditFor(db, { id: 'f-two', fingerprint: 'fpA' }) !== null, 'same audio keeps it');
assert(gridEditFor(db, { id: 'f-two', fingerprint: 'fpB' }) === null, 'different audio drops it');
assert(gridEditFor(db, { id: 'f-two', fingerprint: null }) !== null, 'unknown fingerprint (not read yet) keeps it');

// ↺ on the copy clears the edit it found through the original, so it can't come back.
clearGridEdit(db, { id: 'f-copy', fingerprint: 'fp1' });
assert(gridEditFor(db, { id: 'f-copy', fingerprint: 'fp1' }) === null, 'clear removes edits found by fingerprint too');
assert(gridEditFor(db, { id: 'f-two', fingerprint: 'fpA' }) !== null, "clear leaves other files' edits alone");

if (failures) process.exit(1);
console.log('all ok');
```

- [ ] **Step 2: Run it to see it fail**

Run: `bun scripts/verify-grid-edits.ts`
Expected: fails to import `grid/edits`.

- [ ] **Step 3: Migration**

```sql
-- src/lib/server/db/migrations/033_grid_edit.sql
-- Your fix to a file's beat grid (BOO-145 milestone 2). The whole grid, not a
-- delta, so re-analysis can't move it: tempo in hundredths of a BPM (what a
-- stick carries), the first beat at or after zero and its place in the bar.
-- Times are on the decoded-audio clock (what ffmpeg and the browser decode,
-- encoder delay dropped), never rekordbox's: the shift to rekordbox's clock is
-- added only when writing a stick, so correcting that shift never moves an edit.
-- No foreign key: when Booth takes over a file its copy is a new row, and the
-- edit is found again by fingerprint after the original row goes.
-- kind: edited, or confirmed ("Grid looks right": the grid as it was, pinned).
-- base: whose grid was showing when the edit began. Laptop-only: not edits in
-- the cloud edit log.
CREATE TABLE grid_edit (
  file_id           TEXT PRIMARY KEY,
  fingerprint       TEXT,
  tempo_centi       INTEGER NOT NULL CHECK (tempo_centi BETWEEN 2000 AND 40000),
  first_beat_ms     REAL NOT NULL,
  first_beat_in_bar INTEGER NOT NULL CHECK (first_beat_in_bar BETWEEN 1 AND 4),
  kind              TEXT NOT NULL CHECK (kind IN ('edited', 'confirmed')),
  base              TEXT NOT NULL CHECK (base IN ('booth', 'rekordbox', 'none')),
  edited_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX grid_edit_fingerprint ON grid_edit(fingerprint);

-- The file's encoder delay as ffprobe reports it (its start time), so the shift
-- to rekordbox's clock is worked out when needed and a corrected format
-- adjustment needs no re-analysis. And how well the tracker's beats fit the grid.
ALTER TABLE file_analysis ADD COLUMN start_ms REAL;
ALTER TABLE file_analysis ADD COLUMN grid_confidence REAL;
```

- [ ] **Step 4: Implement `grid/edits.ts`**

```ts
// src/lib/server/grid/edits.ts
/**
 * Grid edits per audio file, and which file a track plays. Pure SQL so the
 * BPM resolver (cloud-safe) can use it. An edit is found by its file's id; failing
 * that, by the audio fingerprint, so a copy Booth made of the file (same audio)
 * carries it. An edit whose fingerprint differs from the file's is ignored: the
 * audio changed and its times would point at the wrong music.
 */
import type { Database } from 'bun:sqlite';
import type { GridEditKind, GridSpec } from '$lib/deck/types';

export interface PlayingFile { id: string; path: string; present: number; fingerprint: string | null }
export interface StoredGridEdit extends GridSpec { kind: GridEditKind; base: 'booth' | 'rekordbox' | 'none'; editedAt: string }

interface Row { file_id: string; fingerprint: string | null; tempo_centi: number; first_beat_ms: number; first_beat_in_bar: number; kind: GridEditKind; base: StoredGridEdit['base']; edited_at: string }
const toEdit = (r: Row): StoredGridEdit => ({ tempoCenti: r.tempo_centi, firstBeatMs: r.first_beat_ms, firstBeatInBar: r.first_beat_in_bar, kind: r.kind, base: r.base, editedAt: r.edited_at });
const COLS = `f.id, f.path, f.present, f.fingerprint`;
const marks = (n: number) => Array(n).fill('?').join(',');

/** The chosen file, else the file at the path playback streams (a takeover points it at the managed copy), else the linked local file. */
export function playingFile(db: Database, trackId: string, fileId?: string): PlayingFile | null {
	if (fileId) return db.prepare(`SELECT ${COLS} FROM audio_file f WHERE f.id = ?`).get(fileId) as PlayingFile | null;
	return playingFiles(db, [trackId]).get(trackId) ?? null;
}

export function playingFiles(db: Database, trackIds: string[]): Map<string, PlayingFile> {
	const out = new Map<string, PlayingFile>();
	if (!trackIds.length) return out;
	const streamed = db
		.prepare(
			`SELECT mk.entity_id AS track_id, ${COLS} FROM match_key mk JOIN audio_file f ON f.path = mk.key_value
			  WHERE mk.entity_kind = 'track' AND mk.key_type = 'file_path' AND mk.entity_id IN (${marks(trackIds.length)})`,
		)
		.all(...trackIds) as (PlayingFile & { track_id: string })[];
	for (const { track_id, ...f } of streamed) out.set(track_id, f);
	const rest = trackIds.filter((t) => !out.has(t));
	if (!rest.length) return out;
	const linked = db
		.prepare(
			`SELECT sl.entity_id AS track_id, ${COLS} FROM source_link sl JOIN audio_file f ON f.id = sl.external_id
			  WHERE sl.entity_kind = 'track' AND sl.source = 'local' AND sl.entity_id IN (${marks(rest.length)})
			  ORDER BY f.present ASC`, // present last, so it wins the set below
		)
		.all(...rest) as (PlayingFile & { track_id: string })[];
	for (const { track_id, ...f } of linked) out.set(track_id, f);
	return out;
}

export function fileBelongsTo(db: Database, trackId: string, fileId: string): boolean {
	return !!db
		.prepare(
			`SELECT 1 FROM source_link WHERE entity_kind = 'track' AND source = 'local' AND entity_id = ? AND external_id = ?
			 UNION SELECT 1 FROM match_key mk JOIN audio_file f ON f.path = mk.key_value
			  WHERE mk.entity_kind = 'track' AND mk.key_type = 'file_path' AND mk.entity_id = ? AND f.id = ?`,
		)
		.get(trackId, fileId, trackId, fileId);
}

const sameAudio = (edit: string | null, file: string | null) => edit == null || file == null || edit === file;

export function gridEditsFor(db: Database, files: Pick<PlayingFile, 'id' | 'fingerprint'>[]): Map<string, StoredGridEdit> {
	const out = new Map<string, StoredGridEdit>();
	if (!files.length) return out;
	try {
		const direct = db.prepare(`SELECT * FROM grid_edit WHERE file_id IN (${marks(files.length)})`).all(...files.map((f) => f.id)) as Row[];
		const byId = new Map(direct.map((r) => [r.file_id, r]));
		const fps = [...new Set(files.map((f) => f.fingerprint).filter((x): x is string => !!x))];
		const byFp = new Map<string, Row>();
		if (fps.length) {
			const rows = db.prepare(`SELECT * FROM grid_edit WHERE fingerprint IN (${marks(fps.length)}) ORDER BY edited_at`).all(...fps) as Row[];
			for (const r of rows) byFp.set(r.fingerprint!, r); // newest wins
		}
		for (const f of files) {
			const d = byId.get(f.id);
			if (d && sameAudio(d.fingerprint, f.fingerprint)) out.set(f.id, toEdit(d));
			else if (f.fingerprint && byFp.has(f.fingerprint)) out.set(f.id, toEdit(byFp.get(f.fingerprint)!));
		}
	} catch {
		// A Booth Cloud snapshot from an older desktop has no grid_edit table.
	}
	return out;
}

export const gridEditFor = (db: Database, file: Pick<PlayingFile, 'id' | 'fingerprint'>) => gridEditsFor(db, [file]).get(file.id) ?? null;

export function saveGridEdit(db: Database, file: Pick<PlayingFile, 'id' | 'fingerprint'>, spec: GridSpec, kind: GridEditKind, base: StoredGridEdit['base']): void {
	db.prepare(
		`INSERT INTO grid_edit (file_id, fingerprint, tempo_centi, first_beat_ms, first_beat_in_bar, kind, base, edited_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
		 ON CONFLICT (file_id) DO UPDATE SET fingerprint = excluded.fingerprint, tempo_centi = excluded.tempo_centi,
		   first_beat_ms = excluded.first_beat_ms, first_beat_in_bar = excluded.first_beat_in_bar,
		   kind = excluded.kind, base = excluded.base, edited_at = excluded.edited_at`,
	).run(file.id, file.fingerprint, spec.tempoCenti, spec.firstBeatMs, spec.firstBeatInBar, kind, base);
}

/** Removes the file's edit and any edit it would find by fingerprint, so a cleared edit can't come back through another copy. */
export function clearGridEdit(db: Database, file: Pick<PlayingFile, 'id' | 'fingerprint'>): void {
	db.prepare(`DELETE FROM grid_edit WHERE file_id = ? OR (? IS NOT NULL AND fingerprint = ?)`).run(file.id, file.fingerprint, file.fingerprint);
}
```

Scripts import `$lib` through the relative path. If `bun` can't resolve `$lib/deck/types` from a script, change this file's import to `../../deck/types` (type-only, so either works once compiled). `deckData.ts` already imports `$lib/deck/types` and its verify script runs, so this should be fine.

Check the ordering trick in `playingFiles`: M1's `fileFor` takes the linked file with `ORDER BY present DESC LIMIT 1`. Here every row is iterated and the last one wins, so `ASC` puts present files last. Keep it.

- [ ] **Step 5: Run the tests**

Run: `bun scripts/verify-grid-edits.ts && bun scripts/verify-deck-data.ts && bun scripts/verify-analysis-store.ts`
Expected: all pass (the migration adds nullable columns only).

- [ ] **Step 6: Commit**

```bash
git add src/lib/server/db/migrations/033_grid_edit.sql src/lib/server/grid/edits.ts scripts/verify-grid-edits.ts
git commit -m "feat(grid): per-file grid edits, found by fingerprint (BOO-145)"
```

---

### Task 3: The deck resolves the edit, and saves edits

**Files:**
- Modify: `src/lib/deck/types.ts` (`DeckTrack` fields)
- Modify: `src/lib/server/deck/deckData.ts`
- Create: `src/routes/api/deck/track/[trackId]/grid/+server.ts`
- Test: `scripts/verify-deck-data.ts` (extend)

**Interfaces:**
- Consumes: Task 1 (`normalize`, `validSpec`, `toDeckGrid`), Task 2 (`playingFile`, `gridEditFor`, `saveGridEdit`, `clearGridEdit`, `fileBelongsTo`).
- Produces: `DeckTrack` gains
  ```ts
  /** The grid without your edit: what "↺" goes back to (Booth's or rekordbox's, per the setting). */
  base: DeckGrid | null;
  edit: GridEditKind | null;
  /** How well Booth's beats fit its grid, 0–1; null until the file is analysed at version 2. */
  confidence: number | null;
  gridUnsure: boolean;
  /** Grid editing is on: the file is reachable, analysed (not pending) and has a waveform to line up against. */
  editable: boolean;
  ```
  `grid` is now `edit ? toDeckGrid(edit, 'edit') : base`.
- Produces: `PUT /api/deck/track/:trackId/grid` with body `{ fileId: string; spec: GridSpec; kind: GridEditKind }` → the new `DeckTrack`. `DELETE /api/deck/track/:trackId/grid?file=<id>` → the new `DeckTrack`. Errors: 400 bad spec or kind, 404 track or file not the track's, 409 not editable.
- `confidence` and `gridUnsure` stay `null`/`false` until Task 5.

- [ ] **Step 1: Extend the test (failing)**

Append to `scripts/verify-deck-data.ts`, before the final `failures` check. It reuses the file's `db`, `id`, `grid` (`{ periodMs: 500, offsetMs: 120, barPhase: 1, shiftMs: 45 }` on `f-one`) and `setBpmSource`:

```ts
import { saveGridEdit, clearGridEdit } from '../src/lib/server/grid/edits';
// (move this import to the top of the file with the others)

// Your edit wins over Booth's grid, and "↺" goes back to Booth's.
setBpmSource('booth');
const spec = { tempoCenti: 12400, firstBeatMs: 77.5, firstBeatInBar: 3 };
saveGridEdit(db, { id: 'f-one', fingerprint: null }, spec, 'edited', 'booth');
let e1 = deckTrack(db, id.one)!;
assert(e1.edit === 'edited' && e1.grid?.source === 'edit' && e1.grid.firstBeatMs === 77.5 && e1.grid.firstBeatInBar === 3 && e1.grid.bpm === 124, 'edit wins, untouched by any shift');
assert(e1.base?.source === 'booth' && e1.base.firstBeatMs === one.grid!.firstBeatMs, "base is Booth's grid");
assert(e1.editable, 'an analysed, present file is editable');

// Re-analysis (a new grid and a new shift) moves the base, never the edit.
db.prepare(`UPDATE file_analysis SET grid_offset_ms = 300, grid_shift_ms = 65, analysed_at = 'later' WHERE file_id = 'f-one'`).run();
e1 = deckTrack(db, id.one)!;
assert(e1.grid?.firstBeatMs === 77.5 && e1.grid.tempoCenti === 12400, 're-analysis leaves the edit where it was');
assert(e1.base!.firstBeatMs !== one.grid!.firstBeatMs, 'and moves the base');

// With the setting on rekordbox the edit still wins; base is rekordbox's grid.
db.prepare(`INSERT INTO source_facets (entity_kind, entity_id, source, key, value) VALUES ('track', ?, 'rekordbox', 'grid', ?)`).run(id.one, JSON.stringify([{ start: 0.2, bpm: 120, beat: 1 }]));
setBpmSource('rekordbox');
e1 = deckTrack(db, id.one)!;
assert(e1.grid?.source === 'edit' && e1.base?.source === 'rekordbox', 'rekordbox setting: edit wins, base is rekordbox');
clearGridEdit(db, { id: 'f-one', fingerprint: null });
assert(deckTrack(db, id.one)!.grid?.source === 'rekordbox' && deckTrack(db, id.one)!.edit === null, 'cleared: back to the base');
setBpmSource('booth');

// No steady beat: no base, but a typed grid is an edit like any other.
saveGridEdit(db, { id: 'f-two', fingerprint: null }, { tempoCenti: 9000, firstBeatMs: 10, firstBeatInBar: 1 }, 'edited', 'none');
const t2 = deckTrack(db, id.two)!;
assert(t2.base === null && t2.grid?.source === 'edit' && t2.editable, 'no_pulse: a typed grid shows, still editable');

// Not editable: not analysed yet, or the file is missing.
assert(!deckTrack(db, id.three)!.editable, 'pending: not editable');
```

Also update the existing first-beat assertions if the extended `DeckTrack` shape changes them (it shouldn't: `grid` for unedited tracks is M1's).

- [ ] **Step 2: Run it to see it fail**

Run: `bun scripts/verify-deck-data.ts`
Expected: FAIL on `edit wins` (no `edit` field).

- [ ] **Step 3: Types**

Add the five `DeckTrack` fields from Interfaces to `src/lib/deck/types.ts`, with their comments.

- [ ] **Step 4: Resolve in `deckData.ts`**

- Replace the local `FileRow` and `fileFor` with Task 2's `playingFile` (it also selects `fingerprint`). Keep `shiftFor` working off the `PlayingFile`.
- Rename the M1 grid block's output to `base`: the same `if (bpmSource() === 'rekordbox' && rbGrid?.length) … else if (a?.grid …)` logic, assigned to `out.base`. In `gridFrom`, set `tempoCenti` to `Math.round(bpm * 100)`. Booth's path already has `beats[0].tempoCenti`, so pass that through instead of re-deriving it.
- Then:

```ts
const edit = gridEditFor(db, file);
out.edit = edit?.kind ?? null;
out.grid = edit ? toDeckGrid(edit, 'edit') : out.base;
out.editable = (out.status === 'ok' || out.status === 'no_pulse' || out.status === 'no_grid') && out.waveformUrl !== null;
```

`base` defaults to `null`, `edit` to `null`, `confidence` to `null`, `gridUnsure` to `false`, `editable` to `false` in the `base` object at the top of `deckTrack` (rename the local `base` variable there to `empty`, to avoid the clash).

Update the module comment: "…then your edit over either. Edits are on the decoded-audio clock already and are never shifted here."

- [ ] **Step 5: The route**

```ts
// src/routes/api/deck/track/[trackId]/grid/+server.ts
import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { deckTrack } from '$lib/server/deck/deckData';
import { clearGridEdit, fileBelongsTo, playingFile, saveGridEdit } from '$lib/server/grid/edits';
import { normalize, validSpec } from '$lib/deck/gridEdit';
import type { GridSpec } from '$lib/deck/types';

function target(trackId: string, fileId: string | null) {
	const db = getDb();
	if (!fileId || !fileBelongsTo(db, trackId, fileId)) throw error(404, 'Not this track’s file');
	const before = deckTrack(db, trackId, fileId);
	if (!before) throw error(404, 'Track not found');
	if (!before.editable) throw error(409, 'Grid editing is off for this file');
	return { db, file: playingFile(db, trackId, fileId)!, before };
}

export const PUT: RequestHandler = async ({ params, request }) => {
	const body = (await request.json().catch(() => null)) as { fileId?: string; spec?: GridSpec; kind?: string } | null;
	const s = body?.spec;
	if (!s || (body.kind !== 'edited' && body.kind !== 'confirmed')) throw error(400, 'spec and kind required');
	// Normalise first: a client may send a first beat a hair outside [0, period).
	const spec = normalize(Number(s.firstBeatMs), Number(s.firstBeatInBar), Number(s.tempoCenti));
	if (!validSpec(spec)) throw error(400, 'Grid out of range');
	const { db, file, before } = target(params.trackId, body.fileId ?? null);
	saveGridEdit(db, file, spec, body.kind, before.base?.source === 'rekordbox' ? 'rekordbox' : before.base ? 'booth' : 'none');
	return json(deckTrack(db, params.trackId, file.id));
};

export const DELETE: RequestHandler = ({ params, url }) => {
	const { db, file } = target(params.trackId, url.searchParams.get('file'));
	clearGridEdit(db, file);
	return json(deckTrack(db, params.trackId, file.id));
};
```

`normalize` with a non-integer `tempoCenti` keeps it, so `validSpec` rejects it. Check that `normalize(NaN, …)` yields a spec `validSpec` rejects (NaN fails `Number.isFinite`).

- [ ] **Step 6: Route check over HTTP (5197, scratch DB)**

Start a throwaway server on a scratch copy (Global Constraints). Pick an analysed track: `sqlite3 <scratch>/booth.db "SELECT sl.entity_id, sl.external_id FROM source_link sl JOIN file_analysis a ON a.file_id = sl.external_id WHERE sl.source='local' AND a.status='ok' LIMIT 1"`. Then:

```bash
curl -s -X PUT localhost:5197/api/deck/track/$T/grid -H 'content-type: application/json' -d "{\"fileId\":\"$F\",\"spec\":{\"tempoCenti\":12400,\"firstBeatMs\":50,\"firstBeatInBar\":1},\"kind\":\"edited\"}" | jq '.grid,.edit'
curl -s -o /dev/null -w '%{http_code}\n' -X PUT localhost:5197/api/deck/track/$T/grid -H 'content-type: application/json' -d "{\"fileId\":\"$F\",\"spec\":{\"tempoCenti\":99999,\"firstBeatMs\":50,\"firstBeatInBar\":1},\"kind\":\"edited\"}"   # 400
curl -s -o /dev/null -w '%{http_code}\n' -X PUT localhost:5197/api/deck/track/$T/grid -H 'content-type: application/json' -d '{"fileId":"nope","spec":{"tempoCenti":12400,"firstBeatMs":50,"firstBeatInBar":1},"kind":"edited"}'   # 404
curl -s -X DELETE "localhost:5197/api/deck/track/$T/grid?file=$F" | jq '.edit'   # null
```

Expected: the grid with `source: "edit"` and `edit: "edited"`, then 400, 404, and `null`.

- [ ] **Step 7: Commit**

```bash
git add src/lib/deck/types.ts src/lib/server/deck/deckData.ts "src/routes/api/deck/track/[trackId]/grid/+server.ts" scripts/verify-deck-data.ts
git commit -m "feat(deck): the deck shows your grid edit and saves it (BOO-145)"
```

---

### Task 4: A confidence number for each grid, calibrated

**Files:**
- Modify: `src/lib/server/analysis/grid.ts` (add `gridConfidence`, `GRID_UNSURE_BELOW`)
- Create: `scripts/grid-confidence-calibrate.ts`
- Test: `scripts/verify-grid-confidence.ts`

**Interfaces:**
- Produces: `gridConfidence(g: Grid, beatsMs: number[]): number`, the share of the tracker's beats within 25 ms of the fitted (unfolded) grid. Also `GRID_UNSURE_BELOW: number`, chosen in Step 5.

Why 25 ms against the unfolded grid: the existing `inliers` counts beats within a quarter beat (≈125 ms at 120 BPM), which is far too loose to say a grid is off, and the folded grid would count half a double-time tracker's beats as misses. The calibration prints `inliers` too. If it separates better, use it instead and say so in the CONTEXT note.

What confidence can't catch: a tracker that hears the track steadily at the wrong octave fits its own grid perfectly. Octave mistakes stay a "listen to it" problem; halve/double exists for them. Say so in the note.

- [ ] **Step 1: Write the failing test**

```ts
// scripts/verify-grid-confidence.ts
// How well a tracker's beats fit its grid: the share within 25 ms.
import { fitGrid, gridConfidence } from '../src/lib/server/analysis/grid';

let failures = 0;
const assert = (c: boolean, m: string) => (c ? console.log('ok:', m) : (console.error('FAIL:', m), failures++));

const steady = Array.from({ length: 200 }, (_, k) => 100 + k * 500);
const g = fitGrid(steady)!;
assert(gridConfidence(g, steady) === 1, 'a steady track fits fully');

// Live drumming: beats wander ±40 ms around the grid.
let s = 7;
const rand = () => ((s = (Math.imul(s, 1103515245) + 12345) >>> 0) / 2 ** 32);
const loose = steady.map((b) => b + (rand() - 0.5) * 80);
const gl = fitGrid(loose)!;
const c = gridConfidence(gl, loose);
assert(c > 0.4 && c < 0.8, `a wandering track fits partly (${c.toFixed(2)})`);
assert(gridConfidence(g, []) === 0, 'no beats: zero');

if (failures) process.exit(1);
console.log('all ok');
```

- [ ] **Step 2: Run it to see it fail**

Run: `bun scripts/verify-grid-confidence.ts`
Expected: `gridConfidence` is not exported.

- [ ] **Step 3: Implement**

In `grid.ts`, after `fitGrid`:

```ts
/** How well a tracker's beats fit a fitted (unfolded) grid: the share within 25 ms of a grid line. beat_this works in 20 ms frames. */
export function gridConfidence(g: Grid, beatsMs: number[]): number {
	if (!beatsMs.length) return 0;
	const on = beatsMs.filter((b) => Math.abs(b - (g.offsetMs + Math.round((b - g.offsetMs) / g.periodMs) * g.periodMs)) <= 25).length;
	return on / beatsMs.length;
}

/** Below this, the deck says "grid unsure". Calibrated on the 300-track sample against rekordbox (docs/CONTEXT.md, "Track deck"). */
export const GRID_UNSURE_BELOW = 0.6; // provisional until Task 4 Step 5
```

- [ ] **Step 4: Calibration script**

```ts
// scripts/grid-confidence-calibrate.ts
/**
 * Picks the "grid unsure" threshold: for each track in a beatgrid-truth sample,
 * Booth's grid (as analysis builds it) against rekordbox's, alongside the grid's
 * confidence. "Off" means a different tempo (beyond 0.1 BPM, octaves included)
 * or under half of rekordbox's beats within 25 ms. rekordbox's phase is wrong on
 * some of these (CONTEXT, "Beat grids"), so "off" is a proxy, not the truth.
 *
 *   bun scripts/grid-confidence-calibrate.ts TRUTH.jsonl BOOTH-BEATS.jsonl
 */
import { readFileSync } from 'node:fs';
import { fitGrid, gridConfidence, rekordboxShiftMs, storedGrid } from '../src/lib/server/analysis/grid';

const [truthPath, beatsPath] = process.argv.slice(2);
const jsonl = <T>(p: string): T[] => readFileSync(p, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const truth = new Map(jsonl<{ id: string; path: string; bpm: number; beatsMs: number[] }>(truthPath).map((t) => [t.id, t]));
const rows: { conf: number; inliers: number; off: boolean }[] = [];
for (const r of jsonl<{ id: string; beatsMs?: number[]; downbeatsMs?: number[] }>(beatsPath)) {
	const t = truth.get(r.id);
	const fitted = r.beatsMs ? fitGrid(r.beatsMs) : null;
	if (!t || !fitted || fitted.inliers < 0.5) continue; // no_pulse tracks are flagged already
	const g = storedGrid(fitted, r.downbeatsMs ?? [], rekordboxShiftMs(t.path));
	const anchor = g.offsetMs + g.shiftMs;
	const lock = t.beatsMs.filter((b) => Math.abs(b - (anchor + Math.round((b - anchor) / g.periodMs) * g.periodMs)) <= 25).length / t.beatsMs.length;
	const off = Math.abs(60000 / g.periodMs - t.bpm) > 0.1 || lock < 0.5;
	rows.push({ conf: gridConfidence(fitted, r.beatsMs!), inliers: fitted.inliers, off });
}
const offN = rows.filter((r) => r.off).length;
console.log(`${rows.length} gridded tracks, ${offN} off against rekordbox`);
for (const key of ['conf', 'inliers'] as const) {
	console.log(`\n${key}: threshold  flagged  off-caught  flagged-that-are-off`);
	for (let th = 0.3; th <= 0.951; th += 0.05) {
		const flagged = rows.filter((r) => r[key] < th);
		const caught = flagged.filter((r) => r.off).length;
		console.log(`  ${th.toFixed(2)}  ${((100 * flagged.length) / rows.length).toFixed(0).padStart(5)}%  ${((100 * caught) / Math.max(1, offN)).toFixed(0).padStart(8)}%  ${((100 * caught) / Math.max(1, flagged.length)).toFixed(0).padStart(8)}%`);
	}
}
```

- [ ] **Step 5: Run the calibration and set the threshold**

This needs the beat model (`~/.booth/models/beat_this-final0.onnx`) and rekordbox's local analysis files, both on Luke's Mac. Each job holds several GB, so use two jobs; it takes roughly 15–25 minutes.

```bash
S=<scratchpad>
sqlite3 ~/.booth/booth.db ".backup '$S/booth.db'"
BOOTH_DB_PATH=$S/booth.db bun scripts/beatgrid-truth.ts --out $S/truth.jsonl --limit 300
bun scripts/beatgrid/run_booth_beats.ts $S/truth.jsonl $S/booth-beats.jsonl --jobs 2
bun scripts/grid-confidence-calibrate.ts $S/truth.jsonl $S/booth-beats.jsonl | tee $S/calibration.txt
```

The default seed gives the same 300-track sample as October, if the library hasn't changed much. Choosing: take the measure (`conf` or `inliers`) and threshold that catch the most "off" grids while flagging at most 15% of gridded tracks. The point is that most of the library isn't flagged (spec: "most of the library's grids are already right"). Set `GRID_UNSURE_BELOW` to it, drop the "provisional" comment, and keep `$S/calibration.txt`'s table for the CONTEXT note (Task 10). If `inliers` won, change `gridConfidence` to return `g.inliers` (and its test to match).

- [ ] **Step 6: Run the tests and commit**

Run: `bun scripts/verify-grid-confidence.ts`
Expected: `all ok`.

```bash
git add src/lib/server/analysis/grid.ts scripts/grid-confidence-calibrate.ts scripts/verify-grid-confidence.ts
git commit -m "feat(analysis): grid confidence, calibrated against rekordbox (BOO-145)"
```

---

### Task 5: Analysis keeps confidence and encoder delay; "grid unsure"

**Files:**
- Modify: `src/lib/server/analysis/grid.ts` (split `rekordboxShiftMs`)
- Modify: `src/lib/server/analysis/analyzeFile.ts`
- Modify: `src/lib/server/analysis/store.ts`
- Modify: `src/lib/server/deck/deckData.ts`
- Test: `scripts/verify-analysis-store.ts` (extend), `scripts/verify-deck-data.ts` (extend)

**Interfaces:**
- Produces (`grid.ts`): `probeStartMs(path): number` (ffprobe), `shiftFromStart(startMs: number, path: string): number` (pure: start + the format adjustment), and `rekordboxShiftMs(path)` kept as `shiftFromStart(probeStartMs(path), path)`.
- Produces: `FileAnalysis` gains `startMs: number` and `confidence: number | null`. `StoredAnalysis` gains `startMs: number | null`, `confidence: number | null` and `shiftMs: number | null` (from `start_ms` and the file's path when known, else the stored `grid_shift_ms`). `loadAnalysis` fills `grid.shiftMs` the same way.
- `ANALYSIS_VERSION` becomes 2.
- `DeckTrack.confidence` and `gridUnsure` filled: unsure when the shown grid is Booth's (not an edit, not rekordbox's), confidence is known, and it's below `GRID_UNSURE_BELOW`.

- [ ] **Step 1: Extend the tests (failing)**

In `scripts/verify-analysis-store.ts`, add a case that saves an analysis with `startMs: 25.1, confidence: 0.83` for a file whose `audio_file.path` ends `.mp3`, and assert:

```ts
const back = loadAnalysis(db, fileId, { waveforms: false })!;
assert(back.startMs === 25.1 && back.confidence === 0.83, 'start and confidence stored');
assert(Math.abs(back.shiftMs! - (25.1 + 19.6)) < 1e-9 && Math.abs(back.grid!.shiftMs - (25.1 + 19.6)) < 1e-9, 'shift worked out from the start time and format, not stored');
```

The script's existing `saveAnalysis` calls pass `FileAnalysis` objects. Add `startMs` and `confidence` to them, or TypeScript will complain under `bun run check` (bun itself won't).

In `scripts/verify-deck-data.ts`:

```ts
// Grid unsure: Booth's grid with low confidence; not when it's your edit or rekordbox's.
db.prepare(`UPDATE file_analysis SET grid_confidence = 0.2 WHERE file_id = 'f-one'`).run();
setBpmSource('booth');
assert(deckTrack(db, id.one)!.gridUnsure && deckTrack(db, id.one)!.confidence === 0.2, "low confidence: Booth's grid is unsure");
saveGridEdit(db, { id: 'f-one', fingerprint: null }, { tempoCenti: 12000, firstBeatMs: 10, firstBeatInBar: 1 }, 'confirmed', 'booth');
assert(!deckTrack(db, id.one)!.gridUnsure, 'confirmed: not unsure');
clearGridEdit(db, { id: 'f-one', fingerprint: null });
db.prepare(`UPDATE file_analysis SET grid_confidence = NULL WHERE file_id = 'f-one'`).run();
assert(!deckTrack(db, id.one)!.gridUnsure, 'unknown confidence (analysed before version 2): not flagged');
```

- [ ] **Step 2: Run them to see them fail**

Run: `bun scripts/verify-analysis-store.ts; bun scripts/verify-deck-data.ts`
Expected: FAIL on the new assertions.

- [ ] **Step 3: Split the shift**

```ts
/** The audio stream's start time: the encoder delay ffmpeg (and browsers) drop. 25 ms for a LAME MP3, 48 ms for AAC, 0 without a tag. */
export function probeStartMs(path: string): number {
	const probe = Bun.spawnSync(['ffprobe', '-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=start_time', '-of', 'csv=p=0', path]);
	return (Number(probe.stdout.toString().trim().replace(/,$/, '')) || 0) * 1000;
}

/**
 * rekordbox's clock runs later than the decoded audio by the encoder delay
 * (rekordbox evidently keeps it) plus what was left over against rekordbox's
 * grids on 300 tracks: about 20 ms more for MP3, about none for AAC. Pure, and
 * applied whenever a shift is needed, so correcting these numbers (BOO-153)
 * needs no re-analysis and never moves a grid edit, which carries no shift.
 */
export function shiftFromStart(startMs: number, path: string): number {
	const ext = path.split('.').at(-1)!.toLowerCase();
	return startMs + (ext === 'mp3' ? 19.6 : ext === 'm4a' || ext === 'aac' ? -1 : 0);
}

export function rekordboxShiftMs(path: string): number {
	return shiftFromStart(probeStartMs(path), path);
}
```

- [ ] **Step 4: Analysis records them**

In `analyzeFile.ts`: bump `ANALYSIS_VERSION` to 2, with a comment line saying "2: grid confidence and the encoder delay (BOO-145)". Add `startMs: number; confidence: number | null` to `FileAnalysis`. In `analyzeFile`, compute `const startMs = probeStartMs(path);` once. `no_grid` returns `confidence: null`. `no_pulse` returns `confidence: fitted ? gridConfidence(fitted, beatMs) : null`. `ok` returns `storedGrid(fitted, downbeatsMs, shiftFromStart(startMs, path))` and `confidence: gridConfidence(fitted, beatMs)`, where `beatMs = beats.map((b) => b * 1000)` is computed once and reused for `fitGrid`.

The worker sends the whole result minus waveforms (`worker.ts` `rest`), so the new fields reach the server without changes there.

- [ ] **Step 5: Store them**

In `store.ts` `saveAnalysis`: add `start_ms` and `grid_confidence` to the INSERT column list, the VALUES, and the `ON CONFLICT … DO UPDATE SET` list, from `a?.startMs ?? null` and `a?.confidence ?? null`. Keep writing `grid_shift_ms` (from `a.grid.shiftMs`): older code and Booth Cloud read it.

In `loadAnalysis`, read the path too:

```ts
const r = db.prepare(`SELECT fa.*, af.path FROM file_analysis fa LEFT JOIN audio_file af ON af.id = fa.file_id WHERE fa.file_id = ?`).get(fileId) as (Row & { path: string | null }) | null;
// …
const shiftMs = r.start_ms != null && r.path ? shiftFromStart(r.start_ms, r.path) : r.grid_shift_ms;
```

Add `start_ms: number | null; grid_confidence: number | null` to `Row`. Return `startMs`, `confidence` and `shiftMs`, and use `shiftMs ?? 0` for `grid.shiftMs`. `store.ts` importing `shiftFromStart` from `./grid` is fine: grid.ts only touches `Bun.spawnSync` inside `probeStartMs`.

- [ ] **Step 6: Deck**

In `deckData.ts`: `shiftFor(file, a?.shiftMs ?? undefined)` (files with a start time but no grid no longer need ffprobe). Then:

```ts
out.confidence = a?.confidence ?? null;
out.gridUnsure = out.grid?.source === 'booth' && out.confidence !== null && out.confidence < GRID_UNSURE_BELOW;
```

- [ ] **Step 7: Run the tests**

Run: `bun scripts/verify-analysis-store.ts && bun scripts/verify-deck-data.ts && bun scripts/verify-analysis-run.ts && bun scripts/verify-analysis-queue.ts && bun scripts/verify-stick-trackfiles.ts && bun run check`
Expected: all pass. `verify-analysis-queue` may assert on version 1 rows being current. If it does, update it to `ANALYSIS_VERSION` rather than a literal.

- [ ] **Step 8: Tell Luke, then commit**

Committing this (and his `bun dev` hot-reloading it) re-analyses his whole library in the background, roughly 7–8 s a file on one worker, so several hours. Every stick's analysis gets rewritten on its next sync. Until a file is redone, it shows its old grid with confidence unknown (not flagged). Say this to Luke before committing.

```bash
git add src/lib/server/analysis src/lib/server/deck/deckData.ts scripts/verify-analysis-store.ts scripts/verify-deck-data.ts
git commit -m "feat(analysis): keep grid confidence and encoder delay; grid unsure in the deck (BOO-145)"
```

---

### Task 6: The shown BPM follows your edit

**Files:**
- Modify: `src/lib/bpm.ts` (provider `'edit'`)
- Modify: `src/lib/server/library/bpm.ts`
- Modify: `src/lib/server/library/queries.ts:604`, `src/lib/server/takeover/engine.ts:124-127`
- Test: `scripts/verify-bpm-precedence.ts` (extend)

**Interfaces:**
- Consumes: Task 2 (`playingFiles`, `gridEditsFor`).
- Produces: `BpmProvider` includes `'edit'`. `resolveBpmForTracks` puts a track's grid edit (tempoCenti / 100) above everything, and reads Booth's analysis from the file the track plays (`playingFiles`), the same file the deck uses. Single-track callers go through `resolveBpmForTracks(db, [id])`, so there is one resolver.

Why the file matters: M1 saw the bar say 96.07 (rekordbox) while the deck drew Booth's 99.99. The BPM resolver looked up Booth's analysis through the track's link, the deck through the file playback streams, and after a takeover those differ.

- [ ] **Step 1: Extend the test (failing)**

Add to `scripts/verify-bpm-precedence.ts`, building on its DB setup. It already has tracks with `file_analysis` rows; read the file to reuse its ids. Use a track with an analysed file `F` and track id `T`:

```ts
import { saveGridEdit } from '../src/lib/server/grid/edits';

saveGridEdit(db, { id: F, fingerprint: null }, { tempoCenti: 12345, firstBeatMs: 0, firstBeatInBar: 1 }, 'edited', 'booth');
for (const src of ['booth', 'rekordbox'] as const) {
	setBpmSource(src);
	const r = resolveBpmForTracks(db, [T]).get(T);
	assert(r?.value === 123.45 && r.provider === 'edit', `edit leads under ${src}`);
}
setBpmSource('booth');
```

Add a takeover-shaped case too: a second `audio_file` at a new path with its own `file_analysis` (bpm 99.99), and the track's `file_path` match key pointed at it. Assert `resolveBpmForTracks` gives 99.99 from `booth`, i.e. it reads the file playback streams.

- [ ] **Step 2: Run it to see it fail**

Run: `bun scripts/verify-bpm-precedence.ts`
Expected: FAIL on `edit leads`.

- [ ] **Step 3: Implement**

- `src/lib/bpm.ts`: `export type BpmProvider = 'edit' | 'booth' | 'rekordbox' | 'analysis' | 'tag' | 'tapped';`
- `src/lib/server/library/bpm.ts`:
  - `const GRID_EDIT_SOURCE = 'booth-grid';` with a doc comment ("your fix to the track's grid, per audio file: above everything, under either setting").
  - `precedence()` starts with `{ provider: 'edit', source: GRID_EDIT_SOURCE, key: BPM_KEY_TAG }`. Update its doc comment: "Your grid edit first: it's what the deck draws and the stick carries."
  - In `resolveBpmForTracks`, replace the analysis block's `source_link` join with:

```ts
const files = playingFiles(db, trackIds);
const byFile = new Map<string, string[]>(); // file id → track ids (one file can back several tracks)
for (const [t, f] of files) byFile.set(f.id, [...(byFile.get(f.id) ?? []), t]);
const push = (trackId: string, source: string, value: number) => {
	const list = byTrack.get(trackId) ?? [];
	list.push({ source, key: BPM_KEY_TAG, value: String(value) });
	byTrack.set(trackId, list);
};
try {
	const ids = [...byFile.keys()];
	if (ids.length) {
		const analysed = db.prepare(`SELECT file_id, bpm FROM file_analysis WHERE status = 'ok' AND bpm IS NOT NULL AND file_id IN (${ids.map(() => '?').join(',')})`).all(...ids) as { file_id: string; bpm: number }[];
		for (const a of analysed) for (const t of byFile.get(a.file_id) ?? []) push(t, BOOTH_ANALYSIS_SOURCE, a.bpm);
	}
} catch {
	// No analysis table: the other opinions stand.
}
for (const [fileId, e] of gridEditsFor(db, [...files.values()])) for (const t of byFile.get(fileId) ?? []) push(t, GRID_EDIT_SOURCE, e.tempoCenti / 100);
```

  `playingFiles` uses `match_key`, `audio_file` and `source_link`, all of which a Booth Cloud snapshot has. Wrap it in the same try if `verify-cloud*` scripts touch this path; check with `grep -l resolveBpmForTracks scripts/verify-*`.
- `queries.ts` track detail: `bpm: resolveBpmForTracks(db, [track.id]).get(track.id) ?? null,`. Remove the now-unused imports if TypeScript flags them. This also fixes the detail pane not seeing Booth's analysis.
- `takeover/engine.ts`: replace the `tapped` / `facetRows` / `resolveBpm` lines with `const shown = resolveBpmForTracks(db, [trackId]).get(trackId) ?? null;` and keep the `bpmAnalyzed` fallback on the `bpm:` line. Update the comment above it: "The tempo Booth shows (your grid, then the analysis setting's order, then the tag, then a tap)."

- [ ] **Step 4: Run the tests**

Run: `bun scripts/verify-bpm-precedence.ts && bun scripts/verify-bpm.ts && bun run check`, plus any takeover verify script that asserts on written BPMs (`grep -l "bpm" scripts/verify-takeover*.ts`, run those).
Expected: all pass.

- [ ] **Step 5: Commit**

```bash
git add src/lib/bpm.ts src/lib/server/library/bpm.ts src/lib/server/library/queries.ts src/lib/server/takeover/engine.ts scripts/verify-bpm-precedence.ts
git commit -m "feat(bpm): the shown tempo follows your grid edit (BOO-145)"
```

---

### Task 7: The stick carries your edit

**Files:**
- Modify: `src/lib/server/analysis/grid.ts` (add `storedFromSpec`)
- Modify: `src/lib/server/stick/trackFiles.ts`
- Test: `scripts/verify-stick-trackfiles.ts` (extend)

**Interfaces:**
- Consumes: Task 2 (`gridEditFor`), Task 5 (`StoredAnalysis.shiftMs`, `rekordboxShiftMs`).
- Produces: `storedFromSpec(spec: GridSpec, shiftMs: number): StoredGrid`. Feeding it to `beatsFromStored` gives the edit's beats exactly, plus the shift, in whole ms.
- Analysis keys: Booth's key becomes `booth:<version>:<analysed_at>:s<shift to 0.1 ms>`, so a corrected shift rewrites sticks. An edit appends `:grid:<12-hex sha1 of the spec and shift>` to Booth's or rekordbox's key, before the cue part. With an edit, Booth's files are built with the edit's beats. rekordbox's files get their PQTZ replaced (`withBeatGrid`, which drops PQT2) in both the .DAT and the .EXT.

- [ ] **Step 1: Extend the test (failing)**

In `scripts/verify-stick-trackfiles.ts`, after the cue cases (it has `db`, `mp3`, `rb`, `planned`, `copied`, `readBeatGrid`):

```ts
const { saveGridEdit } = await import('../src/lib/server/grid/edits');
const { loadAnalysis } = await import('../src/lib/server/analysis/store');

const keyBefore = analysisKeyFor(db, 'f1', 't1', mp3, 20000, rb);
const spec = { tempoCenti: 12400, firstBeatMs: 33.3, firstBeatInBar: 2 };
saveGridEdit(db, { id: 'f1', fingerprint: null }, spec, 'edited', 'booth');
const editKey = analysisKeyFor(db, 'f1', 't1', mp3, 20000, rb);
assert(editKey !== keyBefore && editKey.includes(':grid:'), 'an edit changes the analysis key');
const edited = analysisFiles(db, { ...(planned as object), analysisKey: editKey } as never, copied, rb)!;
const beats = readBeatGrid(edited.dat)!.beats;
const shift = loadAnalysis(db, 'f1', { waveforms: false })!.shiftMs!;
// The edit lands at edit + the file's current shift (rekordbox's clock), at the edit's tempo.
const firstMs = 33.3 + shift < 0 ? 33.3 + shift + 6_000_000 / 12400 : 33.3 + shift;
assert(beats[0].tempoCenti === 12400 && Math.abs(beats[0].timeMs - firstMs) <= 1 && beats[0].beatInBar === 2, `stick grid is the edit plus the shift (${beats[0].timeMs} vs ${firstMs.toFixed(1)})`);
assert(edited.tempoCenti === 12400, 'tempo for the cue writer is the edit’s');

// A corrected shift (BOO-153) changes the key and moves the stick grid by the change, while the edit row is untouched.
db.prepare(`UPDATE file_analysis SET start_ms = COALESCE(start_ms, 0) + 5 WHERE file_id = 'f1'`).run();
assert(analysisKeyFor(db, 'f1', 't1', mp3, 20000, rb) !== editKey, 'a new shift changes the key');
const moved = readBeatGrid(analysisFiles(db, { ...(planned as object), analysisKey: analysisKeyFor(db, 'f1', 't1', mp3, 20000, rb) } as never, copied, rb)!.dat)!.beats;
assert(Math.abs(moved[0].timeMs - beats[0].timeMs - 5) <= 1 || moved[0].timeMs < beats[0].timeMs, 'stick grid moved by the shift change only');
```

(The last assertion allows for the first beat wrapping below zero. If the fixture's first beat is near zero, pick `firstBeatMs: 200` so it can't wrap, and simplify the assertion to `=== 5 ± 1`.)

The test's analysis fixture was saved without `startMs`. If `start_ms` is NULL, set it explicitly before the edit: `db.prepare("UPDATE file_analysis SET start_ms = 25 WHERE file_id = 'f1'").run();`.

If the script has a rekordbox-files fixture (`rb` non-empty under the rekordbox setting), add the same check there: with an edit, the .DAT's PQTZ beats are the edit's and the .EXT has no PQT2 (`readSections(ext).sections.every((s) => s.tag !== 'PQT2')`). If it doesn't have such a fixture, skip that check and say so in the commit message. Don't build a rekordbox fixture from scratch for it.

- [ ] **Step 2: Run it to see it fail**

Run: `bun scripts/verify-stick-trackfiles.ts`
Expected: FAIL on `an edit changes the analysis key`.

- [ ] **Step 3: `storedFromSpec`**

In `grid.ts`:

```ts
import type { GridSpec } from '../../deck/types';

/**
 * A grid edit as a StoredGrid, so `beatsFromStored` writes it: the edit's
 * tempo is already whole hundredths, so the mid-track pin changes nothing and
 * every beat is the edit's own, plus `shiftMs` onto rekordbox's clock.
 */
export function storedFromSpec(s: GridSpec, shiftMs: number): StoredGrid {
	return { periodMs: 6_000_000 / s.tempoCenti, offsetMs: s.firstBeatMs, barPhase: (5 - s.firstBeatInBar) % 4, shiftMs };
}
```

(`beatsFromStored` gives beat n the place `((n − barPhase) mod 4) + 1`. Beat 0 must be `firstBeatInBar`, so `barPhase = (1 − firstBeatInBar) mod 4 = (5 − firstBeatInBar) % 4`.)

- [ ] **Step 4: `trackFiles.ts`**

```ts
import { gridEditFor, type StoredGridEdit } from '../grid/edits';
import { beatsFromStored, rekordboxShiftMs, storedFromSpec } from '../analysis/grid';
import { withBeatGrid } from '../cdj/anlz';

/** The file's shift onto rekordbox's clock: from its stored start time, else probed. */
function shiftOf(db: Database, fileId: string, path: string): number {
	return loadAnalysis(db, fileId, { waveforms: false })?.shiftMs ?? rekordboxShiftMs(path);
}

function editOf(db: Database, fileId: string): StoredGridEdit | null {
	const f = db.prepare(`SELECT id, fingerprint FROM audio_file WHERE id = ?`).get(fileId) as { id: string; fingerprint: string | null } | null;
	return f ? gridEditFor(db, f) : null;
}

const gridKey = (e: StoredGridEdit, shift: number) =>
	createHash('sha1').update(JSON.stringify([e.tempoCenti, e.firstBeatMs, e.firstBeatInBar, shift.toFixed(1)])).digest('hex').slice(0, 12);
```

- `analysisKeyFor`: after `base`, `if (base !== 'none') { const e = editOf(db, fileId); if (e) base += ':grid:' + gridKey(e, shiftOf(db, fileId, path)); }` (make `base` a `let`). Then the cue suffix as before. Update its doc comment: "…a grid edit adds a hash of itself and the shift it's written with, so editing it, or correcting the shift, rewrites the files."
- `baseAnalysisKey`, Booth's branch: `` `booth:${row.version}:${row.analysed_at}:s${shiftOf(db, fileId, path).toFixed(1)}` ``.
- `analysisFiles`: compute `const e = t.analysisKey.includes(':grid:') ? editOf(db, t.fileId) : null;` and `const editBeats = (dur: number) => beatsFromStored(storedFromSpec(e!, shiftOf(db, t.fileId, t.desired.path)), dur);`.
  - rekordbox branch: if `e`, `dat = withBeatGrid(dat, editBeats(durationMs))` and the same for `ext`, with `tempoCenti: e.tempoCenti`. `durationMs` is `t.desired.durationMs ?? rb.grid?.beats.at(-1)?.timeMs ?? 0`.
  - Booth branch: `const beats = e ? editBeats(a.durationMs ?? t.desired.durationMs ?? 0) : a.grid ? beatsFromStored(…) : [];`
- Update the module comment: "Your grid edit, where there is one, replaces whichever grid would have gone (Booth's or rekordbox's), shifted onto rekordbox's clock here and only here."

- [ ] **Step 5: Run the tests**

Run: `bun scripts/verify-stick-trackfiles.ts && bun scripts/verify-stick-engine.ts && bun scripts/verify-stick-plan.ts && bun run check`
Expected: all pass. `verify-stick-engine` may compare keys against a literal `booth:1:…`. If it does, update the expected format to include `:s<shift>`.

- [ ] **Step 6: Commit**

```bash
git add src/lib/server/analysis/grid.ts src/lib/server/stick/trackFiles.ts scripts/verify-stick-trackfiles.ts
git commit -m "feat(stick): sticks carry your grid edit (BOO-145)"
```

---

### Task 8: Deck store: edit actions, saving, undo

**Files:**
- Create: `src/lib/deck/editHistory.ts`
- Modify: `src/lib/stores/deck.svelte.ts`
- Test: `scripts/verify-deck-edithistory.ts`

**Interfaces:**
- Consumes: Task 1 maths, Task 3 route and `DeckTrack` fields.
- Produces (`editHistory.ts`, plain TS so Bun can test it; the runes store can't be imported by Bun):
  ```ts
  export interface EditState { spec: GridSpec | null; kind: GridEditKind | null }
  export function history(limit?: number): { push(s: EditState): void; pop(): EditState | undefined; clear(): void; readonly size: number }
  /** Debounced saves, latest state per file; `flush()` sends what's pending now. */
  export function saver(send: (fileId: string, s: EditState) => Promise<void>, idleMs?: number): { schedule(fileId: string, s: EditState): void; flush(): Promise<void>; pending(fileId: string): boolean }
  ```
- Produces (store): `deck.canEdit`, `deck.canUndo`, `deck.saveError: boolean`, and methods `nudge(ms, burst?)`, `halve()`, `double()`, `setBpm(bpm): boolean`, `barOneHere()`, `confirm()`, `revert()`, `undo()`. All of them act on `deck.track` for the loaded track and file, around `player.preciseTime() * 1000`.

- [ ] **Step 1: Write the failing test**

```ts
// scripts/verify-deck-edithistory.ts
// Grid edits save after a pause, latest state per file; undo restores the state before a burst.
import { history, saver, type EditState } from '../src/lib/deck/editHistory';

let failures = 0;
const assert = (c: boolean, m: string) => (c ? console.log('ok:', m) : (console.error('FAIL:', m), failures++));
const wait = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
const st = (firstBeatMs: number): EditState => ({ spec: { tempoCenti: 12000, firstBeatMs, firstBeatInBar: 1 }, kind: 'edited' });

const h = history(3);
for (let i = 0; i < 5; i++) h.push(st(i));
assert(h.size === 3 && h.pop()?.spec?.firstBeatMs === 4, 'history keeps the last few, newest first');

const sent: [string, number | null][] = [];
const s = saver(async (f, e) => { sent.push([f, e.spec?.firstBeatMs ?? null]); }, 50);
for (let i = 1; i <= 30; i++) s.schedule('A', st(i)); // holding "."
assert(s.pending('A') && sent.length === 0, 'nothing sent mid-burst');
await wait(80);
assert(sent.length === 1 && sent[0][0] === 'A' && sent[0][1] === 30, 'one save, the latest state');

// Switching track mid-burst: flush sends A's pending state for A, not for B.
s.schedule('A', st(99));
s.schedule('B', { spec: null, kind: null });
await s.flush();
assert(sent.some(([f, v]) => f === 'A' && v === 99) && sent.some(([f, v]) => f === 'B' && v === null), 'flush sends each file its own latest state');
assert(!s.pending('A') && !s.pending('B'), 'nothing left pending');

if (failures) process.exit(1);
console.log('all ok');
```

- [ ] **Step 2: Run it to see it fail**

Run: `bun scripts/verify-deck-edithistory.ts`
Expected: fails to import.

- [ ] **Step 3: Implement `editHistory.ts`**

```ts
// src/lib/deck/editHistory.ts
/** Undo steps and debounced saves for the deck's grid edits. Plain TS so Bun can test it. */
import type { GridEditKind, GridSpec } from './types';

export interface EditState { spec: GridSpec | null; kind: GridEditKind | null }

export function history(limit = 20) {
	let steps: EditState[] = [];
	return {
		push(s: EditState) { steps = [...steps, s].slice(-limit); },
		pop() { return steps.pop(); },
		clear() { steps = []; },
		get size() { return steps.length; },
	};
}

export function saver(send: (fileId: string, s: EditState) => Promise<void>, idleMs = 400) {
	const waiting = new Map<string, { s: EditState; timer: ReturnType<typeof setTimeout> }>();
	const fire = (fileId: string) => {
		const w = waiting.get(fileId);
		if (!w) return Promise.resolve();
		clearTimeout(w.timer);
		waiting.delete(fileId);
		return send(fileId, w.s);
	};
	return {
		schedule(fileId: string, s: EditState) {
			const w = waiting.get(fileId);
			if (w) clearTimeout(w.timer);
			waiting.set(fileId, { s, timer: setTimeout(() => void fire(fileId), idleMs) });
		},
		async flush() { await Promise.all([...waiting.keys()].map(fire)); },
		pending: (fileId: string) => waiting.has(fileId),
	};
}
```

- [ ] **Step 4: The store**

In `deck.svelte.ts`:

```ts
import { barOneAt, double as doubleGrid, halve as halveGrid, nudge as nudgeGrid, specOf, toDeckGrid, withBpm } from '$lib/deck/gridEdit';
import { history, saver, type EditState } from '$lib/deck/editHistory';

// in the class:
saveError = $state(false);
private undoSteps = history(20);
canUndo = $state(false);
private burstOpen = false;
private burstTimer: ReturnType<typeof setTimeout> | null = null;
private saves = saver((fileId, s) => this.send(fileId, s));

get canEdit() { return !!this.track?.editable && !!this.track.fileId; }

private current(): EditState {
	const t = this.track!;
	return { spec: t.edit && t.grid ? specOf(t.grid) : null, kind: t.edit };
}

/** Apply locally now, save after a pause. A burst (drag, held key) is one undo step. */
private apply(next: EditState, burst = false) {
	if (!this.canEdit) return;
	if (!burst || !this.burstOpen) { this.undoSteps.push(this.current()); this.canUndo = true; }
	if (burst) {
		this.burstOpen = true;
		if (this.burstTimer) clearTimeout(this.burstTimer);
		this.burstTimer = setTimeout(() => (this.burstOpen = false), 400);
	}
	this.show(next);
	this.saves.schedule(this.track!.fileId!, next);
}

private show(s: EditState) {
	const t = this.track!;
	this.track = { ...t, edit: s.kind, grid: s.spec ? toDeckGrid(s.spec, 'edit') : t.base, gridUnsure: s.spec ? false : t.gridUnsure };
}

private async send(fileId: string, s: EditState) {
	const t = this.track;
	if (!t) return;
	const url = `/api/deck/track/${encodeURIComponent(t.trackId)}/grid`;
	try {
		const r = s.spec
			? await fetch(url, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ fileId, spec: s.spec, kind: s.kind }) })
			: await fetch(`${url}?file=${encodeURIComponent(fileId)}`, { method: 'DELETE' });
		this.saveError = !r.ok;
		// Take the server's view only if nothing newer is waiting and it's still this file.
		if (r.ok && this.track?.fileId === fileId && !this.saves.pending(fileId)) this.track = await r.json();
	} catch {
		this.saveError = true;
	}
}
```

Watch out in `send`: `t.trackId` must be the track the file belongs to. Because `load()` flushes before switching (below), `this.track` is still the old track while the flush runs. Capture `trackId` at schedule time to be safe: change the saver's payload to `{ ...s, trackId }` (add an optional `trackId?: string` to `EditState`) and use `s.trackId ?? t.trackId`.

The actions, with `here = () => player.preciseTime() * 1000`, `spec = () => this.track?.grid ? specOf(this.track.grid) : null`:

```ts
nudge(ms: number, burst = true) { const s = spec(); if (s) this.apply({ spec: nudgeGrid(s, ms), kind: 'edited' }, burst); }
halve() { const s = spec(); const n = s && halveGrid(s, here()); if (n) this.apply({ spec: n, kind: 'edited' }); }
double() { const s = spec(); const n = s && doubleGrid(s, here()); if (n) this.apply({ spec: n, kind: 'edited' }); }
setBpm(bpm: number): boolean { const n = withBpm(spec(), bpm, here()); if (!n) return false; this.apply({ spec: n, kind: 'edited' }); return true; }
barOneHere() { const s = spec(); if (s) this.apply({ spec: barOneAt(s, here()), kind: 'edited' }); }
confirm() { const s = spec(); if (s && !this.track?.edit) this.apply({ spec: s, kind: 'confirmed' }); }
revert() { if (this.track?.edit) this.apply({ spec: null, kind: null }); }
undo() {
	const prev = this.undoSteps.pop();
	this.canUndo = this.undoSteps.size > 0;
	if (!prev || !this.canEdit) return;
	this.show(prev);
	this.saves.schedule(this.track!.fileId!, prev);
}
```

(Write these as class methods with `here`/`spec` as private helpers; the arrow shorthand above is for brevity.)

In `load()`, inside `if (key !== this.key)`: `void this.saves.flush(); this.undoSteps.clear(); this.canUndo = false; this.saveError = false;`, before `this.track = null`. A poll reload of the same key must not overwrite a pending local edit: when the fetched track's `fileId` has `this.saves.pending(fileId)`, keep the local `grid`/`edit` and take the rest.

- [ ] **Step 5: Run the tests**

Run: `bun scripts/verify-deck-edithistory.ts && bun scripts/verify-deck-store.ts && bun run check`
Expected: all pass.

- [ ] **Step 6: Commit**

```bash
git add src/lib/deck/editHistory.ts src/lib/stores/deck.svelte.ts scripts/verify-deck-edithistory.ts
git commit -m "feat(deck): grid edit actions with undo, saved as you go (BOO-145)"
```

---

### Task 9: Deck controls, drag to nudge, keys

**Files:**
- Create: `src/lib/components/deck/GridControls.svelte`
- Modify: `src/lib/components/deck/Deck.svelte`, `src/lib/components/deck/WaveCanvas.svelte`
- Modify: `src/lib/keyboard.svelte.ts`, `src/routes/+page.svelte`, `src/lib/components/ShortcutOverlay.svelte`, `src/lib/components/PlayerBar.svelte`

**Interfaces:**
- Consumes: Task 8's store API.
- Produces: the UI. Keys: `,` / `.` nudge 1 ms earlier/later; `<` / `>` nudge 10 ms; ⌘Z undoes the deck's last grid step while the deck is open and has one (otherwise the existing undo).

- [ ] **Step 1: `GridControls.svelte`**

A single row under the overview, replacing the footer's hint text (zoom stays on the left). Left to right:

- `‹` `›` nudge buttons (title "Nudge grid earlier/later (, .  ⇧ for 10 ms)"; click = 1 ms, shift-click = 10 ms), calling `deck.nudge(±1 or ±10, false)`.
- `½` `×2` buttons → `deck.halve()` / `deck.double()`.
- A BPM field: `<input inputmode="decimal" size="6">` showing `deck.track.grid?.bpm.toFixed(2)` (empty when there's no grid, placeholder "BPM"). Enter → `deck.setBpm(Number(value))`; if it returns false, mark the field invalid (red border) until the next input. Esc or blur restores the shown value. Focusing it must not trigger shortcuts (the keyboard handler already skips inputs).
- `Bar 1 here` → `deck.barOneHere()`.
- When there's no edit: `Grid looks right` → `deck.confirm()`. When the edit is `confirmed`: a muted "✓ Confirmed" label, and the revert button below.
- When there's an edit: `↺ Booth's` / `↺ rekordbox's` (from `deck.track.base?.source`), or `↺ Remove grid` when `base` is null → `deck.revert()`.
- `Undo` (disabled unless `deck.canUndo`) → `deck.undo()`.
- Everything except zoom is disabled when `!deck.canEdit`, with the row's title giving the reason from the status ("File not found", "Analysing…", "No waveform yet").

Styling follows the zoom buttons in `Deck.svelte` (small bordered buttons, mono numerals, `--text-muted`). Keep the row one line at 1024 px wide. Below about 760 px, hide the text labels on Bar 1/Confirm/Revert behind `title`s and show icons (`⊢1`, `✓`, `↺`).

- [ ] **Step 2: `Deck.svelte`**

- Mount `<GridControls />` in the footer next to zoom; drop the hint span. Its text moves to the shortcut overlay.
- Status text, case `'ok'` (and `no_pulse`/`no_grid` when `t.grid` exists, i.e. a typed grid):

```ts
const whose = t.grid.source === 'edit'
	? t.edit === 'confirmed' ? `confirmed ${t.base?.source === 'rekordbox' ? "rekordbox's" : "Booth's"} grid` : 'your grid'
	: t.grid.source === 'booth' ? "Booth's grid" : "rekordbox's grid";
const parts = [`${t.grid.bpm.toFixed(2)} BPM · ${whose}`];
if (t.gridUnsure) parts.push('grid unsure');
```

  Then cues as before, and `if (deck.saveError) parts.push("couldn't save")`. Give "grid unsure" a `data-unsure` span styled in the warning colour (`--warn` if app.css has it; else `--accent`), so it reads as a flag rather than text.
- Raise `DECK_H` by the control row's height if it doesn't fit (measure; roughly +22 px).

- [ ] **Step 3: Drag to nudge in `WaveCanvas.svelte`**

In scroll mode, `onPointerDown` keeps the cue-flag hit test first. Otherwise, if `deck.canEdit && track?.grid`, capture the pointer and remember `lastX`. On move, `deck.nudge(((x - lastX) / width) * spanMs, true)` and set `lastX = x` (the grid follows the pointer). On up or cancel, release. Replace the "dragging nudges the grid in milestone 2" comment. Show `cursor: ew-resize` on the scroll canvas when editable. Redraw while dragging: the existing effect already animates when `dragging` is true, so set `dragging` in scroll mode too and keep `dragMs` overview-only.

- [ ] **Step 4: Keys**

- `keyboard.svelte.ts`: add `nudgeGrid: (ms: number) => void;` to `KeyboardActions`, and next to the deck keys:

```ts
if (e.key === ',' || e.key === '.' || e.key === '<' || e.key === '>') {
  e.preventDefault();
  actions.nudgeGrid(e.key === ',' ? -1 : e.key === '.' ? 1 : e.key === '<' ? -10 : 10);
  return;
}
```

  Check nothing else binds these keys first (`grep -n "','\|'\.'" src/lib/keyboard.svelte.ts`).
- `+page.svelte`: `nudgeGrid: (ms) => { if (deck.open) deck.nudge(ms, true); },`. At the top of the existing `undoLast` handler: `if (deck.open && deck.canUndo) { deck.undo(); return; }`.
- `ShortcutOverlay.svelte`: add `{ key: ',  .', label: 'Nudge the grid 1 ms (⇧ for 10 ms)' }` and `{ key: '⌘Z', label: 'Undo the last grid change (deck open)' }` next to the deck entries.

- [ ] **Step 5: The bar's BPM**

In `PlayerBar.svelte`, prefer the deck's grid when it's for the playing track, so an edit shows in the bar at once:

```ts
const deckBpm = $derived(deck.track && deck.track.trackId === player.nowPlaying?.trackId && deck.track.grid ? deck.track.grid.bpm : null);
const baseBpm = $derived(deckBpm ?? player.nowPlaying?.bpm?.value ?? null);
```

In the title, add `provider === 'edit' ? 'from your grid'`, and use "from your grid" when `deck.track?.grid?.source === 'edit'`. Import `deck` if PlayerBar doesn't already. List rows pick up the new BPM on their next load; that's fine.

- [ ] **Step 6: Check it builds**

Run: `bun run check && bun run build`
Expected: no errors.

- [ ] **Step 7: Commit**

```bash
git add src/lib/components src/lib/keyboard.svelte.ts src/routes/+page.svelte
git commit -m "feat(deck): grid controls, drag to nudge, , . keys (BOO-145)"
```

---

### Task 10: End-to-end check, docs, Linear

**Files:**
- Modify: `docs/CONTEXT.md`

- [ ] **Step 1: CDP check (5197, scratch copy of the real library)**

Drive headless Chrome over raw CDP as in M1. Save before/after snapshots and a JSON of observations in the scratchpad:

1. Open a gig or playlist with analysed tracks, play the first, press `d`, then pause. The status says "Booth's grid", with "grid unsure" only if that file's confidence is under the threshold (check its `file_analysis.grid_confidence` in the scratch DB).
2. Zoom to 250 ms. Press `.` ten times quickly. Within 600 ms, exactly one PUT is in the network log (watch `Network.requestWillBeSent`). `GET /api/deck/track/:id` then returns `edit: "edited"` and `firstBeatMs` 10 ms later than before (mod period).
3. Drag the scroll waveform 50 px right: one PUT after release, and the grid moved by about `50 / width × span`.
4. ⌘Z: back to step 3's start. ⌘Z again: back to before step 2. With no edit left, the state is a DELETE (`edit: null`).
5. `½`: the BPM field shows half, and the bar line nearest the playhead hasn't moved (compare `grid.firstBeatMs + k·period` near the playhead before and after). `×2` returns. Type `500` + Enter: the field goes red and nothing is sent.
6. `Grid looks right`: status "confirmed Booth's grid", `edit: "confirmed"`. `↺ Booth's`: back to Booth's grid.
7. Make an edit, then simulate re-analysis in the scratch DB (`UPDATE file_analysis SET grid_offset_ms = grid_offset_ms + 37, start_ms = COALESCE(start_ms,0) + 5, analysed_at = 'x' WHERE file_id = ?`). Reload: the deck's edited grid is unchanged to the millisecond.
8. The bar's BPM shows the edited tempo straight after step 5's typed value is accepted (use `124` instead of `500`).
9. Stick: `BOOTH_DB_PATH=<scratch>/booth.db bun scripts/sync-stick.ts --root <scratch>/stick --playlist "<that playlist>"`, then read the edited track's .DAT back with `readBeatGrid`. Its first beat ≈ edit first beat + that file's shift (± 1 ms) and its tempo is the edit's.
10. A missing file (point a copy's `audio_file.present = 0` and rename the file in the copy's view, as M1 did): every grid control is disabled, with the reason in the title.

- [ ] **Step 2: docs/CONTEXT.md**

Add "### Track deck: fixing the grid (BOO-145 milestone 2, <date>)" after the M1 section. Keep it short and capture the why:
- **The clocks**, and that edits are stored on the decoded-audio clock with no shift. What BOO-153 and BOO-156 may change, and that none of it touches stored edits: the format adjustment lives in `shiftFromStart`, and the element or latency offset goes on the drawn playhead. Nudge by eye, not by ear, until BOO-156.
- Edits are whole grids in hundredths of a BPM, per audio file, found by fingerprint when the file moves or is copied, ignored when the audio changes. No foreign key, and why.
- One precedence everywhere (edit, then setting), and which code uses it: the deck route, `resolveBpmForTracks` (now reading the file playback streams, which fixed M1's 96.07-vs-99.99 split), and the stick writer.
- Stick keys now carry the shift and the edit.
- Confidence: what it measures, the calibration table and the chosen threshold, and that octave mistakes don't show in it.
- Analysis version 2 stores the encoder delay, so a corrected shift needs no re-analysis.
- Edits save after 400 ms idle. A drag or a held key is one undo step. ⌘Z goes to the deck while it's open with steps.

Update M1's line that says the shown BPM "can disagree until milestone 2's single resolver". Add `grid_edit` to "Data model" and the new keys to "Keyboard shortcuts".

- [ ] **Step 3: Commit**

```bash
git add docs/CONTEXT.md
git commit -m "docs: fixing the grid in the deck (BOO-145)"
```

- [ ] **Step 4: Linear (workspace booth: check `get_workspace` first)**

- BOO-145: comment with what milestone 2 delivered and the commit range. Keep it In Progress (milestone 3 remains).
- BOO-153 and BOO-156: add a short comment saying which clock edits live on and where each kind of correction goes: format adjustment → `shiftFromStart`; element offset or latency → drawn playhead only. Then either fix can land without touching edits.
- BOO-149: confirm it lists "a Booth-edited grid on the XDJ-700" (M1 added the line); add it if missing.
- File follow-ups that came up (e.g. rows not refreshing BPM until reload, if it bothers anyone).
- Update the Sync to stick project's status: what's done, what's next (milestone 3: cues and readiness), and the risk (the library re-analysis from the version bump runs for hours and rewrites every stick's analysis once).

---

## Self-review notes

- Spec coverage: controls (Tasks 1, 8, 9); whole-grid storage with the analysis grid kept alongside and "↺" (Tasks 2, 3); saved as you go with undo (Task 8); one resolver for the deck, the shown BPM, the stick and the tag writer (Tasks 3, 6, 7; the tag writer's BPM goes through `resolveBpmForTracks` via the takeover engine); the stick key includes the edit (Task 7); confidence stored with a calibrated threshold (Tasks 4, 5); Failures: file changed or moved (Task 2), file missing → editing off (Tasks 3, 9).
- Not in this milestone, per the spec: writing the grid edit into managed files' tags and reading it back on rebuild (milestone 3, with cues), and readiness markers on rows (milestone 3). Until then, a library rebuilt from managed files loses grid edits. The database backup keeps them.
