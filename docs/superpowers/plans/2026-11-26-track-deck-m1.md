# Track deck, milestone 1: the deck (see and hear) — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The player bar shows the track's waveform as its progress line and opens into a deck over the current list: a scrolling waveform under a fixed playhead, an overview, beat and bar lines, rekordbox's cues as flags, zoom down to sample detail, and the deck following the list as you walk it.

**Architecture:** The server resolves, per track, which audio file plays, its grid (Booth's or rekordbox's, by the analysis setting) and its cues, all converted to the audio element's time base, and serves the stored waveforms as compact binary. The client draws everything on canvas from pure geometry helpers. Past the stored waveform's detail (150 columns a second), it draws from the track's audio decoded in the browser. Nothing new is stored in this milestone.

**Tech Stack:** SvelteKit + Svelte 5 runes, bun:sqlite, canvas 2D, Web Audio (`OfflineAudioContext.decodeAudioData`). Verification: house-style `scripts/verify-*.ts` scripts and headless Chrome over raw CDP.

**Spec:** `docs/superpowers/specs/2026-11-26-track-deck-design.md` (milestone 1). Read it, plus docs/CONTEXT.md's "Playback", "Playback queue", "Booth's analysis in the app" and "Beat grids" sections, first.

## Global Constraints

- Work on `main`. Commit after each task with "BOO-145" in the subject and the trailer `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Don't push.
- Never touch `~/.booth/booth.db` in tests or scripts. Copy it with `sqlite3 ~/.booth/booth.db ".backup '<scratch>/booth.db'"` (never `cp`: WAL).
- Throwaway servers run on port 5197 with `BOOTH_DB_PATH`, `BOOTH_SETTINGS_PATH`, `BOOTH_BACKUP_PATH`, `BOOTH_RECORDINGS_PATH`, `BOOTH_ANALYSIS_PATH` pointed into scratch, plus `BOOTH_NO_SYNC=1`. Kill only that server's PID, never a broad pkill (Luke's `bun dev` on 5173 must survive).
- Run only the verify scripts this plan names. Never loop over `scripts/verify-*`.
- No new npm dependencies.
- Laptop only: Booth Cloud and the phone have no `/api/deck` routes. The client treats a 404 as "no deck here" and hides the waveform and the deck toggle, the way the Sticks store does.
- Blue waveforms only (what the XDJ-700 draws). Colour waveforms are later.
- Rekordbox's cues are shown read-only. Editing is milestone 3.
- **One time base on the client: the audio element's.** Booth's grid and rekordbox's grid and cues are stored on rekordbox's time base, which is later than the browser's by the file's `shiftMs`. The server subtracts it, so the client never sees rekordbox time. Booth's stored waveforms are already on the browser's time base: they come from an ffmpeg decode, which drops the encoder delay as browsers do.
- The deck shows exactly the grid a stick would get: Booth's grid comes from `beatsFromStored`, the same function the stick writer uses, so the rounded tempo and mid-track pin match.
- Talk to Luke at the level of the problem in reports.

## Review Focus

- **Browser time and stored time disagree** (AAC files, MP3 without a LAME tag, WAV): beat lines and cues must sit on the same audio the waveform shows. Task 7's alignment check measures the lag between the decoded audio and the stored waveform on one MP3, one M4A and one WAV. Task 8's ear check confirms the playhead crosses bar lines on the kick.
- **A track whose file isn't analysed, can't be gridded or is missing** (fresh Bandcamp buy, ambient track, unplugged drive): the deck shows "Analysing…", "No steady beat", "No beat grid on this Mac" or "File not found" instead of a blank or a crash, and fills in when analysis lands. Tests in Tasks 1 and 3, and a CDP step in Task 8.
- **Switching tracks quickly** (holding ↓ down a gig): only the last track's data and waveform are drawn, and a slow response for an earlier track never overwrites it. Test in Task 6, CDP step in Task 8.
- **Very long or very short files** (a 2-hour mix, a 4-second interlude): the overview still fits, the scroll view doesn't allocate per-second arrays for the whole file, and deep zoom on a 2-hour mix decodes at 22050 Hz mono, not full-rate stereo. Test in Task 4. The memory note is in Task 7.
- **A track played as one specific file** (Attention view plays a chosen file of a multi-file track): the deck shows that file's waveform and grid, not the track's default file. Test in Task 1.

---

### Task 1: What the deck shows for a track

**Files:**
- Create: `src/lib/deck/types.ts`
- Create: `src/lib/server/deck/deckData.ts`
- Create: `src/routes/api/deck/track/[trackId]/+server.ts`
- Test: `scripts/verify-deck-data.ts`

**Interfaces:**
- Produces (client-safe types, `src/lib/deck/types.ts`):

```ts
/** Every time here is in ms on the audio element's time base. */
export interface DeckGrid {
	periodMs: number;
	/** The first beat at or after zero. */
	firstBeatMs: number;
	/** 1–4: that beat's place in its bar (1 = a bar line). */
	firstBeatInBar: number;
	/** To two decimals, as shown. */
	bpm: number;
	source: 'booth' | 'rekordbox';
}

export interface DeckCue {
	ms: number;
	/** 0–7 hot cues A–H, -1 memory. */
	num: number;
	name: string;
	rgb: [number, number, number] | null;
}

export type DeckStatus = 'ok' | 'no_pulse' | 'no_grid' | 'failed' | 'pending' | 'missing' | 'no_file';

export interface DeckTrack {
	trackId: string;
	fileId: string | null;
	durationMs: number | null;
	status: DeckStatus;
	grid: DeckGrid | null;
	cues: DeckCue[];
	cueSource: 'rekordbox' | null;
	/** Null until the file has stored waveforms. Changes when the analysis does, so it can be cached forever. */
	waveformUrl: string | null;
}
```

- Produces (server): `deckTrack(db: Database, trackId: string, fileId?: string): DeckTrack | null` (null when the track doesn't exist), and `GET /api/deck/track/:trackId[?file=<fileId>]` returning it as JSON (404 for an unknown track).

- [ ] **Step 1: Write the failing test**

`scripts/verify-deck-data.ts`. It seeds an in-memory DB the way `scripts/verify-stick-desired.ts` does, with `runMigrations` plus `collate` for two tracks, and inserts `audio_file` and `file_analysis` rows directly.

```ts
// What the deck shows for a track: its file, grid and cues on the browser's time base.
import { Database } from 'bun:sqlite';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { runMigrations } from '../src/lib/server/db/migrate';
import { collate } from '../src/lib/server/library/collate';
import { setBpmSource } from '../src/lib/server/library/bpm';
import { beatsFromStored } from '../src/lib/server/analysis/grid';
import { deckTrack } from '../src/lib/server/deck/deckData';

let failures = 0;
const assert = (c: boolean, m: string) => (c ? console.log('ok:', m) : (console.error('FAIL:', m), failures++));
const near = (a: number, b: number, tol = 1) => Math.abs(a - b) <= tol;

const dir = mkdtempSync(join(tmpdir(), 'booth-deck-'));
const db = new Database(':memory:');
db.exec('PRAGMA foreign_keys = ON');
runMigrations(db);
collate(db, 'local', {
	releases: [{ externalId: 'alb', title: 'Album', artist: 'Artist', year: 2020 }],
	tracks: ['one', 'two', 'three'].map((k, i) => ({ externalId: `f-${k}`, title: k, artist: 'Artist', album: 'Album', position: String(i + 1), filePath: join(dir, `${k}.mp3`), releaseExternalId: 'alb' })),
});
for (const k of ['one', 'two', 'three']) {
	writeFileSync(join(dir, `${k}.mp3`), k);
	db.prepare(`INSERT INTO audio_file (id, path) VALUES (?, ?)`).run(`f-${k}`, join(dir, `${k}.mp3`));
}
const id = Object.fromEntries((db.prepare(`SELECT id, title FROM track`).all() as { id: string; title: string }[]).map((r) => [r.title, r.id]));

