# rekordbox import: two clear choices (BOO-146, revised)

Status: draft for review, 2026-12-03. Replaces the per-track review design built on branch `boo-146`, which stays unmerged.

## Why the change

The first design compared every rekordbox grid with Booth's and held each disagreement until someone looked at it on a review screen. On a real library of 4,433 tracks, about 1,800 grids disagree. Nobody will review that many tracks, so in practice the screen would have quietly made "rekordbox wins" the rule. That is the opposite of what testing suggests: where the two disagree, rekordbox's grid is usually the wrong one. The design also gave every track two possible sources, a stored decision for each, and a reconcile step on every sync. That's a lot of machinery, and a lot of ways to end up with something unexpected, to support a choice people won't make track by track.

The new rule: Booth's analysis is the default. The person decides, at a moment they choose, how much of rekordbox's work to bring over.

## What the person sees

Importing from rekordbox shows two tick boxes:

1. **Import beat grids.** Off by default. Note: "Booth's analysis has been more accurate than rekordbox's in our testing. Tick this if you've corrected grids by hand in rekordbox and want to keep them." With it on, every track rekordbox has analysed uses rekordbox's grid; tracks it hasn't analysed use Booth's.
2. **Import cues and loops.** On by default. A sub-option underneath: **"Also use rekordbox's grid on these tracks"**, on by default, and ticked and greyed out when 1 is on. A track the DJ prepared with cues stays exactly as they left it, grid included.

Next to the choices, one line from the comparison: "Booth and rekordbox disagree on N of your M tracks' grids." It's a fact to choose by, not a queue to work through.

Background for the sub-option: rekordbox stores cues and loops as times into the track, not as beats, and Booth puts them on the same clock as its grid. So a cue plays the same moment of audio whichever grid goes out; what changes is where the beat lines sit around it, and how a player's quantised hot-cue jump lines up. A prepared track's cues were placed against rekordbox's grid, which is why the sub-option keeps that grid. Worth checking on a library prepared in rekordbox (BOO-193).

Whether "Import beat grids" can narrow to grids the DJ edited by hand depends on BOO-211 (does rekordbox mark them?). Until that's answered it's all or nothing, off by default.

## Importing is something you do, not something that happens

Today rekordbox's export is read again on every library sync: at start-up, on the scheduler and from the sync button. That lets a fresh export quietly change tracks someone has since worked on in Booth. Instead:

- **rekordbox is imported only when the person asks:** at connect, and from "Import from rekordbox" in the rekordbox panel.
- **Every import shows the two choices,** prefilled with what was picked last time, plus what the export will change (how many tracks it covers, and how many cue sets are new or changed).
- **Library syncs no longer read rekordbox's export.** What was last imported stays until the next import.
- **Your work in Booth always wins over an import:** a grid you fixed or confirmed in the deck, and cues you edited in Booth. An import can add and update what came from rekordbox, never what you made.

BOO-206 (what re-reading rekordbox on every sync can change) is answered by this: it stops happening. BOO-162 (re-import, and show where rekordbox changed a track you edited) becomes "Import from rekordbox" plus the summary above.

## Rules

- **Imports are a source, not edits.** Precedence is: your edit, then rekordbox's grid if the choices cover this track ("Import beat grids", or the cues sub-option on a track with imported cues), then Booth's. Changing the choice takes effect at once and can be undone. Nothing is copied into edits and nothing needs reconciling.
- **Tags in files carry only your edits.** Imported grids aren't written into managed files' tags, so changing the choice doesn't trigger a wave of file writes.
- **Cues** come over as an imported cue set beside the DJ's own; your own set wins.
- **Variable-tempo tracks** use rekordbox's analysis files when they go out to a stick if rekordbox's grid is in use for them, as now.

## Comparing grids

The deck's compare view (BOO-192) stays as the way to settle a single track: show both grids, play the click against either, use one. Using one is a hand edit.

New: **the compare view says how the two grids differ, for the track that's open:** agree, bar 1 only, drift, tempo, offset, half a beat, or variable tempo, from the stored comparison. There's no library-wide list in the app: no queue, no nudge, no counts in Needs attention, nothing held back until it's reviewed.

**Dev only: an accuracy check.** In dev builds the compare view also records a verdict for the open track: Booth right / rekordbox right / both wrong / can't tell. A dev-only "next disagreeing track" control steps through a sample spread across the kinds, so a session of checking doesn't mean hunting for tracks. A dev page tallies verdicts by kind. That tests the claim behind the note on "Import beat grids", and shows whether any kind (bar 1, say) is one where rekordbox is usually right. Verdicts stay in the local database, never synced to Booth Cloud; results go in docs as counts only.

## Stick: rekordbox's own sync

Risk: someone moves a stick to Booth, then opens rekordbox again, and rekordbox's own sync (Sync Manager, or a drag onto the device) rewrites the stick.

- **We can't strip rekordbox's database off the stick.** The player reads exactly that database (`export.pdb`); it's what Booth writes. Without it the stick won't play.
- **Booth already notices a rewrite.** A change to the stick's track, playlist or artwork tables reads as a takeover, so Booth warns before its next sync. Booth also refuses to sync while rekordbox is running.
- **Unknown: where rekordbox keeps a device's sync settings** (BOO-210). If they're on the stick, a takeover could clear them. If they're in rekordbox's library on the Mac, Booth can only say what to do.

Until BOO-210 answers that: the takeover warning and the stick page carry a short note: "If rekordbox syncs this stick automatically, turn that off in rekordbox's Sync Manager, or it will overwrite Booth's work the next time you open rekordbox."

## What carries over from branch `boo-146`

Keep: the cue import and its key, the comparison and its stored results (for the summary line and the disagreement list), and retiring the old analysis setting.

Drop: the per-track choice table, imported grid edits, the reconcile step, the hub's review screen and nudge, and the wave of tag writes.

New: the two choices and the sub-option, stored as settings; precedence that reads them; manual-only import with its summary; the per-track difference in the compare view, with the dev-only accuracy check; the stick note.

## Decided

- "Import beat grids" is off by default, and all or nothing until BOO-211 says whether rekordbox marks hand-edited grids.
- An existing rekordbox connection has no saved choices after the update. Its next import asks, with the defaults ticked. Until then nothing new is imported, and what's already there stays.
