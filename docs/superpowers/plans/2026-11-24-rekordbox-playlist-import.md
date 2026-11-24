# rekordbox playlist import — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Pick playlists and folders from rekordbox's collection export and import them into Booth once, the same way Apple Music playlists import.

**Architecture:** A reader turns the export's `<PLAYLISTS>` tree into the same `SourcePlaylist[]` the Music.app reader produces, so the existing import engine (`playlistImport.ts`), record and screen are reused. Tracks are matched by file location through the lookup the rekordbox import already uses for cues and grids, now shared.

**Spec:** `docs/superpowers/specs/2026-11-22-playlist-import-design.md` §2 (rekordbox) and build step 3.

## Global Constraints

- Same as the Apple Music import: once, only adds, all or nothing, log lines held until commit, missing entries kept.
- rekordbox's export has no playlist ids: a playlist's identity is its folder path plus name (names joined by U+241F), with `#2`, `#3` for siblings sharing a name. Renaming in rekordbox makes it read as new.
- `NODE Type="0"` is a folder, `Type="1"` a playlist; the top `ROOT` folder isn't shown. `KeyType="0"` entries reference collection `TrackID`s; `KeyType="1"` entries are locations. An entry whose track isn't in the collection becomes a missing row named by its location's file name.
- The screen shows "Playlists from rekordbox" only when rekordbox is connected.
- Tests never touch `~/.booth` or rekordbox's own files; the reader takes the XML as a string.

## Review Focus

1. A playlist entry pointing at a collection track whose file Booth reads through a managed copy or a handed-over original: matched, not missing. → Task 2 test.
2. Two playlists with the same name in one folder, and a playlist named like a folder: distinct identities, stable across re-reads. → Task 1 test.
3. A `KeyType="1"` (location) playlist, and an entry for a TrackID not in the collection. → Task 1 test.
4. A cut-off export: refused with the existing "looks cut off" message, never a partial tree. → Task 1 test.

---

### Task 1: Reading rekordbox playlists

**Files:** Create `src/lib/server/library/rekordboxPlaylists.ts`; Test `scripts/verify-rekordbox-playlists.ts`.

**Produces:** `readRekordboxPlaylists(xml: string): SourcePlaylist[]` (entries' `key` = NFC file path).

- [ ] Write the test (sample export with: ROOT → folder "Gigs" → playlists "Sat" (KeyType 0: tracks 2, 1, 9 where 9 isn't in the collection) and "Sat" again; a top-level KeyType 1 playlist; a folder "Sat" next to a playlist "Sat"; a cut-off copy).
- [ ] Run it: fails (module missing).
- [ ] Implement: collection map from `<TRACK TrackID=… Location=… Name=… Artist=… Album=…>`; a tag scanner over `<PLAYLISTS>…</PLAYLISTS>` keeping a stack of open folder NODEs; identities from the name path; refuse when `</DJ_PLAYLISTS>` or `</PLAYLISTS>` is missing (`IncompleteExportError`).
- [ ] Run it: passes. Commit `feat(import): read rekordbox playlists and folders (BOO-102)`.

### Task 2: Matching by location, shared with the rekordbox import

**Files:** Modify `src/lib/server/library/rekordbox.ts` (export `trackIdsByPath(db): Map<string, string>`, used by `importRekordbox`; joins `track` so dead links don't match); Test `scripts/verify-rekordbox-playlists.ts` (add a case with an in-memory library: a file read in place, a managed copy's original, a handed-over original's old path, a link to a deleted track).

- [ ] Add the failing case; run (fails: not exported).
- [ ] Implement and switch `importRekordbox` to it.
- [ ] Run this test and `verify-rekordbox-catalog.ts`, `verify-handover-sync.ts`: pass. Commit `feat(import): one location lookup for rekordbox facts and playlists (BOO-102)`.

### Task 3: The rekordbox import screen

**Files:** Create `src/routes/api/playlists/import/rekordbox/+server.ts` (GET `?probe=1` → `{ connected }`; GET → items; POST `{ pick }` → summary, source `'rekordbox'`); Modify `PlaylistImportPanel.svelte` (props `source: 'music' | 'rekordbox'`, `title`; probe hides the rekordbox panel when not connected), `SyncRunHistory.svelte` (second panel).

- [ ] Implement; `bun check` clean.
- [ ] Throwaway server with a sample rekordbox export (written to scratch) as `REKORDBOX_XML_PATH`: screenshot the panel, import, screenshot the sidebar. Commit `feat(import): pick and import rekordbox playlists from Sources (BOO-102)`.

### Task 4: Docs

- [ ] CONTEXT (the playlist import bullet: rekordbox reader, identity by path, shared lookup) and the spec's step 3 marked done. Commit.