const grid = { periodMs: 500, offsetMs: 120, barPhase: 1, shiftMs: 45 };
db.prepare(
	`INSERT INTO file_analysis (file_id, version, status, duration_ms, bpm, grid_period_ms, grid_offset_ms, grid_bar_phase, grid_shift_ms, has_waveform)
	 VALUES ('f-one', 1, 'ok', 200000, 120, ?, ?, ?, ?, 1)`,
).run(grid.periodMs, grid.offsetMs, grid.barPhase, grid.shiftMs);
db.prepare(`INSERT INTO file_analysis (file_id, version, status, duration_ms, has_waveform) VALUES ('f-two', 1, 'no_pulse', 90000, 1)`).run();

// Booth's grid, on the browser's time base: the stick's first beat minus the shift.
setBpmSource('booth');
const one = deckTrack(db, id.one)!;
const stick = beatsFromStored(grid, 200000);
assert(one.status === 'ok' && one.fileId === 'f-one', 'analysed file: ok');
assert(one.grid?.source === 'booth' && near(one.grid.periodMs, 6_000_000 / stick[0].tempoCenti, 0.001), 'period is the stick tempo');
const firstMs = stick[0].timeMs - grid.shiftMs;
const expectFirst = firstMs < 0 ? firstMs + one.grid!.periodMs : firstMs;
assert(near(one.grid!.firstBeatMs, expectFirst), `first beat on the browser time base (${one.grid!.firstBeatMs} vs ${expectFirst})`);
assert(one.grid!.bpm === stick[0].tempoCenti / 100, 'bpm to two decimals');
assert(one.waveformUrl?.startsWith('/api/deck/waveform/f-one?v=') ?? false, 'waveform url carries a version');

// Bar placement: every beat k from firstBeatMs has place ((firstBeatInBar - 1 + k) % 4) + 1, same as the stick's beatInBar.
const g = one.grid!;
const placeAt = (ms: number) => ((g.firstBeatInBar - 1 + Math.round((ms - g.firstBeatMs) / g.periodMs)) % 4 + 4) % 4 + 1;
const sample = stick.slice(10, 14);
assert(sample.every((b) => placeAt(b.timeMs - grid.shiftMs) === b.beatInBar), 'bar lines match the stick grid');

// No pulse: waveform, no grid.
const two = deckTrack(db, id.two)!;
assert(two.status === 'no_pulse' && two.grid === null && two.waveformUrl !== null, 'no pulse: waveform only');

// Not analysed yet.
const three = deckTrack(db, id.three)!;
assert(three.status === 'pending' && three.waveformUrl === null, 'not analysed: pending');

// A missing file.
db.prepare(`UPDATE audio_file SET present = 0 WHERE id = 'f-three'`).run();
assert(deckTrack(db, id.three)!.status === 'missing', 'missing file: missing');

// rekordbox's cues and grid, converted from rekordbox time.
const cues = [{ start: 10, num: 0, name: 'Drop', rgb: [230, 40, 40] }, { start: 60.5, num: -1, name: '' }];
const rbGrid = [{ start: 0.02, bpm: 124, meter: '4/4', beat: 3 }]; // 20 ms in rekordbox time is before zero in browser time
const facet = db.prepare(`INSERT INTO source_facets (entity_kind, entity_id, source, key, value) VALUES ('track', ?, 'rekordbox', ?, ?)`);
facet.run(id.one, 'cues', JSON.stringify(cues));
facet.run(id.one, 'grid', JSON.stringify(rbGrid));
const cued = deckTrack(db, id.one)!;
assert(cued.cueSource === 'rekordbox' && cued.cues.length === 2, 'rekordbox cues shown');
assert(near(cued.cues[0].ms, 10_000 - grid.shiftMs) && cued.cues[0].name === 'Drop' && cued.cues[0].rgb?.[0] === 230, 'cue on the browser time base');
assert(cued.cues[1].num === -1 && cued.cues[1].rgb === null, 'memory cue without colour');
assert(cued.grid?.source === 'booth', "setting on Booth: Booth's grid even with rekordbox's present");

setBpmSource('rekordbox');
const rb = deckTrack(db, id.one)!;
assert(rb.grid?.source === 'rekordbox' && near(rb.grid.periodMs, 60000 / 124, 0.001) && rb.grid.bpm === 124, "setting on rekordbox: rekordbox's grid");
assert(near(rb.grid!.firstBeatMs, 20 - grid.shiftMs + 60000 / 124) && rb.grid!.firstBeatInBar === 4, 'rekordbox first beat moved past zero, bar place advanced');
setBpmSource('booth');

// A chosen file: the deck follows it, not the track's default.
db.prepare(`INSERT INTO audio_file (id, path) VALUES ('f-alt', ?)`).run(join(dir, 'alt.mp3'));
writeFileSync(join(dir, 'alt.mp3'), 'alt');
assert(deckTrack(db, id.one, 'f-alt')!.fileId === 'f-alt', 'chosen file wins');
assert(deckTrack(db, 'nope') === null, 'unknown track: null');
if (failures) process.exit(1);
```

- [ ] **Step 2: Run it to verify it fails**

Run: `bun scripts/verify-deck-data.ts`
Expected: fails to import `deckData` (module not found).

- [ ] **Step 3: Write the types and the resolver**

`src/lib/deck/types.ts`: the types from the Interfaces block, verbatim.

`src/lib/server/deck/deckData.ts`:

```ts
/**
 * What the deck draws for a track: which audio file plays, its grid (Booth's or
 * rekordbox's, by the analysis setting, as the shown BPM is chosen) and its cues,
 * all moved onto the audio element's time base. Booth's grid and rekordbox's grid
 * and cues are kept on rekordbox's time base, which runs `shiftMs` later than a
 * browser's (rekordbox keeps the encoder delay browsers drop).
 */
import type { Database } from 'bun:sqlite';
import { loadAnalysis } from '../analysis/store';
import { beatsFromStored, rekordboxShiftMs } from '../analysis/grid';
import { bpmSource } from '../library/bpm';
import type { DeckCue, DeckGrid, DeckTrack } from '$lib/deck/types';
import type { Cue } from '../cdj/cues';
import type { GridSection } from '../cdj/rekordbox-xml';

interface FileRow { id: string; path: string; present: number }

/** The file a track plays: the chosen one, else its local file (a present one first). */
function fileFor(db: Database, trackId: string, fileId?: string): FileRow | null {
	if (fileId) return db.prepare(`SELECT id, path, present FROM audio_file WHERE id = ?`).get(fileId) as FileRow | null;
	return db
		.prepare(
			`SELECT f.id, f.path, f.present FROM source_link sl JOIN audio_file f ON f.id = sl.external_id
			  WHERE sl.entity_kind = 'track' AND sl.source = 'local' AND sl.entity_id = ?
			  ORDER BY f.present DESC LIMIT 1`,
		)
		.get(trackId) as FileRow | null;
}

function facet<T>(db: Database, trackId: string, key: string): T | null {
	const row = db.prepare(`SELECT value FROM source_facets WHERE entity_kind = 'track' AND entity_id = ? AND source = 'rekordbox' AND key = ?`).get(trackId, key) as { value: string } | null;
	if (!row) return null;
	try {
		return JSON.parse(row.value) as T;
	} catch {
		return null;
	}
}

/** Files without a stored shift (no grid) still need one for rekordbox's cues; ffprobe once per file. */
const shiftCache = new Map<string, number>();
function shiftFor(file: FileRow, stored: number | undefined): number {
	if (stored !== undefined) return stored;
	let s = shiftCache.get(file.id);
	if (s === undefined) {
		s = file.present ? rekordboxShiftMs(file.path) : 0;
		shiftCache.set(file.id, s);
	}
	return s;
}

/** A fixed grid from any beat on it: moved to the first beat at or after zero, bar place carried along. */
function gridFrom(beatMs: number, beatInBar: number, periodMs: number, bpm: number, source: DeckGrid['source']): DeckGrid {
	const k = Math.ceil(-beatMs / periodMs);
	const firstBeatMs = beatMs + k * periodMs;
	const firstBeatInBar = ((((beatInBar - 1 + k) % 4) + 4) % 4) + 1;
	return { periodMs, firstBeatMs, firstBeatInBar, bpm, source };
}

