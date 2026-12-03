# Playlist folders and playlist import — design

## Goal

A DJ's existing playlists show up in Booth on day one, from iTunes/Music.app and from rekordbox, with their tracks matched to Booth's tracks. Without this, someone whose whole workflow is playlists opens Booth and finds none of theirs.

Who it's for: Luke, and DJs like our first test DJ, who makes playlists in iTunes, copies them to a USB stick as plain folders, and browses folders on an XDJ, with no rekordbox. With Booth he'd move to playlists in Booth and on the XDJ, through sync-to-stick (its own project, "Sync to stick"). Playlist import is the onboarding half of that.

What success looks like:
- Every iTunes and rekordbox playlist he wants is in Booth, in its folder, with its tracks in order.
- Nothing he has in Booth is changed by an import.
- The folders he sees in Booth are the folders he sees on the stick.

## Decisions

- **An import happens once, then Booth owns the playlist.** It's a normal Booth playlist afterwards. Importing again only adds what you pick and never overwrites or deletes. Booth does not keep following iTunes or rekordbox. (The point of migrating is to leave them.)
- **Booth gets playlist folders**, and they're built before the import, so imported folders arrive as folders. Flattening into names like "categories / ambient" and splitting them later would be fragile: playlist names contain " / " themselves (Luke has "jungle / breaks").
- **You pick what to import.** Each app's playlists and folders are shown with checkboxes. Plain playlists are ticked by default. Smart playlists are unticked and labelled; one you tick comes in as a plain playlist of the tracks it holds today.
- **Smart rules are not translated.** Music.app stores them in an undocumented binary format. What other apps' smart criteria Booth could offer in its own rules is a separate survey (BOO-141); date added as a rule is BOO-140.
- **Entries for tracks Booth doesn't have stay as missing rows** and reconnect when Booth finds the files.
- Serato is out of scope.

## 1. Playlist folders

A folder has a name and an optional parent folder (nesting to any depth, as iTunes allows). Playlists (plain, smart and gigs) have an optional folder. *Ruled while planning:* within a level, folders and playlists sort by name, as playlists already do; Booth has no hand order to extend.

- **Deleting a folder** moves its playlists and subfolders up one level. It never deletes a playlist.
- **Moving** a playlist or folder into another folder, or reordering within one, is allowed. A folder can't be moved into itself or its own descendants.
- **Desktop sidebar:** folders are collapsible, and whether each one is open is remembered per browser. *Ruled while planning:* one folder tree under Playlists; gigs keep their own section, which shows a folder only when it holds a gig. Empty folders show under Playlists. Dragging a playlist onto a folder moves it there; dragging to the section top-level moves it out.
- **Phone:** the same tree, indented, collapsible.
- **"Add to playlist" menu:** shows each playlist with its folder ("categories › ambient") and lets you search by either.
- **Backups:** the playlist log gains entries for creating, renaming, deleting and moving folders, and for moving a playlist. The baseline snapshot includes the tree. `scripts/restore-playlists.ts` rebuilds folders and puts playlists back in them. Like every restore, it is additive.
- **Stick export:** the stick writer already models playlist folders; writing Booth's tree onto a stick moved to the Sync to stick project.
- **Empty folders** aren't in the playlist log (it records each playlist's folder path), so a restore doesn't rebuild an empty folder.

## 2. Reading each app's playlists

### Music.app

From the library export Booth already reads (`~/Music/Music/Library.xml`, manual export):
- **Skipped:** the master library and built-in lists (`Master`, `Distinguished Kind`: Music, Downloaded and so on).
- **Folders:** `Folder` playlists. The parent comes from `Parent Persistent ID`.
- **Smart:** a playlist with `Smart Info`/`Smart Criteria` is smart. Its `Playlist Items` are its current tracks.
- **Entries:** `Playlist Items` list `Track ID`s. These map to persistent IDs within the same export, then to Booth's track through the `music` catalog entry. That entry is already followed onto managed copies (and handed-over originals), so tracks Booth now manages are found.
- **Identity for importing again:** `Playlist Persistent ID`.

