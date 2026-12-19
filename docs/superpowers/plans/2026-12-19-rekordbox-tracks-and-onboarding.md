# rekordbox Tracks and Onboarding Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Someone whose library lives only in rekordbox can finish the first run with their tracks, cues and playlists in Booth, and import newer exports later (BOO-341).

**Architecture:** An import copies the chosen entries of rekordbox's export into Booth's own saved list (a table). Every local sync feeds that list to the existing file-list machinery as a second catalog, beside Music.app's, so tracks stay without the export being read again. A server-side job runs the steps in order: save the list, sync, bring cues and grids over, copy playlists.

**Tech Stack:** SvelteKit, Svelte 5, TypeScript, Bun, `bun:sqlite`. No new dependencies.

**Spec:** `docs/superpowers/specs/2026-12-19-rekordbox-tracks-and-onboarding-design.md`

## Global Constraints

- Library syncs never read the export. Only an import, its preview and the playlist picker do.
- Nothing an import does removes a track, star, note or someone's own cues.
- Files are read in place. Nothing is written to rekordbox.
- A track is never made for a file that isn't there at import time.
- iTunes' names win over rekordbox's; rekordbox's win over a folder's.
- The app is called "rekordbox" in lower case, and the export step is "File > Export Collection in xml format".
- The repo is public: made-up tracks only in scripts, counts only in docs and commits.
- Check scripts run as `bun verify scripts/<name>.ts`, against temp folders and throwaway databases, never `~/.booth`. Copy the environment set-up at the top of `scripts/verify-itunes-scope.ts`, and set `REKORDBOX_XML_PATH` into the temp folder.
- Work on `main`. Stage files by name; other sessions commit here too. End commits with the attribution line.

## Review Focus

1. Booth quits halfway through a first import: the first run shows it didn't finish and offers "Try again", which completes it with the same choices (Task 3, Task 5).
2. A drive is unplugged when a newer export is imported: its tracks, stars and notes stay (Task 1, Task 2).
3. The export is still being written or cut off: nothing is saved or changed (Task 3).
4. An export from another rekordbox library reuses track numbers: no existing track is moved onto a different song (Task 1).
5. A track someone removed from Booth is in the next export: it stays out and isn't counted as new (Task 1).

## Files

| File | Responsibility |
|---|---|
| `src/lib/server/db/migrations/045_rekordbox_tracks.sql` (next free number if 045 is taken) | The saved list, and what to bring in |
| `src/lib/server/library/playlistScope.ts` (new) | `scopeKeys`, moved from `itunes_scope.ts`, which re-exports it |
| `src/lib/server/library/rekordboxTracks.ts` (new) | Choosing entries, the saved list, recognising moved files |
| `src/lib/server/sources/local/rekordboxCatalog.ts` (new) | The saved list as a `Catalog` |
| `src/lib/server/sources/local/artwork.ts` (new) | `extractArtwork`, moved out of `sync.ts` so both catalogs use it |
| `src/lib/server/library/rekordboxJob.ts` (new) | The import job and its state |
| `src/lib/components/RekordboxImport.svelte`, `RekordboxPanel.svelte`, `PlaylistImportPanel.svelte` | The choices, the picker, progress |
| `src/lib/stores/rekordboxImport.svelte.ts` (new) | Starts and follows the job for both Settings and the first run |
| `src/lib/firstRun.ts`, `src/lib/server/library/firstRun.ts`, `src/lib/components/firstrun/*` | The fourth source |
| `scripts/verify-rekordbox-tracks.ts` (new) | Real syncs on made-up files, Tasks 1 to 3 |

---

### Task 1: What an import brings in, and the saved list

**Files:**
- Create: the migration, `playlistScope.ts`, `rekordboxTracks.ts`, `scripts/verify-rekordbox-tracks.ts`
- Modify: `src/lib/server/cdj/rekordbox-xml.ts`, `src/lib/server/sources/local/itunes_scope.ts`

**Interfaces:**
- Consumes: `readRekordboxPlaylists(xml): SourcePlaylist[]` (entry keys are NFC paths), `trackIdsByPath(db)`, `inTrash(location)`, `readTags(path)`.
- Produces, in `rekordboxTracks.ts`:

```ts
export type Bring = { kind: 'library' } | { kind: 'playlists'; picked: PickedPlaylist[] } | { kind: 'none' };
export interface PickedPlaylist { id: string; name: string } // a folder's id stands for everything under it
export function readBring(db: Database): Bring | null;        // null: never asked
export function saveBring(db: Database, b: Bring): void;

export interface Selection {
  /** Entries to write to the saved list: in the choice with their file there, plus any already on it. */
  keep: RekordboxTrack[];
  /** Entries among `keep` with no Booth track yet. */
  newTracks: number;
  /** Entries in the choice whose file can't be found and that aren't on the list. */
  missingFiles: number;
  /** Picked playlists or folders the export no longer has, by name. */
  gone: string[];
}
export function selectTracks(db: Database, tracks: RekordboxTrack[], playlists: SourcePlaylist[], bring: Bring, opts: { boothRoot: string; exists?: (p: string) => boolean }): Selection;

export interface ListDeps { exists(p: string): boolean; fingerprint(p: string): Promise<string>; readTags(p: string): Promise<FileTags> }
export interface ListPlan { upserts: SavedTrack[]; moves: { id: string; path: string }[] }
/** Reads files, writes nothing. */
export function planList(db: Database, keep: RekordboxTrack[], deps: ListDeps): Promise<ListPlan>;
/** Synchronous, so the caller can put it in a transaction. Returns whether anything changed. */
export function writeList(db: Database, plan: ListPlan): boolean;
export function savedTracks(db: Database): SavedTrack[];
```

`SavedTrack` mirrors the table's columns in camelCase.

- [ ] **Step 1: Write the migration**

```sql
-- Tracks brought in from rekordbox's export (BOO-341). Booth's own list: syncs
-- read this, never the export, so a moved or deleted export changes nothing.
CREATE TABLE rekordbox_track (
  id           TEXT PRIMARY KEY,   -- Booth's, so a moved file keeps its track
  path_key     TEXT NOT NULL UNIQUE, -- NFC
  path         TEXT NOT NULL,
  rekordbox_id TEXT NOT NULL,      -- TrackID: a hint, two libraries can share numbers
  title TEXT, artist TEXT, album TEXT, album_artist TEXT,
  year INTEGER, track_number INTEGER, duration_ms INTEGER,
  genre TEXT, kind TEXT, bit_rate INTEGER, sample_rate INTEGER, comment TEXT,
  date_added   TEXT
);
ALTER TABLE rekordbox_choice ADD COLUMN bring TEXT;      -- library | playlists | none; NULL: never asked
ALTER TABLE rekordbox_choice ADD COLUMN picked TEXT;     -- JSON [{id, name}]
ALTER TABLE rekordbox_choice ADD COLUMN unfinished TEXT; -- JSON of the request while an import runs
```

`rekordbox_choice` holds one row whose cue and grid columns are required, so `saveBring` only updates it: callers run `saveImportChoices` first, in the same transaction.

- [ ] **Step 2: Write the failing checks** in `scripts/verify-rekordbox-tracks.ts`, with an export writer that takes tracks and playlists, and an injected `exists`:

```ts
check('whole collection: every entry with a file', sel({ kind: 'library' }).keep.length === 4 && sel({ kind: 'library' }).missingFiles === 1);
check('some playlists: only their tracks, a folder’s included', names(sel(picked('p:warmup', 'f:gigs'))) === 'Alpha,Bravo');
check('a playlist added to a picked folder later counts', names(selLater(picked('f:gigs'))) === 'Bravo,Delta');
check('none: only entries already on the list', sel({ kind: 'none' }).keep.length === 0 && sel({ kind: 'none' }).newTracks === 0);
check('on the list but out of the playlists: still kept', names(selAfterLeaving).includes('Alpha'));
check('a renamed playlist is named', sel(picked('p:old name')).gone.join() === 'old name');
check('an entry Booth has from a folder isn’t new', selWithFolder.newTracks === 3);
check('one the user removed from Booth isn’t new and isn’t kept', !names(selRemoved).includes('Charlie'));
check('files in the Trash count as missing; files in Booth’s own folder are left to Booth', trashed.missingFiles === 2 && !names(inBooth).includes('Echo'));
check('an entry with no local file is left out and not counted', streaming.keep.length === 4 && streaming.missingFiles === 1);
// the list
check('writing the same export twice changes nothing', (await write(a)) === true && (await write(a)) === false);
check('a smaller export removes nothing', (await write(fewer), savedTracks(db).length === 4));
check('a renamed title updates the saved one', titleOf('Alpha (Dub)'));
check('album artist comes from the file', saved('Alpha').albumArtist === 'Various Artists');
check('a moved file keeps its row id', idAfterMove === idBefore);
check('same TrackID, different audio: not a move', otherLibrary.moves.length === 0);
check('an unplugged drive’s rows stay', savedTracks(db).length === 4);
```

- [ ] **Step 3: Run it.** `bun verify scripts/verify-rekordbox-tracks.ts`. Expected: fails, module not found.