export function deckTrack(db: Database, trackId: string, fileId?: string): DeckTrack | null {
	const track = db.prepare(`SELECT id, duration_ms FROM track WHERE id = ?`).get(trackId) as { id: string; duration_ms: number | null } | null;
	if (!track) return null;
	const file = fileFor(db, trackId, fileId);
	const base: DeckTrack = { trackId, fileId: file?.id ?? null, durationMs: track.duration_ms, status: 'no_file', grid: null, cues: [], cueSource: null, waveformUrl: null };
	if (!file) return base;

	const a = loadAnalysis(db, file.id, { waveforms: false });
	const shift = shiftFor(file, a?.grid?.shiftMs);
	const out: DeckTrack = {
		...base,
		durationMs: a?.durationMs ?? track.duration_ms,
		status: !file.present ? 'missing' : a ? a.status : 'pending',
	};
	const analysedAt = a ? (db.prepare(`SELECT analysed_at, has_waveform FROM file_analysis WHERE file_id = ?`).get(file.id) as { analysed_at: string; has_waveform: number }) : null;
	if (analysedAt?.has_waveform) out.waveformUrl = `/api/deck/waveform/${encodeURIComponent(file.id)}?v=${encodeURIComponent(analysedAt.analysed_at)}`;

	const rbGrid = facet<GridSection[]>(db, trackId, 'grid');
	if (bpmSource() === 'rekordbox' && rbGrid?.length) {
		const s = rbGrid[0];
		out.grid = gridFrom(s.start * 1000 - shift, s.beat, 60000 / s.bpm, Math.round(s.bpm * 100) / 100, 'rekordbox');
	} else if (a?.grid && out.durationMs) {
		const beats = beatsFromStored(a.grid, out.durationMs);
		if (beats.length) out.grid = gridFrom(beats[0].timeMs - shift, beats[0].beatInBar, 6_000_000 / beats[0].tempoCenti, beats[0].tempoCenti / 100, 'booth');
	}

	const cues = facet<Cue[]>(db, trackId, 'cues');
	if (cues?.length) {
		out.cueSource = 'rekordbox';
		out.cues = cues.map((c): DeckCue => ({ ms: c.start * 1000 - shift, num: c.num, name: c.name ?? '', rgb: c.rgb ?? null }));
	}
	return out;
}
```

Note: `bpmSource()` already returns `booth` when the stored setting is `rekordbox` but rekordbox isn't connected (milestone 1 of Sync to stick), so the deck agrees with the shown BPM.

- [ ] **Step 4: Add the route**

`src/routes/api/deck/track/[trackId]/+server.ts`:

```ts
import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { deckTrack } from '$lib/server/deck/deckData';

export const GET: RequestHandler = ({ params, url }) => {
	const d = deckTrack(getDb(), params.trackId, url.searchParams.get('file') ?? undefined);
	if (!d) throw error(404, 'Track not found');
	return json(d);
};
```

- [ ] **Step 5: Run the test and the type check**

Run: `bun scripts/verify-deck-data.ts && bun check`
Expected: every line `ok:`, then `0 ERRORS`.

- [ ] **Step 6: Commit**

```bash
git add src/lib/deck/types.ts src/lib/server/deck/deckData.ts src/routes/api/deck/track scripts/verify-deck-data.ts
git commit -m "feat(deck): what the deck shows for a track (BOO-145)"
```

---

### Task 2: Waveforms to the page

**Files:**
- Create: `src/routes/api/deck/waveform/[fileId]/+server.ts`
- Create: `src/lib/deck/waveform.ts`
- Test: `scripts/verify-deck-waveform.ts`

**Interfaces:**
- Consumes: `waveformPath(fileId)` and `decodeWaveforms` (server), `WAVE_FPS = 150`.
- Produces (client-safe, `src/lib/deck/waveform.ts`):

```ts
export interface DeckWave {
	/** 400 columns over the whole track. */
	preview: Uint8Array;
	/** One column per 1/150 s. */
	detail: Uint8Array;
	columnsPerSecond: 150;
}
/** A column byte: low 5 bits height (0–31), top 3 bits whiteness (0–7), as rekordbox's PWAV/PWV3. */
export function columnHeight(b: number): number;
export function columnWhiteness(b: number): number;
export function encodeDeckWave(preview: Uint8Array, detail: Uint8Array): Uint8Array; // u32 BE preview length, preview, detail
export function decodeDeckWave(bytes: Uint8Array): DeckWave;
```

- Produces: `GET /api/deck/waveform/:fileId` returns `application/octet-stream` with `Cache-Control: private, max-age=31536000, immutable` (the URL carries the analysis version). It returns 404 when the file has no stored waveform.

- [ ] **Step 1: Write the failing test**

`scripts/verify-deck-waveform.ts`:

```ts
// The page's waveform format: preview and detail only, round-tripped.
import { encodeDeckWave, decodeDeckWave, columnHeight, columnWhiteness } from '../src/lib/deck/waveform';

let failures = 0;
const assert = (c: boolean, m: string) => (c ? console.log('ok:', m) : (console.error('FAIL:', m), failures++));

const preview = Uint8Array.from({ length: 400 }, (_, i) => i % 256);
const detail = Uint8Array.from({ length: 150 * 300 }, (_, i) => (i * 7) % 256);
const back = decodeDeckWave(encodeDeckWave(preview, detail));
assert(back.preview.length === 400 && back.preview.every((v, i) => v === preview[i]), 'preview round-trips');
assert(back.detail.length === detail.length && back.detail.every((v, i) => v === detail[i]), 'detail round-trips');
assert(back.columnsPerSecond === 150, '150 columns a second');
assert(columnHeight(0b101_10110) === 22 && columnWhiteness(0b101_10110) === 5, 'height and whiteness bits');
const empty = decodeDeckWave(encodeDeckWave(new Uint8Array(400), new Uint8Array(0)));
assert(empty.detail.length === 0, 'a track with no detail decodes');
if (failures) process.exit(1);
```

- [ ] **Step 2: Run it to verify it fails**

Run: `bun scripts/verify-deck-waveform.ts`
Expected: module not found.

- [ ] **Step 3: Implement**

`src/lib/deck/waveform.ts`:

```ts
/**
 * Stored waveforms as the page gets them: the 400-column overview and the
 * 150-a-second detail, the blue forms the XDJ-700 draws. Column bytes are
 * rekordbox's PWAV/PWV3 encoding.
 */
export interface DeckWave {
	preview: Uint8Array;
	detail: Uint8Array;
	columnsPerSecond: 150;
}

export const columnHeight = (b: number) => b & 0x1f;
export const columnWhiteness = (b: number) => b >> 5;

export function encodeDeckWave(preview: Uint8Array, detail: Uint8Array): Uint8Array {
	const out = new Uint8Array(4 + preview.length + detail.length);
	new DataView(out.buffer).setUint32(0, preview.length);
	out.set(preview, 4);
	out.set(detail, 4 + preview.length);
	return out;
}

export function decodeDeckWave(bytes: Uint8Array): DeckWave {
	const n = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(0);
	return { preview: bytes.slice(4, 4 + n), detail: bytes.slice(4 + n), columnsPerSecond: 150 };
}
```

`src/routes/api/deck/waveform/[fileId]/+server.ts`:

```ts
import { error } from '@sveltejs/kit';
import { existsSync, readFileSync } from 'node:fs';
import type { RequestHandler } from './$types';
import { waveformPath } from '$lib/server/analysis/store';
import { decodeWaveforms } from '$lib/server/analysis/waveform';
import { encodeDeckWave } from '$lib/deck/waveform';

