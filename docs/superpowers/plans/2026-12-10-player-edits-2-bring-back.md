# Player edits from a stick, step 2: bring back the clear cases (BOO-212, BOO-297)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A sync on a Booth stick first reads back what the players changed. Tracks changed only on the player come into the library as your edits (cues marked "set on a player", grid pinned or nudged). The sync then writes them back in Booth's form, and its summary says what came back. Tracks changed on both sides, or that Booth can't judge, are left exactly as they are on the stick for now, and the summary names them.

**Architecture:** Task 1 settles the BOO-297 loose ends in the step 1 read-back, since this step acts on its results. Task 2 adds what acting needs to the read-back: the guard for what a player model can't show, a "matches what the player shows" comparison, and a hold reason per track. Task 3 is a new module that turns a player's version into Booth's form (decoded-audio clock, colours, pinning) and saves it. Task 4 runs read-back and save inside the sync engine, before the plan, holds the held tracks back from every write, and reports. Task 5 is the summary line, the deck label and the docs.

**Tech Stack:** Bun + TypeScript, `bun:sqlite`, Svelte 5. Verify scripts under `scripts/` run with `bun verify <script>` (no unit test runner). ffmpeg for fixture audio.

**Spec:** `docs/superpowers/specs/2026-12-10-player-edits-from-stick-design.md` ("How a change is noticed", "What comes back", "Inside the sync" steps 1, 2 and 4, "Afterwards", "Building it" step 2). Step 1's plan: `docs/superpowers/plans/2026-12-10-player-edits-1-reader.md`.

## Global Constraints

