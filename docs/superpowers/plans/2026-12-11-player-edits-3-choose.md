# Player edits from a stick, step 3: the choose screen (BOO-212)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** When a sync finds tracks changed both on the player and in Booth (or tracks Booth can't judge), it pauses before writing anything and the stick page shows both versions side by side. The DJ picks Booth's or the player's per track, then continues or stops. Today those tracks are held untouched (step 2); after this step they are settled in the same sync.

**Architecture:** The sync stays one call. `syncStick` gains an optional `choose` callback that it awaits after the read-back and before saving anything; the job runner implements it by switching the job to a new `choosing` state and waiting for a POST from the stick page (or Stop, or the stick going away). Saving player-only tracks moves after the choice, so a sync stopped at the choose screen saves nothing. Without a `choose` callback (scripts, the CLI sync) behaviour is step 2's: such tracks are held.

**Tech Stack:** Bun + TypeScript, `bun:sqlite`, SvelteKit, Svelte 5. Verify scripts under `scripts/` run with `bun verify <script>` (no unit test runner). ffmpeg for fixture audio. `bun check` for types.

**Spec:** `docs/superpowers/specs/2026-12-10-player-edits-from-stick-design.md` ("Inside the sync" steps 3–4, "The choose screen", "Building it" step 3). Step 2's plan and notes: `docs/superpowers/plans/2026-12-10-player-edits-2-bring-back.md`, `docs/CONTEXT.md` under "Bringing player edits home".

## Global Constraints

- **Nothing is written or saved before the choice.** The read-back runs, the job pauses; only after Continue are player versions (player-only tracks and player picks) saved, in one transaction, and the plan made.
- **Stopped or unplugged at the choose screen: nothing is saved**, not even player-only tracks. The stick still holds the player's work, so the next sync reads it all again.
- **Whole sets only.** A pick is all of Booth's or all of the player's: cues and grid together. The guard (pads D–H, colours, names put back from what Booth wrote) still applies to the player's version, as in step 2.
- **Which tracks go on the screen:** read-back hold reason `both` or `unknown`. `lists-changed` and `variable-nudge` stay held as in step 2 and are not offered.
- **Booth's pick:** the track goes out in Booth's form; the stick's version is overwritten. Nothing is saved to the library.
- **Player's pick:** the player's version replaces yours entirely (see Task 1 for exactly what that means for cues and grid), saved with origin `player`, tags queued through `onEdited`, then written back in Booth's form like any brought-back track.
- **Times on the screen are on the stick's clock for both columns** (Booth's column is what Booth would write now, read back), so the two compare like for like. Pads as letters A–H, times as `m:ss.mmm`.
- **Copy (exact):**
  - heading: `Changed on the player and in Booth since the last sync: N tracks.` (`1 track` singular)
  - unknown row note: `Booth can't tell which side changed`
  - column labels and row buttons: `Booth's` / `Player's`; above the list: `All Booth's`, `All player's`
  - nudge: `grid N ms earlier` (offset < 0) / `grid N ms later` (offset > 0); variable grid: `variable tempo`
  - Booth's version unavailable: `Booth can't build its version right now`
  - buttons: `Open in deck`, `Continue` (disabled until every row has a pick), `Stop sync`
- Verify scripts use temp directories and in-memory databases only; never the real database. Report counts, not track names, from anything real.
- Commit to main, staging files by name (other sessions commit at once). Messages name BOO-212.

## Review Focus

1. **The stick is unplugged while the choose screen is up.** Expected: the job ends as "unplugged", nothing is saved (player-only tracks included), and the next sync shows the same screen. (Test in Task 3.)
2. **Stop at the choose screen.** Expected: cancelled with nothing saved; a player-only track on the same stick is not in the library afterwards and comes back on the next sync. (Test in Task 2.)
3. **You edit a listed track in the deck while the screen waits, then pick the player's.** Expected: the player's version is worked out at Continue, not when the screen opened, so it wholly replaces the newer edit; picking Booth's sends the newer edit. (Test in Task 2.)
4. **A row whose Booth version can't be built** (`unknown`, Booth can't make its files now). Expected: the row shows the note instead of Booth's column, both picks work, the player's pick doesn't throw. (Tests in Tasks 1 and 2.)
5. **A picked track that's leaving the selection.** Expected: player's pick is saved into the library and the track is then removed from the stick like any other leaving track; Booth's pick just removes it. (Test in Task 2.)

---

### Task 1: The two versions, ready to compare and to save

**Files:**
- Modify: `src/lib/server/stick/readback.ts`
- Modify: `src/lib/server/stick/bringBack.ts`
- Test: `scripts/verify-stick-readback.ts`, `scripts/verify-stick-bringback.ts` (extend)

**Interfaces:**
- Produces: `ReadBackTrack.boothNow: Wrote | null` — what Booth would write now, read back. Filled for cases `both` and `unknown` (the read-back already builds it in both branches; keep it instead of dropping it); null elsewhere and when Booth can't build the files.
- Produces: `playerVersion(db, t, lib, recordKey, opts?: { whole?: boolean }): BroughtBack`. With `whole`:
  - works without `t.wrote` (no throw when it's null);
  - `cues` is always the stick's full set (never null), mapped exactly as now (shift off, never below 0, colour kept when Booth's own output matches);
  - `grid` is always the stick's grid when it is single-tempo (kind `confirmed` when offset 0, else `edited`; base as now);
  - when the stick's grid is variable-tempo or absent: `clearGrid: true` if you have a grid edit now (the player's version had rekordbox's or no grid under it), and `notPinned: true` for variable.
- Produces: `BroughtBack.clearGrid?: boolean`; `saveBroughtBack` calls `clearGridEdit` for it, inside the same transaction, and counts the track for tag writes.

- [ ] **Step 1: Write the failing tests**
  - readback, `Booth's version for the choose screen`: the step 2 "both" fixture → `t.boothNow` is non-null and `sameAnalysis(t.boothNow, wroteNow(...current key...))`. A `same` track → `boothNow === null`. The older-record "can't build" fixture → `case === 'unknown'`, `boothNow === null`.
  - bringback (pure part), `whole set replaces yours`: your cue set `[pad A 6000 ms]` and a grid edit; stick has pads A at 1000, B at 2000 and an un-nudged grid → `playerVersion(..., { whole: true })` gives cues for A and B only (decoded clock, shift off), `grid.kind === 'confirmed'`, no `clearGrid`.
  - `whole with a variable grid`: stick grid `variable: true`, you have a grid edit → `grid === null`, `clearGrid === true`, `notPinned === true`; after `saveBroughtBack`, `gridEditFor(...) === null` and the cue set's origin is `player`.
  - `whole without a fingerprint`: `t.wrote = null` → doesn't throw, returns the stick's cues.
  - Existing step 2 assertions for non-whole `playerVersion` still pass unchanged.