export const GET: RequestHandler = ({ params }) => {
	const path = waveformPath(params.fileId);
	if (!existsSync(path)) throw error(404, 'No waveform');
	const w = decodeWaveforms(readFileSync(path));
	return new Response(encodeDeckWave(w.preview, w.detail), {
		headers: { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'private, max-age=31536000, immutable' },
	});
};
```

`waveformPath` builds a path from the id. Reject ids containing `/` or `..` before using it: add `if (/[/\\]|\.\./.test(params.fileId)) throw error(400, 'Bad file id');` as the first line.

- [ ] **Step 4: Run the test and the type check**

Run: `bun scripts/verify-deck-waveform.ts && bun check`
Expected: all `ok:`, `0 ERRORS`.

- [ ] **Step 5: Commit**

```bash
git add src/lib/deck/waveform.ts src/routes/api/deck/waveform scripts/verify-deck-waveform.ts
git commit -m "feat(deck): stored waveforms reach the page (BOO-145)"
```

---

### Task 3: An opened track is analysed first

**Files:**
- Create: `src/lib/server/deck/priority.ts`
- Modify: `src/hooks.server.ts:145` (the priority provider)
- Modify: `src/routes/api/deck/track/[trackId]/+server.ts`
- Test: `scripts/verify-deck-priority.ts`

**Interfaces:**
- Consumes: `setPriorityProvider`, `kickAnalysisQueue`, `pendingFiles(db, { priority })` from `analysis/queue.ts`. `stickPriorityFiles` from `stick/sticks.ts`.
- Produces: `wantSoon(fileId: string): void` (remembers the last 5 files opened in the deck, newest first) and `deckPriorityFiles(): string[]`.

- [ ] **Step 1: Write the failing test**

`scripts/verify-deck-priority.ts`:

```ts
// Files opened in the deck jump the analysis queue, ahead of sticks; the list is short.
import { wantSoon, deckPriorityFiles } from '../src/lib/server/deck/priority';

let failures = 0;
const assert = (c: boolean, m: string) => (c ? console.log('ok:', m) : (console.error('FAIL:', m), failures++));

for (const f of ['a', 'b', 'c']) wantSoon(f);
assert(deckPriorityFiles().join() === 'c,b,a', 'newest first');
wantSoon('a');
assert(deckPriorityFiles().join() === 'a,c,b', 'reopening moves to the front, no duplicate');
for (const f of ['d', 'e', 'f', 'g']) wantSoon(f);
assert(deckPriorityFiles().length === 5 && deckPriorityFiles()[0] === 'g', 'keeps the last five');
if (failures) process.exit(1);
```

- [ ] **Step 2: Run it to verify it fails**

Run: `bun scripts/verify-deck-priority.ts`
Expected: module not found.

- [ ] **Step 3: Implement**

`src/lib/server/deck/priority.ts`:

```ts
/** Files opened in the deck and not analysed yet: they go to the front of the analysis queue. */
import { kickAnalysisQueue } from '../analysis/queue';

const KEEP = 5;
let recent: string[] = [];

export function wantSoon(fileId: string): void {
	recent = [fileId, ...recent.filter((f) => f !== fileId)].slice(0, KEEP);
	kickAnalysisQueue();
}

export function deckPriorityFiles(): string[] {
	return recent;
}
```

In `src/hooks.server.ts`, replace `setPriorityProvider(stickPriorityFiles);` with:

```ts
    // The deck's open track first, then tracks headed to a stick.
    setPriorityProvider((db) => [...deckPriorityFiles(), ...stickPriorityFiles(db)]);
```

Also add `import { deckPriorityFiles } from '$lib/server/deck/priority';` with the other imports. `pendingFiles` already ignores priority ids that need no analysis.

In the deck route, call `wantSoon` for a pending file before answering:

```ts
	if (d.status === 'pending' && d.fileId) wantSoon(d.fileId);
```

(import `wantSoon` from `$lib/server/deck/priority`).

`kickAnalysisQueue` must be safe to call when the queue hasn't started (tests, Intel without a model). Read it at `analysis/queue.ts:238` and confirm it returns early with no database. If it doesn't, guard the call in `wantSoon` with `try { kickAnalysisQueue(); } catch {}` and say why in a comment.

- [ ] **Step 4: Run the test and the type check**

Run: `bun scripts/verify-deck-priority.ts && bun check`
Expected: all `ok:`, `0 ERRORS`.

- [ ] **Step 5: Commit**

```bash
git add src/lib/server/deck/priority.ts src/hooks.server.ts src/routes/api/deck/track scripts/verify-deck-priority.ts
git commit -m "feat(deck): a track opened in the deck is analysed first (BOO-145)"
```

---

### Task 4: Deck geometry

Pure functions the canvas code uses: which beats and cues fall in a window, time↔x, and the zoom steps. All are kept out of components so they can be tested.

**Files:**
- Create: `src/lib/deck/geometry.ts`
- Test: `scripts/verify-deck-geometry.ts`

**Interfaces:**
- Consumes: `DeckGrid`, `DeckCue` from `src/lib/deck/types.ts`.
- Produces:

```ts
export interface Viewport { startMs: number; endMs: number; widthPx: number }
export const ZOOM_SPANS_MS: readonly number[]; // [32000, 16000, 8000, 4000, 2000, 1000, 500, 250]
export const DEFAULT_SPAN_INDEX: number;       // index of 8000
export function scrollViewport(playheadMs: number, spanMs: number, widthPx: number, playheadFrac?: number): Viewport; // playhead at playheadFrac (default 0.4) of the width
export function msToX(v: Viewport, ms: number): number;
export function xToMs(v: Viewport, x: number): number;
export function beatsIn(grid: DeckGrid, startMs: number, endMs: number): { ms: number; bar: boolean }[];
export function cuesIn(cues: DeckCue[], startMs: number, endMs: number): DeckCue[];
/** True when one stored column (1/150 s) is wider than a pixel: draw from decoded audio instead. */
export function needsDecoded(v: Viewport): boolean;
/** Index range of stored detail columns covering the viewport, clamped to the data. */
export function columnRange(v: Viewport, columns: number): [number, number];
```

- [ ] **Step 1: Write the failing test**

`scripts/verify-deck-geometry.ts`:

```ts
// Deck geometry: beats and cues in a window, time↔x, zoom.
import { scrollViewport, msToX, xToMs, beatsIn, cuesIn, needsDecoded, columnRange, ZOOM_SPANS_MS, DEFAULT_SPAN_INDEX } from '../src/lib/deck/geometry';

let failures = 0;
const assert = (c: boolean, m: string) => (c ? console.log('ok:', m) : (console.error('FAIL:', m), failures++));
const near = (a: number, b: number, tol = 0.5) => Math.abs(a - b) <= tol;

const v = scrollViewport(10_000, 8000, 800);
assert(near(msToX(v, 10_000), 320), 'playhead at 40% of the width');
assert(near(xToMs(v, msToX(v, 12_345)), 12_345), 'x and ms invert');
assert(ZOOM_SPANS_MS[DEFAULT_SPAN_INDEX] === 8000, 'default span 8 s');

const grid = { periodMs: 500, firstBeatMs: 100, firstBeatInBar: 3, bpm: 120, source: 'booth' as const };
const beats = beatsIn(grid, 0, 2100);
assert(beats.map((b) => b.ms).join() === '100,600,1100,1600,2100', 'beats in window, inclusive');
assert(beats.map((b) => b.bar).join() === 'false,false,true,false,false', 'bar line every four, from the first beat\'s place');
assert(beatsIn(grid, 1_000_000, 1_000_000 + 8000).length === 17, 'deep in a long track: no walk from zero');
assert(beatsIn(grid, -500, 50).length === 0, 'nothing before the first beat');

const cues = [{ ms: 500, num: 0, name: '', rgb: null }, { ms: 9000, num: -1, name: '', rgb: null }];
assert(cuesIn(cues, 0, 1000).length === 1, 'cues in window');

assert(!needsDecoded(scrollViewport(0, 8000, 800)), '8 s over 800 px: stored columns');
assert(needsDecoded(scrollViewport(0, 1000, 800)), '1 s over 800 px: decoded audio');

