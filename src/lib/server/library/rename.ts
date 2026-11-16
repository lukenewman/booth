import type { Database } from 'bun:sqlite';
import { basename } from 'node:path';
import { factsForTrack } from '../takeover/engine';
import { upsertArtist, upsertReleaseMatchKeys } from './collate';
import { withLibraryLock } from './lock';
import { normalizeArtistAlbum, normalizeArtistAlbumYear } from './normalize';
import { isWritableManagedFile, queueOwnedWrite, refreshFileRow, type OwnedWriteDeps } from './ownedWrites';
import type { BoothTrackFacts, TrackNames } from './tag_schema';
import type { FileTags } from './tags';

/**
 * Renaming a managed release or track (BOO-100). The new names go into its
 * copies' tags, and the files stay where they are; then into the database,
 * so what Booth shows is what the files say, and no name lives only in
 * Booth (the reason BOO-98's stored titles were reverted).
 *
 * The library first, then the files: a merge that refuses does so before
 * any file is touched, and if the process dies in between, the files still
 * have their old names and the next sync puts them back on this same release
 * (its release key holds it). A write that fails puts the old names back in
 * the files already written, and in the library. Only managed releases can
 * be renamed, because Booth never writes to an original.
 *
 * A new name that another release already has is merged only in the shape
 * BOO-98 existed for: this managed copy and a Discogs-only copy of the same
 * record. Anything else is refused.
 */
export class RenameRefused extends Error {}

type Carried = { trackId: string; star: boolean; note: boolean }[];
interface Copy { trackId: string; fileId: string; path: string }

/** Every track of the release on a copy Booth can write, or why not. */
function managedCopies(db: Database, where: string, id: string, root: string): Copy[] {
  const rows = db
    .prepare(
      `SELECT t.id AS trackId, f.id AS fileId, f.path, f.ownership FROM track t
         LEFT JOIN source_link sl ON sl.source = 'local' AND sl.entity_kind = 'track' AND sl.entity_id = t.id
         LEFT JOIN audio_file f ON f.id = sl.external_id
        WHERE ${where} ORDER BY t.position`,
    )
    .all(id) as { trackId: string; fileId: string | null; path: string | null; ownership: string | null }[];
  const local = rows.filter((r) => r.fileId);
  if (!local.length || local.some((r) => r.ownership !== 'booth')) throw new RenameRefused('Let Booth manage this release to rename it.');
  for (const r of local) {
    if (!isWritableManagedFile({ path: r.path!, ownership: r.ownership! }, root)) {
      throw new RenameRefused(/\.wav$/i.test(r.path!)
        ? 'Booth can’t write names into WAV files, so this release can’t be renamed yet.'
        : `Booth can’t write names into ${basename(r.path!)}.`);
    }
  }
  return local.map((r) => ({ trackId: r.trackId, fileId: r.fileId!, path: r.path! }));
}

interface Rel { id: string; artist: string; year: number | null; local: number; discogs: number }
function rel(db: Database, id: string): Rel | undefined {
  return db
    .prepare(
      `SELECT r.id, a.name AS artist, r.year,
              EXISTS (SELECT 1 FROM source_link WHERE entity_kind='release' AND entity_id=r.id AND source='local') AS local,
              EXISTS (SELECT 1 FROM source_link WHERE entity_kind='release' AND entity_id=r.id AND source='discogs') AS discogs
         FROM release r JOIN artist a ON a.id = r.artist_id WHERE r.id = ?`,
    )
    .get(id) as Rel | undefined;
}

/** The other release the new name would match, as a sync would resolve it. */
function collision(db: Database, selfId: string, next: { title: string; artist: string; year: number | null }): string | null {
  const keys: [string, string | null][] = [
    ['artist_album_year', normalizeArtistAlbumYear({ artist: next.artist, album: next.title, year: next.year })],
    ['artist_album', normalizeArtistAlbum({ artist: next.artist, album: next.title })],
  ];
  for (const [type, value] of keys) {
    if (!value) continue;
    const hit = db
      .prepare(`SELECT entity_id FROM match_key WHERE entity_kind='release' AND key_type=? AND key_value=? AND entity_id != ?`)
      .get(type, value, selfId) as { entity_id: string } | undefined;
    if (hit) return hit.entity_id;
  }
  return null;
}

