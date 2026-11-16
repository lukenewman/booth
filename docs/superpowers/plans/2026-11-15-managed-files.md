# Managed files (migration step 6b) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make "managed" mean what the app now promises. A managed release's names come from its own files. Renames and edits made in Booth are written into those files. Undo says what would be lost. Loose tracks can be managed. The drop folder files arrive tagged and de-duplicated.

**Architecture:** A managed copy's tags become the source of truth for its names, and a release key written into every copy keeps the release's identity stable whatever it is called. Edits (star, note, vetted, tempo) go through a small persisted queue that writes the copy with the safe writer, batched per track and taking turns with sync through the library lock. Renames write synchronously, then update the database, with the BOO-98 merge reused for the local/Discogs pairing case.

**Tech Stack:** SvelteKit + Bun, bun:sqlite, taglib-wasm 2.2.2 (writer), music-metadata (reader), ffmpeg (test fixtures). There is no test runner: tests are `bun verify scripts/verify-*.ts` scripts with in-memory databases and temp directories.

**Spec:** `docs/superpowers/specs/2026-11-02-migration-and-sources-design.md`, sections 3 ("After takeover", "Undo") and 4. Ticket: BOO-112, which absorbs BOO-100 and BOO-77. The previous plan, `docs/superpowers/plans/2026-11-03-takeover.md`, describes what 6a built.

## Global Constraints