- **Player work counts as yours.** New cue origin `'player'`, added to `CueOrigin`, the origin check in `saveBoothCues`, and `YOUR_CUE_ORIGINS`. The rekordbox import already keeps every non-`imported` set, so it never overwrites player cues.
- **Read back before anything is written**, after the checks and before the plan. No read-back when the takeover check fires.
- **Saved in one transaction.** If the sync is then stopped or the stick pulled, what was saved stays saved (it is the player's work, and the stick still holds it). The next sync must then read those tracks as settled, not as "changed on both sides" (Task 2's convergence check).
- **Held tracks are untouched on the stick**: `both`, `unknown`, a newly disagreeing pair of cue lists, and a nudge on a variable-tempo grid. No re-copy, no analysis rewrite, no removal, and their record entry (`analysisKey`, `wrote`) is carried over as it was, so the next sync sees the same thing.
- **Unreadable tracks are not held.** They are named in the summary, and the sync writes them as it would have (that repairs a cut-short file).
- **Times:** stick ms → decoded-audio ms is `stickMs − shift`, with the file's shift from the same source the writer uses. The grid the player shows is `firstBeatMs + offsetMs` on the stick's clock. A saved grid edit is `normalize(firstBeatMs + offsetMs − shift, firstBeatInBar, tempoCenti)`.
- **Pinning:** cues come back and the track has no grid edit → the stick's grid is saved as your edit, kind `confirmed` when `offsetMs === 0`, else `edited`; base `rekordbox` when the record's `analysisKey` starts with `rekordbox:`, else `booth`. Never for a variable-tempo grid or a stick with no grid.
- **Never cue by cue.** The player's whole set replaces Booth's. The only exception is the guard: pads, colours and names that Booth wrote and the player dropped.
- **Copy:** summary line `From the players: cues on N tracks, grid on M.`; held-both note `Changed on the player and in Booth since the last sync: N tracks, left as they are on the stick for now.`; unknown note `Booth can't tell which side changed: N tracks, left as they are.`; deck label `set on a player`.
- Verify scripts use temp directories and in-memory databases only. Never point a verify script or the dry run at the real database for writing (memories: never bulk-delete; don't run verify scripts blindly). The BOO-213 snapshots hold Luke's tracks: report counts only.
- Commit to main, staging files by name (other sessions commit at once). Messages name BOO-212 (and BOO-297 for Task 1).

## Review Focus

1. **A sync stopped after the save.** The library already holds the player's version, so on the next sync both "sides" have moved from what Booth wrote. Expected: the track reads as settled (Booth's version now matches what the player shows) and is written back, not put on hold. (Test in Task 4.)
2. **A cue the player set before the file's shift** (stick time smaller than the shift, so decoded time would be negative). Expected: saved at 0 ms, not rejected, and the rest of the set still comes back. (Test in Task 3.)
3. **Green and "no colour" share colour code 0.** Expected: a cue the player left alone keeps Booth's colour exactly (green stays green, none stays none); a new cue with code 0 comes in with no colour. (Test in Task 3.)
4. **A track held this sync that is also leaving the selection.** Expected: it stays on the stick and in the record (out of the player's playlists), so the work survives to the choose screen in step 3. Nothing crashes building the database without it. (Test in Task 4.)
5. **The guard fires.** The player dropped pads D–H or colours it can't show. Expected: they're kept from what Booth wrote, the track reads as unchanged if that was all, and the sync rewrites its files so a newer player sees the full set again. (Tests in Tasks 2 and 4.)

---

### Task 1: Settle the read-back's loose ends (BOO-297)

**Files:**
- Modify: `src/lib/server/stick/record.ts` (`Wrote.listsDisagree?`)
- Modify: `src/lib/server/stick/wrote.ts`, `src/lib/server/stick/trackFiles.ts` (fingerprint without reading the stick audio)
- Modify: `src/lib/server/stick/readback.ts`, `scripts/stick-readback.ts`
- Test: `scripts/verify-stick-readback.ts` (extend)

**Interfaces:**
- Produces: `Wrote` gains `listsDisagree?: boolean` (absent means false). `wroteFrom` sets it from `readStickAnalysis`.
- Produces: `analysisFiles(db, t, stickFile, rbIndex, opts?: { fingerprintOnly?: boolean })`. With `fingerprintOnly`, no MP3 is read: the VBR index is an empty one (`new Uint8Array(4 * 401)`) and cues get no seek hint. `wroteNow` always passes it. The sync's real writes never do.
- Produces: `ReadBackTrack.wrote: Wrote | null` (null for `unknown` with nothing to compare against) and `ReadBackTrack.listsChanged: boolean` (the stick's two lists disagree and Booth's didn't).
- Produces: `readBack(db, root, record, opts?: { rbIndex?; trackOf?: (fileId: string) => { trackId: string; path: string; durationMs: number | null } | undefined })`. `trackOf` wins when it answers. Otherwise the read-back finds the track itself, as now.

- [ ] **Step 1: Write the failing tests** (read-back section of `verify-stick-readback.ts`):
  - `fingerprint without the audio`: for a synced track, `sameAnalysis(wroteNow(...), t.wrote)` is true. Running `wroteNow` with the stick's MP3 renamed away doesn't throw.
  - `disagreeing lists from Booth aren't news`: set `wrote.listsDisagree = true` on a record track whose stick files also disagree → `listsChanged === false`. With `wrote.listsDisagree` absent → `listsChanged === true`.
  - `unknown has no stand-in`: Task 4's "older record, key moved" fixture from step 1 → `case === 'unknown'` and `wrote === null` when Booth can't build the files. The dry run prints `unknown` for it, not `0 → N cues`.
  - `trackOf wins`: two tracks playing one file; `trackOf` naming the second → the key comes from the second track's duration (use different `duration_ms` values so the keys differ).
  - Test gaps from BOO-297: a `.DAT` cut short → `unreadable`. A missing `.DAT` → `missing`. A record track whose file row is gone → `not-in-library`. A disagreeing-lists track shows `listsChanged` in the dry run's output (run the script on the temp stick and grep its stdout).

- [ ] **Step 2: Run to see them fail**

Run: `bun verify scripts/verify-stick-readback.ts`
Expected: FAIL on the new assertions.

- [ ] **Step 3: Implement** the interfaces above. In `readBack`, an older-record track that can't be worked out pushes `wrote: null`. The dry run prints `listsChanged` where it used to print `listsDisagree`.

- [ ] **Step 4: Run to see them pass, and the engine suite still passes**

Run: `bun verify scripts/verify-stick-readback.ts && bun verify scripts/verify-stick-engine.ts && bun verify scripts/verify-stick-trackfiles.ts`
Expected: all `ok:`, exit 0.

- [ ] **Step 5: Commit**

```bash
git add src/lib/server/stick/record.ts src/lib/server/stick/wrote.ts src/lib/server/stick/trackFiles.ts src/lib/server/stick/readback.ts scripts/stick-readback.ts scripts/verify-stick-readback.ts
git commit -m "fix(stick): read-back loose ends before it acts (BOO-297, BOO-212)"
```

---

### Task 2: What the read-back needs before the sync acts on it

**Files:**
- Modify: `src/lib/server/stick/stickAnalysis.ts` (add `samePlayerView`)
- Modify: `src/lib/server/stick/readback.ts` (guard, convergence, hold)
- Test: `scripts/verify-stick-readback.ts` (extend)

**Interfaces:**
- Consumes: Task 1's `ReadBackTrack`, `wroteNow` with `fingerprintOnly`.
- Produces in `stickAnalysis.ts`:

```ts
/** Same cues, and the same grid as the player shows it (beats plus nudge, first beat brought into the first period), within 1 ms. */
export function samePlayerView(a: Pick<StickAnalysis, 'cues' | 'grid'>, b: Pick<StickAnalysis, 'cues' | 'grid'>): boolean;
```

- Produces in `readback.ts`:

```ts
export type HoldReason = 'both' | 'unknown' | 'lists-changed' | 'variable-nudge';
// ReadBackTrack gains:
//   guarded: boolean            — pads/colours/names Booth wrote were put back into `stick`
//   hold: HoldReason | null     — leave this track exactly as it is on the stick this sync
```

- [ ] **Step 1: Write the failing tests:**
  - `samePlayerView`: a grid with first beat 250 and offset −168 matches one with first beat 82 and offset 0. With first beat 50, offset −168, tempo 120 (period 500) it matches first beat 382 with the bar position moved back one beat. 1 ms apart matches; 2 ms apart doesn't.
  - `guard: dropped pad E` (Review Focus 5): rewrite a synced track's stick files with the same cues minus pad E → `case === 'same'`, `guarded === true`, and `stick.cues` holds pad E again.
  - `guard: colour dropped`: a hot cue at the same pad and time with colour code 0 and an empty name, where Booth wrote a colour and a name → colour and name restored, `guarded === true`.
  - `guard doesn't undo a real change`: pad A moved to a new time and pad E dropped → `case === 'player'`. `stick.cues` has the moved pad A and pad E from Booth.
  - `guard doesn't fill an occupied pad`: the player put a new cue on pad E → its cue stays, not Booth's.
  - `settled after a stopped sync` (Review Focus 1, read-back half): stick has an extra cue. Save that same set into the library as `'player'` cues (on the decoded clock), so `yourEdits` moves → `case === 'booth'`, `hold === null`.
  - `holds`: `both` → `hold === 'both'`; `unknown` → `'unknown'`; Task 1's disagreeing lists → `'lists-changed'` whatever the case; a variable-tempo stick grid with `offsetMs !== 0` → `'variable-nudge'`; `player` with a constant grid → `null`.

- [ ] **Step 2: Run to see them fail**

Run: `bun verify scripts/verify-stick-readback.ts`
Expected: FAIL.

- [ ] **Step 3: Implement**

The guard runs on `stick` before classifying, against `wrote.cues` (skip it when `wrote` is null). For each wrote cue with `num >= 3` whose pad is empty on the stick, add it back. For each stick hot cue with the same (num, ms, endMs) as a wrote cue: if the stick has `colour` 0 or null and wrote had a non-zero colour, take wrote's colour; if the stick's name is `''` and wrote's isn't, take wrote's name. Re-sort into canonical order. This assumes a player never deletes what it can't show. On a newer player that can show pad E, deleting it would get it back. That is the safe side until BOO-289 says what the XDJ-700 does; say so in a comment.

Convergence: before pushing `both`, build Booth's current files with `wroteNow(..., fingerprintOnly)` on the current key. If `samePlayerView(stick, now)`, push `booth` instead. Hold reasons are set after the case: `both` and `unknown` map to themselves; then `listsChanged` → `'lists-changed'`; then a `player` case whose stick grid is `variable` with a non-zero offset → `'variable-nudge'`.

- [ ] **Step 4: Run to see them pass**

Run: `bun verify scripts/verify-stick-readback.ts`
Expected: all `ok:`, exit 0.

- [ ] **Step 5: Commit**

```bash
git add src/lib/server/stick/stickAnalysis.ts src/lib/server/stick/readback.ts scripts/verify-stick-readback.ts
git commit -m "feat(stick): read-back guards what players can't show and knows what to hold (BOO-212)"
```

---

### Task 3: Turning a player's version into Booth's

**Files:**
- Create: `src/lib/server/stick/bringBack.ts`
- Modify: `src/lib/server/grid/cues.ts` (`'player'` origin)
- Modify: `src/lib/server/stick/wrote.ts` (`YOUR_CUE_ORIGINS`)
- Modify: `src/lib/server/stick/trackFiles.ts` (export `shiftOf`)
- Modify: `src/lib/deck/types.ts`, `src/lib/server/deck/deckData.ts`, `src/lib/components/deck/Deck.svelte` (`cueSource: 'player'`, label)
- Test: `scripts/verify-stick-bringback.ts` (new; header comment says what it covers; fixtures as in `verify-stick-readback.ts`'s engine section)

**Interfaces:**
- Consumes: `ReadBackTrack` (Tasks 1–2), `stickCues`, `shiftOf`, `saveBoothCues`, `saveGridEdit`, `gridEditFor`, `normalize`, `validSpec`, `HOT_CUE_PALETTE`.
- Produces:

```ts
export interface BroughtBack {
	fileId: string;
	cues: DeckCue[] | null;                       // null: the cues didn't change on the player
	grid: { spec: GridSpec; kind: GridEditKind; base: 'booth' | 'rekordbox' } | null;
	notPinned: boolean;                           // cues came back over a variable-tempo grid
}
/** What saving this track's player version means, in Booth's form. Reads only. Call only for case 'player' with hold === null. */
export function playerVersion(db: Database, t: ReadBackTrack, lib: { trackId: string; path: string }, recordKey: string): BroughtBack;
/** Saves every one in one transaction; returns the trackIds whose managed copies need their tags rewritten. */
export function saveBroughtBack(db: Database, all: BroughtBack[]): string[];
```

- [ ] **Step 1: Write the failing tests** (in-memory library, one track with analysis, a known shift; build `ReadBackTrack` values by hand):
  - `cues onto the decoded clock`: shift 26 ms, stick cue at 1526 ms → saved at 1500. A loop 8026–10026 → 8000–10000.
  - `before the shift` (Review Focus 2): stick cue at 10 ms with shift 26 → saved at 0. The other cues are still saved.
  - `colours` (Review Focus 3): Booth's set has a green cue and a no-colour cue at known times. The stick returns both unchanged (code 0) plus a new code-0 cue → green stays `[40, 226, 20]`, none stays null, the new one is null. A stick code that is in the palette and doesn't match Booth's cue → that palette entry's rgb.
  - `names and pads D–H survive`: a pad E cue named `drop` comes back with its name.
  - `pin, not nudged`: cues changed, no grid edit, stick grid 120 BPM, first beat 276, offset 0, shift 26 → edit `{ tempoCenti: 12000, firstBeatMs: 250, firstBeatInBar: 1 }`, kind `confirmed`, base `booth`.
  - `pin, nudged`: same with offset −168 → first beat 82, kind `edited`.
  - `pin, from rekordbox`: `recordKey` starting `rekordbox:` → base `rekordbox`.
  - `nudge only`: cues unchanged, grid nudged → `cues === null`, grid saved, kind `edited`.
  - `your grid edit is kept when only cues changed`: an existing grid edit and a stick grid equal to what it wrote → `grid === null`.
  - `variable grid`: cues changed, stick grid variable, no offset → `grid === null`, `notPinned === true`.
  - `saved as yours`: after `saveBroughtBack`, `boothCueRowsFor` gives origin `'player'`, `yourEdits(...).cues` is non-null, the deck's `cueSource` is `'player'`, and the track reads as ready (grid from an edit plus cues).
  - `one transaction`: a `BroughtBack` list whose second entry names a missing file → throws, and the first entry's cues aren't saved.

- [ ] **Step 2: Run to see them fail**

Run: `bun verify scripts/verify-stick-bringback.ts`
Expected: FAIL, module not found.

- [ ] **Step 3: Implement**

`cues`: null when `sameAnalysis({ cues: t.stick.cues, grid: null }, { cues: t.wrote.cues, grid: null })`. Otherwise map each stick cue to `{ num, ms: round1(max(0, ms − shift)), name, rgb, end? }`, where `round1` rounds to 0.1 ms as the deck API does. `rgb`: look for a cue in `stickCues(...).cues` (what Booth would put out, on the stick's clock) with the same num and ms within 1 ms. If found and its colour code equals the stick's, take its rgb. Else the palette entry for a non-zero code; else null. `grid`: compute the player's spec as in Global Constraints. Save it when the grid changed on the player (`!samePlayerView` against `wrote` on the grid alone). Also save it when cues came back and `gridEditFor` is null. Skip it if `validSpec` fails, or the grid is null or variable. Kind and base as in Global Constraints. `saveBroughtBack` resolves each file with `fingerprint`, saves cues with origin `'player'` and the grid edit, inside `db.transaction`, and collects `tracksPlaying` for each.

Deck: `cueSource` is `'player'` when the set's origin is `'player'`. `Deck.svelte` adds `N cues set on a player` beside the rekordbox wording.

- [ ] **Step 4: Run to see them pass, plus the suites that touch cue origins**

Run: `bun verify scripts/verify-stick-bringback.ts && bun verify scripts/verify-stick-readback.ts && bun check`
Expected: all `ok:`, exit 0; `bun check` clean.

- [ ] **Step 5: Commit**

```bash
git add src/lib/server/stick/bringBack.ts src/lib/server/grid/cues.ts src/lib/server/stick/wrote.ts src/lib/server/stick/trackFiles.ts src/lib/deck/types.ts src/lib/server/deck/deckData.ts src/lib/components/deck/Deck.svelte scripts/verify-stick-bringback.ts
git commit -m "feat(stick): turn a player's cues and grid into your edits, on Booth's clock (BOO-212)"
```

---

### Task 4: Inside the sync

**Files:**
- Modify: `src/lib/server/stick/engine.ts`
- Modify: `src/lib/server/stick/jobs.ts` (pass `onEdited: (ids) => writeTracksSoon(db, ids)`)
- Test: `scripts/verify-stick-bringback.ts` (engine section; scratch stick as in `verify-stick-engine.ts`)

**Interfaces:**
- Consumes: `readBack` (Tasks 1–2), `playerVersion`, `saveBroughtBack` (Task 3).
- Produces:

```ts
// SyncOptions gains:
onEdited?: (trackIds: string[]) => void;   // tracks whose managed copies need tags rewritten after a bring-back
// SyncResult gains:
fromPlayers: {
	cues: { trackId: string; label: string }[];
	grids: { trackId: string; label: string }[];
	notPinned: { trackId: string; label: string }[];
	held: { trackId: string; label: string; reason: HoldReason }[];
	unreadable: { label: string; reason: 'missing' | 'no-ext' | 'unreadable' | 'not-in-library' }[];
};
```

Labels are `artist — title` from the track row (the same form `label()` makes), since dropped tracks aren't in `desired`.

- [ ] **Step 1: Write the failing tests** (sync twice to get a fingerprinted record, then change the stick's files as the player would):
  - `player cues come home`: one track gains a hot cue on the stick → after `syncStick`, the library has a `'player'` set with that cue, a pinned grid, `fromPlayers.cues` names it, and its stick files were rewritten (its record `analysisKey` changed). Reading the stick back now gives `same`, with `wrote.mine.cues` non-null.
  - `nudge comes home`: offset −168 on the other track → grid edit kind `edited`; the rewritten stick file has offset 0 and its first beat 168 ms earlier (within 1 ms). `fromPlayers.grids` names it.
  - `both is held`: a stick change and a `'mine'` change on one track → the library's cue set is still yours, the stick's `.DAT`/`.EXT` bytes are unchanged, the record entry for it is identical to before, and `fromPlayers.held` has reason `both`.
  - `held while leaving the selection` (Review Focus 4): untick the playlist of a `both` track → its audio and analysis files are still on the stick, its record entry is kept, and `export.pdb` has no row for it. The next sync still finds it `both`.
  - `stopped after the save` (Review Focus 1): abort the signal from `onProgress` at the first `copying` phase → library holds the player version. A second sync reads it as settled and finishes with nothing held.
  - `guard forces a rewrite` (Review Focus 5): the player dropped pad E only → nothing saved to the library, but the track's files are rewritten and hold pad E again.
  - `takeover: no read-back`: a stick needing takeover, synced with `confirmTakeover` → `fromPlayers` all empty and nothing saved.
  - `tags`: `onEdited` was called once with the brought-back tracks' ids.
  - `unreadable named, not held`: delete one `.EXT` → `fromPlayers.unreadable` names it, and the sync writes it fresh.

- [ ] **Step 2: Run to see them fail**

Run: `bun verify scripts/verify-stick-bringback.ts`
Expected: FAIL on the engine section.

- [ ] **Step 3: Implement**

In `syncStick`, after the takeover check and before `prepare`: if not `rewritten`, call `readBack` with `trackOf` answering from `desiredState(db, sel).tracks` (fall back to the read-back's own lookup for dropped tracks). Then `playerVersion` for every `player` track with no hold, `saveBroughtBack`, and `onEdited`. Build `rbIndex` once and pass it to both the read-back and `prepare` (give `prepare` an optional `rbIndex`).

After `prepare`, with `held = new Set(fileIds with hold)`: take held tracks out of `plan.copy`, `plan.reanalyse` and `plan.keep`. Carry each into the record as its old `StickTrack`, unchanged (as `stillOn` does, but with `was`'s `analysisKey`, `anlz` and `wrote`). Take held tracks out of `plan.remove` too, and append their old `StickTrack` to the record's tracks. Build database rows only for tracks in `desired`. Move `guarded` tracks that aren't held from `plan.keep` to `plan.reanalyse`. Recompute the space check after this.

Fill `fromPlayers` from the read-back and the `BroughtBack` list. `recordSync` stores it with the rest of the result, unchanged.

- [ ] **Step 4: Run to see them pass, and every stick suite**

Run: `bun verify scripts/verify-stick-bringback.ts && bun verify scripts/verify-stick-readback.ts && bun verify scripts/verify-stick-engine.ts && bun verify scripts/verify-stick-jobs.ts && bun verify scripts/verify-sticks-api.ts && bun check`
Expected: all `ok:`, exit 0.

- [ ] **Step 5: Commit**

```bash
git add src/lib/server/stick/engine.ts src/lib/server/stick/jobs.ts scripts/verify-stick-bringback.ts
git commit -m "feat(stick): a sync brings cues and grid nudges back from the players (BOO-212)"
```

---

### Task 5: Summary line, docs, and the real stick

**Files:**
- Modify: `src/lib/components/StickView.svelte` (summary under "Synced: …")
- Modify: `docs/CONTEXT.md` (Sync to stick)
- Modify: `~/.booth-release-notes.md` (outside the repo)

- [ ] **Step 1: Summary in the stick page.** Under the "Synced" line, when `fromPlayers` has anything: `From the players: cues on N tracks, grid on M.` with the track names. Each name opens the track in the deck the way a row in the stick's track list does. Then, each only when non-empty: the held-both note, the unknown note (copy in Global Constraints), `A player saved something Booth can't read yet on N tracks, left as they are.` for `lists-changed`, `Grid nudged on a variable-tempo grid: N tracks, left as they are on the stick for now.` for `variable-nudge`, `Grid not pinned (variable tempo): N tracks.`, and `Couldn't read from the stick: N tracks.` with names. Older `last_result` values without `fromPlayers` show nothing.

- [ ] **Step 2: Check it in the sandbox app** (`scripts/sandbox.ts`, `~/.booth-sandbox`, never the real `~/.booth`). Sync a scratch stick folder, add a cue to one track's stick files with a one-off script, sync again, and look at the summary line and the deck's "set on a player" label. Run `bun check`.

- [ ] **Step 3: Dry run against the BOO-213 snapshots** (read-only, as in step 1):

Run: `bun scripts/stick-readback.ts --root ~/stick-after --baseline ~/stick-before`
Expected: still 2 `player` tracks, nothing held or unreadable. If the guard now fires on a track, report the count.

- [ ] **Step 4: Update `docs/CONTEXT.md`** under "Sync to stick": the read-back runs inside the sync, what counts as held and why held tracks are carried over untouched, the `'player'` cue origin, how player times and nudges are taken onto the decoded clock, pinning, and the guard's assumption pending BOO-289.

- [ ] **Step 5: Release note** in `~/.booth-release-notes.md`: "Cues and grid fixes you make on the players now come back into Booth when you sync a Booth stick, instead of being overwritten (BOO-212)."

- [ ] **Step 6: Commit**

```bash
git add src/lib/components/StickView.svelte docs/CONTEXT.md
git commit -m "feat(stick): sync summary says what came back from the players (BOO-212)"
```

- [ ] **Step 7: Linear.** BOO-297 to Done, naming Task 1's commit. On BOO-212, a progress comment and a rewritten "Still to do" (choose screen, unknown-sections guard). File follow-ups: a nudge on a variable-tempo grid (the stick writer setting the offset on rekordbox's files), and a check on the XDJ-700 that a brought-back track plays with its cues where they were set. Then the project status update.

---

## Later steps (separate plans)

3. The choose screen: `both` and `unknown` stop the sync and are picked per track.
4. Unknown-sections guard, then each friend's model.
