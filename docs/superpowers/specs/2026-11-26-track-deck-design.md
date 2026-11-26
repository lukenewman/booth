# Track deck — design

Linear: BOO-145 (project Sync to stick). Folds in BOO-80, BOO-81, BOO-109. Leads to BOO-146 (per-track Booth/rekordbox analysis choice).

## Goal

Get new music gig-ready without rekordbox. Bandcamp buys, vinyl rips and anything else rekordbox has never seen should be checkable and preparable in Booth: a grid you trust and a cue or two. Then a stick synced from Booth carries them.

What gig-ready means here: the grid is right (tempo and downbeats), and the track has a cue or two, such as a memory cue where you mix in or a hot cue on the drop. Not a full cue setup.

What success looks like:
- From a gig, playlist or stick, Booth shows which tracks need prep, and you work through them without leaving the list.
- You can see a track's waveform, grid and cues, fix a wrong grid, and set cues, all from the player.
- Your fixes survive re-analysis, a rekordbox import and a library rebuild from managed files, and they go onto the stick.

## Decisions

- **The deck is the player bar, opened up.** The bottom bar grows into a tall deck over whatever list you're in, so prep happens next to the gig or playlist and the next track is a keypress away. A full-screen view and the track detail pane were the alternatives; the first takes you out of the list and the second is too narrow for grid work.
- **There's no separate prep screen.** The prep list is the gig, playlist or stick you're already looking at: every track row shows a status marker, and those lists get a "needs prep" filter.
- **Booth decides readiness, you override.** A track is ready when its grid is confident (or you've confirmed or edited it) and it has at least one cue. "Mark ready" overrides; that override is cleared again if the file changes. Making you check every track yourself was rejected: most of the library's grids are already right.
- **A proper confidence number for each grid.** The analysis keeps how well the beats fit the grid (it measures this today and throws it away). Adding it is an analysis version bump, so libraries analysed before re-analyse once in the background; today that's only Luke's. New libraries get it in their first pass. Until a file is redone, its confidence is unknown and it's not flagged.
- **Grids stay one fixed tempo,** as every rekordbox grid in the library already is. Tracks with no steady pulse stay flagged as such; variable-tempo grids are out of scope.
- **Your edits win.** Once you edit a file's grid or cues in Booth, Booth's version is what the deck shows, what the stick gets and what managed files carry. This holds through re-analysis, rekordbox imports and the analysis setting being on rekordbox. Until you edit, rekordbox's cues show and are editable; editing any of them copies them all over and makes that file's cues Booth's.
- **Edits are per audio file,** like Booth's analysis. A cue marks a spot in the audio, and the stick and the tags are per file too.
- **Two waveform sources.** The stored waveforms (150 columns a second, what CDJs draw) draw instantly for the overview and normal zoom. Zooming in further (a beat filling the screen) switches to the audio decoded in the browser, which is already streamed for playback, so a grid line can sit on the actual front of a kick. Nothing extra is stored.
- **Blue waveforms first,** what the XDJ-700 draws. The colour waveform is stored at the same detail and can follow.
- **Out of scope:** loops, variable tempo, writing grids or cues in other apps' tag formats (Serato, Traktor), key detection.

## Milestone 1: the deck (see and hear)

- **Collapsed bar:** the progress line becomes the track's overview waveform, darkened up to the playhead; click to seek. Shows the track's BPM. A toggle (and `D`) opens the deck.
- **Open deck:** a tall waveform scrolling under a fixed playhead, the overview below it (click to seek), beat lines and red bar lines over the tall one, and cues as coloured flags on both (click to jump). Zoom with `+`/`−`; past the stored waveform's detail, the decoded audio takes over. The transport is the bar's; space still plays and pauses.
- **The list stays usable** above the deck. `↓`/`↑` load the next or previous track from the list the deck was opened over (the playback queue's context), without starting playback.
- **Not analysed yet:** the deck says "Analysing…", the file moves to the front of the analysis queue (the stick-priority hook it already has), and the deck fills in when the result lands. A file the analysis can't grid (no steady pulse, Intel Mac) shows its waveform without a grid and says why.
- **Rekordbox's cues show** from the imported collection export, read-only in this milestone.
- **Server:** a waveform endpoint returning a file's stored waveforms as compact binary, fetched once per track and cached; the track's resolved grid and cues come with the track in a single read.

## Milestone 2: fix the grid

- **Controls:** nudge the grid earlier or later (drag the tall waveform, or `,` `.` in fine steps), halve or double the tempo, type an exact BPM, "Bar 1 here" at the playhead, and "↺ Booth's" to throw the edit away. "Grid looks right" confirms a grid without changing it.
- **Stored:** a per-file correction holding the whole grid (tempo, first-beat offset, bar phase), not a delta, so re-analysis can't move it. The analysis's own grid stays stored alongside, which is what "↺ Booth's" returns to. Edits are saved as you make them, with undo for the last few steps.
- **One resolver** answers "which grid for this file": your edit, else Booth's analysis or rekordbox's per the analysis setting. The deck, the shown BPM, the stick sync and the tag writer all use it. The stick's analysis key includes the edit, so an edit rewrites that track's analysis on the next sync.
- **Grid confidence:** stored by the analysis per file. Below a threshold, the track shows "grid unsure". The threshold is calibrated on the 300-track sample against rekordbox, where the trackers were scored in October.

## Milestone 3: cues and readiness

- **Hot cues A–H** as eight pads: clicking an empty pad sets that cue at the playhead, snapped to the nearest beat (hold a modifier to place it unsnapped); clicking a set one jumps; a context menu renames, recolours, moves to the playhead or deletes. `1`–`8` do the same as the pads. **Memory cues:** "+ at playhead" (`M`), listed with time and name, same edits.
- **Booth-owned cues** are stored per file. The first edit copies rekordbox's cues over; from then on a rekordbox import doesn't touch them. The stick gets Booth's cues where they exist, otherwise rekordbox's (as since BOO-144). Colours use rekordbox's hot cue palette, so they mean the same on newer players.
- **Readiness** is computed per file from grid confidence, grid confirmed/edited, cue count and the ready mark, and carried on track rows the way the analysis status is. Rows show a marker (grid unsure, no cues, ready). Gig, playlist and stick views get a "needs prep (N)" filter, and the deck header says what's missing.
- **Managed files** carry the grid edit and Booth's cues in a Booth tag field, written through the delayed-write path stars and notes use, and read back when a library is rebuilt from the files.

## Failures

- A file missing or offline: the deck shows the stored waveform if it has one, says the file isn't reachable, and editing is off (no audio to check against).
- Decoding for deep zoom fails or is slow: deep zoom stays on the stored waveform.
- A file that changes on disk (re-tagged, replaced) keeps its edits if its audio is the same (the audio fingerprint Booth already keeps), and drops them if the audio differs, since the old times would point at the wrong music. Its ready mark is cleared either way.
- Letting Booth manage a release (or going back) moves its tracks to different audio files with the same audio. Edits and ready marks move with them, matched by the same fingerprint.
- A tag write that fails is reported where file saves already are, in Sources → Local.

## Testing

- Scripts in the house style for the resolver (edit beats analysis beats rekordbox, under both settings), readiness rules, the cue copy-over on first edit, the stick key changing with an edit, and the tag field round trip.
- The confidence threshold checked against the 300-track sample.
- The deck driven over the CDP harness: open, zoom past the switch to decoded audio, nudge, set a cue, step to the next track; before/after snapshots.
- Hardware: a Booth-edited grid and Booth-set cues on the XDJ-700, added to BOO-149.

## Later

- Per-track choice between Booth's and rekordbox's analysis (BOO-146), now that you can see both.
- Colour waveforms in the deck.
- Loops, and Serato/Traktor tag formats.
