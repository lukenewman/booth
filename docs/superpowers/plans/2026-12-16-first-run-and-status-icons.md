# First Run and Status Icons Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Put analysis and needs-attention in the title bar, make Settings a quiet page at the bottom of the rail, then give new DJs a full-window first run that ends in Browse on their own music.

**Architecture:** Milestone 1 lifts the two Settings cards' contents into popovers on a title bar that browsers get too. Milestone 2 adds a first-run view worked out on the server from what's connected, what's in the library and the sync runs. Its screens wrap the existing connect components and replace the desktop shell until the first run is done. One fake server drives the audit gallery and the pretend run through the real screens.

**Tech Stack:** SvelteKit, Svelte 5 runes, TypeScript, bun:sqlite. There is no test runner and none is to be added: logic gets a `scripts/verify-*.ts` script, UI gets `bun check` plus the gallery or a scratchpad CDP script.

**Spec:** `docs/superpowers/specs/2026-12-16-first-run-and-status-icons-design.md`

## Global Constraints

- Work on `main`. Stage files by name, never `git add -A`: other sessions commit here too.
- **BOO-264 is being fixed elsewhere.** Don't edit `src/lib/server/sources/local/**`, `server/library/collate.ts`, `catalogs.ts`, `findings.ts` or the iTunes fixtures. This plan only reads their results.
- Nothing reads the Music folder until a click. `GET /api/setup/music` is safe; `POST` isn't.
- Reuse the connect components and their error handling; don't fork them.
- Release builds must not carry Booth Cloud screens: import `RestoreFlow` only behind the folded literal `LibraryHub.svelte` uses for `BoothCloudCard`.
- Gallery and pretend run: development only, never in a build, and nothing they do reaches the real server.
- No new migration. A migration newer than the deployed Booth Cloud's pauses phone edits, so first-run progress goes in the settings file.
- Phone layout (`MobileShell`) is unchanged.
- UI copy is American English ("Analyze"), with curly apostrophes.
- Public repo: made-up artists in fixtures, no names of people.
- **Don't tag a release between Task 11 and the end of Task 12.** The first run doesn't ship until its audit (BOO-205) is done. If one is needed, revert Task 11's commit first.
- UI checks use a scratch server on a database copy (recipe in `docs/CONTEXT.md`, Booth Cloud testing) or the sandbox app, never the real library.

## Review Focus

1. **Enter or Space on a title-bar icon.** The app-wide shortcuts swallow both keys on focused buttons; the popover should open instead. (Task 2)
2. **A folder added after iTunes has already synced.** It should read as working, not as done or empty from the earlier run. (Task 6)
3. **A sync that fails every time, such as going offline right after connecting.** Continue should still open. (Task 6)
4. **Quitting mid-sync.** The abandoned run never finishes; reopening should resume and reach an answer. (Task 6)
5. **Continuing while music is still arriving.** Browse should fill in by itself, with no reload. (Task 9)

## Decisions made here

- **A failed sync counts as finished** for opening Continue. The spec says "once a sync has finished, even an empty one" and "nobody is trapped"; offline, only this satisfies both.
- **"Analysis can't run" means ffmpeg is missing.** An Intel Mac without beat grids, or a grid model that didn't download, is explained in the popover but doesn't mark the icon, since analysis still runs.
- **Counts arrive in jumps.** A sync writes everything in one go, so the totals refresh every 2 seconds but leap when a source lands. Until then, the row says what's being read.

## File map

| File | Responsibility |
|---|---|
| `src/lib/statusIcons.ts` (new) | What each icon shows, and its spoken label. Pure. |
| `src/lib/stores/analysis.svelte.ts` (new) | Analysis status, failure reasons, time left, polling, saving options |
| `src/lib/stores/statusBar.svelte.ts` (new) | Whether icons show, and which popover is open |
| `src/lib/components/status/` (new) | `StatusIcons`, `AnalysisPopover`, `AttentionPopover` |
| `src/lib/firstRun.ts` (new) | Shared types and pure rules |
| `src/lib/server/library/firstRun.ts` (new) | The view, from database, settings and syncs |
| `src/routes/api/first-run/+server.ts` (new) | GET view, POST finish / dismiss |
| `src/lib/stores/firstRun.svelte.ts` (new) | Client state, polling, refreshing Browse |
| `src/lib/components/firstrun/` (new) | `FirstRun`, `Question`, `ConnectStep`, `ComingIn`, `FirstVisitNote` |
| `src/lib/dev/Gallery.svelte`, `GalleryFrame.svelte` (new) | Notes and highlighting, lifted from the Settings gallery |
| `src/lib/dev/fakeServer.ts`, `firstRunStates.ts` (new) | Made-up answers and states |
| `src/routes/dev/first-run/` (new) | Gallery, its frame, the pretend run |

