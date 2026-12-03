# Library hub — design

> **Status:** agreed in conversation 2026-12-01.
> Linear: project *Migration + library sourcing*. Reshapes BOO-166 (the migration wizard).
> Mockup: `docs/ideas/library-hub/mockup.html` (open in a browser; toggle "New DJ, day one" and Bento/Tabs).

## Why

Where someone stands with Booth is scattered: seven panels stacked under Sources → Local (Bandcamp, rekordbox, analysis, folders, two playlist imports, backup, Booth Cloud), the Needs attention view, the managed/hand-over controls in release details, a backup nudge, an Apple Music banner, and a Discogs-first setup screen that blocks the app for anyone without a Discogs account.

Luke wants one page that answers "what's connected, what needs me, am I backed up, how far along is moving my files", for himself and for new users. The first new user is a DJ friend, this week: iTunes playlists, loose USB-dump folders, an XDJ, no rekordbox, probably no Discogs. He should land on something calm and obvious, not "this is so confusing".

"Wizard" in BOO-166 meant this hub, not a step-by-step flow.

## Goals

- One page, **Your library**, first item in the sidebar, that shows the state of every area at a glance and links to the controls.
- A new user lands here on first run. Nothing blocks the app.
- The migration part ("Your files") can disappear once it's done, without the page rearranging.
- Each section says plainly why it exists.

## Non-goals

- No new migration capability. Batch hand-over, retiring an app and deleting originals stay in their own tickets (BOO-75, BOO-165). The hub only shows them, greyed out.
- No rebuild of the existing panels. They move; they aren't redesigned.
- Phone app unchanged.
- Sticks and the phone stay where they are (sticks have their own sidebar entry).

## Anti-goals

- Dense dashboards: numbers, subtitles and stat boxes everywhere (mockup v1 was rejected for this). Each row is one sentence and at most one action.
- Prodding people into steps they don't need yet. Hand-over isn't offered until it makes sense.
- Alarm where nothing is wrong: badges appear only when something needs the user.

## The page

A bento layout of five cards in two columns. Fixed placement:

| Left column | Right column |
|---|---|
| **Sources** | **Needs attention** |
| **Backups** | **Analysis** |
| | **Your files** (hidden when migration is finished) |

Each card has a title with its own colour and a small icon (Sources blue, stacked disks; Needs attention amber, warning triangle; Backups green, shield; Analysis teal, waveform; Your files purple, folder), a thin coloured top edge, then a quiet "why" callout (dark grey box, muted text, a small ⓘ; not accent-coloured), then one-line rows.

Rows: a status mark (✓ done, ! needs you, → the current step, ○ later, + not connected), one plain sentence with an optional small second line, and at most one action on the right.

### Sources

Why: *Booth reads your music where it already lives. Nothing is moved or changed.*

Every source is listed, connected or not: Apple Music, rekordbox, Discogs, Bandcamp, each folder source, and a final "Add a folder" row.

- **Connected:** name, then "synced 16:05" in small grey text beside it; on the right a **Sync now** button and a **gear**.
- **Not connected:** greyed, with a one-line "what you'd get" (rekordbox: cues, grids and playlists; Discogs: your record collection; Bandcamp: purchases and downloads; folder: downloads, old USB dumps, an external drive) and a **Connect** / **Add** button.
- **The gear opens a modal** for that source, with two tabs: **Settings** (the panel that lives under Sources → Local today, moved as is) and **History** (that source's sync runs, today's sync history view). Connect opens the same modal on its connect step.

### Needs attention

Why: *Things Booth noticed but won't decide for you, like the same song in two places. Nothing is deleted without you.*

One row per kind of finding with a count in tracks ("203 tracks are in both Apple Music and a folder", "9 tracks Apple Music lists aren't on disk"), each linking into the existing Needs attention view. Empty: "Nothing right now", and a link to what's been settled.

### Backups

Why: *Your stars, notes and playlists live in Booth. A copy on another drive keeps them safe if this Mac doesn't make it.*

One row per destination with when it last backed up and **Back up now**. None set up: "No backups set up yet" and **Set up a backup** (opens the backup panel in a modal).

### Analysis

Why: *Booth works out BPM, beat grids and waveforms itself, so your sticks have them without rekordbox.*

