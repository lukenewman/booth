# First run and status icons

Status: approved 2026-12-16; the audit section was added the same day at the user's request. Linear: project "First run + onboarding", BOO-251, BOO-318.

Items marked **(call)** were filled in while writing this up, not discussed. Check those first.

## Why

In the first user test, a new DJ landed on the Settings page and found it overwhelming. Dimming the cards that weren't useful yet didn't help. They wandered off, and found Discogs by accident without realising it powered the collection they were browsing.

A new DJ should open Booth, say where their music is, and end up looking at it.

## Goals

- The first launch asks one question at a time, with nothing else on screen.
- It ends in Browse, on their own music.
- Analysis and Needs attention are visible from anywhere, and leave Settings.
- Settings becomes a quiet place at the bottom of the rail: sources, backups, storage.

## Not goals

- A tour of the app, or a required first playlist.
- Redesigning the remaining Settings cards (BOO-254, BOO-255), or renaming Gigs (BOO-276).
- The phone layout, or the full Needs attention list.
- Changing daily launches: they still open Browse. This settles BOO-176.

It has failed if someone can get stuck in the first run, or if an existing user ever sees it.

## Approaches

**Where the icons live**

| Option | Trade-off |
|---|---|
| **Title bar (picked)** | Always visible, with room for progress. Needs an equivalent in a browser, which has no Booth title bar. |
| Toolbar above the lists | Closest to the content, but missing on playlists, sticks and Settings. |
| Bottom of the rail | Always visible, but cramped for progress and popovers. |

**What the first run is**

| Option | Trade-off |
|---|---|
| **Its own full-window screens (picked)** | Nothing to wander into. New screens to build, though the connect steps are reused. |
| A simpler Settings page | Least work, but a version of this is what the test showed failing. |
| A tour over the real app | Shows more, but teaches features before there's music to use them on. |

**Where it ends:** Browse was picked over a first playlist (not clearly a goal) and Settings (the page that lost the tester). The cost is that analysis and backups are easier to miss; the Analysis icon and the existing backup reminder cover that.

## Part 1: status icons and Settings

Ships first, so the first run lands people in the finished layout.

```
● ● ●                booth                 ◔ 62%   ⚠ 4
┌──────────┬───────────────────────────────────────────┐
│ Browse   │                                           │
│ Intake   │                                           │
│ Playlists│                                           │
│ Gigs     │                                           │
│ Sticks   │                                           │
│          │                                           │
│ Settings │                                           │
└──────────┴───────────────────────────────────────────┘
```

**Analysis icon**
- Dim when idle or finished. Shows percent while running. Shows a mark when files failed or analysis can't run.
- Until anything has been analyzed, it carries the word "Analyze" so it can be found. **(call)**
- Its popover holds what the card holds today: progress, time left, "Analyze the whole library", "Analyze faster", and failures by reason. The full failure list opens from there.

**Needs attention icon**
- Dim when there's nothing. Amber with a count when there is.
- Its popover has one row per kind of problem. Each opens the existing full list. When empty, it says so and links to History.
- Failed analysis shows only on the Analysis icon, so nothing is counted twice.

**Both**
- One popover is open at a time. Esc or a click outside closes it. Both work by keyboard and have spoken labels that include their state. **(call)**
- The "Restart to Update" button stays in the title bar, to the left of the icons. **(call)**
- In a browser (the Intel download and development), desktop widths get the same thin bar, without window controls. **(call)**

**Settings**
- Moves to the bottom of the rail and stays in view while the playlists above it scroll. **(call)**
- Loses the Analysis and Needs attention cards, and the attention count on its rail row. The overdue-backup mark stays on the row.
- The first-run locks go. Only Backups would still use one, and new users no longer start here. **(call)**

## Part 2: the first run

**1. Where's your music?** Full window: no rail, no icons, no skip.

