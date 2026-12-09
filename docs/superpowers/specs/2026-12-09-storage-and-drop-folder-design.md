# Storage card and the "Add to Library" drop folder (BOO-241, BOO-242)

## Why

Booth's own places are invisible. When no folder has been chosen, files dropped in are filed into `~/.booth/library`, and the drop folder itself is `~/.booth/inbox`. Most people never see dot-folders, so a folder you're meant to drag downloads onto is one they can't find, and tracks filed there are effectively lost to them. The first takeover meanwhile suggests `~/Music/Booth`, so the app gives two answers to "where do Booth's files live".

The drop folder also gives no sign of life: it is checked only on the six-hourly sync, a file must look the same on two checks before it is taken, and the only record of what it did is in the sync history. The first real test (a batch of Bandcamp purchases) would have sat there for up to twelve hours.

## Goals

- One visible home under `~/Music/Booth`:
  - `~/Music/Booth/Library`: Booth's folder (managed copies and anything dropped in).
  - `~/Music/Booth/Add to Library`: the drop folder.
- **Storage card** (replaces "Your files"): about Booth-managed storage, i.e. the audio files Booth owns and the tags it writes into them. Always visible.
- **"Add to Library" is a special source** in the Sources card, with its own status and history.
- A drop lands within about a minute, usually seconds.

## Non-goals

- Booth's database (stars, notes, crates) is not part of Storage: not shown, not movable.
- Moving an existing library from the app. Change… only works while Booth's folder holds no files. (Luke's own library is moved once, by hand. See Migration.)
- Opening zips. Bandcamp downloads have to be unzipped first, as today.

## Anti-goals

- Storage must not look like a second Sources card. It shows one place, Booth's folder, not a list of folders.
- A drop must never be imported half-copied. The two-matching-checks rule stays.
- Files waiting in the drop folder must never be counted as library tracks, even when the drop folder sits inside Booth's folder.

## Approaches considered (how a drop is noticed)

1. **Check the drop folder about every 30 seconds**, and run the library sync when a file has settled. Simple and holds up after sleep and on external drives. A drop lands in about a minute.
2. **Have macOS notify Booth when files appear.** Booth reacts at once, but notifications can be missed (after sleep, on network drives), so this can't work alone.
3. **Keep the six-hourly sync and add a Check now button.** Least work, but it never feels like a drop folder.

**Picked: 1 and 2 together, plus Check now.** A notification starts a check straight away. The 30-second check is the safety net for anything missed. Whatever triggers it, a check only takes a file once two checks a few seconds apart see the same size.

## Design

### Folder defaults

- Default Booth folder: `~/Music/Booth/Library`. Default drop folder: `~/Music/Booth/Add to Library`. They replace the dot-folder defaults everywhere they are resolved (ingest, takeover, backup places, the forbidden-folder list, test-build data folders).
- Kept originals (hand-over) default to `~/Music/Booth/Kept Originals` rather than a folder next to Booth's folder, so all of Booth's places sit under one parent. (Builder's call on the exact rule: it should follow a chosen Booth folder's parent the same way it does today.)
- A folder someone already chose (the settings file) wins, as today. Files still sitting in the old `~/.booth/inbox` are picked up once and moved into the new drop folder, so nothing is stranded.
- The "don't import until a folder is chosen" idea from BOO-241 is dropped. The default is now visible, so importing into it is fine.
- **The library scan always skips the drop folder**, wherever it is, including its "Already in Booth" set-aside folder. Without this, any setup whose Booth folder is `~/Music/Booth` would read waiting files as tracks.

### Storage card

Replaces "Your files" in the same place on the hub. It is always shown. The old card hid itself once moving over was done.

```
Storage
  Booth keeps its own copies of your music here, with notes, stars and
  other details written into the files themselves.

  📁 ~/Music/Booth/Library       53 releases · 4.1 GB   [Show in Finder] [Change…]

  ── Moving over ─────────────────────────────── (only while steps remain)
  ✓ Back up first
  ● Let Booth manage your files         53 of 1,240 so far   [Manage more]
  ○ Point rekordbox at Booth's copies   Opens once…
  ○ Delete the old copies               Coming later
```