### rekordbox

From the collection export Booth already imports:
- **The tree:** `<PLAYLISTS>` `NODE`s. `Type="0"` is a folder; `Type="1"` is a playlist.
- **Entries:** with `KeyType="0"`, entries reference collection `TrackID`s, and their `Location` is the file. With `KeyType="1"`, entries carry the location directly.
- **Matching tracks:** by file location, through the same lookup the rekordbox import uses for cues and grids. That covers files Booth reads in place, originals of managed copies, and handed-over originals' old paths.
- **Identity for importing again:** rekordbox's export has no playlist IDs, so a playlist is remembered by its folder path plus name. Renaming one in rekordbox makes it read as new. That's accepted: the cost is a second copy only if you tick it.
- Intelligent playlists, if the export includes them, are treated like smart ones. This needs checking with an export that has some.

## 3. Picking and importing

- **Where:** "Import playlists…" on the Apple Music panel and on the rekordbox panel in Sources. Later, the migration wizard's "Read in place" step can open the same screen.
- **The screen:** the app's folder tree with checkboxes, each playlist with its track count. Plain playlists are ticked, smart ones unticked and labelled "smart: comes in as today's tracks". Ticking a folder ticks what's under it.
- **Already imported:** a playlist appears as "imported on <date>", unticked. That includes one since deleted from Booth, so nothing returns unasked. Ticking it imports it again as a new playlist.
- **What an import creates:**
  - Folders and playlists, with the source's folder tree and track order. A folder already imported from the same app is reused, not duplicated.
  - A track listed twice in one playlist comes in once, because Booth playlists hold each track once.
  - An entry Booth can't match becomes a missing row, showing the artist and title from the export, and is reconnected by the existing relink once the file is in Booth.
- **Summary after import:** how many playlists and tracks were imported, how many entries are missing (with a hint to add their folder as a folder source), and how many duplicates were dropped.
- **Safety:**
  - Every created folder, playlist and entry goes through the same playlist log as hand edits, so backups and restores cover imports.
  - An import only adds. It never edits, renames, reorders or deletes an existing Booth playlist or folder, and never touches the source app's files.
  - It runs as one database transaction: an import that fails leaves nothing behind.
- **Record of imports:** a table of what was imported from where (app, source identity, the Booth playlist or folder created, when). It powers "imported on <date>" and folder reuse.

## Testing

- In-memory verify scripts with small sample exports for each app, covering:
  - folders nested two deep
  - a smart playlist, and a built-in list that must be skipped
  - an entry for a track Booth doesn't have, and a duplicate entry
  - a track Booth manages (its copy) and a handed-over original
  - importing again (nothing duplicated, deleted ones not restored unasked)
  - a failed import leaving nothing
- Folders: verify scripts for nesting, moves (including refusing a move into a descendant), deleting a folder (playlists move up), the playlist log and restore rebuilding the tree, and the stick writer's tree.
- A run on a scratch copy of Luke's library: his 8 Music.app playlists picked and imported (2 folders, 5 plain, smart ones unticked), checked against the export.
- rekordbox: Luke's export has essentially no playlists, so a sample export is built for the tests. A real one with playlists, and intelligent playlists, is worth getting from another DJ.
- UI checks on a throwaway server with the CDP harness: the sidebar tree, dragging into a folder, the import screen.

## Build order

1. **Playlist folders:** storage, the playlist log and restore, the server routes, the sidebar, phone and picker, the stick writer's tree.
2. **Reading Music.app playlists, and the import:** the reader, the record of imports, the import screen on the Apple Music panel, the summary.
3. **Reading rekordbox playlists:** the reader and the import screen on the rekordbox panel. *Done 2026-11-24*, with steps 1 and 2 (2026-11-22).

Each step ships usable on its own.

## Non-goals (for now)

- Translating smart rules from Music.app or rekordbox (BOO-141 surveys criteria instead).
- Keeping imported playlists in step with the source app.
- Serato.
- Exporting Booth playlists back to iTunes or rekordbox.