- **Originals are never written, moved or deleted.** Every write in this plan targets a file that has an `audio_file` row with `ownership = 'booth'` and a path inside Booth's folder (`resolvedLibraryRoot()`). Assert both before any write.
- **The audio must not change:** all tag writes go through `writeTags`, which fingerprints the result and refuses a mismatch.
- **A file's location is fixed once it's in Booth's folder.** Later tag changes never move or rename the file (spec section 3, step 1).
- **No Booth-only stored names** (BOO-98 was reverted for this). A rename lives in the files' tags. The database only mirrors what the next sync would read.
- **Renaming is offered only on managed releases.** On a linked release the UI reads "Let Booth manage this release to rename it".
- **User-facing words:** "Managed" / "Linked" / "let Booth manage" / "go back to the linked files". Never "take over" in the UI ("takeover" stays the code's word).
- **Verification:**
  - `bun check` must be clean, and every `scripts/verify-*.ts` this plan touches must pass.
  - UI checks use headless Chrome over CDP with `--window-size=1400,900`, against a throwaway server: `bun --bun vite dev --port 5197 --strictPort` with `BOOTH_DB_PATH`, `BOOTH_INBOX_PATH`, `BOOTH_BACKUP_PATH`, `BOOTH_SETTINGS_PATH` and `BOOTH_LIBRARY_PATH` pointed at scratch.
  - Never point anything at the live server on :5173 for writes. Kill only your own PID, never broad-pkill vite or bun.
  - Copy `~/.booth/booth.db` only with `sqlite3 .backup`.
- **Commits:** on main, referencing BOO-112, ending with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Don't push.

## Review Focus

1. **A crash or a sync between a rename's file writes and its database update.** The release must not split in two or lose its stars, vetted flag, crate rows or Discogs pairing. The release key is what guarantees this (Task 2's test, Task 4's crash test).
2. **Un-starring, un-vetting or clearing a note.** The copy must stop saying it. Clearing a note must restore whatever comment the original carried, such as a Bandcamp URL that Booth reads for its "from Bandcamp" line, not blank it (Task 1).
3. **An edit made while a sync runs, or a burst of edits.** The result is exactly one rewrite per track holding the latest state, written after the sync, with nothing lost across a restart (Task 3).
4. **Copies Booth can't write (WAV).** Their names keep coming from Music.app, renaming a release containing one is refused with a reason, and edits to them are skipped without raising anything (Tasks 2, 3, 4).
5. **Renaming a release to a name another release already has.** Merge only a local/Discogs pair, as BOO-98 did. Refuse anything else with a reason, and change nothing (Task 4).

---

## File structure

| File | Responsibility |
|---|---|
| `src/lib/server/library/tag_schema.ts` (modify) | `BoothTrackFacts` gains `releaseKey` and `restoreComment`; `toTagWrite` reports the keys to remove |
| `src/lib/server/library/tag_writer.ts` (modify) | Removes cleared keys and rating; writes everything else as now |
| `src/lib/server/takeover/engine.ts` (modify) | `factsForTrack` adds the release key, the shown tempo and the original's comment |
| `src/lib/server/sources/local/localResult.ts` (modify) | A copy with Booth tags gets its names and release from its own tags |
| `src/lib/server/library/ownedWrites.ts` (create) | The persisted, batched queue that writes edits into managed copies |
| `src/lib/server/db/migrations/024_owned_write.sql` (create) | The queue's table |
| `src/routes/api/library/tracks/[id]/{star,note,bpm}/+server.ts`, `releases/[id]/vet/+server.ts` (modify) | Queue a write after the database change |
| `src/lib/server/library/rename.ts` (create) | `renameRelease`, `renameTrack`; the BOO-98 merge |
| `src/routes/api/library/releases/[id]/name/+server.ts`, `tracks/[id]/name/+server.ts` (create) | Rename endpoints |
| `src/lib/components/ReleaseDetail.svelte`, `TrackDetail.svelte` (modify) | Rename UI; managed/linked control on loose tracks |
| `src/lib/server/takeover/undo.ts` (modify) | `undoPreview.lost` lists renames |
| `src/lib/server/takeover/{engine,status,runner}.ts` (modify) | The loose-track unit `track:<id>` |
| `src/lib/server/sources/local/ingest.ts` (modify) | Drop folder: fingerprint dedupe and tags on arrival |
| `scripts/verify-owned-names.ts`, `verify-owned-writes.ts`, `verify-rename.ts`, `verify-loose-takeover.ts` (create); `verify-tag-writer.ts`, `verify-ingest.ts`, `verify-takeover-review.ts` (modify) | Tests |

---

### Task 1: The writer clears what's gone and carries the release key and shown tempo

**Files:**
- Modify: `src/lib/server/library/tag_schema.ts`
- Modify: `src/lib/server/library/tag_writer.ts`
- Modify: `src/lib/server/takeover/engine.ts` (`factsForTrack`)
- Test: `scripts/verify-tag-writer.ts` (append a section)

**Interfaces:**
- Produces:
  - `BoothTrackFacts.releaseKey?: string`, written to `BOOTH_RELEASE_KEY`.
  - `BoothTrackFacts.restoreComment?: string`: the comment to write when there is no note (the original file's own comment).
  - `TagWrite.remove: string[]`: property keys to delete (`BOOTH_STARRED`, `BOOTH_VETTED`, `COMMENT`).
  - `TagWrite.ratingStars` is now always set: 5 when starred, 0 otherwise.
  - `BOOTH_KEYS.releaseKey = 'BOOTH_RELEASE_KEY'`.
  - `factsForTrack(db, trackId)` additionally returns `releaseKey` (the release's local `source_link.external_id`), `restoreComment` (the original's cached `tags.comment`, if the track's file is a copy), and `bpm` = the tempo Booth shows (`resolveBpm` over the track's facets plus its tapped tempo, whose precedence is rekordbox → Booth's analysis → Music.app tag → tap), replacing `bpmAnalyzed`. The file says what Booth shows; changing that order (e.g. letting a better analysis outrank rekordbox) is the analysis project's call, and files follow on their next write.

- [ ] **Step 1: Write the failing test.** Append to `scripts/verify-tag-writer.ts`, before its final failure check, using the file's existing `tone()` helper and `check()`:

```ts
// --- 6b: clearing what's gone (2026-11-15) ------------------------------------
for (const [name, codec] of [['clear.mp3', 'libmp3lame'], ['clear.m4a', 'aac'], ['clear.flac', 'flac']] as const) {
  const path = await tone(name, codec);
  await writeTags(path, { starred: true, vetted: true, note: 'warm-up', releaseKey: 'itunes-album:abc', restoreComment: 'https://x.bandcamp.com' });
  let t = await readTags(path);
  check(`${name}: starred, vetted, note and release key written`, [t.booth.STARRED, t.booth.VETTED, t.comment, t.booth.RELEASE_KEY], ['1', '1', 'warm-up', 'itunes-album:abc']);
  await writeTags(path, { starred: false, vetted: false, releaseKey: 'itunes-album:abc', restoreComment: 'https://x.bandcamp.com' });
  t = await readTags(path);
  check(`${name}: un-starred and un-vetted are gone`, [t.booth.STARRED ?? null, t.booth.VETTED ?? null], [null, null]);
  check(`${name}: a cleared note gives the original's comment back`, t.comment, 'https://x.bandcamp.com');
  check(`${name}: rating cleared`, t.rating ?? 0, 0);
  await writeTags(path, { starred: false });
  t = await readTags(path);
  check(`${name}: no note and nothing to restore: no comment`, t.comment ?? null, null);
}
```

- [ ] **Step 2: Run it and watch it fail.**
  Run: `bun verify scripts/verify-tag-writer.ts`
  Expected: `✗ … un-starred and un-vetted are gone`, because the old writer only adds keys and never removes them.

- [ ] **Step 3: Implement.** In `tag_schema.ts`:

```ts
// in BOOTH_KEYS
  releaseKey: 'BOOTH_RELEASE_KEY',

// in BoothTrackFacts
  /** The release's local external id, so a rename never changes which release a copy belongs to. */
  releaseKey?: string;
  /** The comment to write when there's no note: the original file's own (a Bandcamp URL, say). */
  restoreComment?: string;

// in TagWrite
  /** Property keys to delete: a flag turned off, a note cleared with nothing to restore. */
  remove: string[];

// toTagWrite, replacing the flag/comment/rating lines
  put(BOOTH_KEYS.releaseKey, facts.releaseKey);
  const remove: string[] = [];
  // Flags are written only when true; when false they're removed, so a copy
  // never claims a star that was taken away.
  if (facts.starred) put(BOOTH_KEYS.starred, '1'); else remove.push(BOOTH_KEYS.starred);
  if (facts.vetted) put(BOOTH_KEYS.vetted, '1'); else remove.push(BOOTH_KEYS.vetted);
  const write: TagWrite = { custom, remove };
  if (facts.names) write.names = facts.names;
  const comment = facts.note || facts.restoreComment;
  if (comment) write.comment = comment; else remove.push('COMMENT');
  if (facts.bpm !== undefined) write.bpm = facts.bpm;
  write.ratingStars = facts.starred ? 5 : 0;
  return write;
```

In `tag_writer.ts`, in the second pass (the one that already opens the file for the rating), always open it and remove before saving:

```ts
    let bytes = new Uint8Array(tagged);
    const file = await (await lib()).open(bytes);
    try {
      // applyTags only adds: a flag turned off or a cleared comment has to be removed.
      for (const key of write.remove) file.removeProperty(key);
      if (write.ratingStars !== undefined) file.setRating(POPM_STAR_VALUES[write.ratingStars]);
      file.save();
      bytes = new Uint8Array(file.getFileBuffer());
    } finally {
      file.dispose();
    }
```

If `removeProperty('BOOTH_STARRED')` doesn't remove the field in one container (check the M4A run in particular, where custom keys are freeform atoms), list `file.properties()` keys in that container. Remove under the spelling it uses there, and record that as a ruling.

In `engine.ts` `factsForTrack`:

```ts
  const releaseKey = t.release_id
    ? (db.prepare(`SELECT external_id FROM source_link WHERE source = 'local' AND entity_kind = 'release' AND entity_id = ?`).get(t.release_id) as { external_id: string } | null)?.external_id
    : undefined;
  // The original's own comment: put back when the note is cleared.
  const original = db
    .prepare(`SELECT o.tags FROM source_link sl JOIN audio_file c ON c.id = sl.external_id JOIN audio_file o ON o.id = c.copy_of
               WHERE sl.source = 'local' AND sl.entity_kind = 'track' AND sl.entity_id = ?`)
    .get(trackId) as { tags: string | null } | null;
  let restoreComment: string | undefined;
  try { restoreComment = original?.tags ? (JSON.parse(original.tags) as FileTags).comment || undefined : undefined; } catch { restoreComment = undefined; }
  // The tempo Booth shows (rekordbox, then analysis, then the tag, then a tap), not only the analysis.
  const tapped = db.prepare(`SELECT tapped_bpm FROM track WHERE id = ?`).get(trackId) as { tapped_bpm: number | null };
  const facetRows = db.prepare(`SELECT source, key, value FROM source_facets WHERE entity_kind = 'track' AND entity_id = ?`).all(trackId) as FacetLike[];
  const shown = resolveBpm([...facetRows, ...tappedBpmFacets(tapped.tapped_bpm)]);
```

Return `releaseKey`, `restoreComment`, and `bpm: shown?.value ?? (typeof facet.bpmAnalyzed === 'number' ? facet.bpmAnalyzed : undefined)`. For a track whose file isn't a copy yet (the takeover path), use the in-place file's own comment instead: `SELECT f.tags … WHERE f.id = sl.external_id`. A single query that coalesces the original's tags and the file's own does both. Check `resolveBpm`'s and `tappedBpmFacets`' exact `FacetLike` shape in `library/bpm.ts`, and match it.

- [ ] **Step 4: Run it and watch it pass.**
  Run: `bun verify scripts/verify-tag-writer.ts && bun verify scripts/verify-takeover-engine.ts && bun verify scripts/verify-takeover-review.ts && bun verify scripts/verify-takeover.ts`
  Expected: all pass. The takeover suites compare tags with `tagDifferences`. If one fails on `bpm` because the fixture expected the analysed tempo, update `tagDifferences` in `takeover/rebuild.ts` to compare against the same `factsForTrack` output, not the fixture. Record that as a ruling, since this deliberately replaces 6a ruling 6 (copies get Booth's analysed tempo).

- [ ] **Step 5: Commit.**

```bash
git add src/lib/server/library/tag_schema.ts src/lib/server/library/tag_writer.ts src/lib/server/takeover/engine.ts src/lib/server/takeover/rebuild.ts scripts/verify-tag-writer.ts
git commit -m "feat(tags): clear what's gone, carry the release key and the tempo Booth shows (BOO-112)"
```

---

### Task 2: A managed copy's names and release come from its own tags

**Files:**
- Modify: `src/lib/server/sources/local/localResult.ts`
- Create: `scripts/verify-owned-names.ts`

**Interfaces:**
- Consumes: `BOOTH_KEYS.releaseKey` (Task 1); `readTags`' `booth` map, with the prefix stripped, so the key is `RELEASE_KEY`.
- Produces: in `buildLocalResult`, a catalog-listed file whose stand-in is a copy with Booth tags and a title emits:
  - `title`, `artist`, `album` and `position` from the copy's tags;
  - `releaseExternalId = copy.tags.booth.RELEASE_KEY ?? groupIdFor(copy.tags)`;
  - every catalog facet (play count, date added, kind…) unchanged.

  Its release object is built from the copy's tags (title = album, artist = albumArtist ?? artist, year) with the catalog release's `thumbUrl`/`coverUrl`/`facets` carried over, and it **replaces** the catalog's release with the same external id. A copy without Booth tags (WAV) keeps the catalog's names.

- [ ] **Step 1: Write the failing test** `scripts/verify-owned-names.ts`. Copy the harness from `scripts/verify-folder-sources.ts`: fake files of `audio\ntitle\nno` lines, an in-memory DB, `buildLocalResult` + `collate`. Make the fake `readTags` return a `booth` map and album fields from extra lines:

```ts
/**
 * Managed copies are named by their own tags. Load-bearing claims:
 *  - a copy whose tags carry Booth's names shows those names, not Music.app's;
 *  - renaming the album in the copies' tags renames the same release (same id,
 *    star, vetted and crate row kept), because the release key in the tags
 *    holds its identity;
 *  - a copy with no Booth tags (WAV) keeps Music.app's names;
 *  - the release keeps Music.app's cover.
 * Run: bun verify scripts/verify-owned-names.ts
 */
// Fixture: Music.app lists /m/A/01.mp3 (title "One", album "Album", artist "Artist", release "itunes-album:rel")
// with a copy /booth/Artist/Album/01 One.mp3 (audio_file ownership 'booth', copy_of = original)
// whose tags are: title "One", artist "Artist", album "Album", albumArtist "Artist", booth { RELEASE_KEY: 'itunes-album:rel', DATE_ADDED: '2020-01-01' }.
// Sync once; star the track; set vetted; add the release to a gig crate (playlist_release).
// 1. Change the copy's fake tags to album "Album (Remastered)", title "One (Edit)". Sync.
//    assert: same release id, title 'Album (Remastered)'; track title 'One (Edit)'; starred_at, vetted_at, playlist_release row intact.
// 2. Second sync: tracksDeleted 0, releasesUpserted unchanged, no new release rows.
// 3. A second copy with booth {} (WAV-like): its track keeps the catalog title.
// 4. release.thumb_url equals the catalog release's thumbUrl ('/api/artwork/x.jpg' in the fixture).
```

Write each numbered line as real `assert(...)` calls against `SELECT … FROM release/track/playlist_release`, following `verify-folder-sources.ts`. Insert the copy row directly: `INSERT INTO audio_file (id, path, ownership, copy_of, fingerprint, tags, present) VALUES (…, 'booth', <originalId>, …)` after the first sync has created the original's row.

- [ ] **Step 2: Run it and watch it fail.**
  Run: `bun verify scripts/verify-owned-names.ts`
  Expected: FAIL at claim 1. The title is still "One", because names come from the catalog.

- [ ] **Step 3: Implement.** In `buildLocalResult`'s catalog loop:

```ts
    for (const ct of c.tracks) {
      const file = standIn(files.get(ct.path));
      if (!file || file.excluded || emitted.has(file.id)) continue;
      emitted.add(file.id);
      const owned = ownedNames(file, input.groupIdFor);
      if (owned) {
        tracks.push({ ...ct.track, ...owned.track, externalId: file.id, durableId: true, filePath: file.path });
        const fromCatalog = ct.track.releaseExternalId ? catalogReleases.get(ct.track.releaseExternalId) : undefined;
        if (owned.release) ownedReleases.set(owned.release.externalId, { ...fromCatalog, ...owned.release, facets: fromCatalog?.facets ?? owned.release.facets });
      } else {
        tracks.push({ ...ct.track, externalId: file.id, durableId: true, filePath: file.path });
      }
    }
```

Before the loop, build `catalogReleases` (a Map of external id to `SourceRelease`) from every catalog. After all loops, overwrite with `for (const [id, r] of ownedReleases) releases.set(id, r)`, so the copy's names win for that release. Add the helper:

```ts
/** A managed copy's own names, when it carries Booth's tags: what Booth wrote is what Booth shows. */
function ownedNames(file: FileRow, groupIdFor: (t: FileTags) => string | undefined) {
  const t = file.tags;
  if (file.ownership !== 'booth' || !t || !t.title || !Object.keys(t.booth).length) return null;
  const releaseExternalId = t.booth.RELEASE_KEY || groupIdFor(t);
  return {
    track: { title: t.title, artist: (t.artist ?? '').trim(), album: t.album, position: t.trackNumber != null ? String(t.trackNumber) : undefined, releaseExternalId },
    release: releaseExternalId && t.album
      ? { externalId: releaseExternalId, title: t.album, artist: (t.albumArtist ?? t.artist ?? '').trim(), year: t.year }
      : null,
  };
}
```

Check `FileRow` has `ownership`. If it doesn't, add it to `fileList.ts`'s row mapping, which already selects it, and record that.

Then update the header comment's "Switching names to the file's own tags comes later" to say managed copies are named by their tags.

- [ ] **Step 4: Run it and watch it pass.**
  Run: `bun verify scripts/verify-owned-names.ts && for f in scripts/verify-takeover*.ts scripts/verify-folder-sources.ts; do bun verify $f || break; done`
  Expected: all PASS.

- [ ] **Step 5: Check on a copy of the real library that nothing visible changes.**
  Run `sqlite3 ~/.booth/booth.db ".backup $SCRATCH/names.db"`, then a scratch script that runs `syncITunesLibrary`'s equivalent through `buildLocalResult` + `collate` against that copy, with `BOOTH_DB_PATH` set (model it on `scripts/probe-takeover.ts`'s sync step).
  Expected: `tracksDeleted 0`, no release added or removed, and no track title, artist or release title changed for any of the managed copies. On 2026-11-15, 45 of 46 copies' tags already matched Booth's names exactly, and the 46th was a WAV.

- [ ] **Step 6: Commit.**

```bash
git add src/lib/server/sources/local/localResult.ts scripts/verify-owned-names.ts
git commit -m "feat(local): managed copies are named by their own tags, their release held by its key (BOO-112)"
```

---

### Task 3: Edits are written into managed copies, batched and persisted

**Files:**
- Create: `src/lib/server/db/migrations/024_owned_write.sql`
- Create: `src/lib/server/library/ownedWrites.ts`
- Modify: `src/routes/api/library/tracks/[id]/star/+server.ts`, `…/note/+server.ts`, `…/bpm/+server.ts`, `src/routes/api/library/releases/[id]/vet/+server.ts`
- Modify: `src/hooks.server.ts` (resume at boot, next to `resumeOnce`)
- Create: `scripts/verify-owned-writes.ts`

**Interfaces:**
- Consumes: `factsForTrack` (Task 1), `writeTags`, `withLibraryLock`, `resolvedLibraryRoot`.
- Produces:
  - `queueOwnedWrite(db: Database, trackIds: string[]): void`: records each track and schedules a flush in `OWNED_WRITE_DELAY_MS` (1500).
  - `flushOwnedWrites(db: Database, deps: { writeTags: typeof writeTags; readTags: typeof readTags; root: string }): Promise<{ written: number; skipped: number; failed: { trackId: string; error: string }[] }>`.
  - `queueReleaseOwnedWrite(db, releaseId)`: queues every track of a release (used by vetted).
  - `queueMissingReleaseKeys(db)`: queues every managed copy whose cached tags lack `RELEASE_KEY` (a one-time backfill, run at boot).

- [ ] **Step 1: The migration.**

```sql
-- Edits waiting to be written into managed copies (BOO-112). One row per
-- track, whatever the number of edits: the write always takes the latest
-- state, so a burst of edits is one rewrite. Rows survive a restart.
CREATE TABLE owned_write (
  track_id   TEXT PRIMARY KEY,
  queued_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  attempts   INTEGER NOT NULL DEFAULT 0,
  last_error TEXT
);
```

- [ ] **Step 2: Write the failing test** `scripts/verify-owned-writes.ts`. Use real ffmpeg tones, as `verify-tag-writer.ts` does, in a temp "Booth folder", with an in-memory DB that has a release, a track and a copy row (`ownership 'booth'`, `copy_of` set, path inside the temp root), plus `source_link` rows as `factsForTrack` expects:

```ts
// 1. setTrackStar + queueOwnedWrite x3 (star, unstar, star) then flushOwnedWrites:
//    written 1 (one rewrite), the copy's tags say STARRED '1', owned_write is empty.
// 2. A track whose file is an original (not a copy): queue + flush → skipped 1, the original's bytes unchanged (sha256 before/after).
// 3. A copy outside `root`: skipped, untouched.
// 4. A WAV copy: skipped, no finding raised, row removed.
// 5. A flush while withLibraryLock is held by a pending promise: the write happens only after it resolves
//    (record order in an array: ['sync-end', 'write']).
// 6. writeTags that throws: row stays with attempts 1 and last_error set; the next flush retries it;
//    after 5 attempts the row is dropped and the failure is returned.
// 7. After a write, the audio_file row's size, mtime_ms and tags match the file on disk (so the next sync sees no change),
//    and its fingerprint is unchanged.
// 8. queueMissingReleaseKeys queues a copy whose cached tags lack RELEASE_KEY and not one that has it.
```

Write each line as `assert(...)` calls.

- [ ] **Step 3: Run it and watch it fail.**
  Run: `bun verify scripts/verify-owned-writes.ts`
  Expected: FAIL. The module doesn't exist.

- [ ] **Step 4: Implement** `ownedWrites.ts`:

```ts
import type { Database } from 'bun:sqlite';
import { statSync } from 'node:fs';
import { extname } from 'node:path';
import { factsForTrack } from '../takeover/engine';
import { withLibraryLock } from './lock';
import { WRITABLE } from './migration';
import type { writeTags as WriteTags } from './tag_writer';
import type { readTags as ReadTags } from './tags';

/**
 * Edits to a managed release (star, note, vetted, tempo, a rename) written
 * into its copies. Queued per track in the database, so a burst of edits is
 * one rewrite holding the latest state and nothing is lost across a restart.
 * Writes take turns with sync through the library lock: a sync scanning a file
 * mid-rewrite would read half a file. Only copies in Booth's folder are ever
 * written; anything else is skipped.
 */
export const OWNED_WRITE_DELAY_MS = 1500;
const MAX_ATTEMPTS = 5;
const g = globalThis as typeof globalThis & { __boothOwnedWriteTimer?: ReturnType<typeof setTimeout> | null };

export function queueOwnedWrite(db: Database, trackIds: string[], flush?: () => void): void {
  const ins = db.prepare(`INSERT INTO owned_write (track_id) VALUES (?) ON CONFLICT(track_id) DO UPDATE SET queued_at = excluded.queued_at`);
  for (const id of trackIds) ins.run(id);
  if (flush) {
    if (g.__boothOwnedWriteTimer) clearTimeout(g.__boothOwnedWriteTimer);
    g.__boothOwnedWriteTimer = setTimeout(() => { g.__boothOwnedWriteTimer = null; flush(); }, OWNED_WRITE_DELAY_MS);
  }
}

export function queueReleaseOwnedWrite(db: Database, releaseId: string, flush?: () => void): void {
  const ids = (db.prepare(`SELECT id FROM track WHERE release_id = ?`).all(releaseId) as { id: string }[]).map((r) => r.id);
  queueOwnedWrite(db, ids, flush);
}

const isUnder = (p: string, root: string) => p.startsWith(root.endsWith('/') ? root : root + '/');

export async function flushOwnedWrites(db: Database, deps: { writeTags: typeof WriteTags; readTags: typeof ReadTags; root: string }) {
  const out = { written: 0, skipped: 0, failed: [] as { trackId: string; error: string }[] };
  await withLibraryLock(async () => {
    const rows = db.prepare(`SELECT track_id, attempts FROM owned_write ORDER BY queued_at`).all() as { track_id: string; attempts: number }[];
    for (const r of rows) {
      const file = db
        .prepare(`SELECT f.id, f.path, f.ownership, f.copy_of FROM source_link sl JOIN audio_file f ON f.id = sl.external_id
                   WHERE sl.source = 'local' AND sl.entity_kind = 'track' AND sl.entity_id = ?`)
        .get(r.track_id) as { id: string; path: string; ownership: string; copy_of: string | null } | null;
      const done = () => db.prepare(`DELETE FROM owned_write WHERE track_id = ?`).run(r.track_id);
      if (!file || file.ownership !== 'booth' || !isUnder(file.path, deps.root) || !WRITABLE.has(extname(file.path).toLowerCase())) {
        out.skipped++; done(); continue;
      }
      try {
        await deps.writeTags(file.path, factsForTrack(db, r.track_id));
        const st = statSync(file.path);
        const tags = await deps.readTags(file.path);
        db.prepare(`UPDATE audio_file SET size = ?, mtime_ms = ?, tags = ? WHERE id = ?`).run(st.size, Math.floor(st.mtimeMs), JSON.stringify(tags), file.id);
        out.written++; done();
      } catch (e) {
        const error = e instanceof Error ? e.message : String(e);
        if (r.attempts + 1 >= MAX_ATTEMPTS) { out.failed.push({ trackId: r.track_id, error }); done(); }
        else db.prepare(`UPDATE owned_write SET attempts = attempts + 1, last_error = ? WHERE track_id = ?`).run(error, r.track_id);
      }
    }
  });
  return out;
}

export function queueMissingReleaseKeys(db: Database): number {
  const ids = (db.prepare(
    `SELECT sl.entity_id AS id FROM audio_file c JOIN source_link sl ON sl.source = 'local' AND sl.entity_kind = 'track' AND sl.external_id = c.id
      WHERE c.copy_of IS NOT NULL AND (c.tags IS NULL OR json_extract(c.tags, '$.booth.RELEASE_KEY') IS NULL)`,
  ).all() as { id: string }[]).map((r) => r.id);
  queueOwnedWrite(db, ids);
  return ids.length;
}
```

Check how `audio_file.tags` is serialised in `fileList.ts`. If it isn't plain JSON of `FileTags`, match its writer and the `json_extract` path, and record that. Add a server-side wrapper next to the routes, e.g. `ownedWritesLive(db)`, that passes `{ writeTags, readTags, root: resolvedLibraryRoot() }` and logs `[owned-writes] wrote N, failed M` with each failure's reason.

Wire it into the routes after the database change. For star:

```ts
  const result = setTrackStar(db, params.id, true);
  recordAnnotation(db, 'track', params.id, 'star', result.starredAt);
  queueOwnedWrite(db, [params.id], () => void flushOwnedWritesLive(db));
```

Do the same in DELETE, in note, in bpm (tap and clear), and with `queueReleaseOwnedWrite` in vet. In `hooks.server.ts`, next to `resumeOnce(getDb())`, add a once-guarded `queueMissingReleaseKeys(db)` followed by `flushOwnedWritesLive(db)`. Guard it with a `globalThis` flag, as `resumeOnce` does.

- [ ] **Step 5: Run it and watch it pass.**
  Run: `bun verify scripts/verify-owned-writes.ts && bun check`
  Expected: PASS, and 0 errors.

- [ ] **Step 6: Commit.**

```bash
git add src/lib/server/db/migrations/024_owned_write.sql src/lib/server/library/ownedWrites.ts src/routes/api/library src/hooks.server.ts scripts/verify-owned-writes.ts
git commit -m "feat(managed): star, note, vetted and tempo written into managed copies, batched (BOO-112)"
```

---

### Task 4: Renaming a managed release or track (server)

**Files:**
- Create: `src/lib/server/library/rename.ts` (bring back `mergeInto` and the collision rule from `git show c5e867b:src/lib/server/library/releaseTitle.ts`, without `title_override`)
- Create: `src/routes/api/library/releases/[id]/name/+server.ts`, `src/routes/api/library/tracks/[id]/name/+server.ts`
- Create: `scripts/verify-rename.ts`

**Interfaces:**
- Consumes: `factsForTrack`, `writeTags`, `withLibraryLock`, `upsertReleaseMatchKeys` (export it from `collate.ts` if it isn't exported), `upsertArtist`.
- Produces:
  - `class RenameRefused extends Error`.
  - `renameRelease(db, deps: { writeTags; readTags; root }, releaseId, next: { title: string; artist: string; year: number | null }): Promise<{ releaseId: string; mergedId: string | null }>`.
  - `renameTrack(db, deps, trackId, next: { title: string; artist: string }): Promise<void>`.
  - Both refuse (`RenameRefused`) when any of the release's tracks isn't a writable managed copy ("Let Booth manage this release to rename it", or "Booth can't write names into WAV files, so this release can't be renamed yet"), and when the name is empty.

- [ ] **Step 1: Write the failing test** `scripts/verify-rename.ts`, with real ffmpeg tone copies as in Task 3:

```ts
// 1. renameRelease to title "New", artist "New Artist", year 2020: every copy's tags say album "New",
//    albumArtist "New Artist", year 2020; release row title/artist/year updated; match keys for the new name point at it;
//    the files are at the same paths as before (no move).
// 2. A sync (buildLocalResult + collate, as in verify-owned-names) afterwards: same release id, nothing deleted, names stay "New".
// 3. Crash simulation: write the copies' tags with new names (writeTags directly) but skip the DB update; sync:
//    the same release id comes back with the new name (release key held it), star/vetted/crate kept.
// 4. A linked release (copy missing): RenameRefused, files untouched (sha256), DB untouched.
// 5. A release with a WAV copy: RenameRefused with the WAV reason.
// 6. Collision with a Discogs-only release of the new name: merged — one release left, its discogs source_link,
//    the Discogs track's star moved to the local track at the same position (BOO-98 behaviour).
// 7. Collision with another local release: RenameRefused, nothing changed (files re-read: old names).
// 8. writeTags failing on the 2nd of 3 files: RenameRefused; the 1st file's tags are back to the old names; DB unchanged.
// 9. renameTrack: the copy's title/artist tags change, track row changes, its release and position don't.
```

- [ ] **Step 2: Run it and watch it fail.**
  Run: `bun verify scripts/verify-rename.ts`
  Expected: FAIL. The module doesn't exist.

- [ ] **Step 3: Implement** `rename.ts`. Its structure:

```ts
/**
 * Renaming a managed release or track: the new names go into its copies'
 * tags (the files stay where they are), then into the database, so what
 * Booth shows is what the files say. Files first: if the process dies in
 * between, the next sync reads the new names from the files and the release
 * key keeps it the same release. A failed write puts the old names back.
 * Only managed releases can be renamed; Booth never writes to an original.
 */
export async function renameRelease(db, deps, releaseId, next) {
  const clean = { title: next.title.trim(), artist: next.artist.trim(), year: next.year };
  if (!clean.title || !clean.artist) throw new RenameRefused('A release needs a title and an artist.');
  return withLibraryLock(async () => {
    const copies = managedCopies(db, releaseId); // throws RenameRefused for linked tracks or WAVs
    const otherId = collision(db, releaseId, clean); // BOO-98: other release by match key
    if (otherId) assertMergeable(db, releaseId, otherId); // local+Discogs pair only, else RenameRefused
    const written: { path: string; before: BoothTrackFacts }[] = [];
    try {
      for (const c of copies) {
        const before = factsForTrack(db, c.trackId);
        await deps.writeTags(c.path, { ...before, names: { ...before.names!, album: clean.title, albumArtist: clean.artist, year: clean.year ?? undefined } });
        written.push({ path: c.path, before });
      }
    } catch (e) {
      for (const w of written) await deps.writeTags(w.path, w.before).catch(() => {});
      throw new RenameRefused(`Couldn’t write the new name into ${basename(...)}: ${(e as Error).message}. Nothing changed.`);
    }
    return db.transaction(() => {
      let keepId = releaseId, mergedId: string | null = null;
      if (otherId) { /* mergeInto as in c5e867b; keepId/mergedId as there */ }
      const artistId = upsertArtist(db, clean.artist, new Map());
      db.prepare(`UPDATE release SET title = ?, artist_id = ?, year = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?`).run(clean.title, artistId, clean.year, keepId);
      db.prepare(`UPDATE track SET album = ? WHERE release_id = ?`).run(clean.title, keepId);
      upsertReleaseMatchKeys(db, keepId, { artist: clean.artist, album: clean.title, year: clean.year });
      for (const c of copies) refreshFileRow(db, c); // size/mtime/tags as in ownedWrites
      return { releaseId: keepId, mergedId };
    })();
  });
}
```

Fill in `managedCopies`, `collision`, `assertMergeable` and `mergeInto` from the c5e867b source. In `collision`, use `normalizeArtistAlbumYear`/`normalizeArtistAlbum` with the *new* artist. `renameTrack` is the same shape: one copy, names `{ title, artist }`, then `UPDATE track SET title = ?, artist_id = ?`, and no collision step. The track-level match keys (`release_position`, `file_path`) are unaffected by a title change, so check whether `collate.ts` keys tracks on title anywhere else and record what you find.

Routes: `PUT` with JSON `{ title, artist, year }` (release) or `{ title, artist }` (track). Each returns `json(result)`, or `json({ error }, { status: 400 })` on `RenameRefused` and `{ status: 409 }` while a takeover run is going.

- [ ] **Step 4: Run it and watch it pass.**
  Run: `bun verify scripts/verify-rename.ts && bun verify scripts/verify-owned-names.ts && bun check`
  Expected: PASS, PASS, and 0 errors.

- [ ] **Step 5: Commit.**

```bash
git add src/lib/server/library/rename.ts src/lib/server/library/collate.ts src/routes/api/library scripts/verify-rename.ts
git commit -m "feat(managed): rename a managed release or track, written into its files (BOO-112, BOO-100)"
```

---

### Task 5: Rename in the app, and what going back loses

**Files:**
- Modify: `src/lib/components/ReleaseDetail.svelte`, `src/lib/components/TrackDetail.svelte`, `src/lib/components/TakeoverControl.svelte`
- Modify: `src/lib/server/takeover/undo.ts` (`undoPreview`)
- Modify: `scripts/verify-takeover-review.ts` (append)

**Interfaces:**
- Consumes: the Task 4 routes, and `GET /api/takeover/release/[id]` (`owned`, `inPlace`).
- Produces: `undoPreview(db, releaseId).lost`, which lists each name that would revert, e.g. `album “New” → “Old”` and `“One (Edit)” → “One”`. It compares each copy's cached tags with the original's cached tags (`audio_file.tags` of `copy_of`). For an original Music.app lists, compare with the catalog's name instead: the track's `source_facets`/`catalog_entry` hold what Music.app said. If the original's tags are missing, use the catalog name from the last sync, and record which one you used.

- [ ] **Step 1: Write the failing test** (append to `verify-takeover-review.ts`, reusing its takeover fixture): after a takeover, call `renameRelease` to "Renamed".
  Expected: `undoPreview(...).lost` is `['album “Renamed” → “<old>”']`.
  After `undoRelease` and a sync, the release is called `<old>` again, with its star and notes kept.

- [ ] **Step 2: Run it and watch it fail.**
  Run: `bun verify scripts/verify-takeover-review.ts`
  Expected: FAIL. `lost` is `[]`.

- [ ] **Step 3: Implement `lost`** in `undo.ts` (pure comparison of cached tags). Then the UI:
  - **ReleaseDetail:**
    - When the release is Managed (fetch `/api/takeover/release/[id]` as `TakeoverControl` does; lift it into a small shared store, or pass it down from the control with a callback prop), the title and artist become click-to-edit. Reuse the inline-edit pattern from c5e867b's ReleaseDetail diff (`git show c5e867b -- src/lib/components/ReleaseDetail.svelte`).
    - Enter saves through `PUT /api/library/releases/[id]/name`, Esc cancels, and errors show inline.
    - On a Linked release, hovering the title shows the tooltip "Let Booth manage this release to rename it".
    - After a merge, navigate to the returned `releaseId`.
  - **TrackDetail:** the title becomes click-to-edit for a managed track (`PUT /api/library/tracks/[id]/name`).
  - **TakeoverControl:** already shows `Lost: …`. Change the sentence so it's clear these names go back to Music.app's: `Names you changed go back: {lost.join(', ')}.`

- [ ] **Step 4: Verify.**
  Run: `bun verify scripts/verify-takeover-review.ts && bun check`
  Expected: PASS and 0 errors.

  Then the headless CDP check against a throwaway server on :5197, with every `BOOTH_*` path pointed at a scratch `.backup` copy and scratch folders:
  1. Manage one release through `POST /api/takeover`, and wait for the run to finish.
  2. Rename the release in the UI.
  3. Check the new title shows, and that `readTags` on its copy says the new album.
  4. Open "go back to the linked files…", and check the confirmation lists the rename.
  5. Kill only the :5197 PID.

- [ ] **Step 5: Commit.**

```bash
git add src/lib/components src/lib/server/takeover/undo.ts scripts/verify-takeover-review.ts
git commit -m "feat(managed): rename in the release and track detail; going back lists the names it undoes (BOO-112)"
```

---

### Task 6: Loose tracks can be managed

**Files:**
- Modify: `src/lib/server/takeover/engine.ts` (`jobsFor`, the copy target), `status.ts` (`releaseTakeoverState` gains a track variant), `undo.ts` (`copiesOf` by unit), `runner.ts`
- Modify: `src/routes/api/takeover/+server.ts` (accept `trackIds`), `src/routes/api/takeover/release/[id]/+server.ts` (accept `track:<id>`)
- Modify: `src/lib/components/TrackDetail.svelte` (show `TakeoverControl` for a track with no release)
- Create: `scripts/verify-loose-takeover.ts`

**Interfaces:**
- Produces:
  - A takeover *unit* id: a release id, or `track:<trackId>` for a track with `release_id IS NULL`. `takeover_release.release_id` stores the unit id, and has no foreign key, so it needs no migration.
  - `jobsFor(db, unit)` resolves `track:` units to that one track.
  - The copy target for a loose track is `<artist>/<title><ext>`, claimed like any other.
  - `TakeoverControl` takes `unitId` instead of `releaseId`. Its fetches use `/api/takeover/release/${encodeURIComponent(unitId)}`.

- [ ] **Step 1: Write the failing test** `scripts/verify-loose-takeover.ts`, modelled on `verify-takeover-engine.ts`. Use one release-less track with a star:
  1. `createTakeoverRun(db, ['track:<id>'])` then `runTakeover`. Expected: done 1. The copy is at `<root>/<Artist>/<Title>.mp3`, the track points at it, the star is kept, and the original's bytes are unchanged.
  2. A sync: the track is still release-less, with the same id.
  3. `undoRelease(db, deps, 'track:<id>', { root })`: the track is back on the original and the copy is gone.

- [ ] **Step 2: Run it and watch it fail.**
  Run: `bun verify scripts/verify-loose-takeover.ts`
  Expected: FAIL with "This release has no files Booth can read."

- [ ] **Step 3: Implement.**
  - In `jobsFor` and `copiesOf`, swap the `WHERE t.release_id = ?` filter for a helper: `unitFilter(unit)` returns `['t.id = ?', id]` for `track:` and `['t.release_id = ?', unit]` otherwise.
  - In the target builder, when `names.album` is absent, use `join(root, safe(artist), safe(title) + ext)`, with the existing sanitiser and `claimTarget`.
  - The routes accept `{ trackIds }` alongside `{ releaseIds }`, prefixed `track:`.
  - The sample stays release-only.
  - In TrackDetail, render `<TakeoverControl unitId={'track:' + track.id} />` when `!release`.

- [ ] **Step 4: Run it and watch it pass.**
  Run: `bun verify scripts/verify-loose-takeover.ts && for f in scripts/verify-takeover*.ts; do bun verify $f || break; done && bun check`
  Expected: all PASS, and 0 errors.

- [ ] **Step 5: Commit.**

```bash
git add src/lib/server/takeover src/routes/api/takeover src/lib/components scripts/verify-loose-takeover.ts
git commit -m "feat(managed): a track with no release can be managed on its own (BOO-112)"
```

---

### Task 7: The drop folder: no duplicates, tags written on arrival (BOO-77)

**Files:**
- Modify: `src/lib/server/sources/local/ingest.ts` (`runInboxIngest`, `listAudioFiles`, `ingestedFromFiles`)
- Modify: `src/lib/components/SyncRunHistory.svelte` (show the skipped count)
- Modify: `scripts/verify-ingest.ts` (append)

**Interfaces:**
- Consumes: `audioFingerprint`, `writeTags`, and `BOOTH_KEYS`.
- Produces:
  - `runInboxIngest(inboxRoot, libraryRoot, deps?: { fingerprint; writeTags; known(fp: string): boolean })`.
  - `IngestSummary.alreadyHave: number`.
  - A dropped file whose audio fingerprint is already a present file in the library is moved to `<inbox>/Already in Booth/<name>`. It isn't filed and isn't deleted, and `listAudioFiles` skips that folder.
  - A filed file gets `{ dateAdded: <birth time>, dateAddedOrigin: 'witnessed', origin: 'download', fingerprint }` written by `writeTags`. A write failure leaves the file filed untagged and is reported in `failed`.
  - `ingestedFromFiles` prefers `tags.booth.DATE_ADDED` over the filesystem's birth time.

- [ ] **Step 1: Write the failing test** (append to `verify-ingest.ts`, which already builds an inbox and a library in temp dirs; use ffmpeg tones):
  1. Drop a tone and ingest. Expected: filed, with `readTags` showing `booth.DATE_ADDED` and `booth.ORIGIN === 'download'`.
  2. Drop the same audio again under another name, with `known` returning true for its fingerprint. Expected: not filed, now at `<inbox>/Already in Booth/<name>`, `alreadyHave` 1, and no ` (2)` file in the library.
  3. A second pass. Expected: the file in "Already in Booth" isn't picked up again.
  4. `ingestedFromFiles` on a row whose tags carry `DATE_ADDED '2020-01-01T00:00:00.000Z'` gives that date, not the file's birth time.

- [ ] **Step 2: Run it and watch it fail.**
  Run: `bun verify scripts/verify-ingest.ts`
  Expected: FAIL at claim 1 (no Booth tags).

- [ ] **Step 3: Implement.**
  - **Fingerprint before the move.** In `runInboxIngest`'s ready loop, fingerprint each ready file first. If `known(fp)`, move it to `join(inboxRoot, 'Already in Booth', basename(path))`, de-duplicated with `dedupePath`, increment `alreadyHave`, and continue.
  - **Tag after the move.** Otherwise, after `moveFile`, call `await writeTags(target, { dateAdded: acquiredAt(target), dateAddedOrigin: 'witnessed', origin: 'download', fingerprint: fp })`.
  - **The real `known`.** In `sync.ts`, `known` is `(fp) => !!db.prepare('SELECT 1 FROM audio_file WHERE fingerprint = ? AND present = 1 AND excluded = 0').get(fp)`.
  - **Skip the folder.** `listAudioFiles` skips a directory named `Already in Booth`, as it skips `Booth Backup`.
  - **History.** `SyncRunHistory` shows "N already in Booth, left in the drop folder's “Already in Booth” folder" when `alreadyHave > 0`.

- [ ] **Step 4: Run it and watch it pass.**
  Run: `bun verify scripts/verify-ingest.ts && bun verify scripts/verify-ingest-run.ts && bun check`
  Expected: PASS, PASS, and 0 errors.

- [ ] **Step 5: Commit.**

```bash
git add src/lib/server/sources/local src/lib/components/SyncRunHistory.svelte scripts/verify-ingest.ts
git commit -m "feat(drop): skip what's already in Booth, write tags on arrival (BOO-112, BOO-77)"
```

---

### Task 8: The real-library probe, docs, tickets

**Files:**
- Modify: `scripts/probe-takeover.ts`
- Modify: `docs/CONTEXT.md`

- [ ] **Step 1: Extend the probe.**
  - **What it does now:** it runs a sample on a `.backup` copy of the real library.
  - **Add, after the takeover:**
    1. Rename one release.
    2. Star, un-star and add a note to tracks, then flush the owned writes.
    3. Run `rebuildCheck` on every managed release. Expected: `matches` true everywhere.
    4. Sync twice. Expected: tracksDeleted 0, and the names stay.
    5. Undo every release. Expected: names back, stars and notes kept, originals byte-for-byte.
  - **Runs:** `bun scripts/probe-takeover.ts --seed 1 --size 10`, then `--seed 2 --size 25`. Expected: "all clear" both times.

- [ ] **Step 2: Docs.** In CONTEXT's takeover bullet, replace "Not yet (6b): …" with a short description of:
  - names from tags and the release key;
  - the owned-write queue (table, delay, lock, attempts);
  - rename (files first, then the database; the BOO-98 merge; refusals);
  - `lost`;
  - loose units `track:<id>`;
  - the drop folder's "Already in Booth" folder and tags on arrival.

  Linear: comment on BOO-112 with what landed, and close BOO-100 and BOO-77 as done by BOO-112.

- [ ] **Step 3: Commit.**

```bash
git add scripts/probe-takeover.ts docs/CONTEXT.md
git commit -m "docs: managed files in CONTEXT; probe covers rename, edits and going back (BOO-112)"
```

---

## Out of scope (stated so nobody builds it)

- **rekordbox's grid and cues in a compact Booth field.** Spec section 4 lists this. It belongs with the stick-export work.
- **Writing genres or Booth's manual genre tags into files.**
- **Tempo changes from a later rekordbox import being written back into copies.** The copy carries the tempo from its last edit or write, and `rebuildCheck` shows any drift.
- **Hand-over (step 7) and deleting originals (step 8).**