/**
 * What a copy says now: Booth's facts, with the names the file itself carries
 * (Booth reads managed names from the file; the library's release artist and
 * year can hold another source's values, which must not reach the file).
 */
function currentFacts(db: Database, c: Copy): BoothTrackFacts {
  const facts = factsForTrack(db, c.trackId);
  const row = db.prepare(`SELECT tags FROM audio_file WHERE id = ?`).get(c.fileId) as { tags: string | null } | null;
  let t: FileTags | null = null;
  try { t = row?.tags ? (JSON.parse(row.tags) as FileTags) : null; } catch { t = null; }
  if (!t?.title) return facts;
  return { ...facts, names: { title: t.title, artist: t.artist ?? facts.names!.artist, album: t.album, albumArtist: t.albumArtist, year: t.year, trackNumber: t.trackNumber } };
}

/** Write each copy's new names onto what it said before; on a failure, put the old ones back in those already written. */
async function writeAll(db: Database, deps: OwnedWriteDeps, copies: Copy[], before: Map<string, BoothTrackFacts>, rename: (n: TrackNames) => TrackNames): Promise<void> {
  const written: { path: string; before: BoothTrackFacts }[] = [];
  for (const c of copies) {
    const was = before.get(c.trackId) ?? currentFacts(db, c);
    try {
      await deps.writeTags(c.path, { ...was, names: rename(was.names!) });
    } catch (e) {
      for (const w of written) await deps.writeTags(w.path, w.before).catch(() => {});
      throw new RenameRefused(`Couldn’t write the new name into ${basename(c.path)}: ${e instanceof Error ? e.message : String(e)}. Nothing changed.`);
    }
    written.push({ path: c.path, before: was });
  }
}

export async function renameRelease(
  db: Database,
  deps: OwnedWriteDeps,
  releaseId: string,
  next: { title: string; artist: string; year: number | null },
): Promise<{ releaseId: string; mergedId: string | null }> {
  const clean = { title: next.title.trim(), artist: next.artist.trim(), year: next.year };
  if (!clean.title || !clean.artist) throw new RenameRefused('A release needs a title and an artist.');
  return withLibraryLock(async () => {
    const self = rel(db, releaseId);
    if (!self) throw new RenameRefused('That release isn’t in the library any more.');
    const copies = managedCopies(db, 't.release_id = ?', releaseId, deps.root);
    const otherId = collision(db, releaseId, clean);
    if (otherId) {
      const other = rel(db, otherId)!;
      if (!(other.discogs && !other.local)) {
        throw new RenameRefused(`Another “${clean.title}” by ${clean.artist} is already in the library, and it isn’t the Discogs copy of this record.`);
      }
    }
    // The library first: a merge that refuses does so before any file is
    // touched, and a crash before the files are written leaves them with the
    // old names, which the next sync puts back on this same (merged) release
    // through its release key. Never the other way round: files renamed to the
    // Discogs copy's name before the merge would pull the tracks onto it.
    const before = new Map(copies.map((c) => [c.trackId, currentFacts(db, c)]));
    const old = db.prepare(`SELECT r.title, a.name AS artist, r.year FROM release r JOIN artist a ON a.id = r.artist_id WHERE r.id = ?`).get(releaseId) as { title: string; artist: string; year: number | null };
    const mergedId = renameInDatabase(db, releaseId, clean, otherId);
    try {
      await writeAll(db, deps, copies, before, (n) => ({ ...n, album: clean.title, albumArtist: clean.artist, year: clean.year ?? undefined }));
    } catch (e) {
      // The files have their old names back; so does the library. A merge stays: it was wanted, and it's safe.
      renameInDatabase(db, releaseId, old, null);
      queueOwnedWrite(db, copies.map((c) => c.trackId));
      throw e instanceof RenameRefused && mergedId ? new RenameRefused(`${e.message} The Discogs copy was merged in.`) : e;
    }
    for (const c of copies) await refreshFileRow(db, c.fileId, c.path, deps.readTags);
    // What a merge brought in (a star, a note, the Discogs id) goes into the files too.
    if (mergedId) queueOwnedWrite(db, copies.map((c) => c.trackId));
    return { releaseId, mergedId };
  });
}

