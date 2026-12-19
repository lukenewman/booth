# rekordbox Tracks and Onboarding Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Someone whose library lives only in rekordbox can finish the first run with their tracks, cues and playlists in Booth, and import newer exports later (BOO-341).

**Architecture:** rekordbox becomes a second catalog beside Music.app's, built the same way. An import copies the export into Booth's data folder, and every local sync reads that copy, as it does Booth's copy of a live iTunes library. A server-side job runs the steps in order: replace the copy, sync, bring cues and grids over, copy playlists.

**Tech Stack:** SvelteKit, Svelte 5, TypeScript, Bun, `bun:sqlite`. No new dependencies.

**Spec:** `docs/superpowers/specs/2026-12-19-rekordbox-tracks-and-onboarding-design.md`

## Global Constraints

- Library syncs read Booth's copy, never the export. Only an import, its preview and the playlist picker read the export.
- Share code with the iTunes source wherever the two do the same thing: scope, grouping, artwork, catalog moves, the other-library test. Differ only where the spec's "Where it differs from iTunes" table says.
- An import never removes a track without the dialog having said so, and never someone's own cues.
- Files are read in place. Nothing is written to rekordbox.
- A track is never made for a file that isn't there at import time.
- iTunes' names win over rekordbox's; rekordbox's win over a folder's.
- The app is called "rekordbox" in lower case, and the export step is "File > Export Collection in xml format".
- The repo is public: made-up tracks only in scripts, counts only in docs and commits.
- Check scripts run as `bun verify scripts/<name>.ts`, against temp folders and throwaway databases, never `~/.booth`. Copy the environment set-up at the top of `scripts/verify-itunes-scope.ts`, and set `REKORDBOX_XML_PATH` into the temp folder.
- Work on `main`. Stage files by name; other sessions commit here too. End commits with the attribution line.

## Review Focus

1. Booth quits halfway through a first import: the first run shows it didn't finish and offers "Try again", which completes it with the same choices (Task 3, Task 5).
2. A drive is unplugged when a newer export is imported: its tracks, stars and notes stay (Task 2).
3. The export is still being written or cut off: nothing is saved or changed (Task 3).
4. An export from another rekordbox library reuses track numbers: no track is moved onto a different song, and the import needs a second tick (Task 1, Task 3).
5. The export changes between the preview and pressing Import: the import refuses and shows the new counts, rather than removing tracks nobody was told about (Task 3).

## Files

| File | Responsibility |
|---|---|
| `src/lib/server/db/migrations/045_rekordbox_tracks.sql` (next free number if 045 is taken) | What to bring in, beside the saved cue and grid choices |
| `src/lib/server/library/playlistScope.ts` (new) | `scopeKeys`, moved from `itunes_scope.ts`, which re-exports it |
| `src/lib/server/sources/local/catalogReleases.ts` (new) | Grouping a catalog's tracks into releases with artwork, moved out of `musicCatalog` in `sync.ts`; both catalogs use it |
| `src/lib/server/library/rekordboxTracks.ts` (new) | Which entries come in, which would leave, and reused track numbers |
| `src/lib/server/sources/local/rekordboxCatalog.ts` (new) | Booth's copy of the export, as a `Catalog` |
| `src/lib/server/library/rekordboxJob.ts` (new) | The import job and its state |
| `src/lib/components/RekordboxImport.svelte`, `RekordboxPanel.svelte`, `PlaylistImportPanel.svelte` | The choices, the picker, progress |
| `src/lib/stores/rekordboxImport.svelte.ts` (new) | Starts and follows the job for both Settings and the first run |
| `src/lib/firstRun.ts`, `src/lib/server/library/firstRun.ts`, `src/lib/components/firstrun/*` | The fourth source |
| `scripts/verify-rekordbox-tracks.ts` (new) | Real syncs on made-up files, Tasks 1 to 3 |

---

### Task 1: Which entries come in, and which would leave