Its own card because it's a big deal: for DJs without rekordbox it's what makes their sticks worth having. While running: "Analysing 1,324 of 3,310 files · about 20 minutes left", a progress bar, and the fast-mode switch with its warning about fans and battery. When done: "All N files analysed" and, with rekordbox connected, whose analysis leads. A gear opens today's analysis panel in a modal. Problems (grid model unavailable, an Intel Mac getting waveforms only) show as a ! row.

### Your files

Why: *Booth keeps its own tidy, tagged copies of your files, so your names, stars and dates travel with the music. Apple Music and rekordbox can then play those copies. One release at a time, with undo.*

A line "Booth manages 17 of your 1,515 releases" with a progress bar, then the steps:

1. **Back up first** — shown only while no backup exists.
2. **Let Booth manage your files** — "N releases so far", **Manage more**.
3. **Point Apple Music and rekordbox at Booth's copies** — greyed, "Opens once Booth manages half your library (17 of 758 so far)". Hand-over is the user going back to reconfigure other apps once they trust Booth; worth doing before fully handing off, not something to prod at the start. Once open, it links to managed releases and works one release at a time until batch hand-over exists (BOO-75).
4. **Clear out the old copies** — greyed until BOO-165 exists.

The first step not yet done is the highlighted "current" row. With nothing managed: "Not started. Your files stay where they are until you choose."

**Hidden** when every release is managed and handed over and no originals are waiting; the right column then holds only Needs attention.

### Tab badges

None in the bento layout; the card titles carry them. **Needs attention** shows an amber count (tracks) when non-zero. **Backups** shows an amber **!** when no backup is set up, or when Booth manages files and the last backup is overdue.

## What moves or goes

- **First run:** the Discogs-first setup screen goes. A new user lands on Your library with Sources listing everything to connect; Discogs is optional like the rest. The Apple Music banner in Library goes (Sources replaces it).
- **Sources leave the sidebar.** The panels stacked under Sources → Local move into the source modals (Settings tab): rekordbox's panel and its playlist import into rekordbox's; Apple Music's connect step and playlist import into Apple Music's; each folder's settings into its own; Bandcamp's into Bandcamp's. Sync history moves into each modal's History tab. The per-source track lists those sidebar items open today go too; the library's own source marks cover "where did this come from" (builder's call, flagged for Luke).
- **Booth Cloud** has no source of its own; it becomes a row in the Backups card ("Booth Cloud: your phone, and a copy of your database"), its gear opening today's panel in a modal. Later this row also carries the paid offer to unlock streaming; when that lands, Booth Cloud may outgrow the Backups card.
- **Analysis** gets its own card (above); today's panel opens from its gear.
- **The takeover panel** (sample, carry on, stop) opens in a modal from **Manage more** in Your files.
- **Needs attention** stays a full view; its sidebar entry can stay or go (builder's call), the card links to it.
- **The backup nudge** in the shell points at the Backups card instead of Sources → Local.
- **Release details** keep their own manage and hand-over controls.

## Approaches

1. **A new page built from the existing panels** (chosen). The hub is new; each existing panel moves into a card or a modal mostly unchanged. Fast enough to land before the first DJ's session, and the panels already work.
2. **Rebuild each panel for the hub.** Cleaner long term, but days of work redoing things that already work.
3. **Tabs instead of bento** (mocked, v4–v5). Hides what needs the user behind clicks and leans on badges; each section is small enough to sit side by side.

## Decided by Luke

- Bento, fixed placement as above; Backups stays in the left column.
- Separate sections for Sources, Needs attention, Backups, and migration ("Your files" for now).
- All sources listed, not one "Add" row. Last synced beside the name, a Sync now button and a gear.
- The gear opens a modal.
- The hub replaces the Discogs-first setup.
- Hand-over greyed until half the library is managed.
- Sync history doesn't keep a sidebar item.
- Quiet callouts, colour and an icon per card.
- Analysis is its own card.
- Booth Cloud sits in Backups for now; it will later carry the paid streaming offer.

## How syncing maps onto the rows

Apple Music, rekordbox, folders and Bandcamp are all read by the one local sync (Bandcamp's purchase list is re-fetched on every local sync), so their "synced" times are that sync's, and **Sync now** on any of them runs it. Discogs syncs on its own. With Discogs optional, the screens that need it (search, barcode scan, adding to the collection) say so and offer to connect, instead of the app being blocked.

## Left to the builder

- Exact wording, colours, spacing; the modal component.
- The half-library threshold is a starting value.
- How "N tracks" counts when one track has several findings.