const [a, b] = columnRange(scrollViewport(1000, 2000, 800), 150 * 300);
assert(a === Math.floor(0.2 * 150) && b === Math.ceil(2.2 * 150), 'column range covers the window');
const [c] = columnRange(scrollViewport(0, 2000, 800), 100);
assert(c === 0, 'clamped at the start');
if (failures) process.exit(1);
```

- [ ] **Step 2: Run it to verify it fails**

Run: `bun scripts/verify-deck-geometry.ts`
Expected: module not found.

- [ ] **Step 3: Implement**

`src/lib/deck/geometry.ts`:

```ts
/** Geometry for the deck's canvases. Times are ms on the audio element's time base. */
import type { DeckCue, DeckGrid } from './types';

export interface Viewport { startMs: number; endMs: number; widthPx: number }

export const ZOOM_SPANS_MS = [32000, 16000, 8000, 4000, 2000, 1000, 500, 250] as const;
export const DEFAULT_SPAN_INDEX = 2;
const COLUMN_MS = 1000 / 150;

export function scrollViewport(playheadMs: number, spanMs: number, widthPx: number, playheadFrac = 0.4): Viewport {
	const startMs = playheadMs - spanMs * playheadFrac;
	return { startMs, endMs: startMs + spanMs, widthPx };
}

export const msToX = (v: Viewport, ms: number) => ((ms - v.startMs) / (v.endMs - v.startMs)) * v.widthPx;
export const xToMs = (v: Viewport, x: number) => v.startMs + (x / v.widthPx) * (v.endMs - v.startMs);

export function beatsIn(grid: DeckGrid, startMs: number, endMs: number): { ms: number; bar: boolean }[] {
	const out: { ms: number; bar: boolean }[] = [];
	const first = Math.max(0, Math.ceil((startMs - grid.firstBeatMs) / grid.periodMs - 1e-9));
	for (let k = first; ; k++) {
		const ms = grid.firstBeatMs + k * grid.periodMs;
		if (ms > endMs + 1e-6) break;
		out.push({ ms, bar: (grid.firstBeatInBar - 1 + k) % 4 === 0 });
	}
	return out;
}

export const cuesIn = (cues: DeckCue[], startMs: number, endMs: number) => cues.filter((c) => c.ms >= startMs && c.ms <= endMs);

export const needsDecoded = (v: Viewport) => (v.endMs - v.startMs) / v.widthPx < COLUMN_MS;

export function columnRange(v: Viewport, columns: number): [number, number] {
	const a = Math.max(0, Math.floor(v.startMs / COLUMN_MS));
	const b = Math.min(columns, Math.ceil(v.endMs / COLUMN_MS));
	return [a, Math.max(a, b)];
}
```

- [ ] **Step 4: Run the test**

Run: `bun scripts/verify-deck-geometry.ts`
Expected: all `ok:`.

- [ ] **Step 5: Commit**

```bash
git add src/lib/deck/geometry.ts scripts/verify-deck-geometry.ts
git commit -m "feat(deck): geometry for drawing beats, cues and zoom (BOO-145)"
```

---

### Task 5: The waveform in the player bar

The collapsed bar's range-input scrubber becomes the track's overview waveform: darkened up to the playhead, cue flags on it, click or drag to seek. When there's no deck data (phone, cloud, no waveform yet), the existing scrubber stays.

**Files:**
- Create: `src/lib/stores/deck.svelte.ts`
- Create: `src/lib/components/deck/WaveCanvas.svelte`
- Modify: `src/lib/stores/player.svelte.ts` (add `preciseTime()`)
- Modify: `src/lib/components/PlayerBar.svelte` (the `.seek-row` scrubber)

**Interfaces:**
- Consumes: `DeckTrack` (Task 1), `decodeDeckWave`/`columnHeight`/`columnWhiteness` (Task 2), geometry (Task 4).
- Produces:
  - `player.preciseTime(): number`: the audio element's `currentTime` read directly, in seconds (the store's `currentTime` only updates on `timeupdate`, about 4 times a second, which is too coarse for a scrolling waveform). Returns the store's `currentTime` when no element is bound.
  - `deck` store (`src/lib/stores/deck.svelte.ts`):

```ts
class DeckStore {
	available: boolean;        // false after a 404 from /api/deck (no deck on this server)
	open: boolean;             // persisted in localStorage 'booth.deck.open' (try/catch)
	track: DeckTrack | null;   // for player.nowPlaying, or the track the deck was pointed at
	wave: DeckWave | null;
	spanIndex: number;         // into ZOOM_SPANS_MS, default DEFAULT_SPAN_INDEX
	toggle(): void;
	zoomIn(): void; zoomOut(): void;
	/** Load deck data for a track (and file). Latest call wins; earlier responses are dropped. */
	load(trackId: string, fileId?: string): Promise<void>;
}
export const deck: DeckStore;
```

  - `WaveCanvas.svelte` props: `{ mode: 'overview' | 'scroll'; wave: DeckWave | null; track: DeckTrack | null; heightPx: number; spanMs?: number; decoded?: DecodedAudio | null; onSeek?: (ms: number) => void }`. The `decoded` prop is wired in Task 7. Until then it is always null.

- [ ] **Step 1: `preciseTime` on the player store**

In `src/lib/stores/player.svelte.ts`, add to the `player` object:

```ts
  /** The element's own clock, for drawing; `currentTime` only moves on timeupdate (~4 Hz). */
  preciseTime() { return audioEl ? audioEl.currentTime : currentTime; },
```

- [ ] **Step 2: The deck store**

`src/lib/stores/deck.svelte.ts`:

```ts
import { DEFAULT_SPAN_INDEX, ZOOM_SPANS_MS } from '$lib/deck/geometry';
import { decodeDeckWave, type DeckWave } from '$lib/deck/waveform';
import type { DeckTrack } from '$lib/deck/types';

const OPEN_KEY = 'booth.deck.open';
const readOpen = () => { try { return localStorage.getItem(OPEN_KEY) === '1'; } catch { return false; } };
const waveCache = new Map<string, DeckWave>(); // by waveformUrl; small, a session's worth

class DeckStore {
	available = $state(true);
	open = $state(readOpen());
	track = $state<DeckTrack | null>(null);
	wave = $state<DeckWave | null>(null);
	spanIndex = $state(DEFAULT_SPAN_INDEX);
	private seq = 0;
	private poll: ReturnType<typeof setTimeout> | null = null;

	get spanMs() { return ZOOM_SPANS_MS[this.spanIndex]; }

	toggle() {
		this.open = !this.open;
		try { localStorage.setItem(OPEN_KEY, this.open ? '1' : '0'); } catch { /* private window */ }
	}
	zoomIn() { this.spanIndex = Math.min(ZOOM_SPANS_MS.length - 1, this.spanIndex + 1); }
	zoomOut() { this.spanIndex = Math.max(0, this.spanIndex - 1); }

	async load(trackId: string, fileId?: string) {
		const mine = ++this.seq;
		if (this.poll) { clearTimeout(this.poll); this.poll = null; }
		if (this.track?.trackId !== trackId) { this.track = null; this.wave = null; }
		try {
			const q = fileId ? `?file=${encodeURIComponent(fileId)}` : '';
			const r = await fetch(`/api/deck/track/${encodeURIComponent(trackId)}${q}`);
			if (mine !== this.seq) return;
			if (r.status === 404 && !r.headers.get('content-type')?.includes('json')) { this.available = false; return; }
			if (!r.ok) return;
			const t = (await r.json()) as DeckTrack;
			if (mine !== this.seq) return;
			this.track = t;
			if (t.waveformUrl) {
				let w = waveCache.get(t.waveformUrl);
				if (!w) {
					const wr = await fetch(t.waveformUrl);
					if (!wr.ok || mine !== this.seq) return;
					w = decodeDeckWave(new Uint8Array(await wr.arrayBuffer()));
					waveCache.set(t.waveformUrl, w);
				}
				if (mine === this.seq) this.wave = w;
			}
			// Waiting on analysis: look again until it lands.
			if (t.status === 'pending') this.poll = setTimeout(() => this.load(trackId, fileId), 3000);
		} catch {
			/* offline: keep what we had */
		}
	}
}
export const deck = new DeckStore();
```

The 404 check matters. SvelteKit answers an unknown route with an HTML 404, and an unknown track with a JSON 404. Only the first means "no deck on this server". Confirm this against the running server in Step 6. If SvelteKit's unknown-route 404 is also JSON for `/api` paths, switch the probe to the `x-sveltekit-page` header or a dedicated `GET /api/deck` that returns `{ ok: true }`. Whichever is used, the deck must hide on Booth Cloud.

- [ ] **Step 3: Load deck data when the playing track changes**

In `PlayerBar.svelte` add:

```ts
  import { deck } from '$lib/stores/deck.svelte';
  // Deck data follows what's loaded. A chosen file plays via /api/stream/file/<id>.
  $effect(() => {
    const np = player.nowPlaying;
    if (!np || !deck.available) return;
    const fileId = np.streamUrl?.match(/^\/api\/stream\/file\/([^/?]+)/)?.[1];
    deck.load(np.trackId, fileId ? decodeURIComponent(fileId) : undefined);
  });
