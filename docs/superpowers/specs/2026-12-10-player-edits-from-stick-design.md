# Bringing player cues and grid nudges back from a Booth stick (BOO-212)

Status: steps 1–3 built, and step 4's guard for sections Booth can't read (2026-12-11); friends' players still to check; first drafted 2026-12-10. The decisions come from the ticket (2026-12-04). What the player writes comes from the XDJ-700 check (BOO-213, see "What the XDJ-700 writes when you prep on it" in `docs/CONTEXT.md`). Friends' players are still to be checked.

## The problem

Some DJs prepare tracks on the players: they set hot cues and memory cues, and they nudge a grid that sits a little late or early. On a stick Booth made, that work currently lasts until the next sync. Booth sees that a track's analysis files differ from what it would write, and writes its own version over them. The DJ's work is lost without a word.

DJs who make sticks with rekordbox are covered already: rekordbox takes the player's edits in when the stick is plugged in, and Booth's rekordbox import brings them over from there. This design is for sticks Booth makes.

## Decided (from the ticket)

- **Work done on a player counts as yours.** It ranks with edits made in Booth's deck, above anything imported from rekordbox.
- **Reading back happens inside a sync, before anything is written.** A track changed in both places stops the sync and shows a choose screen.
- **Changed in both Booth and on the player since the last sync:** show both versions and pick per track: all of Booth's or all of the player's. Never cue by cue.
- **Pin the grid.** When cues come back from a player and the track has no grid edit of yours, the grid that was on the stick is saved as yours too. The cues were placed against that grid, so it mustn't shift under them later, through re-analysis or changed rekordbox import choices.

## What the XDJ-700 gives us

- **Cues** go into the track's analysis files: the main file's list and the extended file's list. The stick's database isn't touched, so Booth's takeover check stays quiet and the read-back can trust the record of what Booth wrote.
- **A grid nudge doesn't move the beats.** The player stores one offset in milliseconds beside the grid, negative meaning earlier. The grid the player shows is every beat plus that offset. Booth writes the offset as 0 today, and the player honours it when Booth writes it.
- **Loading a track can rewrite its file with the same cues in a different order.** So comparing has to use cue sets with order ignored, never bytes or file dates. The dates are useless anyway: the player stamps files with its unset clock (2014-01-01).
- **Not yet known: what a rewrite does to things the XDJ-700 can't show.** It only reads the main file, so it shows pads A–C and no colours. Booth writes pads D–H, colours and names into the extended file for newer players. The BOO-213 test tracks had no cues beforehand, so we don't know whether the player keeps those when it rewrites the extended list or drops them. This is the first thing to check (see "Checks before building"). The design guards against it either way.

## How a change is noticed

Each side's change is measured against **what Booth last wrote to that stick**, not against each other.

**What Booth wrote.** When the sync writes a track's analysis files, the stick record (`stick.json`) also keeps a short fingerprint of what went out: the cue set as the files hold it and the grid (tempo, first beat, offset). It's computed by reading Booth's own output back with the same reader the read-back uses, so both sides are rounded and normalised the same way. Cues are compared as a set: pad or memory, time to the millisecond, loop end, and name and colour.

**Changed on the player:** the stick's files, read now, differ from that fingerprint. A track the player only loaded reads the same, because order doesn't count.

**Changed in Booth:** *your* cue set or *your* grid edit differs from the one that went out. The record keeps a hash of each (none if you had none). Changes that aren't yours don't count: re-analysis, a new rekordbox import, a shift correction. Player work outranks all of those, which is the point of ranking it with your edits.

That gives four cases per track:

| Player changed | You changed in Booth | What happens |
|---|---|---|
| no | no | Nothing. |
| no | yes | The sync writes Booth's version as now. |
| yes | no | The player's version becomes yours. The sync then writes it back in Booth's form. |
| yes | yes | Choose screen. |

**Records written before this ships** have no fingerprint. On the first sync after the update, Booth works it out for each track whose analysis key still matches what Booth would write now: in that case what Booth would build now is what it built then. A track whose key has moved (re-analysed, edited, re-imported since) can't be told apart. If its stick files differ from what Booth would write now, it goes on the choose screen marked "Booth can't tell which side changed". There should be few of these, and guessing would risk throwing away either side's work.

## What comes back

**Which tracks.** Every track the record names, including tracks about to be dropped from the stick because they left the selection. Their cues are still the DJ's work. Only analysis files the record says Booth wrote are read. Files the player made for tracks Booth sent without analysis are left alone for now (see "Not in this design").

**Cues.** The extended list where there is one, since it carries pads D–H, colours and names; otherwise the main list. Times come off the stick on rekordbox's clock and go into Booth on the decoded-audio clock, with the file's shift taken off. That's the reverse of what the stick writer does, so a cue lands on the same audio. The result is saved as the cue set for that audio, marked as from a player (an origin that counts as yours, so the deck and the summary can say "set on a player").

