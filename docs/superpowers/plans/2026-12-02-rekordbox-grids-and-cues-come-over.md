# Bring rekordbox's grids and cues over, then review where they disagree (BOO-146) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Connecting rekordbox brings its cues and loops over as Booth's own, keeps rekordbox's grid on tracks where the two disagree until you review them, and gives you a review screen to choose which grid wins. The library-wide Booth/rekordbox analysis setting goes.

**Architecture:** What comes over is stored as Booth edits, marked *imported*: an imported grid is a `grid_edit` row of kind `imported`, imported cues are a `cue_set` row with origin `imported`. Everything that already honours edits (deck, BPM resolver, stick, readiness, managed-file tags) then needs no switch. A per-track comparison table (filled with BOO-192's classifier) records how each rekordbox grid relates to Booth's; one reconcile function adds or removes imported grid edits to match your choice, and never touches a hand-made edit. Every local sync re-runs the import, which is the re-import (BOO-162).

**Tech Stack:** SvelteKit 2 + Svelte 5 runes, TypeScript, bun:sqlite. Verification by `bun scripts/verify-*.ts` and `bun check`.

**Spec:** Linear BOO-146 (description = design, comment = measured figures). Depends on `docs/superpowers/plans/2026-12-02-compare-grids-in-deck.md` (BOO-192), which must land first: this plan uses its comparison module, `DeckTrack.candidates`, the deck's compare mode and its per-track "Use Booth's / Use rekordbox's" (a confirmed edit with its base).

## Global Constraints

- **A hand-made decision is never touched by the import or the setting:** any `grid_edit` of kind `edited` or `confirmed` (the per-track "Use Booth's" / "Use rekordbox's" from BOO-192 are confirmed edits), and any `cue_set` with origin `mine` (including an empty one).
- Disagreeing = BOO-192's `disagrees(comparison)`: fewer than 95% of the slower grid's beats within 25 ms. `bar1` is its own group and **left out by default** (keeps Booth's).
- The choice, verbatim: heading "When rekordbox and Booth disagree on a grid"; options "Use Booth's", "Keep rekordbox's on tracks with cues, Booth's on the rest", "Keep rekordbox's". **Default until you choose: Keep rekordbox's.** Each option shows how many tracks it would change.
- "Has cues" means rekordbox's export gives the track at least one cue.
- Grids whose rekordbox tempo changes partway are never imported; they're listed, and the stick keeps writing rekordbox's own analysis files for them.
- Grid edits and imported grids are on the decoded-audio clock (subtract the file's shift from rekordbox times), as everywhere else.
- Existing libraries: the old `BOOTH_ANALYSIS_SOURCE` value is ignored from now on; disagreeing tracks keep rekordbox's until reviewed, whatever it said.
- Copy: rekordbox lower-case, plain words, counts with `toLocaleString()`.

## Review Focus

1. **You fix an imported grid by hand, then change the choice** — your fix stays. Test in Task 4.
2. **↺ on a hand edit** — the track goes back to whatever the choice says now (the imported rekordbox grid returns if the choice keeps rekordbox's), not always Booth's. Test in Task 4.
3. **rekordbox's cues change in a later export** — a set you never touched in Booth updates; one you edited (or emptied) stays. Test in Task 2.
4. **Disconnecting rekordbox** — imported grids and cues stay (they're Booth's now), the review screen and nudge go, reconcile runs with no comparisons without removing anything. Test in Task 4.
5. **A track analysed after you chose** — it follows the choice the moment its analysis is saved, so a stick sync that waited for that analysis writes the right grid. Test in Task 4.

---

## File structure

- Create `src/lib/server/db/migrations/037_imported_edits.sql` — `grid_edit.kind` gains `imported`; `cue_set` gains `origin`, `import_key`; new `grid_compare`, `grid_choice`.
- Create `src/lib/server/grid/importCues.ts` — rekordbox cues → imported cue sets.
- Create `src/lib/server/grid/compareStore.ts` — fills `grid_compare`.
- Create `src/lib/server/grid/importGrids.ts` — choices, what each track should get, reconcile, option counts.
- Modify `src/lib/server/grid/edits.ts`, `cues.ts`, `deckTag.ts`, `restore.ts` — the new kind and origin.
- Modify `src/lib/server/deck/deckData.ts`, `deck/prep.ts`, `library/bpm.ts`, `stick/trackFiles.ts`, `stick/engine.ts`, `hooks.server.ts`, `routes/api/analysis/+server.ts`, `routes/api/setup/rekordbox/+server.ts`, `components/hub/AnalysisPanel.svelte` (wherever it lives) — retire the setting.
- Modify `src/lib/server/library/sync_run.ts`, `src/lib/server/analysis/queue.ts` — run the import and reconcile at the right moments.
- Create `src/routes/api/rekordbox/grids/+server.ts` — the review API.
- Create `src/lib/components/hub/GridReview.svelte`; modify `RekordboxPanel.svelte`, the hub (nudge).
- Test: create `scripts/verify-grid-import.ts`; update `verify-bpm-precedence.ts`, `verify-deck-data.ts`, `verify-deck-prep.ts`, `verify-stick-trackfiles.ts`.

---

### Task 1: Storage for imported edits, comparisons and the choice

**Files:**
- Create: `src/lib/server/db/migrations/037_imported_edits.sql`
- Modify: `src/lib/server/grid/edits.ts`, `src/lib/server/grid/cues.ts`, `src/lib/server/grid/deckTag.ts`, `src/lib/server/grid/restore.ts`, `src/lib/deck/types.ts`
- Test: `scripts/verify-grid-import.ts` (new; grows through Task 4)

**Interfaces:**
- Produces:
  - `GridEditKind` stays `'edited' | 'confirmed'` (what the deck sends); `StoredGridEdit.kind: GridEditKind | 'imported'`; `saveGridEdit(..., kind: StoredGridEdit['kind'], base)`.
  - `saveBoothCues(db, file, cues, origin: 'mine' | 'imported' = 'mine', importKey: string | null = null)`; `boothCueRowsFor(db, files): Map<string, { cues: DeckCue[]; origin: 'mine' | 'imported'; importKey: string | null }>` (existing `boothCuesFor` keeps its shape).
  - Tables:
    ```sql
    grid_compare (track_id TEXT PRIMARY KEY, file_id TEXT NOT NULL, analysed_at TEXT NOT NULL, rekordbox_key TEXT NOT NULL,
                  diff TEXT NOT NULL CHECK (diff IN ('agree','bar1','tempo','drift','half_beat','offset','variable')),
                  aligned REAL, booth_bpm REAL, rekordbox_bpm REAL, has_cues INTEGER NOT NULL,
                  tempo_centi INTEGER, first_beat_ms REAL, first_beat_in_bar INTEGER)  -- rekordbox's grid as an edit would store it; null for variable
    grid_choice (scope TEXT PRIMARY KEY, choice TEXT NOT NULL, chosen_at TEXT NOT NULL DEFAULT (strftime(...)))
      -- scope 'all': 'booth'|'cues'|'rekordbox'; scope 'group:<diff>': 'booth'|'rekordbox'; scope 'nudge': 'dismissed'
    ```
  - BOOTH_DECK: grid kind `"i"` for imported; `"ci":1` when the cue set is imported (absent otherwise). Restore writes them back as imported.

- [ ] **Step 1: Write the first part of `scripts/verify-grid-import.ts`** (in-memory DB set up like `verify-grid-edits.ts`): migrations apply on a DB that already has `grid_edit` rows (they survive with kind and base intact); save and read back an `imported` grid edit; save and read back an imported cue set with its key, then a `mine` save over it reads `origin === 'mine'`, `importKey === null`; `encodeDeckTag`/`decodeDeckTag` round-trip an imported grid and an imported cue set, and an old tag without `"ci"` decodes as `mine`.
- [ ] **Step 2: Run** `bun scripts/verify-grid-import.ts` — expect FAIL.
- [ ] **Step 3: Write the migration** (SQLite can't alter a CHECK: create `grid_edit_new` with `kind IN ('edited','confirmed','imported')`, copy, drop, rename, recreate `grid_edit_fingerprint`; `ALTER TABLE cue_set ADD COLUMN origin TEXT NOT NULL DEFAULT 'mine' CHECK (origin IN ('mine','imported'))` and `import_key TEXT`; create the two tables with a comment block in the house style). Then the module changes above. The deck's cue PUT route saves `mine` (the default), so no route change.
- [ ] **Step 4: Run** the script and `bun check` — expect pass. Also run `bun scripts/verify-grid-edits.ts` (unchanged behaviour).
- [ ] **Step 5: Commit** `feat(grid): store imported grid edits, cue origins, comparisons and the grid choice (BOO-146)`.

### Task 2: rekordbox's cues come over

**Files:**
- Create: `src/lib/server/grid/importCues.ts`
- Modify: `src/lib/server/deck/deckData.ts` (extract the mapping), `src/lib/server/library/sync_run.ts`
- Test: `scripts/verify-grid-import.ts`

**Interfaces:**
- Consumes: Task 1's `saveBoothCues`, `boothCueRowsFor`, `clearBoothCues`; `rekordboxCuesFor`; `playingFiles`; `loadAnalysis(...).shiftMs`, `rekordboxShiftMs`.
- Produces:
  - `rekordboxCuesAsDeck(cues: Cue[], shiftMs: number): DeckCue[]` — moved out of `deckTrack` unchanged (0.1 ms rounding, names cut to 64, pads past H left out, memory cues without colour, loops keep `end`); `deckTrack` calls it.
  - `importRekordboxCues(db, opts?: { shiftOf?: (file) => number }): { added: number; updated: number; removed: number; keptMine: number }`.
  - `importKey` = SHA-1 of the track's rekordbox cue facet JSON.

- [ ] **Step 1: Add tests:** a track with rekordbox cues (two hot, one memory, one loop) and no Booth set → an imported set whose times are rekordbox's minus the shift and whose loop keeps its end; running again with the same facet → no writes (`updated === 0`); the facet changes → the set updates; the facet loses all cues → the imported set is removed and the deck falls back as before; a `mine` set (edited, and separately an empty one) → untouched in all three cases, counted in `keptMine`. Inject `shiftOf` so no ffprobe runs.
- [ ] **Step 2: Run** — expect FAIL.
- [ ] **Step 3: Implement.** Only work out a file's shift when its key changed (stored analysis first, ffprobe otherwise), so a re-import of an unchanged export probes nothing. Write each set through `saveBoothCues(..., 'imported', key)` and queue the tracks for a tag write (`writeTracksSoon`) only where something changed. In `sync_run.ts`, call it after `importRekordbox` succeeds, outside the import's transaction, catching and logging errors into `summary.rekordbox.cues` (never a failed sync). On disconnect (`clearRekordboxFacts` branch) imported sets are left alone.
- [ ] **Step 4: Run** the script, `bun scripts/verify-deck-data.ts` (cues still shown the same) and `bun check`.
- [ ] **Step 5: Commit** `feat(rekordbox): cues and loops come over as Booth's at every import (BOO-146, BOO-162)`.

### Task 3: Comparisons for every track both have analysed

**Files:**
- Create: `src/lib/server/grid/compareStore.ts`
- Modify: `src/lib/server/library/sync_run.ts`, `src/lib/server/analysis/queue.ts`
- Test: `scripts/verify-grid-import.ts`

**Interfaces:**
- Consumes: BOO-192's `beatsOfGrid`, `beatsOfSections`, `isVariableTempo`, `compareGrids`; `loadAnalysis`, `beatsFromStored`, `playingFiles`.
- Produces: `refreshComparisons(db, opts?: { trackIds?: string[]; fileIds?: string[] }): { compared: number; changed: number }` — upserts a row for each track with a rekordbox grid facet whose playing file has an `ok` analysis with a grid; recomputes only when `analysed_at` or `rekordbox_key` (SHA-1 of the grid facet JSON) changed; deletes rows for tracks that no longer have a rekordbox grid or an ok analysis. `comparisonCounts(db): { total: number; compared: number }` where total = tracks with a rekordbox grid facet.

- [ ] **Step 1: Add tests:** a disagreeing pair (rekordbox 128 vs Booth 120) → row with `diff 'tempo'` and rekordbox's grid stored as edit fields on clock 1; an agreeing pair → `'agree'`; two sections at different tempos → `'variable'` with null edit fields; a second run with nothing changed → `changed === 0`; facet removed → row gone; `comparisonCounts` reflects an unanalysed track in `total` only.
- [ ] **Step 2: Run** — expect FAIL.
- [ ] **Step 3: Implement**, building both beat lists exactly as BOO-192's deck route does (share the helper rather than copy it if it can live in `compareGrids.ts` or `deckData.ts`). Hooks: in `sync_run.ts` after the cue import, `refreshComparisons(db)`; in `queue.ts`, after a successful `saveAnalysis`, `refreshComparisons(db, { fileIds: [job.fileId] })` then Task 4's reconcile for that file, both inside a try/catch that logs (queue errors are logged, never thrown).
- [ ] **Step 4: Run** the script and `bun check`.
- [ ] **Step 5: Commit** `feat(grid): keep a comparison of rekordbox's and Booth's grid per track (BOO-146)`.

### Task 4: The choice and the reconcile

**Files:**
- Create: `src/lib/server/grid/importGrids.ts`
- Modify: `src/routes/api/deck/track/[trackId]/grid/+server.ts` (DELETE), `src/lib/server/library/sync_run.ts`, `src/lib/server/analysis/queue.ts`
- Test: `scripts/verify-grid-import.ts`

**Interfaces:**
- Consumes: `grid_compare`, `grid_choice`, `saveGridEdit`, `clearGridEdit`, `gridEditsFor`, `tracksPlaying`, `writeTracksSoon`.
- Produces:
  ```ts
  export type MainChoice = 'booth' | 'cues' | 'rekordbox';
  export type GroupKey = 'tempo' | 'drift' | 'half_beat' | 'offset' | 'bar1';
  export interface GridChoices { main: MainChoice; chosen: boolean; groups: Partial<Record<GroupKey, 'booth' | 'rekordbox'>> }
  export function readChoices(db): GridChoices;            // no 'all' row → { main: 'rekordbox', chosen: false }; bar1 defaults to 'booth'
  export function saveChoice(db, scope: 'all' | `group:${GroupKey}`, choice: string | null): void; // null clears a group
  export function wantsRekordbox(row: { diff: string; has_cues: number }, c: GridChoices): boolean; // agree/variable → false; group choice wins; else main ('cues' → has_cues)
  export function reconcileImports(db, opts?: { trackIds?: string[]; fileIds?: string[]; choices?: GridChoices; dryRun?: boolean }): { added: number; removed: number; updated: number; trackIds: string[] };
  export function optionCounts(db): Record<MainChoice, number>; // tracks each main choice would change from what they show now (dry runs)
  ```
  Reconcile, per compared track: if the file has an `edited`/`confirmed` edit, skip. If `wantsRekordbox`, save an `imported` edit from the row's stored grid with base `rekordbox` (update only when the spec differs). Otherwise remove an `imported` edit if present. Tracks without a comparison row are not touched. Queue tag writes for changed tracks.

- [ ] **Step 1: Add tests**, one assert each:
  - default choices: a `tempo` track gets an imported edit; an `agree` and a `bar1` track don't; a `variable` track doesn't.
  - `main 'cues'`: disagreeing track with cues keeps it, without cues loses it.
  - `main 'booth'`: all imported edits go; `group:half_beat = rekordbox` brings that group's back; `group:bar1 = rekordbox` imports bar1 tracks.
  - Review Focus 1: a track with a hand `edited` edit on top of an import keeps it through every choice change.
  - Review Focus 2: DELETE on the grid route for a hand edit, with the default choice, leaves an imported edit and the response's grid is rekordbox's.
  - Review Focus 4: delete all `grid_compare` rows (as a disconnect does), reconcile → imported edits still there.
  - Review Focus 5: a new comparison row for a file followed by `reconcileImports(db, { fileIds })` imports it under the saved choice.
  - `optionCounts` with the default state: `rekordbox === 0`, `booth` = number of imported edits, `cues` = imported edits on tracks without cues.
  - The rekordbox grid changes in the facet (comparison row updated) → the imported edit's spec follows.
- [ ] **Step 2: Run** — expect FAIL.
- [ ] **Step 3: Implement**, then wire: `sync_run.ts` calls `reconcileImports(db)` after `refreshComparisons`; the analysis hook from Task 3 calls it with `{ fileIds }`; the grid route's DELETE calls it with `{ fileIds: [file.id] }` before building its response. On disconnect, `clearRekordboxFacts` also empties `grid_compare`.
- [ ] **Step 4: Run** the script and `bun check`.
- [ ] **Step 5: Commit** `feat(grid): imported rekordbox grids follow your choice, never your own edits (BOO-146)`.

### Task 5: Retire the library-wide setting

**Files:**
- Modify: `src/lib/server/library/bpm.ts`, `src/lib/server/deck/deckData.ts`, `src/lib/server/deck/prep.ts`, `src/lib/server/stick/trackFiles.ts`, `src/lib/server/stick/engine.ts`, `src/hooks.server.ts`, `src/routes/api/analysis/+server.ts`, `src/routes/api/setup/rekordbox/+server.ts`, `AnalysisPanel.svelte`, `GridControls.svelte`, `Deck.svelte` (status wording)
- Test: `verify-bpm-precedence.ts`, `verify-deck-data.ts`, `verify-deck-prep.ts`, `verify-stick-trackfiles.ts`

**Interfaces:**
- Removes: `AnalysisSource`, `analysisSourceFrom`, `setBpmSource`, `bpmSource`; `source` from the analysis API's GET and POST.
- Changes: `resolveBpm(facets)` precedence is fixed: edit (any kind, imported included), Booth's analysis, rekordbox, estimate, tag, tap. `DeckTrack`: an `imported` edit is shown as `base` with `source: 'rekordbox'`, `edit: null`; `grid` = that base. Readiness: imported → `gridSource 'rekordbox'` (trusted), hand edits → `'edit'`, else Booth's; prep's rekordbox-grid branch goes. Stick: rekordbox's own analysis files only for tracks whose comparison row is `variable` and that have no grid edit; everything else goes the Booth-built way with the edit applied, as today.

- [ ] **Step 1: Update the four verify scripts** to the new behaviour: drop every `setBpmSource` call; BPM precedence asserts Booth's analysis outranks rekordbox and an imported edit outranks both; deck data asserts an imported edit reads as rekordbox's base with `edit === null`, and editing on top saves base `rekordbox`; prep asserts imported counts as trusted; stick asserts a `variable` track uses rekordbox's files, a `tempo` track with an imported edit writes Booth's build carrying rekordbox's grid, and the analysis key changes when the imported edit does.
- [ ] **Step 2: Run them** — expect FAIL (or compile errors).
- [ ] **Step 3: Implement.** In the Analysis panel remove the Booth/rekordbox radio and its copy. In the deck status, an imported grid reads "rekordbox's grid"; ↺ appears only for hand edits and its title says "Back to the grid your rekordbox choice gives" when the choice would give rekordbox's, else "Back to Booth's grid".
- [ ] **Step 4: Run** all four scripts, `bun scripts/verify-grid-import.ts`, `bun check`; `grep -rn "bpmSource\|BOOTH_ANALYSIS_SOURCE\|setBpmSource" src scripts` returns nothing.
- [ ] **Step 5: Commit** `feat(analysis): retire the library-wide Booth/rekordbox setting (BOO-146)`.

### Task 6: The review API

**Files:**
- Create: `src/routes/api/rekordbox/grids/+server.ts`
- Test: `scripts/verify-grid-import.ts` (call the handlers' underlying function, not HTTP)

**Interfaces:**
- Consumes: Tasks 3–4; `analysisScope()`, `workerTarget()` and the queue's count of not-yet-analysed files that have a rekordbox grid.
- Produces: `gridReview(db): GridReview` in `importGrids.ts` and the route:
  ```ts
  interface GridReview {
    total: number; compared: number;
    analysis: { scope: 'requested' | 'library'; remaining: number; estimateMinutes: number }; // remaining × 7.5 s ÷ workerTarget()
    choices: GridChoices; optionCounts: Record<MainChoice, number>;
    groups: { key: GroupKey; count: number; withCues: number; choice: 'booth' | 'rekordbox' | null }[]; // fixed order: tempo, half_beat, drift, offset, bar1
    variable: number;
    nudge: boolean; // rekordbox connected && !choices.chosen && not dismissed && (compared ≥ 100 || compared === total) && some group count > 0
  }
  ```
  - `GET` → `GridReview`; `GET ?group=<key|variable>&offset=&limit=50` → `{ tracks: { trackId, title, artist, boothBpm, rekordboxBpm, aligned, hasCues, showing: 'booth' | 'rekordbox' | 'yours' }[], total }`.
  - `POST { choice: MainChoice }` / `{ group: GroupKey, choice: 'booth' | 'rekordbox' | null }` / `{ dismissNudge: true }` → saves, runs `reconcileImports(db)`, returns the new `GridReview`.
  - 404 when rekordbox isn't connected.

- [ ] **Step 1: Add tests** for `gridReview` counts on the Task 4 fixture, the nudge threshold (99 compared of 400 → false; 100 → true; after a choice → false; after dismiss → false), and that a POSTed choice changes `optionCounts` so the chosen option reads 0.
- [ ] **Step 2–4:** run (FAIL), implement, run (pass) + `bun check`.
- [ ] **Step 5: Commit** `feat(rekordbox): grid review API (BOO-146)`.

### Task 7: The review screen and the nudge

**Files:**
- Create: `src/lib/components/hub/GridReview.svelte`
- Modify: `src/lib/components/RekordboxPanel.svelte`, `src/lib/components/hub/AttentionCard.svelte` or `SourcesCard.svelte` (whichever shows the rekordbox row) and the hub summary that feeds it

**Interfaces:**
- Consumes: the Task 6 route; BOO-192's deck compare mode (`deck.open = true; deck.compare = true; player.loadById(id, { paused: true })`) and per-track "Use Booth's / Use rekordbox's" via the grid PUT with `base`.

- [ ] **Step 1: Build `GridReview.svelte`**, opened in the app's `Modal` from a "Review grids" row in the rekordbox panel's Settings tab and from the nudge. Top to bottom:
  - "3,100 of 4,400 compared so far" (live counts). When not everything is compared and scope is `requested`: "Booth compares a track once it has analysed it. Tracks headed to a stick go first." plus the "Analyse the whole library" switch with "about N hours" (POST `/api/analysis { scope }`).
  - The choice: heading and the three options verbatim (Global Constraints), radio buttons, each with "changes N tracks" from `optionCounts`; "Keep rekordbox's" marked "(until you choose)" while `!chosen`. "You can change this any time."
  - Groups, each a row with its name ("Tempo really different", "Half a beat out", "Beats drifting apart", "Beats offset", "Bar 1 only"), count, "N with cues", and a small three-way control: Follow the choice / Booth's / rekordbox's (bar 1 shows "Booth's (default)"). A row expands into its track list (paged 50): title, artist, both tempos, % aligned, a cues dot, what it shows now; clicking a track plays it paused in the deck with compare on; each row has Use Booth's / Use rekordbox's.
  - "Tempo changes partway: N tracks keep rekordbox's grid" when `variable > 0`, expandable the same way (no buttons).
- [ ] **Step 2: The nudge.** When `nudge` is true, the hub shows one row: "Booth and rekordbox disagree on N tracks' grids. Review" (N = sum of the four disagreeing groups), opening the screen, with a dismiss ×. Fetch the review only when rekordbox is connected.
- [ ] **Step 3: Verify** with the CDP harness on a `sqlite3 .backup` copy served by `bun dev` on a spare port with `BOOTH_DB_PATH`, `BOOTH_SETTINGS_PATH` pointed at the copy's folder and `BOOTH_NO_SYNC=1`: screenshot the screen; switch to "Use Booth's" and assert the "Keep rekordbox's" count becomes the old "Use Booth's" count; open a track from the half-beat group and assert the deck opens with compare on. Never run this against the live `~/.booth` (memory: verification wiped real data before).
- [ ] **Step 4:** `bun check`, **commit** `feat(rekordbox): review where Booth and rekordbox disagree on grids (BOO-146)`.

### Task 8: Try it on the real library, docs, Linear

- [ ] **Step 1: Dry run on a copy.** On a `sqlite3 .backup` copy of `~/.booth/booth.db`, run a scratchpad script that applies the migration, `refreshComparisons`, `reconcileImports` with default choices, and prints: comparisons by group, imported edits added (expect ≈ 1,820 ± 2%, BOO-146's comment), cue sets imported (expect 1), `optionCounts`. Report the numbers to Luke before the live server picks the code up (memory: the live `bun dev` hot-reloads and applies to the real DB mid-task; snapshot the DB first).
- [ ] **Step 2: `docs/CONTEXT.md`:** replace the analysis-setting paragraphs (tempo precedence, Analysis panel, the deck's and stick's "by the setting" wording) with: imported edits and cue origins, the comparison table and when it refreshes, the choice and reconcile rule, re-import on every sync, variable-tempo tracks, and the data-model lines for migration 037.
- [ ] **Step 3: Commit** `docs(context): rekordbox grids and cues come over (BOO-146)`.
- [ ] **Step 4: Linear.** BOO-146 → Done with a comment naming the commits and the dry-run numbers; BOO-162 → Done, pointing at BOO-146 (re-import runs on every sync); BOO-164 closed as covered if still open. File follow-ups: "Tell me when rekordbox changed a grid I'd already fixed in Booth" (re-import leaves hand edits alone silently), and confirm BOO-193 (has-cues check) still stands. Post or edit the Sync to stick project's status update.