- [ ] **Step 2: Run to see them fail**

Run: `bun verify scripts/verify-stick-readback.ts; bun verify scripts/verify-stick-bringback.ts`
Expected: FAIL on the new assertions.

- [ ] **Step 3: Implement** the interfaces above. In `readBack`, the "both moved" branch already computes `now` for the settled check: pass it through as `boothNow` when the case stays `both`. The older-record branch passes its `now` for `unknown`.

- [ ] **Step 4: Run to see them pass**

Run: `bun verify scripts/verify-stick-readback.ts && bun verify scripts/verify-stick-bringback.ts && bun check`
Expected: all `ok:`, exit 0, no type errors.

- [ ] **Step 5: Commit**

```bash
git add src/lib/server/stick/readback.ts src/lib/server/stick/bringBack.ts scripts/verify-stick-readback.ts scripts/verify-stick-bringback.ts
git commit -m "feat(stick): read-back keeps Booth's version, and a player's whole version can replace yours (BOO-212)"
```

---

### Task 2: The sync waits for a choice

**Files:**
- Modify: `src/lib/server/stick/engine.ts`
- Test: `scripts/verify-stick-bringback.ts` (sync section, extend)

**Interfaces:**
- Consumes: Task 1's `boothNow`, `playerVersion(..., { whole: true })`, `clearGrid`.
- Produces (exported from `engine.ts`):
  ```ts
  export interface ChoiceVersion { cues: StickCue[]; grid: StickGrid | null }
  export interface ChoiceRow {
    fileId: string; trackId: string; label: string;
    reason: 'both' | 'unknown';
    booth: ChoiceVersion | null;   // from boothNow; null: Booth can't build it
    player: ChoiceVersion;         // the read-back's (guarded) stick version
  }
  export type Pick = 'booth' | 'player';
  ```
  `SyncOptions.choose?: (rows: ChoiceRow[]) => Promise<Record<string, Pick> | null>` (keyed by fileId; null means stop).
- Produces: the engine's read-back block reordered to: read back → build rows → if rows and `choose`: await it; null or `signal.aborted` → return `{ ok: false, problem: { kind: 'cancelled', copied: 0 } }` with nothing saved → work out every player version (player-only tracks, and player picks with `whole`) → one `saveBroughtBack` → plan.
- Behaviour of picks:
  - A row with no pick in the answer stays held (reason as before). Without `choose`, every row stays held (step 2 behaviour, scripts and CLI).
  - `booth`: no longer held; added to the `rewrite` set so its files are written fresh even if the plan would keep them.
  - `player`: no longer held; its saved version joins `fromPlayers.cues` / `grids` / `notPinned` like a player-only track. If the stick's grid is variable **and** nudged, it stays held with reason `variable-nudge` (the writer can't put a nudge on rekordbox's files yet).

