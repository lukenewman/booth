# Player edits from a stick, step 1: reader, fingerprint, dry run (BOO-212)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Booth can read the cues and grid (with the player's nudge) off a stick it made, remembers in the stick record what it wrote and which of your edits went out, and a dry-run script says what a sync would bring back. No sync behaves differently yet.

**Architecture:** The cdj layer gains the two missing decoders (the grid's nudge field, the `.DAT` cue lists). A new pure module turns a track's two files into one normalised "stick analysis" (cue multiset + grid) and compares two of them. The engine stores that normalised form of its own output, plus hashes of your cue set and grid edit, on each record track (`wrote`). A read-back module classifies every recorded track into the spec's four cases (plus "can't tell" and "unreadable"), working out `wrote` for older records; the dry-run script prints it. Step 2 will call the same read-back from the sync job.

**Tech Stack:** Bun + TypeScript, `bun:sqlite`, verify scripts under `scripts/` run with `bun verify <script>` (no unit test runner), ffmpeg for fixture audio.

**Spec:** `docs/superpowers/specs/2026-12-10-player-edits-from-stick-design.md` (sections "What the XDJ-700 gives us", "How a change is noticed", "Inside the sync" step 1 and 2, "Building it" step 1).

## Global Constraints

- **No behaviour change.** The sync writes the same files, the same database and the same record fields as today; the record only gains the optional `wrote` field per track. Nothing is saved to the library database by anything in this plan.
- Cues are compared as a **multiset with order ignored**: pad or memory, time to the millisecond, loop end, name, colour. Never bytes, never file dates (the player stamps 2014-01-01).
- The grid nudge is the **signed 16-bit low half** of the beat-grid section's second header field (the u32 at byte 16 of PQTZ; high half `0x0008`), in milliseconds, negative meaning earlier.
- `wrote` is computed by **reading Booth's own output back with the same reader** the read-back uses. Never built from the inputs directly.
- "Yours" means: a cue set whose origin is in `YOUR_CUE_ORIGINS` (`['mine']` now; step 2 adds the player origin) and any grid edit. Re-analysis, rekordbox imports and shift corrections must not change those hashes.
- Only tracks whose record `analysisKey !== 'none'` are read. A missing or undecodable file is reported as unreadable, never as "no cues".
- If the takeover check fires, there is no read-back.
- Verify scripts use temp directories and in-memory databases only. The dry-run script opens the real database **read-only** and never writes to the stick (memories: never bulk-delete; don't run verify scripts blindly).
- The BOO-213 snapshots (`~/stick-before`, `~/stick-after`) hold Luke's tracks: never copy them into the repo or name their tracks in commits, docs or Linear. Report results as counts.
- Commit to main, staging files by name (other sessions commit concurrently). Messages name BOO-212.

## Review Focus

1. **The player removes every cue Booth wrote.** Expected: the empty set reads as "changed on the player", not as unreadable or unchanged. (Test in Task 2.)
2. **A file cut short or missing** (stick pulled mid-write, player crash). Expected: that track is unreadable and named, and no other track's result changes. (Test in Task 2.)
3. **A `.EXT` missing beside a good `.DAT`.** Booth always writes both, so falling back to the `.DAT` would lose pads D–H, colours and names and look like a player edit. Expected: unreadable ("no .EXT"), not "changed on the player". (Test in Task 2.)
4. **A player that updates only the `.DAT` lists** (a friend's model, unchecked). Reading the `.EXT` would call the track unchanged and the next sync would overwrite the work. Expected: the reader flags that the two files' A–C and memory cues disagree, and the dry run names the track. (Test in Task 2.)
5. **Two cues at the same time** (a hot cue and a memory cue on one beat, or two memory cues the player stored twice). Expected: compared as a multiset, so a duplicate added or removed counts as a change. (Test in Task 2.)

---

### Task 1: Decode the nudge and the `.DAT` cue lists

**Files:**
- Modify: `src/lib/server/cdj/anlz.ts` (`BeatGrid`, `readBeatGrid`)
- Modify: `src/lib/server/cdj/cues.ts` (add `readDatCues`)
- Test: `scripts/verify-anlz-build.ts` (extend)

**Interfaces:**
- Produces: `BeatGrid` gains `offsetMs?: number`; `readBeatGrid(file)` always sets it (0 when the low half is 0). `beatGridSection` and `withBeatGrid` are unchanged (they still write 0).
- Produces: `readDatCues(datFile: Uint8Array): Cue[]` — the hot (A–C) and memory cues from the `.DAT`'s PCOB lists, `num`/`start`/`end` set, `name: ''`, no `rgb`/`colour`.

- [ ] **Step 1: Write the failing tests** at the end of `scripts/verify-anlz-build.ts`, using files from `buildAnalysisFiles` with cues added by `withCues`:

```ts
const cuesIn: Cue[] = [
	{ start: 1.5, num: 0, name: 'in', rgb: [255, 0, 0] },
	{ start: 4, num: 2, name: '' },
	{ start: 6, num: 4, name: 'drop', rgb: [0, 0, 255] }, // pad E: .EXT only
	{ start: 8, end: 10, num: -1, name: 'loop' },
	{ start: 12, num: -1, name: '' },
];
const withCuesDat = withCues(dat, "DAT", cuesIn, 120);
const fromDat = readDatCues(withCuesDat).map((c) => [c.num, Math.round(c.start * 1000), c.end && Math.round(c.end * 1000)]).sort();
assert(JSON.stringify(fromDat) === JSON.stringify([[-1, 12000, undefined], [-1, 8000, 10000], [0, 1500, undefined], [2, 4000, undefined]].sort()), 'DAT cues: A–C and memory, loop end kept, pad E absent');
assert(readDatCues(dat).length === 0, 'empty DAT lists read as no cues');

// `dat` and `ext` are the buildAnalysisFiles result the script already makes (20 s, 40 beats at 120 BPM).
const nudged = new Uint8Array(dat); // PQTZ header field at +16 → 0x0008ff58
const pqtz = readSections(nudged).sections.find((s) => s.tag === 'PQTZ')!;
const pqtzAt = pqtz.bytes.byteOffset - nudged.byteOffset;
new DataView(nudged.buffer).setUint32(pqtzAt + 16, 0x0008ff58);
assert(readBeatGrid(nudged)!.offsetMs === -168, 'nudge −168 ms');
new DataView(nudged.buffer).setUint32(pqtzAt + 16, 0x0008003c);
assert(readBeatGrid(nudged)!.offsetMs === 60, 'nudge +60 ms');
assert(readBeatGrid(dat)!.offsetMs === 0, 'Booth writes no nudge');
```

- [ ] **Step 2: Run to see them fail**

Run: `bun verify scripts/verify-anlz-build.ts`
Expected: FAIL (`readDatCues` not exported; `offsetMs` undefined).

- [ ] **Step 3: Implement**

`readBeatGrid`: `offsetMs = v.getInt16(18)` (low half of the u32 at 16, big-endian). `readDatCues`: walk every PCOB section; entries start at byte 24 of the section; each PCPT entry's length is the u32 at entry+8, hot number at +12 (0 = memory, else pad = n − 1), type at +28 (2 = loop), start ms at +32, loop end ms at +36 (`0xffffffff` = none). These offsets mirror what `pcob()` writes; ignore the status field. Return lists un-reversed as `readCues` does.

- [ ] **Step 4: Run to see them pass**

Run: `bun verify scripts/verify-anlz-build.ts`
Expected: all `ok:`, exit 0.

- [ ] **Step 5: Commit**

```bash
git add src/lib/server/cdj/anlz.ts src/lib/server/cdj/cues.ts scripts/verify-anlz-build.ts
git commit -m "feat(cdj): read the player's grid nudge and the .DAT cue lists (BOO-212)"
```

---

### Task 2: One normalised reading of a stick track

**Files:**
- Create: `src/lib/server/stick/stickAnalysis.ts`
- Test: `scripts/verify-stick-readback.ts` (new; Tasks 3 and 4 extend it)

**Interfaces:**
- Consumes: `readCues`, `readDatCues`, `readBeatGrid`, `readSections` (Task 1).
- Produces:

```ts
export interface StickCue { num: number; ms: number; endMs: number | null; name: string; colour: number | null } // colour: rekordbox's colour code byte, null for memory cues
export interface StickGrid { tempoCenti: number; firstBeatMs: number; firstBeatInBar: number; offsetMs: number; variable: boolean }
export interface StickAnalysis {
	cues: StickCue[];          // canonical order: by num, ms, endMs, name, colour
	grid: StickGrid | null;    // from the .DAT's PQTZ; null when it has no beats
	/** The .DAT's A–C and memory cues aren't the .EXT's: a player that wrote only one file. */
	listsDisagree: boolean;
}
export type StickRead = { ok: true; analysis: StickAnalysis } | { ok: false; reason: 'missing' | 'no-ext' | 'unreadable' };
export function readStickAnalysis(files: { dat: Uint8Array; ext: Uint8Array }): StickAnalysis; // throws on a file that won't decode
export function readStickTrack(root: string, anlz: { folder: string; stem: string }): StickRead;
export function sameAnalysis(a: Pick<StickAnalysis, 'cues' | 'grid'>, b: Pick<StickAnalysis, 'cues' | 'grid'>): boolean;
```

- [ ] **Step 1: Write the failing tests** in `scripts/verify-stick-readback.ts` (header comment: what the script covers; same `assert`/`failures` pattern as `verify-stick-record.ts`). Fixture: `buildAnalysisFiles` with 32 beats at 12000 centi-BPM, then `withCues` on both files with the five cues from Task 1.

- `reads the .EXT`: `readStickAnalysis` gives 5 cues; pad E has `name: 'drop'` and a non-null colour; the loop has `endMs: 10000`; grid `{ tempoCenti: 12000, firstBeatMs: <first beat>, offsetMs: 0, variable: false }`; `listsDisagree === false`.
- `order ignored`: files built from the same cues reversed → `sameAnalysis` true.
- `a duplicate counts` (Review Focus 5): add a second memory cue at 12 s → `sameAnalysis` false; same cue list read twice → true.
- `nudge changes the grid`: Task 1's −168 patch → `sameAnalysis` false, `grid.offsetMs === -168`.
- `variable tempo`: beats with two tempos → `grid.variable === true`.
- `all cues removed` (Review Focus 1): `withCues(…, [])` on both files → `cues.length === 0` and `sameAnalysis` with the original false.
- `only the .DAT changed` (Review Focus 4): new cue in the `.DAT` only → `listsDisagree === true`.
- `missing / no-ext / cut short` (Review Focus 2, 3): in a temp root, write the files at a slot and check `readStickTrack` gives `ok: true`; delete the `.DAT` → `missing`; restore it and delete the `.EXT` → `no-ext`; truncate the `.EXT` to half → `unreadable`.

- [ ] **Step 2: Run to see them fail**

Run: `bun verify scripts/verify-stick-readback.ts`
Expected: FAIL, module not found.

- [ ] **Step 3: Implement `stickAnalysis.ts`**

Cues come from the `.EXT` (`readCues`); `ms`/`endMs` are `Math.round(seconds * 1000)`; `colour` is `cue.colour?.[0] ?? null`. `listsDisagree` compares the `.DAT`'s cues (`readDatCues`) with the `.EXT`'s cues of num < 3, both reduced to (num, ms, endMs) and sorted. The grid comes from the first beat of `readBeatGrid(dat)`; `variable` is true when any beat's tempo differs from the first. `sameAnalysis` compares canonical cue arrays element by element and the grids field by field. `readStickTrack` maps a missing `.DAT` to `missing`, a missing `.EXT` to `no-ext`, and any throw to `unreadable`.

- [ ] **Step 4: Run to see them pass**

Run: `bun verify scripts/verify-stick-readback.ts`
Expected: all `ok:`, exit 0.

- [ ] **Step 5: Commit**

```bash
git add src/lib/server/stick/stickAnalysis.ts scripts/verify-stick-readback.ts
git commit -m "feat(stick): read a stick track's cues and grid as one comparable set (BOO-212)"
```

---

### Task 3: The record remembers what Booth wrote

**Files:**
- Create: `src/lib/server/stick/wrote.ts`
- Modify: `src/lib/server/stick/record.ts` (`StickTrack.wrote?`)
- Modify: `src/lib/server/stick/trackFiles.ts` (widen `analysisFiles`' parameter type)
- Modify: `src/lib/server/stick/engine.ts` (analysis step stores `wrote`; record step carries or works it out)
- Test: `scripts/verify-stick-readback.ts` (extend with an engine section; fixture pattern from `verify-stick-engine.ts`: two analysed sine MP3s in one playlist, scratch stick folder, `quiet` options)

**Interfaces:**
- Consumes: `readStickAnalysis` (Task 2); `boothCueRowsFor`, `gridEditFor` (existing).
- Produces in `record.ts`:

```ts
export interface Wrote {
	cues: StickCue[];
	grid: StickGrid | null;
	/** Hashes of your cue set and grid edit as they stood when these files went out; null where you had none. */
	mine: { cues: string | null; grid: string | null };
}
// StickTrack gains: wrote?: Wrote   (absent in records written before this, and for tracks sent without analysis)
```

- Produces in `wrote.ts`:

```ts
export const YOUR_CUE_ORIGINS: readonly CueOrigin[] = ['mine'];
export function yourEdits(db: Database, fileId: string): Wrote['mine'];
export function wroteFrom(db: Database, fileId: string, files: { dat: Uint8Array; ext: Uint8Array }): Wrote;
/** What Booth would write for this track now, read back; null when it would write no analysis. */
export function wroteNow(db: Database, root: string, target: AnalysisTarget, rbIndex: Map<string, LocalAnalysis[]>): Wrote | null;
```

- Produces in `trackFiles.ts`: `export type AnalysisTarget = Pick<PlannedTrack, 'fileId' | 'usbPath' | 'analysisKey'> & { desired: Pick<DesiredTrack, 'trackId' | 'path' | 'durationMs'> }`; `analysisFiles` (and its private `withTrackCues`) take an `AnalysisTarget` instead of a `PlannedTrack`. No logic change.

- [ ] **Step 1: Write the failing tests** (engine section of `verify-stick-readback.ts`):

- `first sync records wrote`: after `syncStick`, every record track with `analysisKey !== 'none'` has `wrote`, and `sameAnalysis(t.wrote, readStickTrack(stick, t.anlz).analysis)` is true; `wrote.mine` is `{ cues: null, grid: null }`.
- `your edits are hashed`: `saveBoothCues(db, file, [{ ms: 1000, num: 0, name: '', rgb: null }])` and `saveGridEdit(…, { tempoCenti: 12000, firstBeatMs: 20, firstBeatInBar: 1 }, 'edited', 'booth')` on one track, sync again → that track's `wrote.mine.cues` and `.grid` are non-null strings and `wrote.cues` has one hot cue; the other track's `wrote` is unchanged (it was kept, not rewritten).
- `not yours, not hashed`: an imported cue set (`saveBoothCues(…, 'imported', 'k1')`) on the other track → after sync its `wrote.mine.cues` is still null while `wrote.cues` holds the cue.
- `older record worked out`: delete `wrote` from every track in the record on disk, sync with nothing to do → every track has `wrote` again, equal to reading the stick, and the stick's analysis files are byte-identical to before (no rewrite).
- `same files as before`: the `.DAT`/`.EXT` bytes after the first sync equal what `analysisFiles` returns for the same track (guards "no behaviour change").

- [ ] **Step 2: Run to see them fail**

Run: `bun verify scripts/verify-stick-readback.ts`
Expected: FAIL, `wrote` undefined.

- [ ] **Step 3: Implement**

`yourEdits`: cue hash over the set's cues sorted by (num, ms, end, name, rgb), only when `boothCueRowsFor` gives an origin in `YOUR_CUE_ORIGINS`; grid hash over `[tempoCenti, firstBeatMs, firstBeatInBar]` of `gridEditFor` (not the kind, not the shift). Use sha1 truncated to 12 hex, as `trackFiles.ts` does. `wroteFrom` = `readStickAnalysis(files)` minus `listsDisagree`, plus `yourEdits`. `wroteNow` = `analysisFiles(db, target, join(root, target.usbPath), rbIndex)` then `wroteFrom`, or null.

Engine: in the analysis step, keep `wroteFrom(db, p.fileId, files)` per written track beside `tempo`. In the record step, `wrote` is: the fresh one for tracks written this sync; else `was.wrote`; else, for a kept track with `analysisKey !== 'none'`, `wroteNow` (a kept track's key matches, so what Booth builds now is what it built then); else absent. `stillOn` tracks keep `was.wrote`. Work out missing ones inside the existing `analysis` progress phase with `yieldToServer()` between tracks.

- [ ] **Step 4: Run to see them pass, and the engine suite still passes**

Run: `bun verify scripts/verify-stick-readback.ts && bun verify scripts/verify-stick-engine.ts && bun verify scripts/verify-stick-trackfiles.ts`
Expected: all `ok:`, exit 0.

- [ ] **Step 5: Commit**

```bash
git add src/lib/server/stick/wrote.ts src/lib/server/stick/record.ts src/lib/server/stick/trackFiles.ts src/lib/server/stick/engine.ts scripts/verify-stick-readback.ts
git commit -m "feat(stick): the stick record keeps what Booth wrote and which edits were yours (BOO-212)"
```

---

### Task 4: Read-back classification and the dry-run script

**Files:**
- Create: `src/lib/server/stick/readback.ts`
- Modify: `src/lib/server/stick/engine.ts` (export `rewrittenElsewhere`, unchanged)
- Create: `scripts/stick-readback.ts`
- Test: `scripts/verify-stick-readback.ts` (extend)
- Modify: `docs/CONTEXT.md` (Sync to stick section: one paragraph on `wrote` and the read-back)

**Interfaces:**
- Consumes: `readStickTrack`, `sameAnalysis` (Task 2); `Wrote`, `yourEdits`, `wroteNow`, `AnalysisTarget` (Task 3); `analysisKeyFor`, `tracksPlaying`, `rekordboxGridTracks`, `indexLocalAnalysis`, `rewrittenElsewhere`.
- Produces:

```ts
export type ReadBackCase =
	| 'same'      // neither side changed
	| 'booth'     // only you changed it in Booth (or an older record's key moved and the stick still matches Booth's new files)
	| 'player'    // only the player changed it
	| 'both'      // changed on both sides: choose screen
	| 'unknown';  // older record, key moved, stick differs from what Booth would write now: "Booth can't tell which side changed"
export interface ReadBackTrack { fileId: string; usbPath: string; case: ReadBackCase; stick: StickAnalysis; wrote: Wrote }
export interface ReadBack {
	takeover: boolean;
	tracks: ReadBackTrack[];
	unreadable: { fileId: string; usbPath: string; reason: 'missing' | 'no-ext' | 'unreadable' | 'not-in-library' }[];
}
export function readBack(db: Database, root: string, record: StickRecord, opts?: { rbIndex?: Map<string, LocalAnalysis[]> }): ReadBack;
```

- [ ] **Step 1: Write the failing tests** (read-back section, continuing from Task 3's synced fixture):

- `nothing changed`: `readBack` → every track `same`, `unreadable` empty, `takeover` false.
- `player only`: rewrite one track's stick files with an extra hot cue (`withCues` on the files read from the stick) → that track `player`, the other `same`.
- `player reorder only`: rewrite the other track's files with its cues reversed → still `same`.
- `you only`: save a new `mine` cue set on the untouched track → `booth`.
- `both`: save a `mine` cue set on the player-changed track → `both`.
- `nudge only`: patch the untouched track's PQTZ field to −168 → `player`, `stick.grid.offsetMs === -168`.
- `dropped from the selection`: a record track whose file isn't in the current selection is still classified (`readBack` reads the record, not the selection).
- `older record, key unchanged`: strip `wrote` from the in-memory record → classifications match the run above for tracks whose key didn't move.
- `older record, key moved`: strip `wrote`, give a track a new grid edit (key moves), stick files untouched → `unknown`; overwrite its stick files with what Booth now writes → `booth`.
- `unreadable`: delete one `.EXT` → that track is in `unreadable` with `no-ext` and not in `tracks`.
- `analysis 'none'`: a record track with `analysisKey: 'none'` is in neither list.
- `takeover`: replace `export.pdb` with a database whose track table differs (as `verify-stick-engine.ts` does) → `takeover: true`, `tracks` and `unreadable` empty.

- [ ] **Step 2: Run to see them fail**

Run: `bun verify scripts/verify-stick-readback.ts`
Expected: FAIL, module not found.

- [ ] **Step 3: Implement `readBack`**

For each record track with `analysisKey !== 'none'`: read the stick (`readStickTrack`); find its track (`tracksPlaying(db, fileId)[0]`, path from `audio_file`, duration from `track.duration_ms`), else `not-in-library`. With `t.wrote`: player changed = `!sameAnalysis(stick, t.wrote)`; Booth changed = `yourEdits` differs from `t.wrote.mine` in either hash. Without it: compute `nowKey = analysisKeyFor(...)`; if `nowKey === t.analysisKey`, `wrote = wroteNow(target with t.analysisKey)` and Booth changed = false, then compare as above; else `now = wroteNow(target with nowKey)`, case `booth` when the stick matches `now`, `unknown` when not. Build `rbIndex` only when `rekordboxGridTracks` names one of the record's tracks, as `prepare` in the engine does. `takeover` is `rewrittenElsewhere(pdbPath, record) !== false`, checked first.

- [ ] **Step 4: Write `scripts/stick-readback.ts`**

```
bun scripts/stick-readback.ts --root DIR [--db PATH] [--baseline DIR]
```

Opens the database read-only (`new Database(path, { readonly: true })`; default `BOOTH_DB_PATH` or `~/.booth/booth.db`). Reads the record from `--root`. `--baseline DIR` is a stick snapshot taken right after a sync: for every record track without `wrote`, fills `wrote` in memory from that snapshot's files (`readStickAnalysis`) with `mine: yourEdits(...)`, so a pre-fingerprint snapshot can be checked. Prints counts per case, then one line per non-`same` track: stick path, case, cue count on each side, nudge in ms when non-zero, and `listsDisagree` when true; then the unreadable list with reasons. Writes nothing anywhere.

- [ ] **Step 5: Run the tests and the snapshot check**

Run: `bun verify scripts/verify-stick-readback.ts`
Expected: all `ok:`, exit 0.

Run: `bun scripts/stick-readback.ts --root ~/stick-after --baseline ~/stick-before`
Expected: 2 tracks `player` (one with 1 hot cue, one with 5 cues and nudge −168 ms), every other track `same` (including the one whose `.DAT` cues the player only reordered), nothing unreadable, no `listsDisagree`. If the real database's edits have moved since 2026-12-09 some tracks may show `both`; report that rather than adjusting the test.

- [ ] **Step 6: Update `docs/CONTEXT.md`** under "Sync to stick": the record's `wrote` (normalised cues + grid as read back, hashes of your edits), how older records get it, the read-back's cases, the dry-run script and its `--baseline` use. Plain language, no track names.

- [ ] **Step 7: Commit**

```bash
git add src/lib/server/stick/readback.ts src/lib/server/stick/engine.ts scripts/stick-readback.ts scripts/verify-stick-readback.ts docs/CONTEXT.md
git commit -m "feat(stick): dry-run read-back of player cues and grid nudges from a Booth stick (BOO-212)"
```

---

## Later steps (separate plans)

2. Bring back the clear cases inside the sync (player origin, pinning, reverse clock conversion, guard for what the model can't show, summary line, tag writes; `both`/`unknown` left untouched with a note).
3. The choose screen.
4. Unknown-sections guard, then each friend's model.
