# Library hub — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A **Your library** page, first in the sidebar, with five cards (Sources, Needs attention, Backups, Analysis, Your files) that show where someone stands and open today's panels in modals. A new user lands there; nothing blocks the app without Discogs.

**Architecture:** One new read, `GET /api/library/hub`, answers what no endpoint answers today (which sources are connected, findings per kind counted in tracks, how far the file move has got). Backups and Analysis cards read the existing backup store and `/api/analysis`. The rules that turn those numbers into rows (attention sentences, the Your files steps and when they open, the backup flag, the analysis ETA) are pure functions in one shared module, so a verify script pins them. The page is a new nav section, `hub`, rendered full width like a stick page. Existing panels move into one generic modal unchanged; nothing is rebuilt.

**Tech Stack:** SvelteKit + Svelte 5 runes, bun:sqlite. Verification: house-style `scripts/verify-*.ts` and headless Chrome over raw CDP (see memory "CDP harness for UI verification").

**Spec:** `docs/superpowers/specs/2026-12-01-library-hub-design.md`. Mockup: `docs/ideas/library-hub/mockup.html` (the "Bento" layout; take card colours, icons and row styling from it). Read the spec first; docs/CONTEXT.md's "Takeover"/"Hand-over" paragraph and "Backups" section explain the numbers the Your files and Backups cards show.