---

# Milestone 1: status icons and Settings (BOO-318)

Move BOO-318 to In Progress when starting.

### Task 1: What the icons say

**Files:** Create `src/lib/statusIcons.ts`, `src/lib/stores/analysis.svelte.ts`, `scripts/verify-status-icons.ts`.

**Interfaces:**
- Produces, in `statusIcons.ts`:
  - `interface AnalysisStatus`: the fields `AnalysisCard.svelte` declares as `Status` today
  - `interface IconView { tone: 'dim' | 'running' | 'needs'; text: string | null; mark: boolean; spoken: string }`
  - `analysisIcon(s: AnalysisStatus | null): IconView`
  - `attentionIcon(rows: AttentionRow[] | null): IconView`
- Produces, in the store, `analysis`: `status`, `reasons`, `busy`, `going`, `eta: number | null`, `load(): Promise<void>`, `save(change): Promise<void>`, `start(): () => void` (begins polling, returns stop)

- [ ] **Step 1: Write the failing script**

```ts
const base = { total: 0, done: 0, running: 0, mode: 'normal', fastWorkers: 6, scope: 'requested', gridsSupported: true, model: 'ready', analysed: 0, library: 0, failed: 0, ffmpeg: true } as const;
eq(analysisIcon(null), { tone: 'dim', text: null, mark: false, spoken: 'Analysis' }, 'loading');
eq(analysisIcon({ ...base, library: 100 }), { tone: 'dim', text: 'Analyze', mark: false, spoken: 'Analysis: nothing analyzed yet' }, 'carries the word until something is analyzed');
eq(analysisIcon({ ...base, library: 100, analysed: 100 }), { tone: 'dim', text: null, mark: false, spoken: 'Analysis: up to date' }, 'finished');
eq(analysisIcon({ ...base, library: 100, analysed: 40 }), { tone: 'dim', text: null, mark: false, spoken: 'Analysis: idle, 40 of 100 files analyzed' }, 'idle part-way');
eq(analysisIcon({ ...base, library: 100, total: 50, done: 31, running: 1 }), { tone: 'running', text: '62%', mark: false, spoken: 'Analysis: 62% done' }, 'running, before anything counted as analyzed');
eq(analysisIcon({ ...base, library: 1000, analysed: 999, total: 1000, done: 999, running: 1 }).text, '99%', 'never 100% while running');
eq(analysisIcon({ ...base, library: 100, analysed: 98, failed: 2 }), { tone: 'needs', text: null, mark: true, spoken: 'Analysis: 2 files couldn’t be analyzed' }, 'failures mark it');
const both = analysisIcon({ ...base, library: 100, total: 50, done: 31, running: 1, failed: 1 });
eq([both.tone, both.text, both.mark, both.spoken], ['running', '62%', true, 'Analysis: 62% done, 1 file couldn’t be analyzed'], 'percent and mark together');
eq(analysisIcon({ ...base, library: 100, analysed: 10, ffmpeg: false }).spoken, 'Analysis can’t run', 'no ffmpeg');
eq(analysisIcon({ ...base, library: 100, analysed: 10, gridsSupported: false, model: 'unavailable' }).mark, false, 'no beat grids is not a mark');
eq(attentionIcon(null), { tone: 'dim', text: null, mark: false, spoken: 'Needs attention' }, 'attention loading');
eq(attentionIcon([]), { tone: 'dim', text: null, mark: false, spoken: 'Needs attention: nothing right now' }, 'nothing');
eq(attentionIcon([{ kind: 'duplicate', count: 3 }, { kind: 'missing', count: 1 }]), { tone: 'needs', text: '4', mark: false, spoken: 'Needs attention: 4 to look at' }, 'count');
```

- [ ] **Step 2:** Run `bun run verify scripts/verify-status-icons.ts`. Expected: FAIL, module not found.
- [ ] **Step 3: Implement `statusIcons.ts`.** "Running" is `running > 0 && done < total`, the card's rule. Percent is floored and capped at 99.
- [ ] **Step 4: Implement the store** by moving `AnalysisCard.svelte`'s load, save, ETA and timer logic unchanged: every 5 s while running, every 30 s otherwise, reasons fetched only when `failed > 0`. Leave the card using its own copy until Task 3.
- [ ] **Step 5:** Run the script and `bun check`. Expected: all ok, 0 errors.
- [ ] **Step 6:** Commit `feat(status): what the analysis and attention icons show (BOO-318)`.

### Task 2: The title bar and its popovers

**Files:** Create `src/lib/stores/statusBar.svelte.ts` and `src/lib/components/status/{StatusIcons,AnalysisPopover,AttentionPopover}.svelte`. Modify `DesktopTitlebar.svelte`, `DesktopShell.svelte`, `src/routes/+page.svelte`, `src/app.css`.

