# rekordbox brings in tracks, and is a first-run choice

Status: approved 2026-12-19, then changed the same day to work like iTunes: Booth keeps a copy of the export, and tracks deleted in rekordbox leave Booth. Extends the rekordbox import (BOO-146) and the first run (BOO-251).

## Why

A DJ whose library lives only in rekordbox gets nowhere in the first run. It offers iTunes, a folder or Discogs. rekordbox is only in Settings, and it only adds cues, grids, tempo, key and playlists to tracks Booth already has. Connected by itself, it brings in nothing.

This reverses one earlier rule for rekordbox: "catalog sources never create tracks" (2026-11-02). It stays true that Booth never makes a track for a file that isn't there.

## Goals

- Someone with only rekordbox can finish the first run with their tracks, cues and playlists in Booth.
- Importing a newer export later adds the new tracks.
- The whole collection can come in, or only the tracks in some playlists, as with iTunes (BOO-324).
- rekordbox works the way iTunes does, in what people see and in the code, except where its export forces a difference (listed under Rules).
- Nobody loses a track, star or note without being told first.

## Not doing

- Importing without being asked. Library syncs still never read the export (BOO-146).
- Reading rekordbox's database, or relying on its XML Auto Export setting (see Approaches).
- Keeping playlists in step with rekordbox. They're still one-time copies.
- Bringing stars over (BOO-111), or writing anything to rekordbox.

## What the person sees

**First run.** A fourth card: "rekordbox: Tracks, cues and playlists". Its step shows how to export (File > Export Collection in xml format), offers the standard location when a file is there, and lets them choose another. Then what to bring in (below) and the cue and grid choices, then the playlists ("Bring your playlists too?", with Not now, for the whole collection), then the import. Asking everything first means a long import never waits for an answer. The "coming in" screen lists rekordbox with its track count. The line about connecting rekordbox later goes; Bandcamp's stays.

**The import dialog** asks what to bring in, above the two choices it has:

> ◉ **Your whole collection.** Every track comes in, and you can pick playlists to bring along.
> ○ **Only the tracks in some playlists.** You pick them next.
> ○ **No new tracks.** Only update the tracks already in Booth.
>
> Brings in 1,240 new tracks. Files stay where they are.

- The first two are worded and work as they do for iTunes, with the same playlist picker. Picking playlists brings in their tracks and the playlists themselves, so there's no second playlist question.
- The first run leaves out "No new tracks". It starts on the whole collection.
- For someone already using Booth, the first import starts on "No new tracks", since connecting rekordbox has never added tracks for them. After that, it starts on whatever was chosen last, with the same playlists ticked.
- The count follows the choice.
- Below the count, when there are any: "45 tracks' files can't be found, so they won't come in." If a drive is unplugged: "Plug in the drive they're on and import again."
- When tracks would leave: "12 tracks are no longer in rekordbox and will leave Booth. 3 have stars, 1 has a note." Files aren't touched.
- When the export is older than the last one imported, the dialog says so.
- When it looks like a different library (fewer than half of the tracks that came from rekordbox are in it, the test iTunes uses), Import stays off until they tick "This is the right library".

**Settings.** The rekordbox row says "tracks, cues and playlists", when it was last imported, and when the export was made. Importing again is the existing button.

## Rules

| In a newer export | In Booth, when you import |
|---|---|
| New track, file found | Comes in, if the choice covers it |
| New track, file missing | Not added; counted in the dialog. Comes in once the file is there |
| Changed cues or grid | Updates what came from rekordbox, by your choices. Your own edits win (as now) |
| Changed title, artist or album | Updates tracks whose names come from rekordbox |
| Track gone from the export | Leaves Booth, as with iTunes, unless iTunes, a folder or Booth's own copy has it. The dialog says how many first |

