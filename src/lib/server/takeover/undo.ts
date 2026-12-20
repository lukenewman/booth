import type { Database } from 'bun:sqlite';
import { existsSync, readdirSync, rmdirSync, unlinkSync } from 'node:fs';
import { dirname } from 'node:path';
import { isUnder } from '../library/fileList';
import { remapFindingFiles } from '../library/findings';
import { listFolderSources } from '../library/folders';
import { withLibraryLock } from '../library/lock';
import { normalizeArtistName } from '../library/normalize';
import type { FileTags } from '../library/tags';
import { factsForTrack, TakeoverError, unitFilter } from './engine';
import { tagDifferences, type TagDifference } from './rebuild';

/**
 * Handing a release back, and checking a taken-over release against its tags.
 *
 * Undo points the release's tracks back at the originals and deletes Booth's
 * copies. It needs every original still there with the audio Booth recorded
 * for it, and refuses otherwise, deleting nothing: a copy is the only file
 * left when its original is gone. Stars, notes and playlists are Booth's own
 * facts on the track and are untouched.
 */

export interface CopyRow { trackId: string; copyId: string; copyPath: string; originalId: string; originalPath: string; originalFingerprint: string | null; copyTags: string | null; originalTags: string | null }

export function copiesOf(db: Database, releaseId: string): CopyRow[] {
  const [where, param] = unitFilter(releaseId);
  return db
    .prepare(
      `SELECT t.id AS trackId, c.id AS copyId, c.path AS copyPath, o.id AS originalId, o.path AS originalPath, o.fingerprint AS originalFingerprint,
              c.tags AS copyTags,
              -- What going back shows: the catalog's names for the original, else its own tags.
              COALESCE((SELECT ce.names FROM catalog_entry ce WHERE ce.file_id = o.id AND ce.names IS NOT NULL LIMIT 1), o.tags) AS originalTags
         FROM track t
         JOIN source_link sl ON sl.source = 'local' AND sl.entity_kind = 'track' AND sl.entity_id = t.id
         JOIN audio_file c ON c.id = sl.external_id AND c.copy_of IS NOT NULL AND c.ownership = 'booth'
         JOIN audio_file o ON o.id = c.copy_of
        WHERE ${where}`,
    )
    .all(param) as CopyRow[];
}

export interface UndoPreview {
  files: { copy: string; original: string }[];
  /** Names that exist only in the copies (renames) and go back to the originals'. */
  lost: string[];
}

export function undoPreview(db: Database, releaseId: string): UndoPreview {
  const rows = copiesOf(db, releaseId);
  return { files: rows.map((r) => ({ copy: r.copyPath, original: r.originalPath })), lost: renamesIn(rows) };
}

/**
 * What a rename changed: each copy's names against what going back shows
 * (Music.app's names for the original, or the original's own tags for a
 * folder's file), release names once, track names per track. A copy or
 * original with no names on record says nothing.
 */
function renamesIn(rows: CopyRow[]): string[] {
  const parse = (t: string | null): FileTags | null => { try { return t ? (JSON.parse(t) as FileTags) : null; } catch { return null; } };
  const release = new Set<string>();
  const tracks: string[] = [];
  for (const r of [...rows].sort((a, b) => (parse(a.copyTags)?.trackNumber ?? 0) - (parse(b.copyTags)?.trackNumber ?? 0))) {
    const c = parse(r.copyTags), o = parse(r.originalTags);
    if (!c || !o || !Object.keys(c.booth ?? {}).length) continue;
    const differs = (a: unknown, b: unknown) => a != null && b != null && String(a) !== String(b);
    // Artists are one artist however they're spaced or cased (Booth matches them so), so only a real change counts.
    const artistDiffers = (a: string | undefined, b: string | undefined) => differs(a, b) && normalizeArtistName(a!) !== normalizeArtistName(b!);
    if (differs(c.album, o.album)) release.add(`album “${c.album}” → “${o.album}”`);
    if (artistDiffers(c.albumArtist, o.albumArtist ?? o.artist)) release.add(`album artist “${c.albumArtist}” → “${o.albumArtist ?? o.artist}”`);
    if (differs(c.year, o.year)) release.add(`year ${c.year} → ${o.year}`);
    if (differs(c.title, o.title)) tracks.push(`“${c.title}” → “${o.title}”`);
    if (artistDiffers(c.artist, o.artist)) tracks.push(`artist of “${c.title}”: “${c.artist}” → “${o.artist}”`);
  }
  return [...release, ...tracks];
}