**Files:**
- Create: the migration, `playlistScope.ts`, `rekordboxTracks.ts`, `scripts/verify-rekordbox-tracks.ts`
- Modify: `src/lib/server/cdj/rekordbox-xml.ts`, `src/lib/server/sources/local/itunes_scope.ts`, `src/lib/server/sources/local/music_live.ts`

**Interfaces:**
- Consumes: `readRekordboxPlaylists(xml): SourcePlaylist[]` (entry keys are NFC paths), `trackIdsByPath(db)`, `inTrash(location)`, `looksLikeAnotherLibrary(o)`.
- Produces, in `rekordboxTracks.ts`:

```ts
export type Bring = { kind: 'library' } | { kind: 'playlists'; picked: PickedPlaylist[] } | { kind: 'none' };
export interface PickedPlaylist { id: string; name: string } // a folder's id stands for everything under it
export function readBring(db: Database): Bring | null;        // null: never asked
export function saveBring(db: Database, b: Bring): void;      // updates the choice row; call saveImportChoices first

export interface Selection {
  /** Entries that are tracks: in the choice with their file there, or already in Booth from rekordbox. */
  tracks: RekordboxTrack[];
  /** Entries among `tracks` with no Booth track yet. */
  newTracks: number;
  /** Entries in the choice whose file can't be found and that aren't in Booth. */
  missingFiles: number;
  /** Picked playlists or folders the export no longer has, by name. */
  gone: string[];
}
/** Used by both the preview and the sync, so the counts shown are what happens. */
export function selectTracks(db: Database, tracks: RekordboxTrack[], playlists: SourcePlaylist[], bring: Bring, opts: { boothRoot: string; exists?: (p: string) => boolean }): Selection;

export interface Leaving { tracks: number; starred: number; withNotes: number; inPlaylists: number; anotherLibrary: boolean }
/** What replacing the copy with this export takes out of Booth. */
export function whatLeaves(db: Database, tracks: RekordboxTrack[]): Leaving;
/** Before a catalog is built: entries listed under a new number follow it; a number now on another song is forgotten. */
export function settleNumbers(db: Database, tracks: RekordboxTrack[]): void;
```

- [ ] **Step 1: Write the migration**

```sql
-- What rekordbox's import brings in (BOO-341), beside its cue and grid choices.
ALTER TABLE rekordbox_choice ADD COLUMN bring TEXT;      -- library | playlists | none; NULL: never asked
ALTER TABLE rekordbox_choice ADD COLUMN picked TEXT;     -- JSON [{id, name}]: the export has no playlist ids
ALTER TABLE rekordbox_choice ADD COLUMN unfinished TEXT; -- JSON of the request while an import runs
```

- [ ] **Step 2: Write the failing checks** in `scripts/verify-rekordbox-tracks.ts`, with an export writer that takes tracks and playlists, and an injected `exists`:

```ts
check('whole collection: every entry with a file', sel({ kind: 'library' }).tracks.length === 4 && sel({ kind: 'library' }).missingFiles === 1);
check('some playlists: only their tracks, a folder’s included', names(sel(picked('p:warmup', 'f:gigs'))) === 'Alpha,Bravo');
check('a playlist added to a picked folder later counts', names(selLater(picked('f:gigs'))) === 'Bravo,Delta');
check('none: only tracks already in from rekordbox', sel({ kind: 'none' }).tracks.length === 0 && names(selNoneAfterImport) === 'Alpha,Bravo');
check('in Booth but out of the playlists: still comes in', names(selAfterLeaving).includes('Alpha'));
check('a track in Booth whose file is gone stays', names(selUnplugged) === 'Alpha,Bravo');
check('a renamed playlist is named', sel(picked('p:old name')).gone.join() === 'old name');
check('an entry Booth has from a folder isn’t new', selWithFolder.newTracks === 3);
check('one the user removed from Booth isn’t counted as new', selRemoved.newTracks === 3);
check('files in the Trash count as missing; files in Booth’s own folder are left to Booth', trashed.missingFiles === 2 && !names(inBooth).includes('Echo'));
check('an entry with no local file is left out and not counted', streaming.tracks.length === 4 && streaming.missingFiles === 1);
check('what leaves, with stars, notes and playlists', same(whatLeaves(db, fewer), { tracks: 2, starred: 1, withNotes: 1, inPlaylists: 1, anotherLibrary: false }));
check('a track iTunes, a folder, Discogs or Booth’s copy also has doesn’t leave', whatLeaves(db2, []).tracks === 0);
check('another library is noticed', whatLeaves(db3, otherLibrary).anotherLibrary);
check('a re-created collection with new numbers: nothing leaves, nothing is new', leavingRenumbered.tracks === 0 && renumbered.newTracks === 0);
```

