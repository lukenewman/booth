# rekordbox import: two clear choices (BOO-146) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** rekordbox is imported only when the person asks, with two choices (grids, cues + "also use rekordbox's grid on these tracks") that decide per track whose grid wins, under the person's own edits.

**Architecture:** The choices are one stored row. A single pure-SQL helper answers "is rekordbox's grid in use for this track?" from the choices and the last import's facets, and every place that used the retired library-wide analysis setting (BPM resolver, deck, readiness, stick) asks it instead. Library syncs stop reading the export; a new import module previews and runs an import on request. From branch `boo-146` we copy the cue import (with its origin and key), the stored grid comparison, the table-exists guard, and the retirement of the old setting; nothing else.

**Tech Stack:** SvelteKit + TypeScript on Bun, `bun:sqlite`, verify scripts run with `bun scripts/verify-*.ts` (in-memory databases, no test framework), `bun check` for types.

**Spec:** `docs/superpowers/specs/2026-12-03-rekordbox-import-choices-design.md`

**Reusing branch `boo-146`:** it lives in the worktree `~/code/booth-boo146`. Copy files or hunks from it with `git -C ~/code/booth-boo146 show boo-146:<path>`; never merge or cherry-pick the branch (its commits carry the dropped design).

## Global Constraints

- "Import beat grids" is off by default; "Import cues and loops" on; "Also use rekordbox's grid on these tracks" on, and shown ticked and disabled while "Import beat grids" is on.
- Note under "Import beat grids", verbatim: "Booth's analysis has been more accurate than rekordbox's in our testing. Tick this if you've corrected grids by hand in rekordbox and want to keep them."
- Summary line, verbatim shape: "Booth and rekordbox disagree on N of your M tracks' grids."
- Stick note, verbatim: "If rekordbox syncs this stick automatically, turn that off in rekordbox's Sync Manager, or it will overwrite Booth's work the next time you open rekordbox."
- Precedence, everywhere: your grid edit (edited or confirmed) → rekordbox's grid if the choices cover the track → Booth's.
- Imports never queue file tag writes; tags carry only your edits and your own cue set.
- Library syncs (start-up, scheduler, sync button) never read rekordbox's export.
- A connection with no saved choices imports nothing new; what's already imported stays.
- Accuracy verdicts never leave the Mac: stripped from the Booth Cloud snapshot.
- Repo is public: verify scripts use made-up tracks; docs report counts only.

## Decisions this plan makes (not in the spec)

- **Choices live in the database, not the settings file** (`rekordbox_choice`, one row). Booth Cloud computes BPM and readiness from the database snapshot; a settings-file value would make the phone disagree with the Mac.
- **"Track with imported cues" means rekordbox's last import gave the track at least one cue** (the `cues` facet exists), regardless of whether you've since made the cue set your own. A track prepared in rekordbox keeps rekordbox's grid even after you tweak a cue in Booth.
- **Cue precedence:** the cue set for the audio (yours, else imported) → rekordbox's raw cue facets only while no choices are saved (so an existing connection's cues keep showing until its first import) → none.
- **Unticking "Import cues and loops" at an import removes imported cue sets;** ticking it again brings them back from the stored facets. Your own sets are never touched.
- **Disconnect** clears rekordbox's facets, comparisons and imported cue sets, and keeps the choices to prefill a reconnect.
- **The compare strip already says how the two grids differ per track** (live, from the same classifier the stored comparison uses). No change to it beyond the dev-only verdict row.
- **Edits made on a player count as yours.** Cues and grid fixes read back from a stick (next project) rank with your Booth edits, above any import. Nothing in this plan needs to change for that, apart from leaving `cue_set.origin` open to a new value.
- **Verdict storage:** a `grid_verdict` table in `booth.db`, deleted from the snapshot copy (with `secure_delete`) before upload.

## Review Focus

