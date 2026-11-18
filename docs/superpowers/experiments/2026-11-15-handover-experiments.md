# Hand-over experiments (BOO-102 step 7)

Hand-over is the step where rekordbox and Music.app stop using the originals and start using Booth's managed copies. Before building it, three questions need real answers from your own apps. Each one decides which way the hand-over guide goes, and getting any of them wrong costs something you can't easily get back: cues, play counts, or your phone's library.

Booth isn't involved in any of these; you do them in rekordbox and Music.app. Use a release Booth already manages, so the copy already exists in `~/Music/Booth`. Family Dinner EP (Frits Wentink) is a good one: rekordbox has beat grids for all four tracks.

---

## 1. Does rekordbox keep cues and grids when it relocates a track to Booth's copy?

**Why it matters:** rekordbox finds tracks by where the file is. After hand-over the originals are gone from where rekordbox expects them, so it has to be pointed at Booth's copies. If relocating keeps cues, grids, play counts and playlist membership, the guide says "relocate". If it re-analyses and drops them, the only safe choice is to retire rekordbox for those tracks, which would be a big loss.

**The risk to test:** Booth's copy isn't byte-identical to the original, because Booth writes its own tags into it, so its size differs. rekordbox may treat it as a different track and analyse it again. Later, Booth will also rename files (step 6b), so the filename may differ too.

**Before you start:** in rekordbox, File → Library → Backup Library. Then, on Shrewd, add one hot cue and one memory cue so there's something to lose.

**A. One track, no files moved**
1. In rekordbox, right-click Shrewd → **Relocate** (or the equivalent in your version) → choose `~/Music/Booth/Frits Wentink/Family Dinner EP/01 Shrewd.m4a`.
2. Check: the hot cue and memory cue are still there, the grid lines up the same, the BPM and key are unchanged, the play count is unchanged, and the track is still in its playlists.
3. Play it from the copy for a few seconds.

**B. A whole folder, the way hand-over would do it** (only if A kept everything)
1. In Finder, temporarily rename the original album folder `…/Music/Media.localized/Music/Frits Wentink/Family Dinner EP` to `Family Dinner EP (test)`. The other three tracks now show as missing in rekordbox.
2. In rekordbox, use the missing-files window → **Auto Relocate** (searching a folder) → point it at `~/Music/Booth`.
3. Check the same things as in A, for all four tracks. Also note whether it matched by file name, and whether it asked anything.
4. Rename the folder back afterwards.

**C. A different file name** (tells us whether 6b's renames break relocation)
1. Rename one Booth copy in Finder, e.g. add " x", and repeat B for that track.
2. Rename it back.

**Report:** for A, B and C, whether cues, grids, BPM/key, play count and playlists survived, and anything rekordbox asked.

---

## 2. Can Music.app point many tracks at new files at once?

**Why it matters:** if Music.app can't relocate in bulk, the only way to hand it over is to remove the tracks and add Booth's copies, and that loses Music.app's play counts, ratings and playlist membership. Booth keeps its own copies of all of those, but Music.app and your phone wouldn't have them any more.

**Before you start:** File → Library → Export Library… somewhere safe, as a fallback.

**A. Locate, then "other missing files in this folder"**
1. Rename the original album folder as in 1B, so the four tracks show "!" in Music.app.
2. Double-click one of them → **Locate** → choose its copy in `~/Music/Booth/…`.
3. See whether Music.app offers to find the *other* missing files in that folder. Older iTunes did. Note what it says, and whether all four come back.
4. Check play counts, ratings and playlist membership on those tracks.

**B. A script sets the location** (the route Booth could automate)
Only if A didn't do it in bulk. Booth can prepare a one-line AppleScript that points a single track at its copy. You'd run it in Script Editor on one track, and we'd see whether Music.app accepts it for a purchased AAC file and keeps the counts.

Rename the folder back afterwards. If Music.app is now pointing at the copies, that's fine. Undo in Booth needs the originals to be present, not Music.app pointing at them.

**Report:** whether A located all four at once, and whether play counts, ratings and playlists survived.

---

## 3. What does iCloud Music Library do?

**Why it matters:** if Sync Library is on, Music.app's library is shared with your phone through iCloud. Removing and re-adding tracks, the fallback from experiment 2, could remove them from your phone, create duplicates, re-download purchases over Booth's copies, or drop them from playlists everywhere. If Sync Library is off, this experiment doesn't apply.

1. Music.app → Settings → General → **Sync Library**: on or off? If off, stop here and say so.
2. If on, and only if experiment 2 showed that remove-and-re-add is the only way: pick one throwaway track you don't care about that's in a playlist. Remove it from the library (not the file), then add Booth's copy of it. Watch what happens on Mac and phone over the next few minutes: does it duplicate, disappear, stay in the playlist, or get re-matched?

**Report:** whether Sync Library is on, and if you ran step 2, what happened on both devices.

---

## Results (2026-11-18, Luke's library, Family Dinner EP)

**1. rekordbox relocates cleanly.** rekordbox only offers Relocate for a track it can't find, so the originals have to go missing first (folder renamed). Relocating one track by hand (A) and the rest with Auto Relocate pointed at `~/Music/Booth` (B) kept hot and memory cues, grids, BPM and key, play counts and playlist membership on all four. A copy with a different file name (C) was still found, with cues and grid intact. Booth's tags in the copy don't make rekordbox treat it as a new track. **Guide: relocate.**

**2. Music.app: no bulk relocate by hand, but a script works.**
- Music.app follows a file that's renamed or moved on the same disk (it keeps a reference to the file itself, not just its path). Renaming the album folder left the tracks playing. Moving originals aside on the same disk therefore doesn't make Music.app let go of them; the folder had to leave the disk.
- Locate on one missing track offered to find the others in that folder and found none, though Booth's copies have the same names and layout. It most likely wants files identical to the originals.
- **Setting a track's location by AppleScript works** (`set location of t to POSIX file "…"`): Ligament pointed at Booth's copy, played from it, and kept its play count, rating and playlists. No files had to move. **Guide: Booth repoints Music.app itself, track by track.**

**3. iCloud Music Library: off** (no Sync Library option, which appears only with Apple Music or iTunes Match). Not tested with it on; repointing by script doesn't remove and re-add tracks, so the iCloud risks in the remove-and-re-add path don't arise, but that is unverified for people who have it on.
