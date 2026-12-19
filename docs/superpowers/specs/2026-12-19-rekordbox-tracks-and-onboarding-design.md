# rekordbox brings in tracks, and is a first-run choice

Status: draft for review, 2026-12-19. Extends the rekordbox import (BOO-146) and the first run (BOO-251).

## Why

A DJ whose library lives only in rekordbox gets nowhere in the first run. It offers iTunes, a folder or Discogs. rekordbox is only in Settings, and it only adds cues, grids, tempo, key and playlists to tracks Booth already has. Connected by itself, it brings in nothing.

This reverses one earlier rule for rekordbox: "catalog sources never create tracks" (2026-11-02). It stays true that Booth never makes a track for a file that isn't there.

## Goals

- Someone with only rekordbox can finish the first run with their tracks, cues and playlists in Booth.
- Importing a newer export later adds the new tracks.
- The whole collection can come in, or only the tracks in some playlists, as with iTunes (BOO-324).
- Nothing an import does can cost someone a track, star, note or their own cues.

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

**Settings.** The rekordbox row says "tracks, cues and playlists", when it was last imported, and when the export was made. Importing again is the existing button.

## Rules

| In a newer export | In Booth, when you import |
|---|---|
| New track, file found | Comes in, if the choice covers it |
| New track, file missing | Not added; counted in the dialog |
| Changed cues or grid | Updates what came from rekordbox, by your choices. Your own edits win (as now) |
| Changed title, artist or album | Updates tracks whose names come from rekordbox |
| Track gone from the export | Stays in Booth |

- **Files are read in place**, like iTunes and folders.
- **One file is one track.** If iTunes lists it too, iTunes' names win. If only a folder reaches it, rekordbox's names win.
- **Booth keeps its own list of what was imported.** Every library sync rebuilds tracks from its sources and removes those no source lists, so it must list these too. It reads Booth's saved list, never the export. Moving, deleting or replacing the export changes nothing until the next import.
- **A file that goes missing later** keeps its track and shows in Needs attention, as iTunes files do. An unplugged drive never removes tracks.
- **Moved files:** matched by path, then by audio. rekordbox's track number alone isn't enough to move a track, since two libraries can use the same numbers.
- **Albums:** the export has no album artist, so it's read from the file's tags; without that, compilations split into one release per artist. Releases group by the same rule as every other source.
- **The choice only decides what comes in**, as with iTunes. Taking a song out of a playlist, or switching choice, never removes a track from Booth.
- **A folder ticked whole** stands for every playlist in it, including ones added later.
- **Picked playlists are copied once.** Importing again brings in their new tracks, but doesn't make a second copy of a playlist or change the one in Booth.
- **Renamed playlists need picking again.** rekordbox's export gives playlists no lasting id, only a name and folder. If a picked one isn't in the new export, the dialog names it before importing.
- **Cues and grids** still go to every matching track in Booth, whatever was picked.
- **Importing another playlist later** from Settings brings in its missing tracks first, and adds it to the picked ones if the choice is "some playlists".
- **Streaming and cloud entries** with no local file are left out.
- **Disconnecting** removes rekordbox's cues, grids, tempo and key, as now. Tracks stay. The button says so.
- **The order matters:** tracks first, then cues and grids, then playlists, so each has tracks to attach to. If bringing tracks in fails, nothing is imported.

## Approaches

1. **Build tracks from the export, when asked (chosen).** Exactly the rekordbox collection, from a documented format Booth already reads. New tracks need a re-export.
2. **Add the folders the export mentions.** Less work, but brings in files that aren't in the collection and ignores names fixed only in rekordbox.
3. **Read rekordbox's database.** No export step, but it's encrypted, an update could break it, and rekordbox's licence bars circumventing its technology.
4. **rekordbox's XML Auto Export setting.** Writes the export whenever rekordbox closes, and a first try on 7.2.14 appeared to work. Not relied on: it's made for another app (Tribe XR), buried in Advanced settings, and could change without notice. Anyone who turns it on still gets a fresh file to import.

## Checking it

On a throwaway library, never the real one:

- rekordbox only, from the first run to Browse: tracks, releases, cues and playlists are in.
- Importing the same export twice changes nothing.
- A newer export adds its new tracks. One with fewer tracks removes none, and stars and notes survive a sync after it.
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

How the saved list is stored, how progress shows during a long first import, and the final wording.
