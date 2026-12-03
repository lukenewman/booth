# Sync to stick — design

Linear project: Sync to stick (P-BOO-5). Related: BOO-116 (does Booth's analysis outrank rekordbox's tempo), closed by milestone 1.

## Goal

From the Booth app, keep a USB stick that Pioneer players read in step with the playlists you choose, copying only what changed, with Booth's own analysis (tempo, beat grid, waveforms) so a DJ with no rekordbox gets a real stick.

Who it's for: DJs like our first test DJ, who makes playlists in iTunes, copies them to a stick as plain folders, and browses folders on an XDJ with no waveforms, grids or BPM. When he buys music he overwrites the whole stick folder so he doesn't miss anything. Booth can now import his iTunes playlists (and rekordbox's, with folders); this is the other half.

What success looks like:
- He plugs a stick into his XDJ and browses his Booth playlists, in their folders, with waveforms, beat grids and BPM.
- After buying music he syncs again and only the new and changed tracks are copied.
- Booth tells him when a stick is out of date, plugged in or not.
- Booth's analysis is the default; a rekordbox user can choose rekordbox's instead.

## Decisions

- **Booth's analysis is the default, rekordbox's is opt-in.** One library-wide setting, "Analysis: Booth (recommended) / rekordbox where available", shown only when rekordbox is connected. It decides both the BPM Booth shows and which analysis goes on a stick, so Booth and the deck always agree. Under "rekordbox", a track rekordbox has analysed uses rekordbox's tempo and its own analysis files (copied, as the spike does, so hand fixes survive); a track it hasn't falls back to Booth's. Booth analyses in the background either way, so switching back is instant. This settles BOO-116: Booth's beat tracker outranks rekordbox's tempo by default. Per-track choice waits for a track view (see Later).
- **Analysis this round is tempo, beat grid and waveforms.** Grids are computed and written to the stick with no way to view or fix them in Booth yet; they were right on every track of the XDJ-700 test, including where rekordbox was off. Key detection, cues, and grid or cue editing are later work.
- **No cues this round,** not even rekordbox's. The spike can carry them; turning that on later is small.
- **A stick holds one export: Booth's.** Picking a stick with a rekordbox export shows a takeover warning once; Booth's database then replaces rekordbox's. Every other file stays, including rekordbox's copied audio. The warning says not to open the stick in rekordbox again, because rekordbox rewrites a stick's database whenever it has it open.
- **No plain folders.** Every Pioneer player that reads USB reads this database. Folder browsing on a Booth stick still works (audio by artist and album). Existing folders on a stick, such as the test DJ's, are left alone.
- **Booth prompts, never syncs by itself.** A plugged-in, out-of-date stick shows what a sync would do and a Sync button. Automatic syncing risks a stick pulled mid-copy by someone grabbing it for a gig.
- **Files a player may not play are converted for the stick.** Lossless formats (FLAC, Apple Lossless) become AIFF; anything else outside MP3, AAC, WAV and AIFF becomes high-bitrate MP3. The library file is never touched. A stick copy is reused until its source changes.
- **Ticking a folder means everything in it, now and later.** A playlist added to a ticked folder makes the stick out of date. Single playlists can be ticked anywhere. Smart playlists sync as what they hold at sync time.
- **A gig becomes a folder:** one playlist per section in order, plus a playlist of the whole set. Unsorted appears only when it has tracks. Only sketched tracks with a playable file go on; crated records are not copied as such.
- **Booth keeps a record of what it wrote, on the stick** (approach chosen over re-reading the stick from scratch, which can't tell analysis versions or stale conversions, and over building the stick image on the laptop, which costs the stick's size in disk). Booth also keeps its own note of each stick so it can say a stick is behind while unplugged.
- **Sticks are laptop-only.** Their settings aren't edits and don't reach the phone or Booth Cloud.
- **The beat model is downloaded once,** on first analysis, from a Booth GitHub release, checked by hash, kept in Booth's data folder, so the app and its updates stay small.
- **Intel Macs get waveforms and the old tempo estimate, no beat grids:** the model runtime has no Intel build here. The Intel zip leaves it out, and the Analysis panel says grids need an Apple Silicon Mac.

## Milestone 1: Booth's analysis

**What is made per track,** from one full decode of the file:
- Tempo and a beat grid (fixed tempo pinned to a first downbeat) from the beat tracker already running in Booth via ONNX, folded into 70–180 BPM and shifted onto rekordbox's time base, as the spike does.
- Waveforms in every form players read: the blue preview, tiny preview and scrolling detail older players such as the XDJ-700 show, and the colour preview and detail newer players show.
- For MP3s, the seek index players use to jump accurately in variable-bitrate files (Booth already reads MP3 frames for cue offsets).

Tracks with no steady pulse get waveforms and no grid or BPM, matching today's rule that a missing BPM beats a confident wrong one.

**Stored against the audio file, not the track,** so a moved or re-keyed file keeps its analysis. Each result carries the analysis version that made it; a better tracker later re-analyses by version, not by guesswork. Tempo and grid in the database; waveform data as files under Booth's data folder, like artwork.

**Replaces the old tempo estimator** as Booth's tempo. The old estimate stays only as a fallback for tracks not yet analysed.

**Runs in a background queue in separate worker processes** (the tracker holds about 1.6 GB and never releases it, and Bun crashes tearing it down, so it can't run in the server process). Normal mode: one worker at low priority. Tracks in stick playlists go first; new tracks join after each library sync; the queue survives restarts. Fast mode: several workers, sized to the machine's memory, behind a warning about heat, fan noise and battery; it drops to one worker on battery unless overridden. About 10 s of CPU per track, so a 4,400-track library is about 12 CPU-hours.

**Analysis panel** in Sources, beside rekordbox's: progress through the library, the fast-mode switch with its warning, and the Booth/rekordbox choice when rekordbox is connected.

**First step, before the queue and panel:** build complete analysis files from scratch for a handful of tracks (players have only ever seen rekordbox-made or rekordbox-edited ones), write them to a scratch folder, check them with rekordcrate and the crate-digger parser, then test on the XDJ with Luke's go-ahead.

## Milestone 2: the sync engine

**Recognising a stick:** a Booth file inside the stick's Pioneer folder holds the stick's id and the record of what Booth wrote: for each track, the library track, its path on the stick, its size, what the stick copy was made from (source file and whether it was converted), the analysis it carries, and its track number in the stick's database. A stick is known by that file, not its volume name.

**Desired state** comes from the ticked folders and playlists: the folder tree, gigs as folders, smart playlists as they stand. Tracks without a playable file (Discogs-only records, missing files) are listed in the summary, not failures.

**Where audio goes:** under the stick's Contents folder by artist and album, as rekordbox does, with names made safe for FAT32 and exFAT and collisions numbered. A track keeps its path from one sync to the next, because players find analysis by a hash of the path.

**A sync, in order:**
1. **Checks:** rekordbox not running; stick writable; enough space for the result; no file over the file system's size limit (4 GB on FAT32). If the stick has a rekordbox export Booth didn't make, or rekordbox has written to it since Booth's last sync (its database no longer matches Booth's record), show the takeover warning first.
2. **Copy** new or changed audio (converting where needed), and write each track's analysis into the folder its path hashes to. A track whose analysis changed (new version, flipped setting) gets only its analysis rewritten.
3. **Rebuild the database:** tracks, artists, albums, artwork, tempo, the playlist tree. History playlists the player wrote are read out of the old database and carried across; track numbers stay stable, so history keeps pointing at the right songs. Entries for removed tracks are dropped. The new database is written beside the old one and swapped in last, after re-checking that rekordbox isn't running.
4. **Remove** audio and analysis for tracks no longer in any ticked playlist; update Booth's record.

**Left alone:** everything outside Booth's files, including plain folders, a taken-over stick's old rekordbox audio, and the player's own analysis for tracks Booth didn't write.

## Milestone 3: the sync manager

- **Sticks section** in the sidebar, under Gigs, on the laptop only. Each set-up stick shows its status: up to date; "12 changes · Sync" when plugged in; "4 playlists behind" when not.
- **Detection:** Booth checks every few seconds for removable drives formatted the way players read. A new one appears in the sidebar as "Untitled stick · Set up", never as a pop-up. "Not a DJ stick" hides that drive for good.
- **A stick's page:** editable name; a space bar (Booth's files, other files, free now, free after the sync); the folder and playlist tree with tick boxes; what the next sync will do (tracks to add and remove, playlists changed, analysis updates, conversions, tracks that can't go and why); Sync, live progress ("Copying 34 of 120 · artist – title", "Don't unplug"), summary, Eject. When a sync is held back, the button says why: rekordbox is open, not enough space, takeover not confirmed. If tracks still lack analysis, the sync analyses them first and says so.
- A playlist's own page shows which sticks it's on.

## Failures

- **Stick pulled, or disk full, mid-sync:** the old database is still in place, so the player sees the previous set. Booth's record updates only after the swap. The next sync spots half-copied files by size and redoes them.
- **A track that won't decode:** copied without analysis, listed in the summary. **One that won't convert:** left off, listed. The rest of the sync carries on.
- **rekordbox opens mid-sync:** checked again before the database swap; the sync stops before writing the database.

## Testing

- Scratch folders stand in for sticks. Throwaway servers on port 5197 with BOOTH_DB_PATH and the other BOOTH_*_PATH variables pointed at scratch, on a `sqlite3 .backup` copy of the library; never `~/.booth/booth.db`.
- Every database and analysis file Booth writes is parsed by rekordcrate and the crate-digger Kaitai parser.
- Scripted round trips: sync, change playlists, sync again, check only the expected files changed and the rest are untouched; kill a sync partway and check the stick still parses with the old set; plant history rows in a stick's database and check they survive a sync.
- Real-stick tests, each only with Luke's go-ahead: Booth-made analysis files on the XDJ (early milestone 1); a full sync, play a few tracks, resync, check history and grids (end of milestone 2); a takeover of a rekordbox stick, ideally a spare.

## Later

Filed as Linear tickets: key detection (BOO-143) (score candidates against rekordbox's keys; check licences — common detectors are GPL/AGPL and many trained key models are non-commercial); cues (BOO-144); a track view with waveform, scrubbing, and grid and cue editing (BOO-145); per-track rekordbox/Booth choice (BOO-146); pulling deck history into Booth (BOO-147); plain folders for non-Pioneer players (BOO-148).