- [ ] **Step 3: Run it.** `bun verify scripts/verify-rekordbox-tracks.ts`. Expected: fails, module not found.

- [ ] **Step 4: Implement.** Extend `RekordboxTrack` and `readRekordboxCollection` with `album`, `year`, `trackNumber`, `durationMs` (TotalTime is seconds), `genre`, `kind`, `bitRate`, `sampleRate`, `comment`. Blank or zero is null, as for the others. Rules the checks don't fully pin:
  - The last entry for a path wins, as in `matchExport`.
  - "Already in from rekordbox" is a `catalog_entry` row with catalog `'rekordbox'` at the same path, or with the same number and the same title or artist (case and NFC ignored).
  - "Removed from Booth" is an `audio_file` row at that path with `excluded <> 0`.
  - A row leaves when no entry matches it by that same rule. The other-library test feeds that match count to `looksLikeAnotherLibrary`: numbers alone would match any library.

- [ ] **Step 5: Run** the new script, `verify-itunes-scope.ts`, `verify-music-live.ts`, `verify-rekordbox-catalog.ts`, `verify-rekordbox-import.ts`, and `bun check`. Expected: all pass, 0 errors.

- [ ] **Step 6: Commit** `feat(rekordbox): work out which tracks an import brings in and takes out (BOO-341)`.

---

### Task 2: Booth's copy of the export becomes tracks on every sync

**Files:**
- Create: `rekordboxCatalog.ts`, `catalogReleases.ts`
- Modify: `src/lib/server/sources/local/sync.ts`, `src/lib/server/sources/local/localResult.ts`
- Test: `scripts/verify-rekordbox-tracks.ts`

**Interfaces:**
- Consumes: `selectTracks`, `settleNumbers`, `readBring`.
- Produces: `rekordboxCopyPath(): string` (`rekordbox-collection.xml` in the data folder, beside `music-library.xml`); `rekordboxCatalog(db: Database, boothRoot: string): Promise<Catalog | null>` (null with no copy), catalog id `'rekordbox'`, `catalogId` = rekordbox's track number. `Catalog` gains `fillFromTags?: boolean`. `catalogReleases<T>(tracks: T[], of: (t: T) => ReleaseFacts): Promise<SourceRelease[]>`, with `ReleaseFacts` the fields `musicCatalog` groups by today plus the file's location.

- [ ] **Step 1: Write the failing checks**, with real syncs on ffmpeg-made files and the copy written straight into the data folder:

```ts
check('tracks come in with no iTunes and no folders', titles() === 'Alpha,Bravo,Charlie,Delta');
check('deleting the original export and syncing removes nothing', titles() === 'Alpha,Bravo,Charlie,Delta');
check('the copy gone: the sync stops and nothing is removed', error.includes('Import from rekordbox again') && titles() === before);
check('in iTunes and rekordbox: one track, iTunes’ name', count('/Music/a.mp3') === 1 && titleAt('/Music/a.mp3') === 'Alpha (iTunes)');
check('in a folder and rekordbox: one track, rekordbox’s name, same track id', trackIdAfter === trackIdBefore && titleAt('/Music/b.mp3') === 'Bravo (rekordbox)');
check('a folder track keeps the BPM and genre from its tags', localFacet('bpm') === 124 && localFacet('genre') === 'House');
check('a compilation is one release', releasesNamed('Made Up Sampler') === 1);
check('a file that goes missing keeps its track and star, and is a finding', starred('Alpha') && findings('missing') === 1);
check('a file moved in rekordbox keeps its track, star and note', sameTrackAfterMove && starred('Bravo'));
check('a number reused for another song doesn’t carry the track over', trackAt('/Music/new.mp3') !== oldTrackId);
check('date added is rekordbox’s', dateAdded('Charlie').startsWith('2021-03-04'));
check('gone from the copy: leaves; gone from the copy but in iTunes: stays', !titles().includes('Delta') && titles().includes('Alpha'));
```