**Sizing:** five tasks, about two days of work, aimed at landing before BOO-171 (the first DJ's session this week). Everything the spec lists that a first-time DJ would never meet and that costs real time is deferred to follow-up tickets (end of plan), not dropped.

## Decisions this plan makes (not in the spec)

- **Nav:** a new section `hub` with the single item `library` (`?nav=hub:library`). Not an item under `library`, because the explorer controller loads a list for every `library` item.
- **Landing:** the app opens on the hub when the URL has no `nav` and nothing is connected yet (no Apple Music, rekordbox, folder, Discogs token or Bandcamp user). Luke's daily launches still open the library. One line to change if Luke wants the hub every time; flag it in the commit.
- **Sources leave the sidebar** on desktop only. A desktop URL with `nav=sources:*` is sent to the hub. The phone shell's Sources sheet and `SyncRunHistory` stay as they are (phone unchanged). The per-source track lists go with the sidebar items.
- **Folders:** every folder row's gear and "Add a folder" open one Folders modal holding today's folder panel (which lists and adds all folders). Splitting it per folder is a follow-up.
- **Bandcamp rides the local sync** (the spec's "Bandcamp syncs on its own" is wrong: every local sync re-fetches the purchase list and re-matches it, and page tags are fetched behind it). So its row shows the local sync time, its Sync now runs the local sync, and its History tab shows the `local` runs, like Apple Music, rekordbox and folders.
- **History tab:** the run list is pulled out of `SyncRunHistory` into `SyncRunList`, used by both. Apple Music, rekordbox, folders and Bandcamp show the `local` runs; Discogs shows its own.
- **Discogs "connected" means a token is saved.** The hub also asks `/api/setup/discogs` once in the background (what the old gate did): `invalid_token` turns the row into a `!` row, "Discogs stopped accepting Booth's key" with **Reconnect**; `unreachable` changes nothing.
- **The Discogs connect step** is the token part of the old setup screen, moved into `DiscogsConnect.svelte`; the old screen and its Apple Music step are deleted (Apple Music connect lives in its own modal).
- **Without a Discogs token,** Add → Discogs shows "Connect Discogs to search for records and add them to your collection." with **Connect Discogs**, which opens the Discogs modal. Search, barcode scan and add are all inside that view, so this one gate covers them.
- **Needs attention counts:** duplicate and takeover findings count one per finding; missing and unsupported count distinct files. Rows in the order duplicate, missing, unsupported, takeover, kinds with nothing open left out. Sentences (typographic apostrophes), singular/plural: "N songs are in more than one place", "N tracks aren’t on disk", "N files Booth can’t read", "N releases couldn’t be copied". The amber badge is the sum. The sidebar's Needs attention entry stays.
- **Your files numbers:** releases = distinct releases with at least one local track; managed = releases with a Booth copy (loose tracks not counted); handed over = complete hand-over units; originals waiting = kept originals. Hand-over opens at `managed >= ceil(releases / 2)` (`HANDOVER_SHARE = 0.5`). Hidden when `releases > 0 && managed === releases && handedOver === managed && keptOriginals === 0` (so in practice not before BOO-165).
- **Backup flag** (amber `!` on the card title): no destination, or `managed > 0` and `daysSince >= 7` (the nudge's `STALE_DAYS`) or never backed up.
- **Analysis ETA** is measured on the page: rate from the first and latest progress samples the card has seen (at least 60 s apart), minutes left rounded up; no ETA until then or while paused. Copy: "Analysing 1,324 of 3,310 files · about 20 minutes left".
- **Sync now on the local rows is one button state:** Apple Music, rekordbox, Bandcamp and folders all run the local sync; while it runs, all of them show "Syncing…" and are disabled.
- **Booth Cloud** is a Backups row: "Booth Cloud: your phone, and a copy of your database", gear opens today's cloud panel in a modal (loaded the same guarded way `SyncRunHistory` loads it).

## Global Constraints

- Work on `main`. Commit after each task with "BOO-166" in the subject and the trailer `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Don't push.
- Never touch `~/.booth/booth.db` in tests or scripts. Copy it with `sqlite3 ~/.booth/booth.db ".backup '<scratch>/booth.db'"` (never `cp`: WAL).
- Throwaway servers run on port 5197 with `BOOTH_DB_PATH`, `BOOTH_SETTINGS_PATH`, `BOOTH_BACKUP_PATH`, `BOOTH_RECORDINGS_PATH`, `BOOTH_ANALYSIS_PATH`, `BOOTH_LIBRARY_PATH` pointed into scratch, plus `BOOTH_NO_SYNC=1` and `BOOTH_NO_ANALYSIS=1`. Kill only that server's PID, never a broad pkill (Luke's `bun dev` on 5173 must survive and hot-reloads edited code onto the real DB; this plan adds no migration).
- Run only the verify scripts this plan names (`bun verify scripts/<name>.ts`). Never loop over `scripts/verify-*`. In UI checks, never click Back up now, Manage more → start, Sync now against real sources, or anything in Add → Discogs that writes.
- No new npm dependencies. No migration.
- Laptop only. `MobileShell`, the cloud build and `SyncRunHistory`'s panels are unchanged. `bun check` and `bun run check:cloud` both pass after every task.
- "Why" callout copy, verbatim from the spec:
  - Sources: "Booth reads your music where it already lives. Nothing is moved or changed."
  - Needs attention: "Things Booth noticed but won't decide for you, like the same song in two places. Nothing is deleted without you."
  - Backups: "Your stars, notes and playlists live in Booth. A copy on another drive keeps them safe if this Mac doesn't make it."
  - Analysis: "Booth works out BPM, beat grids and waveforms itself, so your sticks have them without rekordbox."
  - Your files: "Booth keeps its own tidy, tagged copies of your files, so your names, stars and dates travel with the music. Apple Music and rekordbox can then play those copies. One release at a time, with undo."
- Not-connected lines, verbatim: rekordbox "cues, grids and playlists"; Discogs "your record collection"; Bandcamp "purchases and downloads"; folder "downloads, old USB dumps, an external drive".
- Anti-goals are requirements: each row is one sentence (plus an optional small second line) and at most one action; badges only when something needs the user; no stat boxes.
- UI copy plain, sentence case, no exclamation marks, no file paths or ids.

## Review Focus

- **Day one, nothing configured** (empty database, no settings file): the app opens on the hub with no error toast, Sources lists all four sources plus "Add a folder" as not connected, Needs attention says "Nothing right now", Backups says "No backups set up yet", Analysis says there's nothing to analyse yet, Your files says "Not started. Your files stay where they are until you choose.", and Add → Discogs shows the connect state. Test in Task 5 (fresh scratch server).
- **An empty or tiny library in Your files:** 0 releases gives "Not started", no NaN or "0 of 0" bar, and the hand-over step greyed with a sensible count (1 release → opens at 1). Test in Task 1.
- **A folder source whose drive is unplugged:** its row reads "not connected right now" as its small line (no `!`, no alarm), and Sync now on the other rows still works. Test in Task 1 (online passes through) and Task 5 (row copy).
- **A revoked Discogs token:** the app isn't blocked; the Discogs row shows `!` and Reconnect, which opens the modal on the connect step. Offline (`unreachable`) shows nothing alarming. Test in Task 5 with a bogus token in the scratch settings file (expect `unreachable` or `invalid_token`; assert the matching row).
- **Clicking Sync now twice, or on two local rows:** one sync runs; every local row shows "Syncing…" until it ends, then the synced time updates. Test in Task 3 step (CDP, against the scratch server's fixture folder).

---

### Task 1: The hub summary and its rules

**Files:**
- Create: `src/lib/hub.ts` (pure, shared by server and page; no imports from `$lib/server`)
- Create: `src/lib/server/library/hub.ts`
- Create: `src/routes/api/library/hub/+server.ts`
- Test: `scripts/verify-library-hub.ts`

**Interfaces:**
- Produces (in `src/lib/hub.ts`):
  - `type AttentionKind = 'duplicate' | 'missing' | 'unsupported' | 'takeover'`
  - `interface AttentionRow { kind: AttentionKind; count: number }`
  - `interface FilesState { releases: number; managed: number; handedOver: number; keptOriginals: number }`
  - `interface HubSummary { sources: { appleMusic: boolean; rekordbox: boolean; discogs: { connected: boolean; lastSyncedAt: string | null }; bandcamp: boolean; folders: { id: string; path: string; online: boolean | null }[]; localLastSyncedAt: string | null; anyConnected: boolean }; attention: AttentionRow[]; files: FilesState }`
  - `HANDOVER_SHARE = 0.5`, `BACKUP_STALE_DAYS = 7`
  - `attentionSentence(row: AttentionRow): string`
  - `attentionTotal(rows: AttentionRow[]): number`
  - `type StepKey = 'backup' | 'manage' | 'handover' | 'clear'`
  - `interface FilesStep { key: StepKey; mark: 'done' | 'current' | 'later'; locked: boolean; note: string }`
  - `filesSteps(files: FilesState, hasBackup: boolean): FilesStep[]`
  - `filesHidden(files: FilesState): boolean`
  - `handoverOpensAt(files: FilesState): number`
  - `backupNeedsYou(b: { destinations: number; daysSince: number | null; lastBackupAt: string | null } | null, managed: number): boolean`
  - `analysisEtaMinutes(first: { at: number; done: number } | null, latest: { at: number; done: number; total: number }): number | null`
- Produces (server): `libraryHub(db: Database, settings: { itunesXml: string | null; rekordboxXml: string | null; discogsToken: boolean; bandcampUser: string | null }): HubSummary`; `GET /api/library/hub` → `HubSummary`, reading settings from `env` / `rekordboxXmlPath()` / `bandcampUsername()`.

- [ ] **Step 1: Write the failing test** `scripts/verify-library-hub.ts`, same `assert` helper and in-memory setup as `scripts/verify-deck-cues-store.ts` (`runMigrations`, `collate(db, 'local', …)` with three releases and one loose track, then direct inserts into `audio_file`, `finding`, `handover_file`, `source_state`, folder sources via `addFolderSource` or a direct insert). Assertions:

```ts
// Pure rules
assert(attentionSentence({ kind: 'duplicate', count: 203 }) === '203 songs are in more than one place', 'duplicate sentence');
assert(attentionSentence({ kind: 'missing', count: 1 }) === '1 track isn’t on disk', 'singular');
assert(attentionTotal([{ kind: 'duplicate', count: 2 }, { kind: 'missing', count: 9 }]) === 11, 'badge sums rows');

const none = { releases: 0, managed: 0, handedOver: 0, keptOriginals: 0 };
assert(filesSteps(none, false)[0].key === 'backup' && filesSteps(none, false)[0].mark === 'current', 'back up first while no backup');
assert(filesSteps(none, true).every((s) => s.key !== 'backup'), 'backup step gone once one exists');
assert(filesSteps(none, true)[0].key === 'manage' && filesSteps(none, true)[0].mark === 'current', 'manage is current with nothing managed');
assert(!filesSteps(none, true).some((s) => /NaN|undefined/.test(s.note)), 'no NaN with 0 releases');
const some = { releases: 1515, managed: 17, handedOver: 0, keptOriginals: 0 };
assert(handoverOpensAt(some) === 758, 'half, rounded up');
const ho = filesSteps(some, true).find((s) => s.key === 'handover')!;
assert(ho.locked && ho.note === 'Opens once Booth manages half your library (17 of 758 so far)', 'hand-over greyed with count');
assert(!filesSteps({ ...some, managed: 758 }, true).find((s) => s.key === 'handover')!.locked, 'opens at half');
assert(filesSteps(some, true).find((s) => s.key === 'clear')!.locked, 'clear-out always locked (BOO-165)');
assert(handoverOpensAt({ ...none, releases: 1 }) === 1, 'one release opens at one');
assert(!filesHidden(some) && !filesHidden(none), 'shown while not finished or not started');
assert(filesHidden({ releases: 3, managed: 3, handedOver: 3, keptOriginals: 0 }), 'hidden when all managed, handed over, nothing waiting');
assert(!filesHidden({ releases: 3, managed: 3, handedOver: 3, keptOriginals: 5 }), 'kept originals keep it shown');

assert(backupNeedsYou({ destinations: 0, daysSince: null, lastBackupAt: null }, 0), 'no destination flags');
assert(!backupNeedsYou({ destinations: 1, daysSince: 30, lastBackupAt: 'x' }, 0), 'stale is fine while Booth manages nothing');
assert(backupNeedsYou({ destinations: 1, daysSince: 7, lastBackupAt: 'x' }, 4), 'stale flags once Booth manages files');
assert(backupNeedsYou({ destinations: 1, daysSince: null, lastBackupAt: null }, 4), 'never backed up flags once managing');

assert(analysisEtaMinutes(null, { at: 0, done: 10, total: 100 }) === null, 'no ETA from one sample');
assert(analysisEtaMinutes({ at: 0, done: 0 }, { at: 30_000, done: 50, total: 100 }) === null, 'no ETA under 60 s');
assert(analysisEtaMinutes({ at: 0, done: 0 }, { at: 60_000, done: 10, total: 100 }) === 9, '10/min, 90 left → 9');
assert(analysisEtaMinutes({ at: 0, done: 5 }, { at: 120_000, done: 5, total: 100 }) === null, 'no progress → no ETA');

// Server summary on the fixture
const s = libraryHub(db, { itunesXml: '/x/Library.xml', rekordboxXml: null, discogsToken: false, bandcampUser: null });
assert(s.sources.appleMusic && !s.sources.rekordbox && !s.sources.discogs.connected, 'connection flags from settings');
assert(s.sources.anyConnected, 'apple music counts as connected');
assert(!libraryHub(emptyDb, { itunesXml: null, rekordboxXml: null, discogsToken: false, bandcampUser: null }).sources.anyConnected, 'empty install: nothing connected');
assert(s.sources.folders.find((f) => f.id === offlineId)?.online === false, 'offline folder passes through');
assert(s.sources.localLastSyncedAt === '2026-12-01T16:05:00.000Z', 'local sync time from source_state');
// Fixture findings: 2 duplicate findings over 5 files, 3 missing over 3 files, 1 takeover; one settled missing finding ignored.
assert(JSON.stringify(s.attention) === JSON.stringify([{ kind: 'duplicate', count: 2 }, { kind: 'missing', count: 3 }, { kind: 'takeover', count: 1 }]), 'attention per kind, open only, empty kinds omitted');
// Fixture: 3 releases with local tracks, 1 with a copy_of row, 1 complete hand-over unit, 2 kept originals, 1 loose managed track.
assert(JSON.stringify(s.files) === JSON.stringify({ releases: 3, managed: 1, handedOver: 1, keptOriginals: 2 }), 'files state; loose track not counted');
```

- [ ] **Step 2: Run it to verify it fails**

Run: `bun verify scripts/verify-library-hub.ts`
Expected: FAIL to import `../src/lib/hub`.

- [ ] **Step 3: Implement the pure rules in `src/lib/hub.ts`** (signatures above). Step notes: manage "N releases so far" (or "Not started. Your files stay where they are until you choose." at 0); handover open note "One release at a time from its details"; clear note "Comes later". The first unlocked step not done is `current`; `backup` is done when it's absent, `manage` is never done while `managed < releases`.

- [ ] **Step 4: Implement `libraryHub` and the route.** Counts per the "Your files numbers" and "Needs attention counts" decisions; folders from `folderStatus(db)` with paths through `tildePath`; Discogs sync time from `source_state` row `discogs`. `anyConnected` = any of Apple Music, rekordbox, a folder, Discogs token, Bandcamp user. The route calls `runMigrations(db)` like the takeover route.

- [ ] **Step 5: Run it to verify it passes**

Run: `bun verify scripts/verify-library-hub.ts && bun check`
Expected: `all ok`; check reports 0 errors.

- [ ] **Step 6: Commit** — `feat(hub): library hub summary and its rules (BOO-166)`

---

### Task 2: The modal and the source modals

**Files:**
- Create: `src/lib/components/Modal.svelte`
- Create: `src/lib/components/SyncRunList.svelte` (the run list, moved out of `SyncRunHistory.svelte`)
- Modify: `src/lib/components/SyncRunHistory.svelte` (renders panels as today, then `<SyncRunList>`)
- Create: `src/lib/components/DiscogsConnect.svelte` (the token steps from `DiscogsOnboarding.svelte`)
- Create: `src/lib/components/hub/SourceModal.svelte`
- Create: `src/lib/stores/hub.svelte.ts`

**Interfaces:**
- Consumes: `HubSummary` from Task 1.
- Produces:
  - `Modal.svelte` props `{ title: string; onClose: () => void; children: Snippet; tabs?: { id: string; label: string }[]; tab?: string (bindable) }`. Native `<dialog>` opened with `showModal()`, Esc and backdrop click close, focus returns to the opener. Keyboard shortcuts must not fire while it's open (stop propagation of keydown inside it).
  - `SyncRunList.svelte` props `{ sourceId: string; syncing?: boolean; reloadKey?: number }` — everything `SyncRunHistory` does below its header today (load, poll, rows).
  - `DiscogsConnect.svelte` props `{ reason?: 'no_token' | 'invalid_token'; onConnected: (username: string) => void }`.
  - `type HubSourceKey = 'apple-music' | 'rekordbox' | 'discogs' | 'bandcamp' | 'folders' | 'backup' | 'cloud' | 'analysis' | 'takeover'`
  - `hub` store: `summary: HubSummary | null`, `discogsProblem: 'invalid_token' | null`, `syncing: 'local' | 'discogs' | null`, `modal: { key: HubSourceKey; tab: 'settings' | 'history' } | null`, `load(): Promise<void>`, `checkDiscogs(): Promise<void>`, `sync(which: 'local' | 'discogs'): Promise<void>` (no-op while `syncing` is set), `open(key, tab = 'settings')`, `close()` (reloads the summary and the backup store).
  - `SourceModal.svelte` reads `hub.modal` and renders, inside `Modal`:
    - apple-music: Settings = `MusicLibraryConnect` when not connected, then `PlaylistImportPanel`; History = `SyncRunList sourceId="local"`
    - rekordbox: `RekordboxPanel` + `PlaylistImportPanel source="rekordbox" app="rekordbox"`; History `local`
    - discogs: `DiscogsConnect` when no token or `discogsProblem`, else "Connected" with a Replace key link that shows `DiscogsConnect`; History `discogs`
    - bandcamp: `BandcampPanel`; History `local`
    - folders: `FolderSourcesPanel`; History `local`
    - backup: `BackupPanel`; cloud: the cloud panel (guarded import, as in `SyncRunHistory`); analysis: `AnalysisPanel`; takeover: `TakeoverPanel` — no tabs
- Deletes nothing yet (Task 4 removes the old screens).

- [ ] **Step 1: Pull the run list out.** Move the run list into `SyncRunList`; `SyncRunHistory` keeps its header and panel line and renders `<SyncRunList {sourceId} {syncing} {reloadKey} />`. Run `bun check`; expected 0 errors.
- [ ] **Step 2: Build `Modal`, `DiscogsConnect`, the `hub` store and `SourceModal`** per the interfaces. Mount `<SourceModal />` once in `DesktopShell`.
- [ ] **Step 3: Verify over CDP on the scratch server** (port 5197, scratch DB copy): from the page, `import()` the hub store (newest module URL, see the CDP memory) and call `hub.open(key)` for each key. For each: the dialog is open, its title names the source, the expected panel's heading is inside it, Esc closes it, and the phone shell (390×844) still shows the panels in its Sources sheet. Expected: 9/9 open and close, phone unchanged.
- [ ] **Step 4: Commit** — `feat(hub): one modal for source settings and history (BOO-166)`

---

### Task 3: The Your library page

**Files:**
- Create: `src/lib/components/hub/LibraryHub.svelte` (layout + callout and row snippets)
- Create: `src/lib/components/hub/SourcesCard.svelte`, `AttentionCard.svelte`, `BackupsCard.svelte`, `AnalysisCard.svelte`, `FilesCard.svelte`
- Modify: `src/lib/stores/explorerState.svelte.ts` (`NavSection` gains `'hub'`; `parseNav` accepts it)
- Modify: `src/lib/stores/explorerController.svelte.ts` (`isHubView`; skip list/detail loads for `hub` wherever `stick` is skipped)
- Modify: `src/lib/components/Rail.svelte` ("Your library" as the first `button.item`, above Library, with the Needs attention count and backup `!` as small badges only when non-zero/flagged)
- Modify: `src/lib/components/DesktopShell.svelte` (render `LibraryHub` full width, no right pane, like the stick page)

**Interfaces:**
- Consumes: everything in `src/lib/hub.ts` (Task 1); `hub` store and `SourceModal` keys (Task 2); `backup` store (`status`, `start()`); `/api/analysis` GET/POST (`mode`).
- Produces: `LibraryHub.svelte` (no props); `isHubView` on the controller.

Card rules (layout, colours and icons from the mockup's Bento view; rows are mark + sentence + optional small line + at most one action):

- **Sources:** rows in order Apple Music, rekordbox, Discogs, Bandcamp, each folder (name = folder's last path part), "Add a folder". Connected: name, small grey "synced 16:05" (today) or "synced 28 Nov", **Sync now** + gear (`hub.open(key)`). Not connected: greyed, the verbatim "what you'd get" line, **Connect** (`hub.open(key)`; "Add" for the folder row). Offline folder: small line "not connected right now". Discogs with `discogsProblem`: `!` row, "Discogs stopped accepting Booth's key", **Reconnect**.
- **Needs attention:** one row per `attention` entry, `attentionSentence`, whole row links to the Needs attention view. Empty: "Nothing right now" and a "See what's been settled" link to the same view. Title badge: amber `attentionTotal` when > 0.
- **Backups:** one row per destination: drive name (`destinationLabel`), small line "backed up 2 days ago" / "never", **Back up now** (disabled with small line "drive not connected" when offline). None: "No backups set up yet", **Set up a backup** (`hub.open('backup')`). Then the Booth Cloud row with gear (`hub.open('cloud')`). Title `!` when `backupNeedsYou(…, files.managed)`.
- **Analysis:** polls `/api/analysis` every 5 s while running. Running: "Analysing X of Y files · about N minutes left" (ETA via `analysisEtaMinutes`, omitted when null), progress bar, a Fast mode switch with "Uses more power: fans may spin up and the battery drains faster." Done: "All N files analysed", small line "rekordbox's analysis leads" / "Booth's analysis leads" when rekordbox is connected. Problems as `!` rows: model unavailable ("Beat grids aren't available on this Mac yet"), `gridsSupported === false` ("This Mac gets waveforms and BPM, not beat grids"). Library 0: "Nothing to analyse yet". Gear → `hub.open('analysis')`.
- **Your files:** hidden when `filesHidden`. "Booth manages M of your R releases" with a bar (no bar when R = 0), then `filesSteps(files, destinations > 0)`: backup step's action **Set up a backup**; manage step's **Manage more** (`hub.open('takeover')`); hand-over step locked/greyed with its note, or when open a link to the library filtered to managed releases if one exists, else just the note; clear step greyed.
- **Placement:** two columns, left Sources then Backups, right Needs attention, Analysis, Your files. One column under 900 px wide.

- [ ] **Step 1: Wire the nav and rail.** `?nav=hub:library` renders an empty `LibraryHub`; the rail item is first and `navRailNext/Prev` reach it. `bun check` 0 errors.
- [ ] **Step 2: Build the five cards** per the rules above; `LibraryHub` calls `hub.load()` and `hub.checkDiscogs()` on mount and `backup.load()`.
- [ ] **Step 3: Verify over CDP on the scratch server with the DB copy** (1400×900): snapshot the hub as JSON (card titles in order, each row's mark + sentence + action label, badges). Expected: five cards in the fixed placement (four if Your files is hidden), Apple Music / rekordbox / folder rows connected with synced times matching `/api/library/hub`, attention rows matching its `attention`, Your files numbers matching its `files`. Then the Review Focus double-sync check: scratch server with one fixture folder source (a scratch folder with two tagged mp3s from `scripts/fixtures`), click Sync now on Apple Music then rekordbox within 200 ms; expected: one new `local` run in `/api/sources/local/runs`, every local row showed "Syncing…", then a new synced time. Screenshot both widths for Luke.
- [ ] **Step 4: Commit** — `feat(hub): Your library page with five cards (BOO-166)`

---

### Task 4: What moves or goes

**Files:**
- Modify: `src/routes/+page.svelte` (drop the Discogs setup probe and `DiscogsOnboarding`)
- Delete: `src/lib/components/DiscogsOnboarding.svelte`, `src/lib/components/MusicLibraryBanner.svelte`
- Modify: `src/lib/components/DesktopShell.svelte` (no `MusicLibraryBanner`/`musicOffer`; no Sources branch: `SyncRunHistory` in the right pane and the toolbar sync chip for sources go; a desktop `nav.section === 'sources'` is replaced with `hub:library`; first-run landing; Add → Discogs without a token shows the connect empty state)
- Modify: `src/lib/components/Rail.svelte` (Sources section removed)
- Modify: `src/lib/components/BackupNudge.svelte` (both buttons go to `{ section: 'hub', item: 'library' }`)
- Modify: `src/lib/stores/musicLibrary.svelte.ts`, `src/lib/stores/backup.svelte.ts`, `src/lib/components/AnalysisPanel.svelte` doc comments that say "Sources → Local"

**Interfaces:**
- Consumes: `hub.summary.sources.anyConnected` and `discogs.connected`, `hub.open('discogs')`.

- [ ] **Step 1: Remove the gate and banner; reroute.** Landing rule: on mount, if `location.search` has no `nav` and, once `hub.load()` lands, `!anyConnected`, `setNav({ section: 'hub', item: 'library' })`. Add view: when `!hub.summary?.sources.discogs.connected`, render `EmptyState` with the copy from the decisions and a **Connect Discogs** button (`hub.open('discogs')`) instead of the toolbar, scanner and results.
- [ ] **Step 2: Check nothing else imports the deleted files.** Run: `grep -rn "DiscogsOnboarding\|MusicLibraryBanner" src` — expected: no output. Then `bun check && bun run check:cloud` — expected 0 errors.
- [ ] **Step 3: Verify over CDP on the scratch server with the DB copy:** `/` opens the library (things are connected); `/?nav=sources:local` lands on the hub; the rail has no Sources section; the library shows no Apple Music banner; the backup nudge's button goes to the hub. Expected: 5/5.
- [ ] **Step 4: Commit** — `feat(hub): hub replaces Discogs setup, Sources sidebar and Apple Music banner (BOO-166)`

---

### Task 5: A new DJ's day one, docs and Linear

**Files:**
- Modify: `docs/CONTEXT.md` (a short "Library hub" section: the page and its nav, what `/api/library/hub` counts and why, the landing rule, Sources leaving the desktop sidebar, Discogs optional with the Add-view gate, where each old panel now opens; update any "Sources → Local" mentions that describe where a panel lives)

- [ ] **Step 1: Fresh-install check over CDP.** Scratch server on an empty scratch DB and an empty scratch settings file (no `ITUNES_XML_PATH`, no Discogs token). Assert every line of the first Review Focus item, and that the console has no errors. Then: open Apple Music's Connect (modal opens on the connect step, `MusicLibraryConnect` visible; don't connect), "Add a folder" (Folders modal), Set up a backup (backup panel). Screenshot the hub for Luke.
- [ ] **Step 2: Revoked token check.** Restart the scratch server with `DISCOGS_TOKEN=aaaaaaaaaaaaaaaaaaaaaaaa` in the scratch settings file. Expected: the app is not blocked; `/api/setup/discogs` answers `invalid_token` → Discogs row is the `!` Reconnect row, which opens the modal on `DiscogsConnect`; or `unreachable` (offline) → the row reads connected with no `!`. Record which one you saw.
- [ ] **Step 3: Offline folder row.** On the fresh server, add a folder source in scratch, sync, then rename the folder away and sync again. Expected: its row's small line reads "not connected right now", no `!`.
- [ ] **Step 4: Update `docs/CONTEXT.md`** per the file note. Commit — `docs(context): library hub (BOO-166)`.
- [ ] **Step 5: Linear** (workspace booth; check `get_workspace`). BOO-166 → Done with a short comment naming the commits and what landed. File the follow-ups below as short tickets in *Migration + library sourcing*, linked to BOO-166. Post or edit today's project status update. Tell Luke: the landing rule (hub only on first run), the Sources sidebar and per-source lists are gone on desktop, and the screenshots.

## Deferred to follow-up tickets (file in Task 5)

- One modal per folder instead of one Folders modal for all of them.
- Your files' hand-over step linking to a "managed releases" list, if the library has no such filter yet.
- Decide whether the hub should open on every launch, not only the first (Luke's call after the first DJ's session).
- Remove the now-unreachable desktop Sources code paths in the explorer controller once the phone shell's Sources sheet is reworked.