```
               Where's your music?
        Pick one to start. You can add more next.

  ┌────────────────┐ ┌────────────────┐ ┌────────────────┐
  │ iTunes         │ │ A folder       │ │ Discogs        │
  │ Every track in │ │ Downloads, USB │ │ Your record    │
  │ your library   │ │ dumps, a drive │ │ collection     │
  └────────────────┘ └────────────────┘ └────────────────┘
```

- Each choice opens the connect step Booth already has, inside this screen, with a way back.
- iTunes says the whole library comes in, and playlists are extra (BOO-257).
- iTunes and folders say, before connecting, that macOS may ask for access to any folder where music lives, and why Booth needs it (BOO-258).
- Discogs says this is the collection they'll browse, and that records added in Booth are added to Discogs (BOO-256).
- Builds with Booth Cloud also show a small "Restore from Booth Cloud" link, for someone moving to a new Mac. **(call)**

**2. Your music is coming in.** Live counts of tracks and releases, and what each source is doing.

- "Add another source" offers the same three choices. One line says rekordbox and Bandcamp can be connected later in Settings. **(call)**
- After iTunes connects, it offers to bring playlists too. The picker gets "Select all" and "Deselect all" (BOO-257).
- Continue opens as soon as anything is in. The rest keeps arriving in the background.
- If a sync finishes with nothing, or fails, it says so plainly and offers another source or a retry. Continue opens once a sync has finished, even an empty one, so nobody is trapped (someone may have an empty Discogs collection). **(call)**

**3. Browse.** The rail and icons appear, with one dismissible line: "Drag tracks into a playlist to start a set."

**First-visit notes (BOO-252).** The first time a new user opens a gig, a stick, Settings or Intake, one short note says what it's for and the one thing to try. Dismissed once, it's gone for good. Intake is included because the tester asked how vetting leads to playing a record out. **(call)**

### Who sees it, and when

- Shown when nothing is connected and the library is empty.
- Quitting partway resumes: at the question if nothing is connected, otherwise at "coming in".
- Anyone with a source or a library before this ships counts as finished, and never sees the first run or the notes.
- Disconnecting every source later doesn't bring it back.
- Progress and dismissed notes are stored with Booth's own data, not in the browser: the app's local address can change between launches, which would lose browser storage. **(call)**

## Auditing the flow and the copy

Development only, and never in a build. It extends the gallery used for the Settings copy pass (BOO-214) rather than starting a second tool.

**First-run gallery.** Every state on one page, in the order a new DJ meets them, drawn by the real screens with made-up data:
- the opening question
- each connect step: before, working, done, and each error
- music coming in: one source, several, slow, empty, failed
- the iTunes playlist picker
- landing in Browse, and every first-visit note

It keeps what worked for Settings: click any wording to leave a note, suggest new wording and preview it in place, and highlight wording the first time it appears. Notes stay outside the repo. The existing gallery loses the two removed cards and gains both icons with their popovers open, in every state.

**Pretend first run.** The same screens as one clickable flow, from the opening question to Browse. Connecting is faked, and nothing reaches the real library or Discogs. A small control picks how each source behaves (works, slow, empty, blocked by macOS, fails) and starts over. This is for judging order, pace and dead ends, which a page of separate states can't show.

**For real.** Resetting the sandbox app to a fresh install remains the final check. It's the only one that shows the real macOS prompts.

Both are built alongside the screens, so copy can be reviewed as they land. The first run doesn't ship until the audit (BOO-205) is done.

## Constraints

- Nothing reads the Music folder until a click, so the macOS prompt always has context.
- Reuse the existing connect steps and their error handling; don't fork them.
- Release builds must not carry Booth Cloud screens.

## Checking it

- In the sandbox app: a fresh install, a folders-only install, and the fixture library. Include quitting at each step and reopening.
- An already set-up library: no first run, no notes.
- An empty folder, a blocked macOS prompt, a rejected Discogs token, and being offline.
- Both icons, in the app and in a browser.
- Then a second user test with someone new, filed as its own ticket.

## Left to the builder

Icon drawing, exact wording within the meaning above, popover size, and how the progress record is stored.