**Guard for what the player can't show.** If the player's set has lost pads, colours or names that Booth wrote and that the model can't display (on the XDJ-700: pads D–H, colours), Booth keeps those from what it wrote. The player can't have deleted something it never showed. That's filling in what a model dropped, not mixing two versions, so it doesn't break the whole-set rule. If the first check shows the XDJ-700 keeps them, the guard just never fires on it.

**Grid nudge.** The player's grid is the stick's beats plus the offset. Booth saves that as your grid edit: same tempo, first beat moved by the offset, taken onto the decoded-audio clock. The next sync writes the moved beats with the offset back at 0, so the player shows the same grid.

**Pinning.** When cues come back and there's no grid edit of yours, the grid that was on the stick (nudge included) is saved as your grid edit too: `confirmed` if not nudged, `edited` if it was, with its base saying whose grid it was (Booth's or rekordbox's). A pinned grid is trusted, so a track that came back with cues reads as ready.

**Variable-tempo grids can't be pinned.** A grid edit is one tempo. If the stick carried rekordbox's variable-tempo grid, the cues still come back but the grid isn't pinned. It stays rekordbox's for as long as the import choices keep it in use, which they will while the track has rekordbox cues. The sync summary says so. A nudge on such a track is applied to every section when Booth next writes rekordbox's files. That needs the stick writer to set the offset on rekordbox's files, not just Booth's.

Bringing a track back is like making an edit in the deck: managed files get the edit in their tag, through the existing tag-write queue, and the track's analysis key changes, so the sync rewrites its files in Booth's form.

## Inside the sync

The read-back is a step at the start of a sync job, after the checks and the wait for analysis, before the plan is made:

1. **Read.** Decode every recorded track's analysis files. A file that's missing or won't decode is skipped and named in the summary, never treated as "no cues". If the takeover check fires, there's no read-back: the stick holds rekordbox's data, not Booth's, and the existing takeover warning covers it.
2. **Sort** each track into the four cases above.
3. **Choose**, if any track changed on both sides. The job pauses with the list and the stick page shows the choose screen. Nothing has been written yet.
4. **Apply**, in one transaction: player versions that win, and the choices made. The sync then plans as usual, now seeing those tracks as your edits.

If the stick is unplugged, or the job is stopped at the choose screen, nothing is saved. The stick still holds the player's work, so the next sync reads it again.

## The choose screen

Shown on the stick page in place of the progress view: "Changed on the player and in Booth since the last sync: N tracks."

Each row shows the track and the two versions side by side: hot cues as pads with times, memory cues as times, and the grid as tempo and first beat, with the player's nudge stated in milliseconds ("grid 12 ms earlier"). The row picks **Booth's** or **Player's**, with "All Booth's" and "All player's" above the list. "Open in deck" shows Booth's version of the track. Seeing the player's version in the deck is left for later (see below). Continue is enabled once every row has a pick. "Stop sync" leaves everything as it was.

A track picked as Booth's goes out as Booth's; the player's version on the stick is overwritten, as the person chose.

## Afterwards

The sync summary gains a line: "From the players: cues on 4 tracks, grid on 1." It names the tracks, so you can open one in the deck. Grids that couldn't be pinned and files that couldn't be read are named too.

## Other players

The read-back understands what the XDJ-700 writes: cue lists in both files and the grid offset. Friends' players may write differently, for example the extended grid section or the newer extra analysis file that Booth doesn't write. Until each model is checked:

- If a recorded track's files contain sections Booth didn't write and doesn't read, the summary says "a player saved something Booth can't read yet on N tracks", and those tracks are held back from being rewritten in that sync, not silently overwritten.
- Each model checked under BOO-213 either confirms the reader or adds what it needs.

## Checks before building

1. **Does the XDJ-700 keep pads D–H, colours and names** when it rewrites a track's lists? Sync a track that has a full set of Booth cues (D–H, colours, names), set one more cue on the XDJ, then snapshot and diff. This decides whether the guard above ever fires on the XDJ-700. It's an XDJ-700 follow-up to BOO-213.
2. **Friends' players**, as BOO-213 already lists.

## Building it

1. **Reader and fingerprint, no behaviour change.** Decode cues and grid with the offset from a stick track's files; store the fingerprint and edit hashes in the record on each write; work out fingerprints for older records. A dry-run script reports what a sync would bring back from a plugged-in stick. Verified against the BOO-213 snapshots: two tracks with cues, one with a −168 ms nudge, and one reordered but unchanged.
2. **Bring back the clear cases.** Player-only changes and pinning, applied inside the sync, with the summary line and tag writes. Tracks changed on both sides are left untouched by that sync for now, with a note.
3. **The choose screen.** Pause, choose, continue.
4. **Unknown sections guard**, then each friend's model as it's checked.

## Not in this design

- **Showing the player's version in the deck**, to hear and compare it before choosing.
- **Cues the player saved on tracks Booth sent without analysis.** The player makes its own analysis file for those, and may save cues there. Reading them is the same work, aimed at a different file.
- **Undoing a whole read-back.** Each track can be put right in the deck, and the summary names them.
- **Sticks made by rekordbox.** Covered by the rekordbox import.
- **History.** BOO-83.