- **Files are read in place**, like iTunes and folders.
- **One file is one track.** If iTunes lists it too, iTunes' names win. If only a folder reaches it, rekordbox's names win.
- **Booth keeps a copy of the export**, replaced by each import, and every library sync reads the copy, the way it reads the copy Booth makes of a live iTunes library. Moving, deleting or re-exporting the original changes nothing until the next import. If the copy is lost while tracks came from it, the sync stops and asks for an import, as it does when the iTunes library is lost.
- **A file that goes missing later** keeps its track and shows in Needs attention, as iTunes files do. An unplugged drive never removes tracks.
- **Moved files** are followed by rekordbox's track number, as iTunes' are by its id. Unlike iTunes' ids, the numbers can be reused, so a number only counts when the title and artist still agree, or one of them does, the length is the same and nothing is left at the old place. If Booth already has the file at the new place, the star, note and playlists go to that track.
- **Albums:** the export has no album artist, so it's read from the file's tags; without that, compilations split into one release per artist. Releases group by the same rule as every other source.
- **The choice only decides what comes in**, as with iTunes. Taking a song out of a playlist, or switching choice, never removes a track from Booth. Deleting it from rekordbox does.
- **A folder ticked whole** stands for every playlist in it, including ones added later.
- **Picked playlists are copied once.** Importing again brings in their new tracks, but doesn't make a second copy of a playlist or change the one in Booth.
- **Renamed playlists need picking again.** rekordbox's export gives playlists no lasting id, only a name and folder. If a picked one isn't in the new export, the dialog names it before importing.
- **Cues and grids** still go to every matching track in Booth, whatever was picked.
- **Importing another playlist later** from Settings brings in its missing tracks first, and adds it to the picked ones unless the choice is the whole collection ("No new tracks" becomes "some playlists").
- **Streaming and cloud entries** with no local file are left out.
- **Disconnecting** removes rekordbox's cues, grids, tempo and key, as now. Tracks stay, because Booth keeps its copy. The button says so.
- **The order matters:** tracks first, then cues and grids, then playlists, so each has tracks to attach to. If bringing tracks in fails, nothing is imported.

### Where it differs from iTunes, and why

| Difference | Why |
|---|---|
| Read only when you import | A fresh export could quietly change cues and grids (BOO-146) |
| "No new tracks" | People already have rekordbox connected for cues alone |
| A file that isn't there doesn't make a track | Old rekordbox collections hold many dead entries |
| Picked playlists kept by name, in the database | The export has no playlist ids, and names don't fit the settings file |
| Album artist read from the file | The export leaves it out |

## Approaches

Where the tracks come from:

1. **Build tracks from the export, when asked (chosen).** Exactly the rekordbox collection, from a documented format Booth already reads. New tracks need a re-export.
2. **Add the folders the export mentions.** Less work, but brings in files that aren't in the collection and ignores names fixed only in rekordbox.
3. **Read rekordbox's database.** No export step, but it's encrypted, an update could break it, and rekordbox's licence bars circumventing its technology.
4. **rekordbox's XML Auto Export setting.** Writes the export whenever rekordbox closes, and a first try on 7.2.14 appeared to work. Not relied on: it's made for another app (Tribe XR), buried in Advanced settings, and could change without notice. Anyone who turns it on still gets a fresh file to import.

What syncs read:

1. **A copy of the latest export (chosen).** The same as live iTunes: one behaviour to learn and one set of code to keep.
2. **A growing list of everything ever imported.** Nothing would ever leave, but Booth would drift from rekordbox, and no other source works that way.
3. **The export itself.** Simplest, but tidying Downloads would stop every sync.

## Checking it

On a throwaway library, never the real one:

- rekordbox only, from the first run to Browse: tracks, releases, cues and playlists are in.
- Importing the same export twice changes nothing.
- A newer export adds its new tracks. One with fewer says how many will leave, and only those leave.
- Cancelling the dialog changes nothing.
- An export from another library needs the extra tick.
- Deleting the export and syncing removes nothing.
- A file in both iTunes and rekordbox is one track, with iTunes' names.
- An existing library with "No new tracks" gains none.
- Picking two playlists brings in exactly their tracks, and both playlists.
- Adding a song to a picked playlist and importing again brings it in, with no second copy of the playlist. Taking one out removes nothing.
- Switching between the choices removes nothing.
- A picked playlist renamed in rekordbox is named in the dialog.
- A compilation stays one release.
- A big library (4,500 tracks) imports without freezing the app.

## Left to the builder

How progress shows during a long first import, and the final wording.