export async function undoRelease(db: Database, deps: { fingerprint(path: string): Promise<string> }, releaseId: string, opts: { root: string }): Promise<void> {
  await withLibraryLock(async () => {
    const rows = copiesOf(db, releaseId);
    if (!rows.length) throw new TakeoverError('Booth doesn’t manage this release.');
    if (db.prepare(`SELECT 1 FROM handover_file WHERE unit = ?`).get(releaseId)) {
      throw new TakeoverError('The Music app and rekordbox now use Booth’s copies of this release. Hand it back first, then unmanage it.');
    }
    const listed = db.prepare(`SELECT 1 FROM catalog_entry WHERE file_id = ?`);
    const folders = listFolderSources(db);
    for (const r of rows) {
      // Undo only ever deletes what Booth made, inside Booth's folder.
      if (!isUnder(r.copyPath, opts.root)) throw new TakeoverError(`This copy isn’t in Booth’s folder, so Booth won’t delete it: ${r.copyPath}`);
      if (!existsSync(r.originalPath)) throw new TakeoverError(`The original isn’t there any more, so the copy is all that’s left: ${r.originalPath}`);
      // Nothing lists the original any more (removed from Music.app): the next
      // sync would take the track and its star with it.
      if (!listed.get(r.originalId) && !folders.some((f) => isUnder(r.originalPath, f.path))) {
        throw new TakeoverError(`Music.app and your folders no longer list the original, so going back would lose the track: ${r.originalPath}`);
      }
      if (r.originalFingerprint) {
        let now: string | null = null;
        try { now = await deps.fingerprint(r.originalPath); } catch { now = null; }
        if (now !== r.originalFingerprint) throw new TakeoverError(`The original’s audio isn’t what Booth copied: ${r.originalPath}`);
      }
    }
    const repoint = db.prepare(`UPDATE source_link SET external_id = ? WHERE source = 'local' AND entity_kind = 'track' AND external_id = ?`);
    const playFrom = db.prepare(`UPDATE OR IGNORE match_key SET key_value = ? WHERE entity_kind = 'track' AND key_type = 'file_path' AND entity_id = ?`);
    db.transaction(() => {
      remapFindingFiles(db, new Map(rows.map((r) => [r.copyId, r.originalId])));
      for (const r of rows) {
        repoint.run(r.originalId, r.copyId);
        playFrom.run(r.originalPath, r.trackId);
        db.prepare(`DELETE FROM audio_file WHERE id = ? AND ownership = 'booth' AND copy_of IS NOT NULL`).run(r.copyId);
      }
      db.prepare(
        `UPDATE takeover_release SET state = 'undone', finished_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE release_id = ? AND state = 'done'`,
      ).run(releaseId);
    })();
    for (const r of rows) {
      try { unlinkSync(r.copyPath); } catch { /* already gone */ }
      // Folders the copies leave empty go too, up to but never including Booth's folder.
      for (let d = dirname(r.copyPath); isUnder(d, opts.root); d = dirname(d)) {
        try {
          const left = readdirSync(d).filter((n) => n !== '.DS_Store');
          if (left.length) break;
          if (existsSync(`${d}/.DS_Store`)) unlinkSync(`${d}/.DS_Store`);
          rmdirSync(d);
        } catch { break; }
      }
    }
  });
}

export interface RebuildCheck { matches: boolean; files: number; differences: (TagDifference & { trackId: string; path: string })[] }

/** Read each copy's tags and compare them with what Booth knows: the restore test, per release. */
export async function rebuildCheck(db: Database, releaseId: string, deps: { readTags(path: string): Promise<FileTags> }): Promise<RebuildCheck> {
  const out: RebuildCheck = { matches: true, files: 0, differences: [] };
  for (const r of copiesOf(db, releaseId)) {
    out.files++;
    let tags: FileTags;
    try { tags = await deps.readTags(r.copyPath); } catch (e) {
      out.differences.push({ trackId: r.trackId, path: r.copyPath, field: 'file', expected: 'readable', got: e instanceof Error ? e.message : String(e) });
      continue;
    }
    // A verbatim copy (WAV) carries no Booth tags; its facts live in the database.
    if (!Object.keys(tags.booth).length && !/\.(mp3|m4a|flac|aiff?)$/i.test(r.copyPath)) continue;
    for (const d of tagDifferences(factsForTrack(db, r.trackId), tags)) out.differences.push({ ...d, trackId: r.trackId, path: r.copyPath });
  }
  out.matches = out.differences.length === 0;
  return out;
}