- [ ] **Step 1: Write the failing tests** (sync section; reuse the step 2 helpers `playerCues`, `saveBoothCues`, `sync`, `rec`, `filesOf`):
  - `choose sees both`: make e-two changed on both sides; `sync({ choose })` with a `choose` that records its rows and answers `{ 'e-two': 'player' }` → called once, one row, `reason === 'both'`, `row.trackId === tid.two`, `row.label === 'Synth — two'`, `row.booth` non-null and differs from `row.player`.
  - `player's pick wins wholly`: after that sync, e-two's cue set has origin `player` and equals the stick's set (your 6000 ms pad gone); `fromPlayers.cues` names it; `held` is empty; the next `readNow('e-two')` is `same`.
  - `Booth's pick wins`: set up both again, answer `'booth'` → your cue set unchanged (origin `mine`), stick files now hold your set (read the stick: pad at 6000 ms, player's added cue gone), `held` empty.
  - `stop saves nothing` (Review Focus 2): e-one changed only on the player, e-two on both; `choose` resolves `null` → result `cancelled`, e-one's cue set unchanged in the library, stick files of both byte-identical; the next sync without `choose` brings e-one back.
  - `edit while waiting` (Review Focus 3): inside `choose`, `saveBoothCues` a new set for e-two, then answer `'player'` → the saved set is the player's, not the in-between edit.
  - `can't build Booth's` (Review Focus 4): reuse the readback "older record, can't build" fixture inside a sync → row has `booth === null`; answering `'player'` doesn't throw and saves the stick's cues.
  - `leaving the selection` (Review Focus 5): e-two on both, sync with only p1 selected, answer `'player'` → library holds the player's set, e-two is gone from the stick and the record.
  - `no choose, still held`: existing step 2 "both is held" assertions pass unchanged.

- [ ] **Step 2: Run to see them fail**

Run: `bun verify scripts/verify-stick-bringback.ts`
Expected: FAIL on the new assertions.

- [ ] **Step 3: Implement** in `engine.ts` as in Interfaces. Build `label` with the existing `trackLabel`. Check `opts.signal?.aborted` again right after `choose` returns.

- [ ] **Step 4: Run to see them pass, and the engine suites**

Run: `bun verify scripts/verify-stick-bringback.ts && bun verify scripts/verify-stick-engine.ts && bun verify scripts/verify-stick-readback.ts && bun check`
Expected: all `ok:`, exit 0.

- [ ] **Step 5: Commit**

```bash
git add src/lib/server/stick/engine.ts scripts/verify-stick-bringback.ts
git commit -m "feat(stick): a sync pauses for a choice on tracks changed in both places (BOO-212)"
```

---

### Task 3: The job waits on the stick page

**Files:**
- Modify: `src/lib/server/stick/jobs.ts`
- Create: `src/routes/api/sticks/[id]/sync/choose/+server.ts`
- Test: `scripts/verify-stick-jobs.ts` (extend)

**Interfaces:**
- Consumes: Task 2's `ChoiceRow`, `Pick`, `SyncOptions.choose`.
- Produces: `JobState` gains `{ state: 'choosing'; rows: ChoiceRow[] }`.
- Produces: `chooseFor(stickId: string, picks: Record<string, Pick>): 'ok' | 'not-choosing' | 'incomplete'`. `incomplete` when any row's fileId lacks a pick or a value isn't `booth`/`player`; the job keeps waiting.
- Produces: `startSync` passes `choose` to the sync: sets the job to `choosing`, then resolves with the picks from `chooseFor`, or with null when `cancelSync` aborts or `existsSync(root)` turns false (checked every second while waiting). After it resolves, the job goes back to `syncing`.
- Produces: route `POST /api/sticks/[id]/sync/choose` body `{ picks: Record<string, 'booth' | 'player'> }` → 200 `{ job }`; 409 `not-choosing`; 400 `incomplete`.

- [ ] **Step 1: Write the failing tests** with a fake sync that calls `opts.choose([row])` and returns its answer in the result:
  - `choosing`: the job reaches `state === 'choosing'` with the row.
  - `incomplete`: `chooseFor('s1', {})` → `'incomplete'`, still `choosing`.
  - `picked`: `chooseFor('s1', { f1: 'player' })` → `'ok'`; the fake sync received `{ f1: 'player' }`; the job ends `done`.
  - `stop at the screen`: a fresh job at `choosing`, `cancelSync` → `choose` resolved null, job ends `problem` / `cancelled`.
  - `unplugged at the screen` (Review Focus 1): root removed while `choosing` → job ends `problem` / `unplugged` within ~2 s.
  - `chooseFor` with no job, or a job not choosing → `'not-choosing'`.

- [ ] **Step 2: Run to see them fail**

Run: `bun verify scripts/verify-stick-jobs.ts`
Expected: FAIL.

- [ ] **Step 3: Implement** `jobs.ts` and the route (same shape as the sibling sync route).

- [ ] **Step 4: Run to see them pass**

Run: `bun verify scripts/verify-stick-jobs.ts && bun verify scripts/verify-sticks-api.ts && bun check`
Expected: all `ok:`, exit 0.

- [ ] **Step 5: Commit**

```bash
git add src/lib/server/stick/jobs.ts "src/routes/api/sticks/[id]/sync/choose/+server.ts" scripts/verify-stick-jobs.ts
git commit -m "feat(stick): a sync job waits for the stick page's choice (BOO-212)"
```

---

### Task 4: The choose screen

**Files:**
- Modify: `src/lib/stores/sticks.svelte.ts` (`StickJob` gains `choosing`; `isRunning` includes it, so the page keeps polling the job)
- Create: `src/lib/components/StickChoose.svelte`
- Modify: `src/lib/components/StickView.svelte` (render it in place of the progress view when `job.state === 'choosing'`)

**Interfaces:**
- Consumes: Task 3's job state and route.
- Produces: `StickChoose.svelte` props `{ stickId: string; rows: ChoiceRow[]; onOpen: (t: { trackId: string; label: string }) => void }`, where `ChoiceRow` is mirrored in the store's types. Picks live in the component's own state keyed by fileId, so the 250 ms job poll never resets them (the rows don't change while choosing).

Layout per row: track label; two columns, `Booth's` and `Player's`, each listing hot cues as `A 0:12.345` (loops add `–0:16.345`, names after), memory cues as times, and the grid as `128.00 BPM, first beat 0:00.250`, plus the nudge phrase or `variable tempo`. A cue in one column but not the other is emphasised, so the difference is visible at a glance. The row's pick is a two-option segmented control over the columns. `Open in deck` uses StickView's existing `openInDeck`. Continue POSTs the picks; Stop sync calls the existing cancel. All copy from Global Constraints.

- [ ] **Step 1: Implement** the component, the store type and the StickView branch.

- [ ] **Step 2: Type-check**

Run: `bun check`
Expected: 0 errors.

- [ ] **Step 3: See it on a real stick in the sandbox app** (never the real `~/.booth`; `scripts/sandbox.ts`):
  - Make a FAT disk image as the stick: `hdiutil create -size 200m -fs MS-DOS -volname BOOTHTEST "$SCRATCH/boothtest.dmg" && hdiutil attach …`.
  - In the sandbox app set it up as a stick, sync two tracks. With the app's data, change one track on the "player" (append a cue to its stick files, as the verify script's `playerCues` does, via a scratch script pointed at the image) and edit its cues in the deck. Sync.
  - Expected, checked with the CDP harness: the choose screen with one row, both columns, Continue disabled until a pick; `All player's` → Continue → summary line `From the players: cues on 1 track, grid on 0.`; a second sync is quiet. Repeat with Stop sync: back to the normal page, nothing changed. Detach the image afterwards.

- [ ] **Step 4: Commit**

```bash
git add src/lib/stores/sticks.svelte.ts src/lib/components/StickChoose.svelte src/lib/components/StickView.svelte
git commit -m "feat(stick): choose Booth's or the player's version when both changed (BOO-212)"
```

---

### Task 5: Docs, release note, Linear

**Files:**
- Modify: `docs/CONTEXT.md` (extend "Bringing player edits home": the pause, what a pick saves, stop saves nothing, `whole` vs player-only, clearing a grid edit under a variable grid; drop "for the choose screen, step 3" wording)
- Modify: the spec's status line (`step 3 built, 2026-12-11`)
- `~/.booth-release-notes.md` (outside the repo): one line, e.g. "When a track's cues changed both on the player and in Booth, the sync now shows both and lets you pick which to keep (BOO-212)."

- [ ] **Step 1:** Write the docs; run `bun check`.
- [ ] **Step 2: Commit** `docs/CONTEXT.md` and the spec: `docs: the choose screen in the context doc (BOO-212)`.
- [ ] **Step 3: Linear** (workspace `booth`): comment on BOO-212 naming the commits; rewrite its description to what's left (step 4: unknown sections guard, friends' models). Update the project status.