/** The library's half of a rename: the merge (which may refuse), then the names and match keys. One transaction. */
export function renameInDatabase(db: Database, releaseId: string, next: { title: string; artist: string; year: number | null }, otherId: string | null): string | null {
  return db.transaction(() => {
    if (otherId) mergeInto(db, releaseId, otherId);
    const artistId = upsertArtist(db, next.artist);
    db.prepare(`UPDATE release SET title = ?, artist_id = ?, year = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?`)
      .run(next.title, artistId, next.year, releaseId);
    db.prepare(`UPDATE track SET album = ? WHERE release_id = ?`).run(next.title, releaseId);
    upsertReleaseMatchKeys(db, releaseId, { artist: next.artist, album: next.title, year: next.year });
    return otherId;
  })();
}

export async function renameTrack(db: Database, deps: OwnedWriteDeps, trackId: string, next: { title: string; artist: string }): Promise<void> {
  const clean = { title: next.title.trim(), artist: next.artist.trim() };
  if (!clean.title || !clean.artist) throw new RenameRefused('A track needs a title and an artist.');
  await withLibraryLock(async () => {
    const copies = managedCopies(db, 't.id = ?', trackId, deps.root);
    await writeAll(db, deps, copies, new Map(copies.map((c) => [c.trackId, currentFacts(db, c)])), (n) => ({ ...n, title: clean.title, artist: clean.artist }));
    const artistId = upsertArtist(db, clean.artist);
    db.prepare(`UPDATE track SET title = ?, artist_id = ? WHERE id = ?`).run(clean.title, artistId, trackId);
    for (const c of copies) await refreshFileRow(db, c.fileId, c.path, deps.readTags);
  });
}

/**
 * Fold the Discogs-only `drop` into the managed `keep` (from BOO-98, c5e867b).
 * Each Discogs track row pairs with the local track at the same position — the
 * same rule Discogs hydration uses — and hands over its link, facets, star,
 * note and playlist entries. A row with no counterpart moves across as it is.
 */