**Interfaces:**
- Consumes: Task 1's `analysisIcon`, `attentionIcon` and `analysis`
- Produces: `statusBar` with `available: boolean`, `open: 'analysis' | 'attention' | null`, `toggle(which)`, `close()`
- Produces: `DesktopTitlebar` prop `browser?: boolean` (default false)

- [ ] **Step 1: Bar in browsers.** `+page.svelte` renders `<DesktopTitlebar browser />` when the page isn't marked `data-desktop`, isn't mobile and isn't `CLOUD`. While mounted it sets `data-titlebar` on `<html>`, and `app.css` gives that the same 38px `--titlebar-h` as `data-desktop`. In browser mode there is no drag region, no double-click handler and no update polling.
- [ ] **Step 2: Icons.** `StatusIcons` sits at the right end, after the "Restart to Update" callout, and renders only when `statusBar.available`. `DesktopShell` sets that on mount and clears it on unmount, so the phone layout, `/pair`, `/dev` and the first run have no icons. Each is a button with `aria-label` from `spoken`, `aria-haspopup="dialog"` and `aria-expanded`. Buttons and popovers are `-webkit-app-region: no-drag`, and double-clicking them doesn't zoom the window.
- [ ] **Step 3: Keeping current.** `StatusIcons` calls `analysis.start()`, and `hub.load()` every 60 s and on window focus, so background syncs show up. `DesktopShell`'s `AttentionView` `onChanged` also calls `hub.load()`, so settling something lowers the count at once. Closing a modal (`hub.closedCount`) reloads analysis.
- [ ] **Step 4: Analysis popover.** Move the body of `AnalysisCard` in with its wording unchanged: progress, time left, both switches, failures by reason, the ffmpeg and beat-grid rows. The failures row and a gear labelled "Analysis settings" close the popover and call `hub.open('analysis')`, which holds the full failure list and the battery option.
- [ ] **Step 5: Attention popover.** One `HubRow` per kind using `attentionSentence`. Each closes the popover and goes to `{ section: 'library', item: 'attention' }`. Empty shows "Nothing right now" and a "History" link to the same place.
- [ ] **Step 6: Open and close.** One open at a time. A capture-phase `pointerdown` outside closes it; so does Esc from anywhere, handled in capture before the app's Esc, which must not also clear the search box. Opening moves focus into the popover; closing with Esc returns it to the icon. Popovers are `role="dialog"` with a label and `data-card="Analysis"` or `data-card="Needs attention"`. Key presses inside the bar and popovers stop propagating, as in `Modal.svelte`, or the app's Space, Enter and Tab shortcuts cancel them.
- [ ] **Step 7: Check over CDP** at 1400×900 against a scratch server, with real key events (`Input.dispatchKeyEvent`). Assert:
  - focusing each icon and pressing Enter, then Space, toggles its popover
  - Tab moves within the popover and the list doesn't switch lens
  - opening one closes the other; an outside click closes it
  - Esc with text in the search box closes only the popover, and the text stays
  - the content starts 38px down, and at 600px wide there is no bar and no gap
- [ ] **Step 8:** `bun check`, then commit `feat(status): analysis and needs attention in the title bar (BOO-318)`.

### Task 3: A quieter Settings

**Files:** Modify `hub/LibraryHub.svelte`, `hub/HubCard.svelte`, `src/lib/hub.ts`, `Rail.svelte`, `scripts/verify-library-hub.ts`. Delete `hub/AnalysisCard.svelte`, `hub/AttentionCard.svelte`.

**Interfaces:**
- Produces: `HubCardKey = 'sources' | 'backups' | 'cloud' | 'storage'`. `hubLocks` no longer exists.

- [ ] **Step 1:** Delete the `hubLocks` import and its assertions from `verify-library-hub.ts`. Keep the `hasLibrary` ones: the backup reminder still uses it.
- [ ] **Step 2:** Remove the two cards, `hubLocks`, and `HubCard`'s lock markup, styles and `inert`. Columns become Sources on the left; Backups, Booth Cloud, Storage on the right.
- [ ] **Step 3: Rail.** Make `.rail` a flex column: everything else in a scrolling region, then Settings pinned below it with a top border. Drop the attention count and keep the overdue-backup `!`. Remove the special case in `isActive` that lights Settings while the attention list is open.
- [ ] **Step 4:** Run `bun run verify scripts/verify-library-hub.ts` and `bun check`. Expected: all ok, 0 errors. `grep -rn "hubLocks\|AnalysisCard\|AttentionCard" src scripts` finds nothing.
- [ ] **Step 5: Check over CDP** with 60 playlists at 1400×700: Settings' bottom edge is on screen before and after scrolling the rail, and `]` from the last stick or gig reaches Settings.
- [ ] **Step 6:** Commit `feat(settings): Settings at the bottom of the rail, without analysis and attention (BOO-318)`.