1. **A hand-fixed grid on a track rekordbox's grid now covers:** the edit still shows in the deck, sets the BPM and goes to the stick. Pinned in Task 2.
2. **Unticking cues after an earlier import, then ticking again:** imported sets go and come back; a cue set you edited stays both times. Pinned in Task 3.
3. **The export moved, unreadable or not an export when "Import" is pressed:** an error in the dialog, choices not saved, nothing imported. Pinned in Task 5.
4. **Disconnect and reconnect:** no stale comparisons or imported cues survive, the dialog prefills last choices. Pinned in Task 5.
5. **Two tracks on the same audio with different rekordbox cues:** one decision per audio, stable across imports (branch behaviour). Pinned in Task 3.

---

### Task 1: Storage for choices, comparisons, cue origin and verdicts

**Files:**
- Create: `src/lib/server/db/migrations/037_rekordbox_choices.sql`
- Create: `src/lib/server/db/hasTable.ts` (copy from branch unchanged)
- Create: `src/lib/server/grid/rekordboxChoice.ts`
- Modify: `src/lib/server/cloud/live.ts` (snapshot strips verdicts)
- Test: `scripts/verify-rekordbox-import.ts` (new; grows through Tasks 1–5)

**Interfaces:**
- Produces:
  - `interface ImportChoices { grids: boolean; cues: boolean; cuesGrid: boolean }`
  - `const DEFAULT_CHOICES: ImportChoices = { grids: false, cues: true, cuesGrid: true }`
  - `readImportChoices(db): ImportChoices | null` (null: never chosen, or table missing via `hasTable`)
  - `saveImportChoices(db, c: ImportChoices): void`
  - `usesRekordboxGrid(c: ImportChoices | null, hasGrid: boolean, hasCues: boolean): boolean` (pure)
  - `rekordboxGridTracks(db, trackIds: string[]): Set<string>` (chunks of 500; reads `source_facets` keys `grid` and `cues` under source `rekordbox`)
  - `hasTable(db, name): boolean`

- [ ] **Step 1: Write the migration.** Tables, no foreign keys (like `grid_edit`):
  - `rekordbox_choice (id INTEGER PRIMARY KEY CHECK (id = 1), grids INTEGER NOT NULL, cues INTEGER NOT NULL, cues_grid INTEGER NOT NULL, chosen_at TEXT NOT NULL DEFAULT (strftime(...)))`
  - `grid_compare` as on the branch's migration 037 **minus** `tempo_centi`, `first_beat_ms`, `first_beat_in_bar` (nothing adopts rekordbox's grid as an edit any more).
  - `cue_set` gains `origin TEXT NOT NULL DEFAULT 'mine'` and `import_key TEXT`. Unlike the branch, **no CHECK on `origin`**: reading cues back from a stick (next project) will likely add a third origin, and SQLite can only change a CHECK by rebuilding the table. `saveBoothCues` validates the value instead.
  - `grid_verdict (track_id TEXT PRIMARY KEY, file_id TEXT NOT NULL, diff TEXT NOT NULL, verdict TEXT NOT NULL CHECK (verdict IN ('booth','rekordbox','both_wrong','cant_tell')), at TEXT NOT NULL DEFAULT (...))`
  - No `grid_edit` rebuild and no `grid_choice` table.