- [ ] **Step 4: Implement.** Extend `RekordboxTrack` and `readRekordboxCollection` with `album`, `year`, `trackNumber`, `durationMs` (TotalTime is seconds), `genre`, `kind`, `bitRate`, `sampleRate`, `comment`. Blank or zero is null, as for the others. Rules the checks don't fully pin:
  - The last entry for a path wins, as in `matchExport`.
  - "Removed from Booth" is an `audio_file` row at that path with `excluded <> 0`.
  - A move: a saved row whose file is gone, whose path the new export no longer lists, and exactly one new entry with the same `rekordbox_id` or the same title and artist (case and NFC ignored). When `audio_file` has a fingerprint for the old path, the new file's must equal it. Without one, require the same `rekordbox_id` and the same title and artist. Several candidates: no move.
  - Fingerprint only move candidates. Read tags only for rows being added, using `audio_file.tags` when there is a row, at most 8 at a time. Unreadable tags leave `album_artist` null.

- [ ] **Step 5: Run** the new script, `scripts/verify-itunes-scope.ts`, `scripts/verify-rekordbox-catalog.ts`, `scripts/verify-rekordbox-import.ts`, and `bun check`. Expected: all pass, 0 errors.

- [ ] **Step 6: Commit** `feat(rekordbox): keep Booth's own list of tracks to bring in (BOO-341)`.

---

### Task 2: The saved list becomes tracks on every sync

**Files:**
- Create: `src/lib/server/sources/local/rekordboxCatalog.ts`, `src/lib/server/sources/local/artwork.ts`
- Modify: `src/lib/server/sources/local/sync.ts`, `src/lib/server/sources/local/localResult.ts`
- Test: `scripts/verify-rekordbox-tracks.ts`

**Interfaces:**
- Consumes: `savedTracks(db)`.
- Produces: `rekordboxCatalog(db: Database): Promise<Catalog | null>` (null when the list is empty), catalog id `'rekordbox'`, `catalogId` = the saved row's `id`. `Catalog` gains `fillFromTags?: boolean`.

- [ ] **Step 1: Write the failing checks**, with real syncs on ffmpeg-made files:

```ts
check('tracks come in with no iTunes and no folders', titles() === 'Alpha,Bravo,Charlie,Delta');
check('deleting the export and syncing removes nothing', titles() === 'Alpha,Bravo,Charlie,Delta');
check('in iTunes and rekordbox: one track, iTunes’ name', count('/Music/a.mp3') === 1 && titleAt('/Music/a.mp3') === 'Alpha (iTunes)');
check('in a folder and rekordbox: one track, rekordbox’s name, same track id', trackIdAfter === trackIdBefore && titleAt('/Music/b.mp3') === 'Bravo (rekordbox)');
check('a folder track keeps the BPM and genre from its tags', localFacet('bpm') === 124 && localFacet('genre') === 'House');
check('a compilation is one release', releasesNamed('Made Up Sampler') === 1);
check('a file that goes missing keeps its track and star, and is a finding', starred('Alpha') && findings('missing') === 1);
check('a file moved in rekordbox keeps its track, star and note', sameTrackAfterMove && starred('Bravo'));
check('date added is rekordbox’s', dateAdded('Charlie').startsWith('2021-03-04'));
check('iTunes stops listing a track rekordbox has: it stays', titles().includes('Alpha'));
```

- [ ] **Step 2: Run it.** Expected: the new checks fail with no tracks.

- [ ] **Step 3: Implement.** Pass `[music?.catalog, rekordbox].filter(...)` to `buildLocalResult`; order gives iTunes' names priority already. Group with `releaseIdForTags`. Title falls back to the file name without its extension. Facets: date added (origin `reported`), genre, kind, bit rate, sample rate, `bandcampHostFrom(comment)`. Not BPM, rating or plays: those are rekordbox facts and come from the cue and grid import, and a `local` BPM would count as a file tag. With `fillFromTags`, `buildLocalResult` adds `bpm`, `rating` and `genre` from the scanned file's tags where the catalog gave none. Don't extend the "library is no longer set" guard in `syncITunesLibrary` to this catalog: it has no setting to lose.

- [ ] **Step 4: Run** the script plus `verify-local-result.ts`, `verify-local-merge.ts`, `verify-folder-sources.ts`, `verify-folders-without-music.ts`, `verify-itunes-scope.ts`, `bun check`. Expected: all pass.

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
export interface ImportRequest { bring: Bring; choices: ImportChoices; /** Playlists to copy, with the whole collection. */ playlists: string[] }
export type ImportState =
  | { phase: 'idle' }
  | { phase: 'tracks' | 'cues' | 'playlists'; newTracks: number }
  | { phase: 'done'; newTracks: number; missingFiles: number; playlists: ImportSummary | null }
  | { phase: 'failed'; step: 'export' | 'tracks' | 'cues' | 'playlists' | 'interrupted'; message: string | null };