### Task 4: The gallery, split and updated

**Files:** Create `src/lib/dev/Gallery.svelte`, `src/lib/dev/GalleryFrame.svelte`. Modify both `src/routes/dev/hub-gallery` pages, `src/lib/dev/{hubStates,copyNotes}.ts`, `src/routes/dev/copy-notes/+server.ts`.

**Interfaces:**
- Produces: `Gallery` props `{ gallery: string; title: string; intro: string; states: { id: string; title: string; shows: string }[]; frameSrc: (id: string) => string }`
- Produces: `GalleryFrame` props `{ id: string; drive?: (root: HTMLElement) => Promise<void>; children: Snippet }`. `drive` runs once after mount.
- Produces: `CopyNote.gallery?: string`, where missing means `'settings'`

- [ ] **Step 1: Lift the shared machinery** (notes, highlights, preview, markers, heights) out of the two pages. The Settings pages keep only their states and fake answers. A note's card comes from the nearest `[data-card]`, else the nearest `section.card` heading, else "Page".
- [ ] **Step 2: Keep each gallery's notes apart.** `PUT /dev/copy-notes?gallery=<name>` replaces only that gallery's notes in the file and keeps the rest. Each gallery shows its own, so the other's notes never appear under "Wording changed". Numbers count across the whole file.
- [ ] **Step 3: States.** Frames draw the title bar above Settings. `HubState` gains `open?: 'analysis' | 'attention'`. Rewrite `shows` text that mentions locks or the removed cards. Cover each icon with its popover open in every state: analysis loading, nothing to analyze, never analyzed, running with and without time left, idle part-way, finished, failures by reason, no ffmpeg, no beat grids, grid model failed; attention loading, empty, one kind, all kinds, all singular. Add `failed` and `ffmpeg` to the fixtures, and answer `/api/analysis/failures`.
- [ ] **Step 4: Check.** Copy `~/.booth-copy-notes.json` aside first and restore it after. At `/dev/hub-gallery`: every state draws, with no console errors. Add a note, reload, and it's still there. Existing notes still attach to their wording.
- [ ] **Step 5:** Commit `chore(dev): gallery covers the status icons, and can be reused (BOO-318)`.

### Task 5: Land milestone 1

- [ ] **Step 1: In the sandbox app** (`bun scripts/sandbox.ts build`, `reset fixture`, `open`): dragging the bar moves the window, the icons click, the popovers work, and double-clicking empty bar still zooms. With an update pending, "Restart to Update" sits left of the icons (fake it by answering `/api/desktop/update` over CDP in a browser).
- [ ] **Step 2:** Run `bun run verify` on `verify-status-icons`, `verify-library-hub`, `verify-browse-nav`, `verify-cloud-feature`. All pass.
- [ ] **Step 3: Update `docs/CONTEXT.md`:** the title bar (browsers too), the Settings section, and delete the first-run locks paragraph.
- [ ] **Step 4:** Add a BOO-318 line to `~/.booth-release-notes.md`. Close BOO-318 with a comment, close BOO-255 if its cards no longer sit side by side (else leave it), and post a status update on "First run + onboarding".
- [ ] **Step 5:** Commit the docs. This is a good point to release.

---

# Milestone 2: the first run (BOO-251, BOO-205)

Move BOO-251 to In Progress when starting.

### Task 6: Where someone is in the first run

**Files:** Create `src/lib/firstRun.ts`, `src/lib/server/library/firstRun.ts`, `src/routes/api/first-run/+server.ts`, `scripts/verify-first-run.ts`. Modify `src/routes/api/restore/start/+server.ts`.

**Interfaces:**
- Produces, in `$lib/firstRun`:

```ts
export type NoteKey = 'browse' | 'gig' | 'stick' | 'settings' | 'intake';
export type SourceChoice = 'itunes' | 'folder' | 'discogs';
export type ArrivalState = 'working' | 'done' | 'empty' | 'offline' | 'failed';
export interface ArrivingSource { id: string; kind: SourceChoice; name: string; state: ArrivalState; items: number; problem: string | null }
export interface FirstRunView {
  step: 'question' | 'coming-in' | 'done';
  releases: number; tracks: number;
  sources: ArrivingSource[];
  canContinue: boolean;
  /** Notes still to show. Always empty for someone set up before this shipped. */
  notes: NoteKey[];
}
export interface ArrivalInput { syncing: boolean; lastRun: { error: string | null } | null; read: boolean; online: boolean | null; items: number }
export function arrivalState(i: ArrivalInput): ArrivalState;
export function canContinue(v: Pick<FirstRunView, 'releases' | 'tracks' | 'sources'>): boolean;
```

