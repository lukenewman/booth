# Taking over a stick that already has playlists: design

Linear: BOO-269 (project More on the stick). Builds on "Sync to stick" in `docs/CONTEXT.md`.

## Why

The first tester plugged in a stick that already held their iTunes playlists, copied over as folders, and thought Booth would load them all onto it a second time. They were nearly right: Booth doesn't notice plain folders, copies every track into its own area and leaves the old folders, so the music is on the stick twice.

A DJ with a stick already in use should see that Booth knows what's on it, be told what Booth will do, and get a first sync that mostly keeps the music already there.

## Goals

- On first plug-in, say what the stick holds and that Booth will rewrite it to hold the ticked playlists.
- Pre-tick the Booth playlists that match, for plain folders and rekordbox exports.
- Offer to clear the matched folders, reusing their songs instead of copying them again.

**Not goals:** importing playlists from a stick into Booth; adding songs to the library from a stick (BOO-328); tidying folders that match nothing; reusing rekordbox's audio files; doing any of this again after the first completed sync.

**Must never happen:** a song whose audio isn't in the library is deleted or moved; anything is moved or deleted without the box being ticked; setting a stick up changes more than Booth's marker file.

## Approaches for clearing old folders

1. **Move songs into place (picked).** Same audio as a library file: move it to Booth's path, then copy only what's missing. Fast and needs little extra space. Moved files keep their old embedded tags; the old folders are partly emptied if the sync is interrupted.
2. **Copy everything, then delete.** Simplest, and the old folders stay whole until the end. Needs double the space, so fuller sticks fail, and the first sync is slow.
3. **Delete, then copy.** Fits on a full stick, but a stick pulled midway holds less music than before.

Leaving the folders for good was also considered and turned down: doubled music, and stale copies in the player's folder view.

## What the DJ sees

**New drive page**, under the free space, when something is found:

    Already on this stick: 14 playlist folders. 12 match playlists in Booth.

    Set it up and Booth will rewrite the stick to hold the playlists you tick.
    The 12 that match start ticked. Nothing changes until you sync.

A rekordbox export reads "a rekordbox export with 14 playlists", with the existing rekordbox warning below. A stick with both gets both lines. With no matches, it says so and nothing is ticked.

**Stick page, until the first sync completes.** The matching playlists are ticked and can be changed. If ticked playlists match plain folders, the sync box also shows:

    [ ] Clear out the old folders for these playlists (12 folders)
        Songs that are in your Booth library move into place, so they
        don't need copying again. Anything else in those folders stays.

    Two folders match nothing in Booth and stay as they are: ...

The box is off by default. The choice is remembered for the stick until the first sync completes, so an interrupted one resumes the same way. If the box is off and space is short, the not-enough-space message mentions it.

**Progress:** "Checking songs already on the stick, 34 of 120", then the usual copying steps.

**Summary:** "Synced: 18 tracks copied, 102 already on the stick. 3 songs in the old folders aren't in your library, so Booth left them", with those songs listed.

## Finding and matching playlists

- **Plain folders:** any folder with audio files directly inside, at any depth. Skips hidden and system folders, and the areas rekordbox and Booth use.
- **rekordbox:** playlists and their folders, read from the stick's database. An unreadable database counts as an export with no known playlists, never an error.
- **Name match:** compared after the same clean-up Booth uses to make names safe for a stick, ignoring capitals and accent encoding.
- **Several Booth playlists with one name:** the enclosing folder's name decides. If it doesn't leave exactly one, none is ticked.
- **Ticks are always single playlists,** never a Booth folder, because a ticked folder also means everything added to it later.
- Smart playlists and gigs match by name like any other.
- Matching happens once, at set-up. A drive Booth already knows, including one whose marker file was lost, keeps its ticks.

## Clearing the folders

Only folders matched to a playlist that is still ticked when the sync starts. "Same audio" means the existing audio fingerprint, which ignores tags and names. A name or size is never enough to move or delete a file.

1. **Check, changing nothing.** Fingerprint the songs in those folders and compare them with the library's. Library files without a stored fingerprint that are going on the stick are fingerprinted now. Work out what can move and what must be copied, then check space and file sizes against that. If it won't fit, stop with the stick untouched.
2. **Move** each song going on the stick to its path in Booth's area. Once it's there, remove other copies of the same audio from the matched folders.
3. **Copy, analyse and write the database** as today. A song that needs converting for the player is never moved: the converted copy is made as usual.
4. **After the new database is in place,** remove old-folder songs whose audio Booth put on the stick by copying or converting, and those in the library but no longer in a ticked playlist. Before removing the latter, check the library file is really there.
5. **Remove folders left empty.** Hidden files macOS leaves behind don't count as content. Cover images, text files and unrecognised or unreadable songs stay, with their folder.

**Interrupted syncs:** songs already moved are in Booth's area but not yet in its record. The next sync checks the file at a track's expected path and keeps it if the audio is the same, instead of copying over it.

**rekordbox exports** keep their existing warning and clear-out box. Both boxes can show on a stick that has both, and each works alone.

## Failures

- **A song can't be read or fingerprinted:** it stays, and is listed as left.
- **A move fails:** the song is copied as usual and the original stays.
- **The stick is pulled:** every song is still on it, in the old folder or in Booth's area.
- **The folder scan fails or is slow:** the page works as it does today, without the "already on this stick" lines. The scan runs once per plug-in, not on every refresh.

## Testing

Scratch folders stand in for sticks, with a copy of the library; never the real one.

- Matching: capitals, stripped characters, accents, duplicate names in different folders, nested folders, no matches, a damaged database.
- Set-up writes only the marker file.
- Clearing: a retagged and renamed copy is moved; same name with different audio stays; one song in two folders ends up once; a lossless song is converted and its original then removed; unknown songs and cover images stay; box off leaves every old file untouched.
- A nearly full stick succeeds with the box on; one that can't fit stops with nothing changed.
- A sync stopped during moving and run again loses nothing and copies nothing twice.
- Both existing parsers read the resulting database.
- A real stick with playlist folders, on a player, is a follow-up hardware check with Luke's go-ahead.

## Left to the builder

Exact wording and layout within the existing stick page, where the remembered choice is stored, how the scan is cached, and the order songs are checked in.

Assumed, not confirmed: the tester's stick has one folder per playlist with the songs directly inside.