function mergeInto(db: Database, keepId: string, dropId: string): Carried {
  const carried: Carried = [];
  const tracks = db
    .prepare(
      `SELECT t.id, t.title, t.position, t.starred_at, t.note,
              EXISTS (SELECT 1 FROM source_link sl WHERE sl.entity_kind='track' AND sl.entity_id=t.id AND sl.source<>'discogs') AS other_source
         FROM track t WHERE t.release_id = ?`,
    )
    .all(dropId) as { id: string; title: string; position: string | null; starred_at: string | null; note: string | null; other_source: number }[];

  const counterpart = db.prepare(
    `SELECT t.id, t.starred_at, t.note FROM track t
      WHERE t.release_id = ? AND CAST(t.position AS INTEGER) = ?
        AND EXISTS (SELECT 1 FROM source_link sl WHERE sl.entity_kind='track' AND sl.entity_id=t.id AND sl.source='local')`,
  );

  for (const t of tracks) {
    const posKey = (id: string) => `${id}:${t.position == null ? '' : Number(t.position)}`;
    const matches = t.other_source || t.position == null
      ? []
      : (counterpart.all(keepId, Number(t.position)) as { id: string; starred_at: string | null; note: string | null }[]);

    if (matches.length !== 1) {
      // A file-backed row a sync parented under the Discogs copy, or a Discogs
      // track the files don't have: either way it belongs to the record.
      db.prepare(`UPDATE track SET release_id = ? WHERE id = ?`).run(keepId, t.id);
      db.prepare(
        `UPDATE OR IGNORE match_key SET key_value = ?
          WHERE entity_kind='track' AND entity_id=? AND key_type='release_position'`,
      ).run(posKey(keepId), t.id);
      continue;
    }

    const local = matches[0];
    if (t.note && local.note && t.note !== local.note) {
      throw new RenameRefused(`“${t.title}” has a different note on each copy — keep one, then rename again`);
    }
    const clash = db
      .prepare(
        `SELECT p.name FROM playlist_track a JOIN playlist_track b ON b.playlist_id = a.playlist_id
           JOIN playlist p ON p.id = a.playlist_id
          WHERE a.track_id = ? AND b.track_id = ?`,
      )
      .get(t.id, local.id) as { name: string } | undefined;
    if (clash) {
      throw new RenameRefused(`Both copies of “${t.title}” are in “${clash.name}” — remove one, then rename again`);
    }

    const star = !!t.starred_at && !local.starred_at;
    const note = !!t.note && !local.note;
    if (star || note) {
      db.prepare(`UPDATE track SET starred_at = COALESCE(starred_at, ?), note = COALESCE(note, ?) WHERE id = ?`)
        .run(t.starred_at, t.note, local.id);
      carried.push({ trackId: local.id, star, note });
    }
    db.prepare(`UPDATE playlist_track SET track_id = ? WHERE track_id = ?`).run(local.id, t.id);
    db.prepare(`UPDATE source_link SET entity_id = ? WHERE entity_kind='track' AND entity_id = ? AND source='discogs'`).run(local.id, t.id);
    db.prepare(
      `INSERT INTO source_facets (entity_kind, entity_id, source, key, value)
       SELECT 'track', ?, source, key, value FROM source_facets WHERE entity_kind='track' AND entity_id = ?
       ON CONFLICT(entity_kind, entity_id, source, key) DO NOTHING`,
    ).run(local.id, t.id);
    db.prepare(`DELETE FROM source_facets WHERE entity_kind='track' AND entity_id = ?`).run(t.id);
    db.prepare(`DELETE FROM match_key WHERE entity_kind='track' AND entity_id = ?`).run(t.id);
    db.prepare(
      `INSERT OR IGNORE INTO match_key (entity_kind, entity_id, key_type, key_value) VALUES ('track', ?, 'release_position', ?)`,
    ).run(local.id, posKey(keepId));
    db.prepare(`DELETE FROM track WHERE id = ?`).run(t.id);
  }

  // The release itself: its Discogs link and facets, anything booth-native the
  // kept copy lacks, and the gigs it was crated in.
  db.prepare(`UPDATE source_link SET entity_id = ? WHERE entity_kind='release' AND entity_id = ?`).run(keepId, dropId);
  db.prepare(
    `INSERT INTO source_facets (entity_kind, entity_id, source, key, value)
     SELECT 'release', ?, source, key, value FROM source_facets WHERE entity_kind='release' AND entity_id = ?
     ON CONFLICT(entity_kind, entity_id, source, key) DO NOTHING`,
  ).run(keepId, dropId);
  db.prepare(`DELETE FROM source_facets WHERE entity_kind='release' AND entity_id = ?`).run(dropId);
  db.prepare(
    `UPDATE release SET
        country   = COALESCE(country,   (SELECT country   FROM release WHERE id = ?1)),
        label     = COALESCE(label,     (SELECT label     FROM release WHERE id = ?1)),
        catno     = COALESCE(catno,     (SELECT catno     FROM release WHERE id = ?1)),
        vetted_at = COALESCE(vetted_at, (SELECT vetted_at FROM release WHERE id = ?1)),
        cover_override = COALESCE(cover_override, (SELECT cover_override FROM release WHERE id = ?1)),
        thumb_url = CASE WHEN cover_override IS NOT NULL THEN thumb_url
                         ELSE COALESCE((SELECT cover_override FROM release WHERE id = ?1), thumb_url, (SELECT thumb_url FROM release WHERE id = ?1)) END,
        cover_url = CASE WHEN cover_override IS NOT NULL THEN cover_url
                         ELSE COALESCE((SELECT cover_override FROM release WHERE id = ?1), cover_url, (SELECT cover_url FROM release WHERE id = ?1)) END
      WHERE id = ?2`,
  ).run(dropId, keepId);
  db.prepare(`UPDATE OR IGNORE release_tag_manual SET release_id = ? WHERE release_id = ?`).run(keepId, dropId);
  db.prepare(`UPDATE bandcamp_item SET release_id = ? WHERE release_id = ?`).run(keepId, dropId);
  db.prepare(`UPDATE OR IGNORE playlist_release SET release_id = ? WHERE release_id = ?`).run(keepId, dropId);
  // Left behind only where a gig already crated the kept copy.
  db.prepare(`DELETE FROM playlist_release WHERE release_id = ?`).run(dropId);
  db.prepare(`DELETE FROM match_key WHERE entity_kind='release' AND entity_id = ?`).run(dropId);
  db.prepare(`DELETE FROM release WHERE id = ?`).run(dropId);
  return carried;
}