- Produces, on the server:

```ts
export interface FirstRunDeps {
  connected: { itunes: boolean; discogs: boolean; other: boolean }; // other: rekordbox or Bandcamp
  syncing: (sourceId: 'local' | 'discogs') => boolean;
  read: (key: 'BOOTH_FIRST_RUN' | 'BOOTH_NOTES_SEEN') => string | undefined;
  write: (key: 'BOOTH_FIRST_RUN' | 'BOOTH_NOTES_SEEN', value: string) => void;
}
export function firstRunView(db: Database, deps: FirstRunDeps): FirstRunView;
export function finishFirstRun(db: Database, deps: FirstRunDeps): boolean; // false when Continue isn't open
export function dismissNote(key: NoteKey, deps: FirstRunDeps): void;
```

**Rules:**
- `BOOTH_FIRST_RUN` is unset, `started`, `done` or `existing`. Unset with anything connected or any release or track becomes `existing`. Unset with neither becomes `started`.
- `started` with nothing connected and an empty library is `question`; otherwise `coming-in`. `done` and `existing` are `done` forever.
- `BOOTH_NOTES_SEEN` is a comma-separated list. `existing` gets no notes.
- `lastRun` is the newest **finished** run of that source.
- `arrivalState`, in order: syncing → working; no finished run → working; error → failed; not read → working; `online === false` → offline; no items → empty; else done.
- `read` is false for a folder whose `folderStatus().online` is null, and true for iTunes and Discogs.
- Items: iTunes counts `catalog_entry` rows with catalog `music`; a folder uses `folderStatus().files`; Discogs counts its release links.

- [ ] **Step 1: Write the failing script** against `:memory:` databases with a `Map` behind `read`/`write`. Assert:

```ts
const v = (over: Partial<ArrivalInput>) => arrivalState({ syncing: false, lastRun: { error: null }, read: true, online: null, items: 5, ...over });
eq(v({}), 'done', 'done');
eq(v({ items: 0 }), 'empty', 'empty');
eq(v({ syncing: true, lastRun: { error: 'x' } }), 'working', 'a retry reads as working');
eq(v({ lastRun: null }), 'working', 'never finished a sync');
eq(v({ read: false, items: 0 }), 'working', 'a folder added after the last sync is still to be read');
eq(v({ lastRun: { error: 'offline' } }), 'failed', 'failed');
eq(v({ online: false, items: 0 }), 'offline', 'drive unplugged');

eq(view(emptyDb, {}).step, 'question', 'fresh install');
eq(saved('BOOTH_FIRST_RUN'), 'started', 'and remembers it started');
eq(view(emptyDb, { discogs: true }, 'started').step, 'coming-in', 'quit after connecting resumes');
eq(view(emptyDb, {}, 'started').step, 'question', 'quit before connecting asks again');
eq(view(emptyDb, { discogs: true }).step, 'done', 'a source but no library before this shipped');
eq(view(emptyDb, { other: true }).step, 'done', 'rekordbox or Bandcamp counts too');
eq(view(libraryDb, {}).step, 'done', 'a library but no source');
eq(view(libraryDb, {}).notes, [], 'no notes for an existing user');
eq(view(emptyDb, {}, 'done').step, 'done', 'disconnecting everything later does not bring it back');
eq(view(emptyDb, {}, 'done').notes, ['browse', 'gig', 'stick', 'settings', 'intake'], 'a new user gets every note');
```

  Also assert:
  - Continue is closed while the only source works and nothing is in. It opens with one track in, with an empty finished sync, and with a failed one.
  - A `sync_run` row with no `finished_at` (Booth quit mid-sync) and nothing in flight is working, not failed.
  - `finishFirstRun` returns false and writes nothing while Continue is closed.
  - Dismissing `gig` twice stores it once and leaves four notes.
- [ ] **Step 2:** Run `bun run verify scripts/verify-first-run.ts`. Expected: FAIL, module not found.
- [ ] **Step 3: Implement both modules.** The server module takes its deps as arguments and imports no `$env`, so the script can load it.
- [ ] **Step 4: Implement the endpoint.** GET returns the view. POST `{ action: 'finish' }` returns the view, or 409 while Continue is closed. POST `{ dismiss: NoteKey }` returns the view, or 400 for an unknown key. Deps come from `env`, `writeSetting` plus `setEnv`, `syncInFlight`, `rekordboxXmlPath()` and `bandcampUsername()`, as in the hub endpoint.
- [ ] **Step 5: Restoring finishes the first run.** `restore/start` also saves `BOOTH_FIRST_RUN=done` once the swap is staged. The settings file isn't part of a backup, so otherwise a restored library would reopen at "coming in".
- [ ] **Step 6:** Run the script and `bun check`. Expected: all ok, 0 errors. Commit `feat(first-run): work out where a new user is (BOO-251)`.