```

- [ ] **Step 4: `WaveCanvas.svelte`, overview mode**

`src/lib/components/deck/WaveCanvas.svelte`:

- One `<canvas>` sized to its container's width (ResizeObserver) × `heightPx`, at `devicePixelRatio`.
- Colours as CSS custom properties read once from `getComputedStyle` on mount: `--wave-blue` (#2f7cf6), `--wave-white` (#cfe3ff), `--wave-played-shade` (rgba(0,0,0,.45)), `--wave-beat` (rgba(255,255,255,.18)), `--wave-bar` (rgba(255,80,80,.8)), `--wave-playhead` (#fff). Add them to `app.css` under `:root`.
- Column colour: mix `--wave-blue` toward `--wave-white` by `columnWhiteness(b) / 7`. Bar height: `columnHeight(b) / 31` of the canvas height, centred vertically (as CDJs draw the blue form).
- **Overview mode:** draw the 400 `preview` columns stretched across the width. Shade from x=0 to the playhead. Draw cue flags at `msToX` over `{startMs: 0, endMs: durationMs}`: a small coloured triangle for hot cues (cue `rgb`, else `#28e214`) and a red one for memory cues. The playhead is a 2 px white line.
- Redraw on a `requestAnimationFrame` loop that runs only while `player.isPlaying` or while dragging. Read `player.preciseTime()` each frame. When paused, redraw once on change.
- Pointer: `pointerdown` captures the pointer and calls `onSeek(xToMs(...))` on down, move and up. It clamps to `[0, durationMs]`.
- `wave === null`: draw nothing. The parent shows the old scrubber instead (Step 5).

Scroll mode is Task 6. Leave a `{#if mode === 'scroll'}` branch that draws nothing for now.

- [ ] **Step 5: Swap the scrubber**

In `PlayerBar.svelte`'s `.seek-row`, render `<WaveCanvas mode="overview" wave={deck.wave} track={deck.track} heightPx={22} onSeek={(ms) => player.seekTo(ms / 1000)} />` in place of the range input when `deck.available && deck.wave`. Otherwise keep the existing `<input class="scrubber">` untouched. Keep both time labels.

- [ ] **Step 6: Check in the app**

Start a throwaway server on 5197 per the Global Constraints, with a copy of the real DB (`sqlite3 ~/.booth/booth.db ".backup '<scratch>/booth.db'"`) and a copy of `~/.booth/analysis` as `BOOTH_ANALYSIS_PATH` (`cp -R` is fine for those plain files). Then:

- `curl -s localhost:5197/api/deck/track/<an analysed track id> | head -c 400`: status `ok`, a grid, a `waveformUrl`.
- `curl -s -o /dev/null -w '%{http_code} %{content_type}\n' localhost:5197/api/deck/nonexistent` and `.../api/deck/track/nope`: confirm the two 404s differ as Step 2 assumes, and adjust Step 2 if not.
- Drive headless Chrome over CDP (memory: CDP harness; `--window-size=1400,900`). Play an analysed track by double-clicking its row, wait 1 s, screenshot the bar, click 75% along the waveform, and read `document.querySelector('audio').currentTime`. It should be ≈ 0.75 × duration.

Run: `bun check` → `0 ERRORS`.

- [ ] **Step 7: Commit**

```bash
git add src/lib/stores/deck.svelte.ts src/lib/stores/player.svelte.ts src/lib/components/deck/WaveCanvas.svelte src/lib/components/PlayerBar.svelte src/app.css
git commit -m "feat(deck): the player bar shows the track's waveform (BOO-145)"
```

---

### Task 6: The open deck