- [ ] **Step 2: Run it.** Expected: the new checks fail with no tracks.

- [ ] **Step 3: Implement.** Move grouping and artwork out of `musicCatalog` first, with `verify-local-result.ts` and `verify-itunes-scope.ts` still passing, then build rekordbox's on it. Pass both catalogs to `buildLocalResult`, Music first: its order already gives iTunes' names priority. Title falls back to the file name without its extension. Album artist comes from `audio_file.tags` when the file is known, else `readTags`, at most 8 at a time. Facets: date added (origin `reported`), genre, kind, bit rate, sample rate, `bandcampHostFrom(comment)`. Not BPM, rating or plays: those are rekordbox facts from the cue and grid import, and a `local` BPM would count as a file tag. With `fillFromTags`, `buildLocalResult` adds `bpm`, `rating` and `genre` from the scanned file's tags where the catalog gave none. Extend the existing "library is no longer set" guard: rekordbox rows in `catalog_entry` and no copy throws "Booth's copy of your rekordbox collection is missing. Import from rekordbox again in Settings."

- [ ] **Step 4: Run** the script plus `verify-local-result.ts`, `verify-local-merge.ts`, `verify-folder-sources.ts`, `verify-folders-without-music.ts`, `verify-itunes-scope.ts`, `verify-trash-entries.ts`, `bun check`. Expected: all pass.

- [ ] **Step 5: Commit** `feat(rekordbox): tracks from rekordbox's collection join the library (BOO-341)`.

---

### Task 3: The import job

**Files:**
- Create: `src/lib/server/library/rekordboxJob.ts`, `src/routes/api/rekordbox/import/preview/+server.ts`
- Modify: `src/lib/server/library/rekordboxImport.ts`, `src/routes/api/rekordbox/import/+server.ts`, `src/routes/api/playlists/import/rekordbox/+server.ts`, `src/lib/server/library/rekordbox.ts`
- Test: `scripts/verify-rekordbox-tracks.ts`

**Interfaces:**
- Consumes: Task 1's functions, `runRekordboxImport`, `importPlaylists`, `importState`, `runFreshSync`, `syncSettled`.
- Produces:

```ts
export interface ImportRequest {
  bring: Bring; choices: ImportChoices;
  /** Playlists to copy, with the whole collection. */
  playlists: string[];
  /** The export the dialog previewed (its file time), and how many tracks it said would leave. */
  previewed: { modifiedAt: string; leaving: number };
  /** Ticked "This is the right library". */
  rightLibrary: boolean;
}
export type ImportState =
  | { phase: 'idle' }
  | { phase: 'tracks' | 'cues' | 'playlists'; newTracks: number }
  | { phase: 'done'; newTracks: number; missingFiles: number; left: number; playlists: ImportSummary | null }
  | { phase: 'failed'; step: 'export' | 'tracks' | 'cues' | 'playlists' | 'interrupted'; message: string | null };
export function importStateNow(db: Database): ImportState;
/** Joins a running import rather than starting a second. */
export function startImport(db: Database, path: string, req: ImportRequest): Promise<ImportState>;
export function retryImport(db: Database, path: string): Promise<ImportState>;
```

  - `GET /api/rekordbox/import` adds `bring: Bring`, `hasTracks: boolean`, `state: ImportState`. `bring` is the saved one, else `library` when Booth has no tracks, else `none`.
  - `POST /api/rekordbox/import/preview { bring }` → `{ newTracks, missingFiles, gone, leaving: Leaving, olderThanLast: boolean, modifiedAt }`.
  - `POST /api/rekordbox/import { bring, playlists, grids, cues, cuesGrid, previewed, rightLibrary }` → 202 with the state, once the export has been read. `{ retry: true }` runs the unfinished one again. `bring.kind === 'playlists'` with none picked → 400. 409 `{ problem: 'changed' }` when the export's time or the leaving count isn't what was previewed; 409 `{ problem: 'another_library' }` without `rightLibrary`.
  - `GET /api/rekordbox/import?state=1` → only the state, cheap enough to poll.