### Task 7: Connect steps say what will happen

**Files:** Modify `MusicLibraryConnect.svelte`, `FolderSourcesPanel.svelte`, `DiscogsConnect.svelte`, `PlaylistImportPanel.svelte`.

**Interfaces:**
- Produces: `FolderSourcesPanel` prop `onAdded?: () => void`, called as soon as a folder is accepted. `onChanged` keeps its 5-second delay.

These edits also improve the same steps in Settings. Wording is a first draft for the audit; the meaning is fixed.

- [ ] **Step 1: iTunes** (BOO-257, BOO-258). Before connecting: "Every track in your library comes in. Playlists are extra: you can pick those next." And: "macOS may ask for access to any folder where your music lives, like Downloads. Booth needs it to play and analyze those files. Allow it." This replaces the two existing "macOS may ask" sentences.
- [ ] **Step 2: Folders** (BOO-258). The same macOS sentence, above the add button.
- [ ] **Step 3: Discogs** (BOO-256). The lede becomes: "Your Discogs collection is what you’ll browse in Booth, and records you add in Booth are added to it on Discogs. Connecting takes a personal access token from your Discogs account: three steps, about a minute."
- [ ] **Step 4: Playlist picker** (BOO-257). Add "Select all" and "Deselect all" above the list. Select all ticks every playlist, smart and previously imported ones included. Add: "Your tracks are already coming in. This only adds the playlists."
- [ ] **Step 5:** `bun check`. In a scratch server on `scripts/fixtures/itunes-tiny.xml`, Select all, then Deselect all: the import button counts every playlist, then is disabled. Commit `feat(connect): say what comes in and why macOS asks (BOO-256, BOO-257, BOO-258)`.

### Task 8: Fake server, question and connect screens, first gallery

**Files:** Create `src/lib/stores/firstRun.svelte.ts`, `components/firstrun/{FirstRun,Question,ConnectStep}.svelte`, `src/lib/dev/{fakeServer,firstRunStates}.ts`, `src/routes/dev/first-run/+page.svelte`, `src/routes/dev/first-run/frame/+page.svelte`, `scripts/verify-fake-server.ts`.

**Interfaces:**
- Consumes: Task 4's `Gallery` and `GalleryFrame`, Task 6's types, Task 7's `onAdded`
- Produces, the store `firstRun`: `view: FirstRunView | null`, `screen: SourceChoice | 'restore' | null` (the connect step that's open), `load()`, `finish()`, `dismiss(key: NoteKey)`, `retry(kind: SourceChoice)`
- Produces, the fake:

```ts
export type Behaviour = 'works' | 'slow' | 'empty' | 'blocked' | 'fails';
export interface FakeOptions { itunes: Behaviour; folder: Behaviour; discogs: Behaviour; view?: FirstRunView; now?: () => number }
/** A stand-in for window.fetch. Never calls the real one: a path it doesn't know is logged and answered {}. */
export function createFakeServer(o: FakeOptions): typeof fetch;
```

**Fake behaviours:** works lands in 2 s; slow in 25 s; empty finishes with nothing; fails connects, then its sync errors. Blocked: iTunes answers `no_permission`, a folder answers the server's "doesn’t exist, or Booth can’t read it" text, and Discogs answers `unreachable`. A given `view` pins `/api/first-run` to it.

- [ ] **Step 1: Write the failing `verify-fake-server.ts`**, with `now` controlled. Replace `globalThis.fetch` with one that throws, then assert: the step goes `question` → `coming-in` → `done` for `works`; `slow` is still working at 20 s; `empty` and `fails` open Continue with 0 tracks; `blocked` leaves the step at `question`; an unknown path answers `{}` without throwing. Run it: FAIL, module not found.
- [ ] **Step 2: Implement the fake.** Derive its view with Task 6's `arrivalState` and `canContinue`, so fake and real agree. Re-run: all ok.
- [ ] **Step 3: Question.** Full window below the title bar; no rail, icons or skip. Headed "Where’s your music?" / "Pick one to start. You can add more next.", with the spec's three cards as real buttons, wrapping on narrow windows. `FirstRun` shows `ConnectStep` when `screen` is set, else the question or "coming in" by `view.step`.
- [ ] **Step 4: Connect step.** Wraps `MusicLibraryConnect`, `FolderSourcesPanel` or `DiscogsConnect` with a Back button and, for iTunes, calls `musicLibrary.load()`, which reads no library. It closes to "coming in" when `musicLibrary.phase` becomes `importing`, on `onAdded`, or on Discogs' `onConnected`. iTunes problems stay on the step, where the component already explains them.
- [ ] **Step 5: Restore link.** In builds with Booth Cloud, a small "Restore from Booth Cloud" under the cards opens `RestoreFlow` through the folded dynamic import, with `connected` true when `/api/cloud/status` says this Mac is detached.
- [ ] **Step 6: First-run gallery** at `/dev/first-run`, `gallery="first-run"`, in the order a new DJ meets the states. Both page files load their contents through `import.meta.env.DEV ? import(…) : null`, so builds drop them. The frame installs the fake before mounting anything. States: the question, with and without the restore link; iTunes before (live and export), looking, importing, and each problem; folder before, choosing, refused; Discogs before, checking, and its three errors. Use `drive` for errors a component holds itself.
- [ ] **Step 7:** Look at every state at both widths. `bun check`, then commit `feat(first-run): the opening question and connect steps, with a gallery (BOO-251, BOO-205)`.

### Task 9: Your music is coming in

**Files:** Create `firstrun/ComingIn.svelte`. Modify `FirstRun.svelte`, `firstRun.svelte.ts`, `DesktopShell.svelte`, `firstRunStates.ts`.

**Interfaces:**
- Produces: `firstRun.follow(): () => void`. It polls while any source is working, every 2 s in the first run and every 5 s after, and calls `hub.sourcesChanged()` when the totals change or a source stops working. Returns stop.

- [ ] **Step 1: The screen.** Headed "Your music is coming in". Track and release totals, then a row per source with a sentence for its state:
  - working: what it's reading, with the found count for iTunes ("Found 12,400 tracks. Importing…")
  - done: what came in
  - empty: "Nothing in here yet", plus another source to try
  - offline: the drive isn't connected
  - failed: "Booth couldn’t finish reading Discogs", the server's message small beneath, and "Try again" (`firstRun.retry`, which POSTs that source's sync)