**Files:**
- Create: `src/lib/components/deck/Deck.svelte`
- Modify: `src/lib/components/deck/WaveCanvas.svelte` (scroll mode)
- Modify: `src/lib/components/PlayerBar.svelte` (toggle button; deck above the bar)
- Modify: `src/lib/components/DesktopShell.svelte` (reserve the deck's height)
- Modify: `src/lib/keyboard.svelte.ts` and `src/routes/+page.svelte` (`d`, `+`, `-`)
- Modify: `src/lib/components/ShortcutOverlay.svelte` (list the new keys)
- Test: `scripts/verify-deck-store.ts`

**Interfaces:**
- Consumes: `deck` store, `WaveCanvas`, geometry, `player.preciseTime()`.
- Produces: `Deck.svelte` (no props; reads stores). CSS custom property `--deck-h` on `:root`: `0px` when closed, `236px` when open. The shell's scrolling area adds it to the bottom padding it already reserves for `--player-bar-h`, so the list's last rows are never hidden behind the deck.

- [ ] **Step 1: Write the failing test for "latest load wins"**

`scripts/verify-deck-store.ts` stubs `fetch` and `localStorage` on `globalThis`, then imports the store. Svelte runes compile in `.svelte.ts` files; if Bun can't import the store directly, move the race logic into a plain `src/lib/deck/latest.ts` helper (`latest()` returning `{ begin(): number; isCurrent(n: number): boolean }`), have the store use it, and test the helper instead.

```ts
// Switching tracks fast: only the last track's data lands.
const responses = new Map<string, { delay: number; body: unknown }>();
globalThis.localStorage = { getItem: () => null, setItem: () => {} } as never;
globalThis.fetch = (async (url: string) => {
	const r = responses.get(String(url).split('?')[0])!;
	await new Promise((ok) => setTimeout(ok, r.delay));
	return new Response(JSON.stringify(r.body), { status: 200, headers: { 'content-type': 'application/json' } });
}) as never;
const { deck } = await import('../src/lib/stores/deck.svelte');

let failures = 0;
const assert = (c: boolean, m: string) => (c ? console.log('ok:', m) : (console.error('FAIL:', m), failures++));
const t = (id: string) => ({ trackId: id, fileId: null, durationMs: 1000, status: 'no_file', grid: null, cues: [], cueSource: null, waveformUrl: null });
responses.set('/api/deck/track/slow', { delay: 80, body: t('slow') });
responses.set('/api/deck/track/fast', { delay: 5, body: t('fast') });
const a = deck.load('slow');
const b = deck.load('fast');
await Promise.all([a, b]);
assert(deck.track?.trackId === 'fast', 'a slow earlier response never overwrites the later track');
if (failures) process.exit(1);
```

- [ ] **Step 2: Run it**

Run: `bun scripts/verify-deck-store.ts`
Expected: passes if Task 5's `seq` guard is right. If it fails to import, apply the `latest.ts` fallback described above and re-run until it passes.

- [ ] **Step 3: Scroll mode in `WaveCanvas`**

- Viewport: `scrollViewport(player.preciseTime() * 1000, spanMs, width)`, recomputed every animation frame while playing.
- Waveform: for each pixel column x, take the stored detail columns in `[xToMs(x), xToMs(x+1))` → `columnRange`, and draw the tallest. That way zooming out never drops peaks, and a 2-hour mix only touches the visible columns. Colour by that column's whiteness.
- Grid: `beatsIn(track.grid, v.startMs, v.endMs)`, 1 px `--wave-beat` lines, with bar lines 2 px `--wave-bar`.
- Cues: `cuesIn`. Each is a coloured flag at the top with its letter (A–H) or ▼ for memory cues, and a thin line down the waveform.
- Playhead: a fixed 2 px line at 40% of the width.
- Clicking a cue flag (hit test ±6 px) seeks to it. Clicking elsewhere does nothing in this milestone (dragging to nudge is milestone 2).
- `wheel` with ctrl/meta held zooms: `deck.zoomIn()`/`zoomOut()`.

- [ ] **Step 4: `Deck.svelte`**

Layout, top to bottom (see the spec's mockup):
1. Header row: the title and artist, then the status line, then a close button (⌄).
   - `ok`: "122.00 BPM · Booth's grid" or "· rekordbox's grid", and "N cues from rekordbox" when `cueSource`.
   - `pending`: "Analysing…" with a small spinner.
   - `no_pulse`: "No steady beat: waveform only".
   - `no_grid`: "No beat grid on this Mac (needs Apple Silicon)".
   - `failed`: "Couldn't analyse this file".
   - `missing`: "File not found".
   - `no_file`: "No audio file for this track".
2. `<WaveCanvas mode="scroll" heightPx={120} spanMs={deck.spanMs} …/>`.
3. `<WaveCanvas mode="overview" heightPx={26} …/>` (click to seek).
4. Footer: the zoom readout ("8 s") with − and + buttons, and a one-line key hint: `+ − zoom · D close · space play`.

The deck sits directly above the player bar, full width. It renders only when `deck.available && deck.open && player.nowPlaying`. Set `document.documentElement.style.setProperty('--deck-h', open ? '236px' : '0px')` in an `$effect` in `Deck.svelte`, and reset it to `0px` on destroy.

- [ ] **Step 5: Toggle and shell**

- `PlayerBar.svelte`: a `⌃`/`⌄` button after the BPM block, shown when `deck.available`, that calls `deck.toggle()`. Mount `<Deck />` just before `.bar` inside the PlayerBar's root (or in `DesktopShell.svelte` next to `<PlayerBar>`, whichever keeps both fixed to the bottom; the PlayerBar is `position: fixed`). Check how `.bar` is positioned and give the deck `bottom: var(--player-bar-h)`.
- `DesktopShell.svelte`: wherever the scrolling content reserves `var(--player-bar-h)` at the bottom, make it `calc(var(--player-bar-h) + var(--deck-h, 0px))`. Find those places with `grep -n "player-bar-h" src -r`. The `RecordingPill` offset uses the same variable, so lift it by `--deck-h` too.
- `MobileShell.svelte`: unchanged. The deck is desktop only, so don't mount it there.

- [ ] **Step 6: Keys**

In `src/lib/keyboard.svelte.ts`, add actions `toggleDeck`, `zoomIn` and `zoomOut`, bound to `d`, `+` (and `=`) and `-` respectively. Give them the same input/textarea guard as `Space`. In `+page.svelte`, wire them to `deck.toggle()`, `deck.zoomIn()` and `deck.zoomOut()`. Zoom keys act only while the deck is open. Add the three to `ShortcutOverlay.svelte` and to docs/CONTEXT.md's shortcut list (Task 8).

- [ ] **Step 7: Check in the app**

Over CDP on the 5197 server:
- Play an analysed track, press `d`, and screenshot: the deck is visible with beat lines.
- Read `getComputedStyle(document.documentElement).getPropertyValue('--deck-h')`; it should be `236px`. Scroll the track list to the bottom and confirm the last row's bounding box sits above the deck's top.
- Press `+` three times and confirm the readout says 1 s.
- Play a track whose file isn't analysed (pick one with no `file_analysis` row in the copy) and confirm the header says "Analysing…".

Run: `bun check` → `0 ERRORS`.

- [ ] **Step 8: Commit**

```bash
git add src/lib/components/deck src/lib/components/PlayerBar.svelte src/lib/components/DesktopShell.svelte src/lib/keyboard.svelte.ts src/routes/+page.svelte src/lib/components/ShortcutOverlay.svelte scripts/verify-deck-store.ts src/lib/stores/deck.svelte.ts src/lib/deck
git commit -m "feat(deck): the player bar opens into a deck (BOO-145)"
```

---

### Task 7: Deep zoom from the decoded audio

**Files:**
- Create: `src/lib/deck/decoded.ts`
- Modify: `src/lib/components/deck/WaveCanvas.svelte` (draw from decoded audio when `needsDecoded`)
- Modify: `src/lib/stores/deck.svelte.ts` (hold the decoded audio for the current track)
- Test: `scripts/verify-deck-decoded.ts`

**Interfaces:**
- Produces:

```ts
export interface DecodedAudio { rate: number; samples: Float32Array } // mono
/** Decodes a stream URL at 22050 Hz mono. A 2-hour mix is ~640 MB as 44.1 kHz stereo floats, ~320 MB at 22050 Hz stereo (what decodeAudioData holds before the mixdown) and ~160 MB once mixed down. */
export function decodeForDeck(url: string, signal?: AbortSignal): Promise<DecodedAudio>;
/** Min and max per pixel over [startMs, endMs). Pure; this is what the test covers. */
export function envelope(a: DecodedAudio, startMs: number, endMs: number, widthPx: number): { min: Float32Array; max: Float32Array };
```

  - `deck.decoded: DecodedAudio | null` and `deck.ensureDecoded()`. The decode starts the first time the view needs it for the current track, is aborted when the track changes, and is dropped on track change.

- [ ] **Step 1: Write the failing test for `envelope`**

`scripts/verify-deck-decoded.ts`:

```ts
// Envelope of decoded audio for deep zoom: min/max per pixel, exact at sample level.
import { envelope } from '../src/lib/deck/decoded';

let failures = 0;
const assert = (c: boolean, m: string) => (c ? console.log('ok:', m) : (console.error('FAIL:', m), failures++));

const rate = 1000;
const samples = new Float32Array(2000);
samples[500] = 0.9; // a click at 500 ms
samples[1500] = -0.7;
const e = envelope({ rate, samples }, 0, 2000, 20); // 100 ms per pixel
assert(e.max[5] === 0.9 && e.max[4] === 0 && e.min[15] === -0.7, 'peaks land in their pixels');
const z = envelope({ rate, samples }, 499, 502, 3); // 1 ms per pixel
assert(z.max[1] === 0.9 && z.max[0] === 0 && z.max[2] === 0, 'sample-level detail');
const off = envelope({ rate, samples }, 1900, 2100, 4);
assert(off.max[3] === 0 && off.min[3] === 0, 'past the end: silence, no throw');
if (failures) process.exit(1);
```

- [ ] **Step 2: Run it to verify it fails**

Run: `bun scripts/verify-deck-decoded.ts`
Expected: module not found.

- [ ] **Step 3: Implement**

`src/lib/deck/decoded.ts`:

```ts
/**
 * The track's audio decoded in the browser, for zoom past the stored waveform's
 * 150 columns a second, so a grid line can sit on the front of a kick. Decoded at
 * 22050 Hz and mixed to mono; that's ample for drawing transients and halves the
 * memory of a full-rate decode.
 */
export interface DecodedAudio { rate: number; samples: Float32Array }

const RATE = 22050;

export async function decodeForDeck(url: string, signal?: AbortSignal): Promise<DecodedAudio> {
	const bytes = await (await fetch(url, { signal })).arrayBuffer();
	const ctx = new OfflineAudioContext(1, 1, RATE);
	const buf = await ctx.decodeAudioData(bytes); // resampled to RATE, channels kept
	const out = new Float32Array(buf.length);
	for (let c = 0; c < buf.numberOfChannels; c++) {
		const ch = buf.getChannelData(c);
		for (let i = 0; i < ch.length; i++) out[i] += ch[i] / buf.numberOfChannels;
	}
	return { rate: RATE, samples: out };
}

export function envelope(a: DecodedAudio, startMs: number, endMs: number, widthPx: number) {
	const min = new Float32Array(widthPx);
	const max = new Float32Array(widthPx);
	const perPx = ((endMs - startMs) / 1000) * a.rate / widthPx;
	const s0 = (startMs / 1000) * a.rate;
	for (let x = 0; x < widthPx; x++) {
		const from = Math.max(0, Math.floor(s0 + x * perPx));
		const to = Math.min(a.samples.length, Math.max(from + 1, Math.floor(s0 + (x + 1) * perPx)));
		let lo = 0, hi = 0;
		for (let i = from; i < to; i++) {
			const v = a.samples[i];
			if (v < lo) lo = v;
			if (v > hi) hi = v;
		}
		min[x] = lo;
		max[x] = hi;
	}
	return { min, max };
}
```

- [ ] **Step 4: Run the test**

Run: `bun scripts/verify-deck-decoded.ts`
Expected: all `ok:`.

- [ ] **Step 5: Wire it in**

- Deck store: `decoded = $state<DecodedAudio | null>(null)`; `ensureDecoded()` starts `decodeForDeck(streamUrl, controller.signal)` once per track, where `streamUrl` is `player.nowPlaying.streamUrl ?? '/api/stream/' + trackId`. `load()` aborts and clears it when the track changes.
- `WaveCanvas` scroll mode: when `needsDecoded(viewport)`, call `deck.ensureDecoded()`. While it's decoding, keep drawing the stored columns stretched, with a small "loading detail…" label. Once it's ready, draw `envelope(...)` as a filled min/max shape in `--wave-blue`, with the grid and cues over it as before. If the decode fails, stay on stored columns and don't retry for this track.

- [ ] **Step 6: Alignment check (time base)**

The deck assumes the browser's decode and the stored waveform (an ffmpeg decode) share a time base. Measure it before trusting the deck for grid work. In the 5197 server's page over CDP, for one MP3 with a LAME tag, one M4A and one WAV from the library copy:

```js
// Runtime.evaluate, awaitPromise: true. Pass the track id and file id in.
const d = await (await fetch(`/api/deck/track/${trackId}`)).json();
const wbytes = new Uint8Array(await (await fetch(d.waveformUrl)).arrayBuffer());
const n = new DataView(wbytes.buffer).getUint32(0);
const detail = wbytes.slice(4 + n);
const ctx = new OfflineAudioContext(1, 1, 22050);
const buf = await ctx.decodeAudioData(await (await fetch(`/api/stream/${trackId}`)).arrayBuffer());
const ch = buf.getChannelData(0), per = 22050 / 150;
const env = Float32Array.from({ length: detail.length }, (_, i) => { let m = 0; for (let j = Math.floor(i * per); j < Math.floor((i + 1) * per) && j < ch.length; j++) m = Math.max(m, Math.abs(ch[j])); return m; });
const h = Float32Array.from(detail, (b) => b & 31);
let best = 0, bestLag = 0;
for (let lag = -30; lag <= 30; lag++) { let s = 0; for (let i = 300; i < Math.min(h.length, env.length) - 300; i++) s += h[i] * env[i + lag]; if (s > best) { best = s; bestLag = lag; } }
JSON.stringify({ bestLag, ms: (bestLag * 1000) / 150 });
```

Expected: `|bestLag| ≤ 1` (within 7 ms) for all three files. If a format is consistently off, record the lag. Correct it in `decodeForDeck` by shifting `samples` by the measured amount for that format, explain why in a comment, and note it in docs/CONTEXT.md. The playback element has its own time base, and Task 8's ear check covers it.

Run: `bun check` → `0 ERRORS`.

- [ ] **Step 7: Commit**

```bash
git add src/lib/deck/decoded.ts src/lib/components/deck/WaveCanvas.svelte src/lib/stores/deck.svelte.ts scripts/verify-deck-decoded.ts
git commit -m "feat(deck): zoom to sample detail from the decoded audio (BOO-145)"
```

---

### Task 8: The deck follows the list, end-to-end check, docs

**Files:**
- Modify: `src/lib/components/TrackList.svelte`, `src/lib/components/PlaylistView.svelte`, `src/lib/components/GigView.svelte` (add `data-track-id` to row buttons)
- Modify: `src/lib/components/deck/Deck.svelte` (follow focus)
- Modify: `docs/CONTEXT.md`

**Interfaces:**
- Consumes: everything above.
- Produces: with the deck open, walking a list with ↑/↓ (which already moves DOM focus between `.row-btn`s) loads the focused row's track into the player, paused, 250 ms after focus settles. This replaces the spec's "↓ loads the next track from the playback queue", because ↑/↓ already walk rows everywhere, and following focus works for every list (gig, playlist, stick, library) with one rule. Say so in the CONTEXT note.

- [ ] **Step 1: Row ids**

Add `data-track-id={t.id}` to each track row's `.row-btn` (or `.gig-row`) element in the three components. In GigView, use only rows backed by a track. Crated records with no track get no attribute.

- [ ] **Step 2: Follow focus**

In `Deck.svelte`, while open, listen for `focusin` on `document`. When the target (or its closest ancestor) has `data-track-id` that differs from the loaded track, debounce 250 ms, then load the track paused. Use the store's existing entry point: `player.play(meta)` followed by `player.pause()`, if `play` always starts playback. Check `player.play`. If loading paused needs a flag, add an optional `{ paused: true }` parameter to `play` and honour it in `Player.svelte`'s effect (`shouldPlay` false). Build `meta` from the row's dataset or by calling the store's `resolveMeta` path: expose `player.loadById(trackId, { paused: true })`, which uses `resolveMeta` and then `play`. The queue and its context are left as they are, so ⏭ still follows where playback started.

- [ ] **Step 3: End-to-end check over CDP (5197, real-library copy)**

Record observations as JSON in the scratchpad:
1. Open a gig with several analysed tracks, play the first, press `d`: the deck shows beat lines and the BPM matches the bar's.
2. Press ↓ five times quickly. After 600 ms, exactly one track is loaded (the fifth row's), it's paused, and the deck's title matches it.
3. Zoom to 500 ms with `+`. A `decodeAudioData` happens (watch `deck.decoded` via the page or the network panel), and the canvas still draws.
4. A track with rekordbox cues (the copy has one; find it with `sqlite3 <scratch>/booth.db "SELECT entity_id FROM source_facets WHERE source='rekordbox' AND key='cues'"`): flags show, and clicking flag A sets `audio.currentTime` to within 0.05 s of the cue time.
5. Point `BOOTH_DB_PATH` at a copy with `UPDATE audio_file SET present = 0` for one track's file. The deck says "File not found".
6. Mobile viewport (390×844, `mobile: true`): there's no deck toggle and nothing breaks.

- [ ] **Step 4: Luke's ear check (stop and ask)**

Ask Luke to play three tracks in his normal `bun dev` (MP3, M4A, WAV), open the deck and watch: does the playhead cross each red bar line on the kick? If any format is visibly early or late, measure by eye at 500 ms zoom, and file the fix against Task 7's time-base note before closing the milestone.

- [ ] **Step 5: docs/CONTEXT.md**

Add a section after "Sync to stick: the manager", called "### Track deck (BOO-145 milestone 1, <date>)". Keep it short and capture the why:
- The deck is the player bar opened up.
- Deck data is resolved on the server and converted to the browser's time base: rekordbox time minus `shiftMs`.
- The deck shows the stick's exact grid (`beatsFromStored`).
- Waveform endpoint format and caching (the version in the URL).
- Deep zoom decodes at 22050 Hz mono, with the measured alignment from Task 7.
- The deck follows list focus rather than the queue, and why.
- Deck-opened files jump the analysis queue ahead of sticks.
- The 404 probe that hides it on Booth Cloud.

Add `d`, `+` and `−` to the keyboard shortcut list.

- [ ] **Step 6: Commit**

```bash
git add src/lib/components docs/CONTEXT.md
git commit -m "feat(deck): the deck follows the list you walk (BOO-145)"
```

- [ ] **Step 7: Linear**

Comment on BOO-145 with what milestone 1 delivered and the commit range. Keep the ticket In Progress, since milestones 2 and 3 remain. Add a line to BOO-149 to check a Booth-edited grid and Booth cues on the XDJ once milestones 2 and 3 land. Update the Sync to stick project status.