- [ ] **Step 1: Write the failing checks:**

```ts
check('whole collection: tracks, cues and the picked playlists in one go', done.newTracks === 4 && cuesOn('Alpha') === 2 && done.playlists!.missing === 0);
check('some playlists: their tracks and both playlists', titles() === 'Alpha,Bravo' && playlistNames() === 'peak,warmup');
check('importing the same export again adds nothing, and no second playlist', again.newTracks === 0 && playlistNames() === 'peak,warmup');
check('a song added to a picked playlist comes in; Booth’s copy of the playlist is unchanged', titles().includes('Charlie') && entries('warmup') === 1);
check('a playlist deleted from Booth isn’t brought back by importing again', !playlistNames().includes('peak'));
check('no new tracks: adds none, still updates cues on matching ones', titles() === before && cuesOn('Alpha') === 3);
check('your own cues survive', cuesOn('Bravo') === 1);
check('switching between the choices removes nothing', titles() === before);
check('a smaller export: exactly the tracks the preview named leave', done.left === 2 && titles() === 'Alpha,Bravo');
check('an export changed since the preview is refused', changed.status === 409 && titles() === before);
check('another library is refused without the tick', other.status === 409 && titles() === before);
check('previewing writes nothing', sameDb() && sameCopy());
check('a cut-off export changes nothing', cut.phase === 'failed' && cut.step === 'export' && sameDb());
check('a sync that fails puts back the last copy and choices', failed.step === 'tracks' && copyText() === copyBefore && readBring(db) === null);
check('quit mid-import: reads as interrupted, and retry finishes it', importStateNow(db2).phase === 'failed' && (await retryImport(db2, path)).phase === 'done');
check('importing one more playlist from Settings brings its tracks and joins the picked ones', titles().includes('Delta') && pickedIds().includes('p:extra'));
check('disconnecting keeps the tracks, also after a sync', titles() === before);
```

- [ ] **Step 2: Run it.** Expected: the new checks fail.

- [ ] **Step 3: Implement.** Order: read and check the export; write it beside the copy; save choices, `bring` and `unfinished` in one transaction; swap it in by renaming, keeping the last copy until the sync ends; `runFreshSync(db, 'local')`; `runRekordboxImport`; playlists; clear `unfinished`. Wait out a sync already running before replacing the copy. Decisions:
  - If the sync fails, put back the last copy (or none) and the `rekordbox_choice` row as it was. A failure after that keeps the tracks and leaves `unfinished` set.
  - `interrupted` is `unfinished` set with no job running in this process. Keep the running job on `globalThis`, like `sync_run.ts` does. A retry swaps in a new copy still waiting beside the old one, then carries on from Booth's copy without the preview checks: they passed the first time.
  - "Some playlists" copies the picked playlists that have no `playlist_import` record, whether or not the copy is still in Booth. With the whole collection, copy exactly what was ticked.
  - `POST /api/playlists/import/rekordbox` first brings in the picked playlists' tracks that aren't in Booth, the way the iTunes route does: add them to `picked` when the choice is `playlists` (or `none`, which becomes `playlists`), then sync. It reads Booth's copy, not the export, so it can't take tracks out; with no copy yet it answers 409 and the panel opens the import dialog. When that added tracks and choices are saved, it also runs `runRekordboxImport` on the copy, so the new tracks get their cues. The copy is what was last imported, so nothing changes on other tracks. If bringing tracks fails, no playlist is copied.
  - Disconnecting leaves the copy and `bring` alone. The playlist picker in Settings lists the copy's playlists; the import dialog lists the export's.