- [ ] **Step 2: Below the rows.** "Add another source" shows the same three cards, with connected iTunes and Discogs ticked and disabled; folders can be added again. One line: "You can connect rekordbox and Bandcamp later in Settings." Continue follows `view.canContinue` and calls `firstRun.finish()`.
- [ ] **Step 3: Playlists.** When `musicLibrary.phase` is `done` and not failed, show `PlaylistImportPanel` with `offer`. After quitting and reopening, show it without `offer` once iTunes is done. It is never required for Continue.
- [ ] **Step 4: Keep Browse filling.** `DesktopShell` calls `firstRun.follow()` on mount when the view still has a working source, and stops it on unmount. Existing users' views have no reason to poll: `follow` does nothing unless this session left the first run.
- [ ] **Step 5: Gallery states:** one source working, several, slow, one done and one working, empty, failed, drive offline, the playlist picker, and playlists imported.
- [ ] **Step 6: Check over CDP** with the fake at `slow`: press Continue with one source in and another working. When the second lands, Browse asks for its list again without a reload.
- [ ] **Step 7:** `bun check`, then commit `feat(first-run): watch music arrive (BOO-251, BOO-257)`.

### Task 10: Landing in Browse, and first-visit notes

**Files:** Create `firstrun/FirstVisitNote.svelte`. Modify `src/lib/firstRun.ts`, `DesktopShell.svelte`, `verify-first-run.ts`, `firstRunStates.ts`, `fakeServer.ts`.

**Interfaces:**
- Produces: `noteFor(nav: NavValue, isGig: boolean): NoteKey | null`

- [ ] **Step 1: Failing assertions**

```ts
eq(noteFor({ section: 'library', item: 'all' }, false), 'browse', 'browse');
eq(noteFor({ section: 'library', item: 'unvetted' }, false), 'intake', 'unvetted');
eq(noteFor({ section: 'library', item: 'untagged' }, false), 'intake', 'untagged');
eq(noteFor({ section: 'hub', item: 'library' }, false), 'settings', 'settings');
eq(noteFor({ section: 'stick', item: 's1' }, false), 'stick', 'stick');
eq(noteFor({ section: 'playlist', item: 'p1' }, true), 'gig', 'gig');
eq(noteFor({ section: 'playlist', item: 'p1' }, false), null, 'a plain playlist has none');
eq(noteFor({ section: 'library', item: 'attention' }, false), null, 'nor does needs attention');
```

- [ ] **Step 2: Implement,** and show the note at the top of the shell's middle column when `firstRun.view.notes` includes the key. It stays until dismissed, then is gone for good. Browse's is exactly "Drag tracks into a playlist to start a set." First drafts for the rest:
  - gig: "A gig is a set you’re planning. Put records in the crate, then pull tracks from them into your running order."
  - stick: "A stick holds the playlists you take to a club. Choose some, then press Sync."
  - settings: "Where your music comes from and where it’s backed up. Try adding a backup drive."
  - intake: "New records wait here until you’ve listened. Mark one vetted when you’d play it out, then add it to a gig."