- [ ] **Step 2: Write the failing tests** in `scripts/verify-rekordbox-import.ts` (same `assert`/`failures` shape as the branch's `verify-grid-import.ts`, exit 1 on failures):
  - fresh `:memory:` db after `runMigrations`: `readImportChoices(db) === null`
  - save `{grids:false,cues:true,cuesGrid:false}` → read returns it exactly; saving again replaces (one row)
  - `usesRekordboxGrid(null, true, true) === false`
  - `usesRekordboxGrid({grids:true,cues:false,cuesGrid:false}, true, false) === true`
  - `usesRekordboxGrid({grids:false,cues:true,cuesGrid:true}, true, true) === true`, and `(…, true, false) === false`
  - `usesRekordboxGrid({grids:false,cues:false,cuesGrid:true}, true, true) === false` (sub-option only under cues)
  - `usesRekordboxGrid({grids:true,…}, false, true) === false` (no rekordbox grid, Booth's)
  - `rekordboxGridTracks`: three tracks with facets (grid+cues, grid only, cues only) under `{grids:false,cues:true,cuesGrid:true}` → exactly the first
  - existing `cue_set` row inserted before migration 037 reads as origin `mine` (migrate an old-schema db the way the branch test does)

- [ ] **Step 3: Run** `bun scripts/verify-rekordbox-import.ts` → FAIL (module missing).

- [ ] **Step 4: Implement** `rekordboxChoice.ts` (pure SQL, no desktop-only imports: Booth Cloud reads it) and copy `hasTable.ts`.

- [ ] **Step 5: Strip verdicts from the cloud snapshot.** In the snapshot function, after `VACUUM INTO`, open the temp file, `PRAGMA secure_delete = ON; DELETE FROM grid_verdict;` when the table exists, close, then gzip.

- [ ] **Step 6: Run** the verify script → all ok; `bun check` → clean.

- [ ] **Step 7: Commit** `feat(rekordbox): store import choices, grid comparisons and cue origins (BOO-146)`.

---

### Task 2: Precedence reads the choices; the old setting is retired

**Files:**
- Modify: `src/lib/server/library/bpm.ts`, `src/lib/server/deck/deckData.ts`, `src/lib/server/deck/prep.ts`, `src/lib/server/stick/engine.ts`, `src/lib/server/stick/trackFiles.ts`, `src/lib/server/takeover/engine.ts` (comment only), `src/lib/server/library/queries.ts` and `src/lib/server/stick/service.ts` (wherever they use the setting)
- Modify (retire the setting, as branch commit `9547012` did): `src/hooks.server.ts`, `src/routes/api/analysis/+server.ts`, `src/routes/api/setup/rekordbox/+server.ts`, `src/lib/components/AnalysisPanel.svelte`
- Test: `scripts/verify-bpm-precedence.ts`, `scripts/verify-deck-data.ts`, `scripts/verify-deck-prep.ts`, `scripts/verify-stick-trackfiles.ts`

**Interfaces:**
- Consumes: `rekordboxGridTracks`, `readImportChoices`, `usesRekordboxGrid` (Task 1)
- Produces: `resolveBpm(facets: FacetLike[], rekordboxLeads = false): ResolvedBpm | null`; `AnalysisSource`, `setBpmSource`, `bpmSource`, `analysisSourceFrom` no longer exist.

- [ ] **Step 1: Rewrite the failing tests.** Replace every `setBpmSource(...)` with saving choices and rekordbox facets on the test db:
  - BPM: `resolveBpm(all)` → provider `booth`; `resolveBpm(all, true)` → `rekordbox`; with a grid-edit facet present, `resolveBpm(all, true)` → `edit` (Review Focus 1). `resolveBpmForTracks` on a db with `{grids:true}` and a rekordbox grid facet → `rekordbox`; same db with `{grids:false,cues:true,cuesGrid:true}` and no cues facet → `booth`; add a cues facet → `rekordbox`; no choices row → `booth`.
  - Deck: track with both grids, `{grids:true}` → `base.source === 'rekordbox'` and `grid` is rekordbox's; choices null → Booth's; with a confirmed edit → `grid.source === 'edit'`, `base` is rekordbox's (so ↺ returns to it).
  - Prep: `gridSource` is `rekordbox` exactly when `rekordboxGridTracks` has the track and there is no edit.
  - Stick: analysis key starts `rekordbox:` for a track rekordbox's grid covers and whose rekordbox analysis folder is indexed; `booth…` otherwise; an edit on a covered track appends `:grid:` (main's existing overlay).

- [ ] **Step 2: Run** the four scripts → FAIL (missing exports / wrong source).

- [ ] **Step 3: Implement.**
  - `bpm.ts`: one precedence list built from `rekordboxLeads` (edit, then rekordbox/booth in that order when it leads, else booth/rekordbox, then estimate, tag, tap). `resolveBpmForTracks` calls `rekordboxGridTracks` once for the page. Update the doc comment's reasoning to the new rule.
  - `deckData.ts`: replace the `bpmSource()` check with `usesRekordboxGrid(readImportChoices(db), !!rbGrid?.length, <cues facet exists>)`.
  - `prep.ts`: replace the `rbGrid` set with `rekordboxGridTracks(db, trackIds)`.
  - `engine.ts`: index rekordbox's local analysis only when `rekordboxGridTracks` over the desired tracks is non-empty. `trackFiles.ts`: `baseAnalysisKey` takes rekordbox's files when the track is in that set (keep main's edit overlay with `withBeatGrid`). Variable-tempo tracks need no special case.
  - Retire the setting: remove its reads, the analysis API's `source` field and the panel's radio group (copy the branch's hunks). Leave any `BOOTH_ANALYSIS_SOURCE` line in a settings file alone; nothing reads it.

- [ ] **Step 4: Run** the four scripts, `scripts/verify-bpm.ts`, and `bun check` → all pass.

- [ ] **Step 5: Commit** `feat(grid): rekordbox's grid is used where your import choices cover the track (BOO-146)`.

---

### Task 3: Cues come over as an imported set, by choice

**Files:**
- Create: `src/lib/server/grid/importCues.ts` (from branch, changed as below)
- Modify: `src/lib/server/grid/cues.ts` (branch hunk: `CueOrigin`, `boothCueRowsFor`, `saveBoothCues(…, origin, importKey)`)
- Modify: `src/lib/server/deck/deckData.ts` (use `rekordboxCuesAsDeck`; facet fallback only when choices are null), `src/lib/server/deck/prep.ts` and `src/lib/server/stick/trackFiles.ts` (same fallback rule)
- Modify: `src/lib/server/takeover/engine.ts` (tag carries the cue set only when its origin is `mine`)
- Test: `scripts/verify-rekordbox-import.ts`

**Interfaces:**
- Consumes: `readImportChoices` (Task 1)
- Produces:
  - `rekordboxCuesAsDeck(cues: Cue[], shiftMs: number): DeckCue[]` (branch, unchanged)
  - `interface CueImportResult { added: number; updated: number; removed: number; keptMine: number }`
  - `importRekordboxCues(db, opts: { enabled: boolean; cuesByTrack?: Map<string, string>; dryRun?: boolean; shiftOf?: (f: PlayingFile) => number }): CueImportResult`. `cuesByTrack` (track id → raw cue JSON) defaults to the stored `cues` facets; `dryRun` counts without writing (Task 5's preview uses it).

- [ ] **Step 1: Write the failing tests:**
  - enabled, track with rekordbox cues and no set → `added: 1`, set origin `imported`, times shifted by `shiftOf`
  - same call again → all zero (key unchanged)
  - a set saved as `mine` → `keptMine: 1`, set untouched
  - `enabled: false` → imported set removed (`removed: 1`), the `mine` set still there; `enabled: true` again → `added: 1` (Review Focus 2)
  - `dryRun: true` → same counts as a real run, `cue_set` unchanged
  - two tracks on one fingerprint with different cues → the same set wins on two consecutive imports (Review Focus 5; port the branch's case)
  - no `queueWrites` option exists and no tag write is queued (assert the function never imports the write queue: grep in the test is fine, or assert `owned_write` stays empty)
  - takeover facts: the deck tag for an audio file whose only set is imported has no `c` field; with a `mine` set it has one
  - deck: choices null, no set, rekordbox cue facets → deck shows rekordbox's cues; choices saved with `cues:false` → none

- [ ] **Step 2: Run** → FAIL.

- [ ] **Step 3: Implement.** Start from the branch's `importCues.ts`; drop `queueWrites`/`writeTracksSoon`; add `enabled`, `cuesByTrack`, `dryRun`. With `enabled: false` every imported set is removed and nothing added. The `deckTag.ts` format does not change (no `ci` flag): imported sets simply never reach a tag, and `restore.ts` keeps restoring as `mine`.

- [ ] **Step 4: Run** the verify script plus `scripts/verify-deck-data.ts`, `scripts/verify-deck-prep.ts`, `scripts/verify-stick-trackfiles.ts`, `bun check` → pass.

- [ ] **Step 5: Commit** `feat(rekordbox): cues come over as an imported set beside yours (BOO-146)`.

---

### Task 4: Stored grid comparison

**Files:**
- Create: `src/lib/server/grid/compareStore.ts` (from branch, changed as below)
- Modify: `src/lib/server/analysis/queue.ts` (after a successful analysis, `refreshComparisons(db, { fileIds: [job.fileId] })` in a try/catch; no reconcile)
- Modify: `src/lib/server/library/rekordbox.ts` (`clearRekordboxFacts` also empties `grid_compare` and deletes `cue_set` rows with origin `imported`, each guarded by `hasTable`)
- Test: `scripts/verify-rekordbox-import.ts`

**Interfaces:**
- Produces:
  - `type GridDiff = 'agree' | 'bar1' | 'tempo' | 'drift' | 'half_beat' | 'offset' | 'variable'`
  - `compareOne(db, file: PlayingFile, trackId: string, sections: GridSection[]): { diff: GridDiff; aligned: number | null; boothBpm: number | null; rekordboxBpm: number | null } | null` (null: Booth has no grid for the file)
  - `refreshComparisons(db, opts?: { trackIds?: string[]; fileIds?: string[] }): { compared: number; changed: number }`
  - `comparisonCounts(db): { total: number; compared: number; disagree: number }`

- [ ] **Step 1: Write the failing tests:** port the branch's comparison cases (agree, tempo, variable, stale row recomputed on new `analysed_at`, row removed when rekordbox's grid goes); add `comparisonCounts().disagree` excluding `agree`; `clearRekordboxFacts` leaves no comparison rows and no imported sets but keeps a `mine` set.

- [ ] **Step 2: Run** → FAIL.

- [ ] **Step 3: Implement.** Factor the branch's per-track body into `compareOne` (shared by the refresh and Task 5's preview); stop writing the three dropped columns.

- [ ] **Step 4: Run** → pass; `bun check`.

- [ ] **Step 5: Commit** `feat(grid): keep how rekordbox's and Booth's grids compare, per track (BOO-146)`.

---

### Task 5: Import on request, with a preview; syncs stop reading the export

**Files:**
- Create: `src/lib/server/library/rekordboxImport.ts`
- Create: `src/routes/api/rekordbox/import/+server.ts`
- Modify: `src/lib/server/library/rekordbox.ts` (split matching out of `importRekordbox`; `lastRekordboxImport` reads the new record first)
- Modify: `src/lib/server/library/sync_run.ts` (remove the rekordbox block, including the clear-when-disconnected branch)
- Modify: `src/routes/api/setup/rekordbox/+server.ts` (POST saves the path and no longer starts a sync; DELETE unchanged apart from Task 2)
- Test: `scripts/verify-rekordbox-import.ts`

**Interfaces:**
- Consumes: `importRekordboxCues` (Task 3), `compareOne`, `refreshComparisons` (Task 4), `readImportChoices`, `saveImportChoices`, `DEFAULT_CHOICES` (Task 1)
- Produces:
  - `matchExport(db, tracks: RekordboxTrack[]): { summary: RekordboxImportSummary; factsByTrack: Map<string, Record<string, unknown>> }` (in `rekordbox.ts`; `importRekordbox` becomes match + write)
  - `interface ImportPreview { path: string; modifiedAt: string; entries: number; matched: number; unmatchedCount: number; cueSets: { added: number; changed: number; keptMine: number }; grids: { disagree: number; compared: number }; choices: ImportChoices; saved: boolean }`
  - `previewRekordboxImport(db, path: string): ImportPreview` (cached in memory by path + mtime; `choices` is the saved row or `DEFAULT_CHOICES` with `saved: false`)
  - `runRekordboxImport(db, path: string, choices: ImportChoices): RekordboxImportSummary & { cues: CueImportResult }`. Order: read and parse the export (throws on a bad file, before anything is saved), save choices, write facets, import cues with `enabled: choices.cues`, record the summary in `source_state` under source `rekordbox` (`last_synced_at`, `last_summary`), then `refreshComparisons` in a try/catch.
  - `GET /api/rekordbox/import` → `ImportPreview`, or 400 `{ problem, path }` from `checkRekordboxXml`; 409 when not connected.
  - `POST /api/rekordbox/import { grids, cues, cuesGrid }` (booleans required) → the run's summary; 400 on a bad body or bad export.

- [ ] **Step 1: Write the failing tests** (write a small export XML to a temp dir with made-up tracks; reuse the parser's fixtures if one exists):
  - preview on a fresh connection: `saved: false`, `choices` equals `DEFAULT_CHOICES`, `matched` and `cueSets.added` match the fixture, `grids.compared`/`disagree` match the tracks with Booth analysis seeded in the test db; preview writes nothing (`source_facets`, `cue_set` row counts unchanged)
  - run with defaults → facets written, imported sets added, `readImportChoices` returns the defaults, `lastRekordboxImport` returns this summary
  - preview again → `saved: true`, `cueSets` all zero
  - run against a missing path → throws, choices still the earlier ones, facet count unchanged (Review Focus 3)
  - `runSyncNow` for `local` on a connected db writes no rekordbox facets and no rekordbox summary (export file present)
  - disconnect (`clearRekordboxFacts`), reconnect, preview → `saved: true` with the old choices, `cueSets.added` counts every cued track again, no comparison rows until the run (Review Focus 4)

- [ ] **Step 2: Run** → FAIL.

- [ ] **Step 3: Implement** the module, the route and the sync/connect changes. The preview's grid count runs `compareOne` per matched track with a grid and a Booth analysis; M in the summary line is `grids.compared`.

- [ ] **Step 4: Run** the verify script, `scripts/verify-library-hub.ts` (hub reads the last import) and `bun check` → pass.

- [ ] **Step 5: Commit** `feat(rekordbox): import only when you ask, with a preview of what changes (BOO-146)`.

---

### Task 6: The import dialog

**Files:**
- Create: `src/lib/components/RekordboxImport.svelte`
- Modify: `src/lib/components/RekordboxPanel.svelte`
- Test: CDP harness snapshot (see memory "CDP harness for UI verification"), against the sandbox app (`scripts/sandbox.ts`), never the real library

**Interfaces:**
- Consumes: `GET`/`POST /api/rekordbox/import` (Task 5)

- [ ] **Step 1: Build the dialog.** Loads the preview; shows the export line ("N tracks, X cue sets new or changed"), the summary line from Global Constraints, the two tick boxes with the note, and the sub-option indented under cues: forced ticked and disabled while grids is ticked, hidden-disabled (shown unticked, disabled) while cues is unticked. Import button posts the choices; shows the error text from a 400 inline; on success closes and refreshes the panel. Cancel imports nothing.

- [ ] **Step 2: Wire the panel.** After a successful connect, open the dialog straight away. Connected state gets an "Import from rekordbox" button and a "Last imported <time>" line from the existing GET; remove "Reading it with the next sync…". Intro copy: "Connect rekordbox's collection export to bring its tempo, key, beat grids and cues into Booth. Booth only reads it, and only when you import." The re-export note stays.

- [ ] **Step 3: Verify in the sandbox app:** connect a fixture export → dialog opens with defaults; tick grids → sub-option ticked and disabled; untick cues → sub-option disabled; import → panel shows the last import; reopen → choices prefilled. Snapshot before/after.

- [ ] **Step 4:** `bun check` → clean. **Commit** `feat(rekordbox): choose what comes over each time you import (BOO-146)`.

---

### Task 7: Dev-only grid accuracy check

**Files:**
- Create: `src/lib/server/grid/verdicts.ts`
- Create: `src/routes/api/dev/grid-verdicts/+server.ts`
- Create: `src/routes/dev/grid-verdicts/+page.svelte`, `src/routes/dev/grid-verdicts/+page.ts`
- Modify: `src/lib/components/deck/CompareGrids.svelte`
- Test: `scripts/verify-rekordbox-import.ts`

**Interfaces:**
- Consumes: `grid_compare`, `grid_verdict` (Task 1), `deckTrack` (for the live diff when a track has no stored row)
- Produces:
  - `type Verdict = 'booth' | 'rekordbox' | 'both_wrong' | 'cant_tell'`
  - `saveVerdict(db, trackId: string, verdict: Verdict): void` (stores the track's playing file and current diff)
  - `verdictFor(db, trackId): Verdict | null`
  - `nextDisagreeing(db, rand?: () => number): string | null`: among `grid_compare` rows with diff ≠ `agree` and no verdict, pick the kind with the fewest verdicts so far (ties by kind name), then a random track of that kind
  - `tally(db): { diff: GridDiff; booth: number; rekordbox: number; both_wrong: number; cant_tell: number; remaining: number }[]`
  - Route: GET `?track=` → `{ verdict }`, GET `?next=1` → `{ trackId }`, GET `?tally=1` → tally, POST `{ trackId, verdict }`. Every handler returns 404 unless `dev` from `$app/environment`.

- [ ] **Step 1: Write the failing tests:** save/read a verdict; `nextDisagreeing` never returns an `agree` or already-judged track; with verdicts only on `tempo`, the next pick is another kind; `tally` counts per kind with `remaining`.

- [ ] **Step 2: Run** → FAIL. **Step 3: Implement** `verdicts.ts` and the route.

- [ ] **Step 4: UI.** In `CompareGrids.svelte`, behind `dev`, a row of four buttons (Booth right / rekordbox right / both wrong / can't tell) showing the saved verdict, and "Next disagreeing track", which plays the returned track the way a library row does. The page lists the tally as a table. Production builds render none of it (`dev` is compile-time).

- [ ] **Step 5: Run** the verify script and `bun check`; check the strip once in the sandbox dev server. **Commit** `feat(grid): dev-only check of whose grid is right, by kind of difference (BOO-146)`.

---

### Task 8: Stick note about rekordbox's own sync

**Files:**
- Modify: `src/lib/components/StickView.svelte`

- [ ] **Step 1:** Add the stick note (Global Constraints) under the takeover warning's heading and as a standing note on the stick page near the sync button. One constant, used twice.
- [ ] **Step 2:** `bun check`; view a stick page in the sandbox app. **Commit** `feat(stick): say how to stop rekordbox overwriting a stick (BOO-146)`.

---

### Task 9: Docs, Linear, release notes

**Files:**
- Modify: `docs/CONTEXT.md`
- Outside the repo: `~/.booth-release-notes.md`

- [ ] **Step 1: CONTEXT.md.** Rewrite the lines that describe the retired setting and per-sync import: "rekordbox as a catalog" (import on request, not every sync), "Tempo precedence", "Analysis panel", "Analysis per track" on the stick, "The deck shows the stick's exact grid", "One precedence everywhere", "Precedence for cues". Add: the choices row and why it's in the database; what `grid_compare` holds; cue origins and that imports never write tags; the dev verdict check and that verdicts are stripped from the cloud snapshot. Update the BPM paragraph that still says rekordbox ranks first.
- [ ] **Step 2: Commit** `docs(context): rekordbox imports on request with two choices (BOO-146)`.
- [ ] **Step 3: Release notes:** one line, BOO-146: rekordbox is imported only when you ask; you choose whether its beat grids and its cues come over, and a track you prepared with cues keeps rekordbox's grid.
- [ ] **Step 4: Linear** (workspace `booth`, check `get_workspace`): BOO-146 Done with a comment naming the commits; BOO-206 Done, pointing at BOO-146 (syncs no longer read the export); BOO-162 closed as covered by "Import from rekordbox" and its summary; a short comment on BOO-193, BOO-210, BOO-211 that they gate the sub-option claim, the stick note and narrowing "Import beat grids". File a follow-up: "Delete branch boo-146 and its worktree" (Luke's call). Post the project status update.