- One folder row: path, what's in it, Show in Finder, Change….
- Change… opens a folder picker. It works only while Booth's folder holds no audio files. Otherwise it is disabled, with a short line saying Booth can't move a library yet. The picker refuses the same places takeover refuses today (Music.app's media folder, a folder source, a backup, the drop folder).
- The move-over steps keep their current logic and copy, under a small heading, and disappear when nothing is left.
- Choosing the folder is no longer something you only meet at the first takeover: this row is where it lives. Takeover can still confirm it on first run.

### "Add to Library" in Sources

A row of its own, set apart from the connected services and folder sources (e.g. its own group at the top or bottom, with a folder icon), always present.

```
  ⤓ Add to Library      checked just now · 3 albums added yesterday   [Check now] [⚙]
    Drop downloads into ~/Music/Booth/Add to Library
```

- Status line: when it was last checked, and the last time something came in (what and when, in counts).
- Check now runs a check (and the sync if anything settled) immediately.
- Clicking the row (or ⚙) opens its modal:
  - where the folder is, Show in Finder, Change… (folder picker; allowed anywhere under `~/Music/Booth`, refused inside Booth's folder itself, a folder source, Music.app's media folder or a backup)
  - the last few imports: release names and track counts, when
  - what was already in Booth (left in the drop folder's "Already in Booth" folder)
  - what failed, with the reason, still sitting in the folder
  - a reminder that zips need unzipping first
- If a zip is sitting in the folder, the row says so ("1 zip, unzip it to add it"), since that is the most likely first-time mistake.

### Noticing a drop

- A watcher on the drop folder starts a check as soon as anything changes. A timer runs a check every ~30 s regardless.
- A check lists the folder (cheap). If nothing new or changing, it stops there and records "checked at".
- Files that have settled (same size on two checks a few seconds apart) trigger a normal local sync, which already ingests then indexes. While a file is still changing, the next check is scheduled a few seconds out rather than waiting for the timer.
- At most one sync runs at a time. A check that finds settled files while a sync is running waits for it.
- The six-hourly sync is unchanged.

### What gets recorded

Ingest today records counts only. To show "what came in", each import records the releases and track counts it added, what was already in Booth, and failures, plus the time of the last check. Builder decides where (sync run summary or a small table). It needs to survive restarts; "checked at" doesn't.

## Migration of Luke's library (one-off, by hand)

Luke's Booth folder is `~/Music/Booth` holding 53 managed files directly. Nothing outside Booth points at them: no hand-overs, and the kept-originals folder is empty. Moving them to `~/Music/Booth/Library` is safe if Booth's stored paths move with them. A plain move followed by a sync could treat them as new files and detach stars and notes.

Steps, with bun dev stopped:
1. Back up the database with sqlite's backup command (not `cp`).
2. Move the artist folders from `~/Music/Booth/` into `~/Music/Booth/Library/`. Leave `~/Music/Booth Kept Originals` (empty) to be removed or moved to `~/Music/Booth/Kept Originals`.
3. In one transaction, rewrite the `~/Music/Booth/` path prefix to `~/Music/Booth/Library/` wherever Booth stores it (file paths, match keys, catalog locations, source facets: 53 + 53 + 4 + 4 rows today; re-survey before running).
4. Point the dev settings' Booth folder at `~/Music/Booth/Library`.
5. Start bun dev, sync, check: same track count, the 53 files present, no new "missing" files, stars and notes on a few moved tracks intact.

Luke runs or approves each destructive step.

## Left to the builder

- Exact copy for the Storage card and the Add to Library row and modal (house style in `docs/CONTEXT.md`).
- Where import history is stored, and how many past imports the modal shows.
- Watcher details (recursive or not, debounce) and the exact settle delay.
- Whether the old `~/.booth/inbox` pickup is a one-time move or a permanent second place to check (prefer one-time).
- Updating `docs/CONTEXT.md`: the drop folder section still describes `~/.booth/library` as the library folder.