export function importStateNow(db: Database): ImportState;
/** Joins a running import rather than starting a second. */
export function startImport(db: Database, path: string, req: ImportRequest, deps?: Partial<ListDeps>): Promise<ImportState>;
export function retryImport(db: Database, path: string): Promise<ImportState>;
```

  - `GET /api/rekordbox/import` adds `bring: Bring`, `hasTracks: boolean`, `state: ImportState`. `bring` is the saved one, else `library` when Booth has no tracks, else `none`.
  - `POST /api/rekordbox/import/preview { bring }` → `{ newTracks, missingFiles, gone }`.
  - `POST /api/rekordbox/import { bring, playlists, grids, cues, cuesGrid }` → 202 with the state, once the export has been read. `{ retry: true }` runs the unfinished one again. `bring.kind === 'playlists'` with none picked → 400.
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
check('a cut-off export changes nothing', cut.phase === 'failed' && cut.step === 'export' && sameDb());
check('a sync that fails leaves the list and choices as they were', failed.step === 'tracks' && savedTracks(db).length === 0 && readBring(db) === null);
check('quit mid-import: reads as interrupted, and retry finishes it', importStateNow(db2).phase === 'failed' && (await retryImport(db2, path)).phase === 'done');
check('importing one more playlist from Settings brings its tracks and joins the picked ones', titles().includes('Delta') && pickedIds().includes('p:extra'));
check('disconnecting keeps the tracks, also after a sync', titles() === before);
```

- [ ] **Step 2: Run it.** Expected: the new checks fail.

- [ ] **Step 3: Implement.** Order: read and select; `planList`; one transaction for `writeList`, choices, `bring` and `unfinished`; `runFreshSync(db, 'local')` only when the list changed; `runRekordboxImport`; playlists; clear `unfinished`. Decisions:
  - If the sync fails, put back the `rekordbox_track` and `rekordbox_choice` rows as they were. A failure after that keeps the tracks and leaves `unfinished` set.
  - `interrupted` is `unfinished` set with no job running in this process. Keep the running job on `globalThis`, like `sync_run.ts` does.
  - "Some playlists" copies the picked playlists that have no `playlist_import` record, whether or not the copy is still in Booth. With the whole collection, copy exactly what was ticked.
  - `POST /api/playlists/import/rekordbox` first brings in the picked playlists' tracks that aren't in Booth, through the same list-then-sync step, and adds them to `picked` when the choice is `playlists`. When that added tracks and choices are saved, it also runs `runRekordboxImport` with them, so the new tracks get their cues. If bringing tracks fails, no playlist is copied.
  - `clearRekordboxFacts` leaves `rekordbox_track` alone.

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

  The last two lines show only when they apply. For "No new tracks" the count line reads "No tracks will be added."

- [ ] **Step 2: The playlist step.** "Next" opens `PlaylistImportPanel` before the import starts: with `scope` and the saved ones ticked for "some playlists", or with `offer` and `onPick` for the whole collection, where Not now imports without any. "No new tracks" skips it. Import then starts once and the dialog shows the step it's on: "Bringing in 1,240 tracks…", "Bringing in cues and grids…", "Copying playlists…". Closing the dialog doesn't stop it. Remove `onFirstImport` and `offerPlaylists`, which this replaces.

- [ ] **Step 3: Settings.** The hub row's description becomes "tracks, cues and playlists". The panel shows progress or the failure with "Try again", and drops "N rekordbox tracks aren't in Booth" in favour of that count in the dialog. Disconnect gets a line: "Your tracks stay. Cues, grids, tempo and key from rekordbox go." In the panel's playlist picker add: "Tracks that aren't in Booth yet come in too."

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

- [ ] **Step 3: Implement the server side.** `items` is the number of rows in `rekordbox_track`. Its state comes from the job, not the last local sync. `untouched` counts `connected.other` only when no progress is saved yet. A lost export file doesn't change a finished import.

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

- [ ] **Step 1: A first run in the sandbox app** (`scripts/sandbox.ts`, after a reset) with a made-up export: rekordbox only, from the first screen to Browse. Then import a newer export with more tracks, then one with fewer. Expected: the spec's "Checking it" list holds, and cues show in the deck.
- [ ] **Step 2: A big library.** Generate 4,500 small files and an export listing them. Expected: Browse and the progress line keep answering within a second during the import. If not, fix it here; BOO-198 lists the known slow spots.
- [ ] **Step 3: Update `docs/CONTEXT.md`:** the rekordbox import, first run, Sources and data model sections, and the intro line calling rekordbox unfinished. Say why syncs read a saved list.
- [ ] **Step 4: Add the release note:** "Start Booth from your rekordbox library: tracks, cues and playlists come in from its export, all of it or only the playlists you pick (BOO-341)."
- [ ] **Step 5: Linear.** Close BOO-341 with a short comment, close BOO-223 if the picker check covers it, file anything left over, and post the project's status update.
- [ ] **Step 6: Commit** `docs: how tracks come in from rekordbox (BOO-341)`.
