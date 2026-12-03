# Compare Booth's and rekordbox's grids in the deck (BOO-192) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** On any track with a rekordbox grid, the deck shows Booth's and rekordbox's grids together, says how they differ, lets you hear either one as a click while the track plays, and lets you pick one for that track.

**Architecture:** One pure comparison module (the classifier measured on 2026-12-02) used by the deck route now and by BOO-146's review screen next. The deck route returns both grids and the comparison alongside the grid it already returns. Picking a grid saves an ordinary *confirmed* grid edit of that grid, so the stick, the BPM resolver and managed-file tags pick it up with no new storage. The click is a small Web Audio scheduler that follows the audio element.

**Tech Stack:** SvelteKit 2 + Svelte 5 runes, TypeScript, bun:sqlite, Web Audio. Verification by `bun scripts/verify-*.ts` (no test runner) and `bun check`.

**Spec:** Linear BOO-192 (description) and BOO-146 (the review screen that opens tracks here; the measured figures are in BOO-146's comment). The classifier is lifted from the measuring session's `compare-grids.ts` / `summ2.ts`; its thresholds are copied below.

## Global Constraints

- Desktop only, like the rest of the deck. Nothing here changes a track unless you press "Use this grid".
- "Beats line up": at least **95%** of the slower grid's beats sit within **25 ms** of a beat of the other grid, across the whole track.
- Tempo relation (ratio = Booth's BPM / rekordbox's BPM): same if |ratio − 1| < 0.002; double if |ratio − 2| < 0.004; half if |ratio − 0.5| < 0.001; else other.
- Bar 1 agrees when at least 95% of the slower grid's bar lines sit within 25 ms of a bar line of the other grid.
- Grids are compared on the decoded-audio clock (clock 1): rekordbox's grid has the file's shift subtracted first, exactly as the deck route already does.
- rekordbox's grid is built from **all** its tempo sections (each runs until the next starts), not just the first.
- Copy: "Booth's" and "rekordbox's" (rekordbox always lower-case), plain words, no jargon ("half a beat out", not "phase π").

## Review Focus

1. **rekordbox grid with several sections at one tempo but a phase jump** (3 tracks in Luke's library) — the comparison must walk every section, so the jump shows as lower alignment rather than being ignored. Test in Task 1.
2. **Track with a rekordbox grid but Booth hasn't analysed it yet** (status pending) — the deck shows rekordbox's grid and "Booth hasn't analysed this yet" in the compare readout; no comparison, no crash. Test in Task 2.
3. **Track with a grid edit** — the compare view still shows Booth's and rekordbox's grids (not the edit) as the two candidates, and the shown grid stays the edit until you pick. Test in Task 2.
4. **Pausing, seeking or switching track while the click is on** — no stray clicks after pause, the click re-locks after a seek, and it stops when the track changes. Checked by hand in Task 4 (Web Audio has no harness here).
5. **Very short or gridless rekordbox data** (empty section list, under 8 beats either side) — comparison is null and the readout says there's nothing to compare. Test in Task 1.

---

## File structure

- Create `src/lib/deck/compareGrids.ts` — pure: beat lists from grids, the comparison, the classifier. Client-safe (no server imports) so BOO-146's server code and the deck UI share it.
- Modify `src/lib/deck/types.ts` — `DeckTrack` gains `candidates`.
- Modify `src/lib/server/deck/deckData.ts` — builds both candidate grids and the comparison.
- Create `src/lib/deck/click.ts` — the beat click scheduler.
- Create `src/lib/components/deck/CompareGrids.svelte` — the compare strip (readout, flip, click, "Use this grid").
- Modify `src/lib/components/deck/WaveCanvas.svelte` — draws the second grid.
- Modify `src/lib/components/deck/Deck.svelte`, `src/lib/stores/deck.svelte.ts` — compare mode state, the pick action.
- Test: create `scripts/verify-grid-compare.ts`; extend `scripts/verify-deck-data.ts`.

---

### Task 1: The comparison

**Files:**
- Create: `src/lib/deck/compareGrids.ts`
- Test: `scripts/verify-grid-compare.ts`

**Interfaces:**
- Produces:
  ```ts
  export interface Beat { ms: number; inBar: number }            // clock 1
  export interface Section { startMs: number; bpm: number; beatInBar: number } // one rekordbox tempo section, already on clock 1
  export type GridDiff = 'agree' | 'bar1' | 'tempo' | 'drift' | 'half_beat' | 'offset';
  export interface GridComparison {
    diff: GridDiff;
    relation: 'same' | 'double' | 'half' | 'other';
    /** Share of the slower grid's beats within 25 ms of the other grid, 0–1. */
    aligned: number;
    /** Share of the slower grid's bar lines on the other grid's bar lines, 0–1. */
    barAligned: number;
    /** Median signed gap from rekordbox's beats to the nearest Booth beat, ms (+ = rekordbox later). */
    medianGapMs: number;
    boothBpm: number; rekordboxBpm: number;
  }
  export const ALIGN_MS = 25, LINE_UP = 0.95;
  export function beatsOfGrid(g: { firstBeatMs: number; firstBeatInBar: number; periodMs: number }, durationMs: number): Beat[];
  export function beatsOfSections(sections: Section[], durationMs: number): Beat[];
  export function isVariableTempo(sections: Section[]): boolean; // any section's bpm differs from the first by > 0.005
  export function compareGrids(booth: Beat[], boothBpm: number, rekordbox: Beat[], rekordboxBpm: number): GridComparison | null; // null when either side has < 8 beats
  export const disagrees = (c: GridComparison) => c.diff !== 'agree' && c.diff !== 'bar1';
  ```

- [ ] **Step 1: Write `scripts/verify-grid-compare.ts`** with synthetic grids over a 300 000 ms track, using the same `assert`/`failures` pattern as `scripts/verify-grid-edits.ts`:
  - identical 120 BPM grids → `diff === 'agree'`, `aligned === 1`, `relation === 'same'`
  - Booth 120 vs rekordbox 60, beats on Booth's every other beat, bar lines matching → `'agree'`, `relation === 'double'`
  - same grid, rekordbox's bar 1 one beat later → `'bar1'`
  - rekordbox offset by 250 ms at 120 BPM (period 500) → `'half_beat'`, `Math.abs(medianGapMs) ≈ 250`
  - rekordbox offset by 60 ms at 120 BPM → `'offset'`
  - Booth 120.00 vs rekordbox 120.50 → `'drift'` (ratio within 1%, beats drift apart)
  - Booth 120 vs rekordbox 128 → `'tempo'`
  - Booth 120 vs rekordbox 120 but `beatsOfSections` with a second section at 150 000 ms jumping 200 ms → `aligned` between 0.4 and 0.6, and `isVariableTempo` false
  - two sections at 120 and 124 BPM → `isVariableTempo` true
  - 5 beats on one side → `null`
- [ ] **Step 2: Run** `bun scripts/verify-grid-compare.ts` — expect FAIL (module missing).
- [ ] **Step 3: Implement `compareGrids.ts`.** Nearest-beat lookups by binary search over sorted beat times. The classifier, in this order (fold tempos to the same octave before comparing them, so a half-tempo pair isn't read as drift):
  ```
  octave = relation in {same, double, half}
  if octave and aligned ≥ 0.95:        diff = barAligned ≥ 0.95 ? 'agree' : 'bar1'
  else if relation == 'other':          diff = |ratio − 1| < 0.01 ? 'drift' : 'tempo'
  else if aligned ≥ 0.5:                diff = 'drift'          // mostly line up: slow drift
  else if |boothBpm − folded rbBpm| > 0.02: diff = 'drift'
  else if ||medianGapMs| − period/2| < 0.1·period: diff = 'half_beat'
  else                                  diff = 'offset'
  ```
  "Slower grid" is the one with the lower BPM; at equal tempo use rekordbox's.
- [ ] **Step 4: Run** `bun scripts/verify-grid-compare.ts` — expect all `ok:`.
- [ ] **Step 5: Check it against the measurement.** Copy the DB with `sqlite3 ~/.booth/booth.db ".backup '<scratchpad>/booth.db'"` (never `cp`), and run a throwaway scratchpad script (not committed) that, for every track with a rekordbox grid facet and an `ok` analysis, builds both beat lists as Task 2's deck route will and tallies `diff`. Expected, within ±2% of each: agree + bar1 ≈ 2,579, bar1 ≈ 706, disagreeing ≈ 1,823 (tempo ≈ 593, half_beat ≈ 260). If it's far off, the clock handling differs from the measurement; stop and report rather than retune thresholds.
- [ ] **Step 6: Commit** `feat(deck): compare Booth's and rekordbox's grids (BOO-192)`.

### Task 2: Both grids from the deck route

**Files:**
- Modify: `src/lib/deck/types.ts`, `src/lib/server/deck/deckData.ts`
- Test: `scripts/verify-deck-data.ts`

**Interfaces:**
- Consumes: Task 1's `beatsOfGrid`, `beatsOfSections`, `compareGrids`, `isVariableTempo`.
- Produces on `DeckTrack`:
  ```ts
  /** Present whenever the track has a rekordbox grid. Both are clock-1 fixed grids; booth is null until analysed. */
  candidates: { booth: DeckGrid | null; rekordbox: DeckGrid; variableTempo: boolean; comparison: GridComparison | null } | null;
  ```
  `candidates.rekordbox` is built from the first section exactly as the existing rekordbox branch builds `base` (it's a `DeckGrid` the deck can draw and the pick can save); `comparison` uses every section.

- [ ] **Step 1: Extend `scripts/verify-deck-data.ts`** with: a track with both a rekordbox grid facet and an analysis → `candidates.booth` and `candidates.rekordbox` both set and `comparison.diff` set, **whatever `setBpmSource` says** (assert under both values); the same track with a saved grid edit → `grid.source === 'edit'` and `candidates` unchanged; a track with a rekordbox grid and no analysis row → `candidates.booth === null`, `comparison === null`; a track with no rekordbox grid → `candidates === null`.
- [ ] **Step 2: Run** `bun scripts/verify-deck-data.ts` — expect the new assertions to FAIL.
- [ ] **Step 3: Implement.** Build Booth's candidate as the existing Booth branch does and rekordbox's as the existing rekordbox branch does, independently of the setting; keep `base` and `grid` behaviour as it is (BOO-146 changes that). The shift is only probed when a rekordbox grid exists, as now.
- [ ] **Step 4: Run** `bun scripts/verify-deck-data.ts` and `bun check` — expect pass.
- [ ] **Step 5: Commit** `feat(deck): the deck route returns both grids and how they differ (BOO-192)`.

### Task 3: Compare mode in the deck, and picking a grid

**Files:**
- Create: `src/lib/components/deck/CompareGrids.svelte`
- Modify: `src/lib/components/deck/WaveCanvas.svelte`, `src/lib/components/deck/Deck.svelte`, `src/lib/stores/deck.svelte.ts`

**Interfaces:**
- Consumes: `DeckTrack.candidates` (Task 2); the existing grid PUT route (`kind: 'confirmed'`) through the store's existing save path.
- Produces on the deck store: `compare = $state(false)` (persisted like `open`, key `booth.deck.compare`); `hear = $state<'shown' | 'booth' | 'rekordbox'>('shown')`; `useGrid(which: 'booth' | 'rekordbox'): void`.

- [ ] **Step 1: Store.** `useGrid` applies the candidate's spec as a confirmed edit through the same `apply` path the other grid controls use (one undo step, saved after the usual pause), with the saved `base` set to `which`. The grid route currently derives `base` from what was showing; add an optional `base: 'booth' | 'rekordbox'` to its PUT body that wins when present.
- [ ] **Step 2: Canvas.** When `deck.compare` and `candidates` exist, draw the grid that isn't shown as thin lines in a second colour (the other candidate; when an edit shows, draw both candidates and the edit stays the main grid). Bar lines of the second grid get a small tick at the top so bar-1 differences are visible.
- [ ] **Step 3: Compare strip.** A `Compare` toggle in the deck header (key `G`, only while the deck is open, not in text fields). When on, a one-line strip above the pads shows:
  - the two tempos ("Booth's 124.00 · rekordbox's 123.98");
  - what differs, from `comparison.diff`: "Beats line up", "Beats line up · bar 1 differs", "Tempo differs", "Beats drift apart", "Half a beat out", "Beats offset by N ms" (N = |medianGapMs| rounded), plus "N% of beats line up";
  - "Booth hasn't analysed this yet" when `booth` is null, "rekordbox's tempo changes partway" when `variableTempo`;
  - Hear: Shown / Booth's / rekordbox's (drives the click, Task 4);
  - "Use Booth's" and "Use rekordbox's" buttons; the one matching the current confirmed edit shows as chosen.
  Hidden when the track has no rekordbox grid; the toggle is then disabled with the title "No rekordbox grid for this track".
- [ ] **Step 4: Verify** with the CDP harness (memory: drive headless Chrome over raw CDP, `bun dev` on a spare port against a `sqlite3 .backup` copy via `BOOTH_DB_PATH`): open a disagreeing track, toggle compare, screenshot; press "Use rekordbox's", reload the deck, assert the status reads "confirmed rekordbox's grid". `bun check` passes.
- [ ] **Step 5: Commit** `feat(deck): compare mode shows both grids and picks one (BOO-192)`.

### Task 4: Hear a grid as a click

**Files:**
- Create: `src/lib/deck/click.ts`
- Modify: `src/lib/components/deck/CompareGrids.svelte`, `src/lib/stores/deck.svelte.ts`

**Interfaces:**
- Produces: `startClick(getGrid: () => DeckGrid | null, getTimeMs: () => number, isPlaying: () => boolean): () => void` (returns stop).

- [ ] **Step 1: Implement `click.ts`.** One shared `AudioContext`; every 25 ms, if playing, schedule a short click (a 1 ms decaying sine burst, 1.5 kHz on bar lines, 1 kHz otherwise) for each beat in the next 100 ms of track time, mapping track time to context time from the latest `getTimeMs()` reading. Track the last scheduled beat so none doubles; reset when time jumps by more than 150 ms (a seek) or the grid object changes. Nothing is scheduled while paused.
- [ ] **Step 2: Wire it.** The strip's "Click" toggle starts it with the grid picked by `hear` (`shown` = the deck's main grid). Stop on deck close, track change, or toggle off.
- [ ] **Step 3: Verify by ear** on two disagreeing tracks from Task 1's tally (one tempo, one half-beat): flip Hear while playing and confirm the click moves; pause → silence; seek → click re-locks within a beat. Note the known gap: output latency isn't compensated yet (BOO-156), so the click may sit a few ms late; judge kick-vs-click, not by milliseconds.
- [ ] **Step 4:** `bun check`, then **commit** `feat(deck): hear either grid as a click (BOO-192)`.

### Task 5: Docs and Linear

- [ ] Add a "Track deck: comparing grids (BOO-192)" section to `docs/CONTEXT.md`: the classifier and its thresholds (and that they reproduce the 2026-12-02 measurement), that a pick is a confirmed edit with its base, the click's lack of latency compensation.
- [ ] Commit `docs(context): comparing grids in the deck (BOO-192)`. Move BOO-192 to Done with a short comment naming the commits; post or edit the Track deck project's status update.