- [ ] **Step 4: Run** the script plus `verify-rekordbox-import.ts`, `verify-rekordbox-playlists.ts`, `bun check`. Expected: all pass.

- [ ] **Step 5: Commit** `feat(rekordbox): an import brings tracks, cues and playlists in order (BOO-341)`.

---

### Task 4: The import dialog and Settings

**Files:**
- Create: `src/lib/stores/rekordboxImport.svelte.ts`
- Modify: `RekordboxImport.svelte`, `RekordboxPanel.svelte`, `PlaylistImportPanel.svelte`, `hub/SourcesCard.svelte`, `hub/SourceModal.svelte`, `src/lib/server/library/hub.ts`, `src/lib/hub.ts`, `src/lib/dev/hubStates.ts`
- Test: `scripts/verify-library-hub.ts`

**Interfaces:**
- Consumes: Task 3's routes.
- Produces: the store `rekordboxImport` with `state: ImportState`, `busy: boolean`, `load()`, `start(req): Promise<boolean>`, `retry()`, following the state every 2 s while busy. `RekordboxImport.svelte` gains `inline?: boolean` (no modal around it) and `firstRun?: boolean` (no "No new tracks").

- [ ] **Step 1: Build the choices**, above the existing two, with this copy:

> **What comes in**
> ◉ *Your whole collection.* Every track comes in, and you can pick playlists to bring along.
> ○ *Only the tracks in some playlists.* You pick them next.
> ○ *No new tracks.* Only update the tracks already in Booth.
>
> Brings in 1,240 new tracks. Files stay where they are.
> 45 tracks' files can't be found, so they won't come in. If they're on a drive, plug it in and import again.
> Not in this export any more: "warmup". If you renamed it, pick it again.
> 12 tracks are no longer in rekordbox and will leave Booth. 3 have stars, 1 has a note. Their files stay where they are.
> This export is older than the last one you imported.
> This looks like a different rekordbox library. ☐ This is the right library

Every line after the count shows only when it applies. For "No new tracks" the count line reads "No tracks will be added."

- [ ] **Step 2: The playlist step.** "Next" opens `PlaylistImportPanel` before the import starts: with `scope` and the saved ones ticked for "some playlists", or with `offer` and `onPick` for the whole collection, where Not now imports without any. "No new tracks" skips it. Import then starts once and the dialog shows the step it's on: "Bringing in 1,240 tracks…", "Bringing in cues and grids…", "Copying playlists…". Closing the dialog doesn't stop it. Remove `onFirstImport` and `offerPlaylists`, which this replaces.

- [ ] **Step 3: Settings.** The hub row's description becomes "tracks, cues and playlists". The panel shows progress or the failure with "Try again", and drops "N rekordbox tracks aren't in Booth" in favour of that count in the dialog. If Import is refused because the export changed, reload the counts and say "The export changed. Check the numbers again." Disconnect gets a line: "Your tracks stay. Cues, grids, tempo and key from rekordbox go." In the panel's playlist picker add: "Tracks that aren't in Booth yet come in too."

- [ ] **Step 4: Check it.** Add hub states for importing and failed, run `bun verify scripts/verify-library-hub.ts` and `bun check`, then look at each state in the dev gallery in light and dark, by keyboard too. Expected: pass, and focus moves into each new step.

- [ ] **Step 5: Commit** `feat(rekordbox): choose the whole collection, some playlists, or no new tracks (BOO-341)`.

---

### Task 5: rekordbox in the first run

**Files:**
- Modify: `src/lib/firstRun.ts`, `src/lib/server/library/firstRun.ts`, `src/routes/api/first-run/+server.ts`, `src/lib/stores/firstRun.svelte.ts`, `firstrun/Choices.svelte`, `ConnectStep.svelte`, `ComingIn.svelte`, `FirstRun.svelte`, `sourceIcons.ts`, `Question.svelte`, `src/lib/dev/firstRunStates.ts`, `src/lib/dev/fakeServer.ts`
- Test: `scripts/verify-first-run.ts`