- [ ] **Step 3: Gallery states:** landing in Browse, and every note, drawn by the real `DesktopShell`. The fake answers its reads with a small made-up library, no cover URLs, and one playlist, gig and stick. Use its "not sent" log to find paths still missing.
- [ ] **Step 4:** Run `verify-first-run.ts`, `verify-fake-server.ts` and `bun check`. All pass. Commit `feat(first-run): land in Browse, with a note on each first visit (BOO-251, BOO-252)`.

### Task 11: Pretend run, then the real thing

**Files:** Create `src/routes/dev/first-run/try/+page.svelte`. Modify `src/routes/+page.svelte`, `DesktopShell.svelte`, `dev/first-run/frame/+page.svelte`, `scripts/{sandbox,verify-cloud-feature}.ts`.

- [ ] **Step 1: Pretend run** at `/dev/first-run/try`. An iframe of the frame page in clickable mode, from the question through to Browse. Above it, a behaviour picker per source and "Start over"; changing anything reloads the iframe, which resets everything.
- [ ] **Step 2: Prove it's sealed.** Click through every behaviour over CDP with network events on. The only requests are for page files under `/src`, `/node_modules`, `/@*`, `/.svelte-kit` and `/dev`; none go to `/api`.
- [ ] **Step 3: Commit** `chore(dev): pretend first run (BOO-205)`, so the next commit is only the wiring and can be reverted alone.
- [ ] **Step 4: Wire it in.** `+page.svelte`, when not mobile and not `CLOUD`, loads `firstRun` before drawing a shell, then draws `FirstRun` until the step is `done`. If the request fails, draw the normal shell. Install the app-wide shortcuts only once the first run is done: otherwise `d` or `?` act on things that aren't there. Finishing goes to Browse → All. Delete `DesktopShell`'s "first run lands on Your library" block, keeping `hub.afterSync`.
- [ ] **Step 5: Build checks.** In `verify-cloud-feature.ts`, also assert the release build's client has no `data-testid="restore-flow"`, the flagged build does, and neither contains the marker string `booth-dev-first-run`, which `firstRunStates.ts` exports and uses. Run it with `verify-build-inert.ts`. Both pass.
- [ ] **Step 6: Sandbox.** Add `reset first-run`: the fixture's audio, its library export and the loose folder, with nothing connected. Today's `fixture` reset saves the export's path, so it counts as already set up.
- [ ] **Step 7:** `bun check`, then commit `feat(first-run): new users start at the question (BOO-251)`. From here, no release until Task 12 is done.

### Task 12: Check it for real, audit, land

- [ ] **Step 1: In the sandbox app,** rebuilt:

| Start | Check |
|---|---|
| `reset fresh` | No macOS prompt before a click. Connecting iTunes shows the real one; deny it, read the explanation, allow it, try again. |
| `reset folders` | Add only the loose folder and end in Browse. |
| `reset first-run` | Choose the fixture export, bring its playlist, add the folder. Quit and reopen at the question, on a connect step, while importing, and before Continue. |
| `reset fixture` | Already set up: opens Browse, with no first run and no notes. |
| any, finished | Disconnect every source and reopen: no first run. Dismissed notes stay gone after reopening on another port. |

- [ ] **Step 2: Awkward cases:** an empty folder, a refused Discogs token, and offline before and just after connecting. Nobody gets stuck. Don't add or remove records: the sandbox uses a real Discogs account.
- [ ] **Step 3: In a browser** against a scratch server: the first run, both icons, and an existing library that never sees it.
- [ ] **Step 4: The audit (BOO-205) is Luke's.** Hand over `/dev/first-run` and `/dev/first-run/try`, apply the notes, tick them applied, and repeat until the gallery has no open notes.
- [ ] **Step 5: Docs.** In `docs/CONTEXT.md`, replace "First run lands there", and add the first run, its settings keys, the gallery, the pretend run and the new sandbox reset.
- [ ] **Step 6: Linear and release notes.** Add BOO-251 to `~/.booth-release-notes.md`. Close BOO-251, BOO-252, BOO-205, BOO-257 and BOO-258, and BOO-176 (daily launches open Browse). Rewrite BOO-256 to what's left: saying the same where records are added. File "Second user test, with someone new". Post a status update.

## Spec coverage

| Spec | Task |
|---|---|
| Analysis and attention icons, popovers, browser bar, update button | 1, 2 |
| Settings to the bottom, cards and locks gone | 3 |
| Settings gallery updated | 4 |
| Question, connect steps, restore link | 7, 8 |
| Coming in, playlists, retry, Continue | 6, 9 |
| Browse line, first-visit notes | 10 |
| Who sees it, resume, storage | 6, 11 |
| First-run gallery, pretend run | 8–11 |
| Checks, audit, second test | 12 |