**Interfaces:**
- Consumes: the store and inline dialog from Task 4, `importStateNow`.
- Produces: `SourceChoice` includes `'rekordbox'`. `FirstRunDeps` gains `rekordbox: ImportState | null` (null when never imported); `connected.other` stays true for a connected export.

- [ ] **Step 1: Write the failing checks:**

```ts
eq(view(emptyDb, { other: true }, 'started').step, 'question', 'an export connected but not imported yet: still the question');
eq(view(emptyDb, { other: true }).step, 'done', 'someone who had rekordbox connected before: not new');
eq(rb({ phase: 'tracks', newTracks: 4 }).sources[0].state, 'working', 'importing');
eq(rb({ phase: 'failed', step: 'interrupted', message: null }).sources[0].problem, 'The import didn’t finish.', 'quit partway');
eq(rb(done).sources[0], { id: 'rekordbox', kind: 'rekordbox', name: 'rekordbox', state: 'done', items: 4, problem: null }, 'in, with its count');
eq(rb(doneWithNone).sources[0].state, 'empty', 'nothing came in');
```

- [ ] **Step 2: Run** `bun verify scripts/verify-first-run.ts`. Expected: the new ones fail.

- [ ] **Step 3: Implement the server side.** `items` is the number of `catalog_entry` rows for `'rekordbox'`, as iTunes counts its own. Its state comes from the job, not the last local sync. `untouched` counts `connected.other` only when no progress is saved yet. A lost export file doesn't change a finished import.

- [ ] **Step 4: Implement the screens.** The card: "rekordbox", "Tracks, cues and playlists", after iTunes. The connect step:

> **Connect rekordbox**
> 1. In rekordbox, choose File > Export Collection in xml format.
> 2. Save it somewhere you'll find it, like Documents.
> 3. Choose that file here.

  with "Use ~/Documents/rekordbox.xml" when the server suggests one, and "Choose file…" through a new `POST /api/setup/rekordbox/choose` → `{ path }`, built like `/api/setup/music/choose`. After that, the inline dialog, then "coming in" as soon as the import has started. "Try again" on its row calls `rekordboxImport.retry()`. Drop rekordbox from the "connect later" line; Bandcamp stays. Check the cards still fit at the window's smallest width.

- [ ] **Step 5: Add gallery states:** before choosing, export not found, not an export, what comes in, picking playlists, importing, done, done with missing files, interrupted. Run the script, `bun check`, and look at each state.

- [ ] **Step 6: Commit** `feat(first-run): start from rekordbox (BOO-341)`.

---

### Task 6: Try it whole, and write it down

**Files:**
- Modify: `docs/CONTEXT.md`, `~/.booth-release-notes.md` (outside the repo)

- [ ] **Step 1: A first run in the sandbox app** (`scripts/sandbox.ts`, after a reset) with a made-up export: rekordbox only, from the first screen to Browse. Then import a newer export with more tracks, then one with fewer, reading the warning. Expected: the spec's "Checking it" list holds, and cues show in the deck.
- [ ] **Step 2: A big library.** Generate 4,500 small files and an export listing them. Expected: Browse and the progress line keep answering within a second during the import. If not, fix it here; BOO-198 lists the known slow spots.
- [ ] **Step 3: Update `docs/CONTEXT.md`:** the rekordbox import, first run, Sources and data model sections, and the intro line calling rekordbox unfinished. Say that both catalogs read a copy Booth keeps, and where rekordbox differs from iTunes and why.
- [ ] **Step 4: Add the release note:** "Start Booth from your rekordbox library: tracks, cues and playlists come in from its export, all of it or only the playlists you pick (BOO-341)."
- [ ] **Step 5: Linear.** Close BOO-341 with a short comment, close BOO-223 if the picker check covers it, file anything left over, and post the project's status update.
- [ ] **Step 6: Commit** `docs: how tracks come in from rekordbox (BOO-341)`.
