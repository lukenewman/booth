import type { Database } from 'bun:sqlite';
import type { FileRow } from './fileList';

/**
 * What catalogs (Music.app, rekordbox) say about where files are.
 *
 * A catalog never creates a track. It lists files by location under its own
 * id, and that id is the cheapest way to recognise a file the catalog moved:
 * Music.app renames folders when tags change, and its Persistent ID stays put.
 * Fingerprints (fileList.ts) cover the same case when a catalog's id churns
 * too.
 */

export interface CatalogRef {
  catalogId: string;
  path: string;
  /** Where the catalog lists it, when that isn't `path`: the file has moved since (see movedFromListing). */
  location?: string;
  /** What the catalog calls the file, kept so going back from a managed copy knows what it returns to. */
  names?: CatalogNames;
}

export interface CatalogNames { title?: string; artist?: string; album?: string; albumArtist?: string; year?: number; trackNumber?: number }

/**
 * Before scanning: where a catalog lists a known id at a new location, carry
 * the file row to that location. Refused when another file already holds the
 * new path, or when the row has already moved away from where this catalog
 * last saw it. Returns how many rows moved.
 */
export function applyCatalogMoves(db: Database, catalog: string, refs: CatalogRef[]): number {
  const prevOf = db.prepare(
    `SELECT ce.location, f.id AS fileId, f.path
       FROM catalog_entry ce JOIN audio_file f ON f.id = ce.file_id
      WHERE ce.catalog = ? AND ce.catalog_id = ?`,
  );
  const holder = db.prepare(`SELECT id, present FROM audio_file WHERE path = ?`);
  const listingOf = db.prepare(`SELECT catalog, catalog_id FROM catalog_entry WHERE file_id = ?`);
  const retire = db.prepare(`DELETE FROM audio_file WHERE id = ?`);
  const move = db.prepare(`UPDATE audio_file SET path = ? WHERE id = ?`);
  const listedNow = new Set(refs.map((r) => r.catalogId));

  let moved = 0;
  db.transaction(() => {
    for (const r of refs) {
      const prev = prevOf.get(catalog, r.catalogId) as { location: string; fileId: string; path: string } | null;
      if (!prev || prev.location === r.path) continue;
      if (prev.path !== prev.location) continue;

      // Another row at the destination refuses the move only while it is a
      // real file: present at the last scan, or still listed by a catalog. A
      // row left behind by a file deleted long ago is retired instead.
      // Refusing over it re-pointed this catalog id at the stale row, the
      // track's own link went unemitted, and the prune deleted the track.
      const held = holder.get(r.path) as { id: string; present: number } | null;
      if (held) {
        const listings = listingOf.all(held.id) as { catalog: string; catalog_id: string }[];
        const stillListed = listings.some((l) => l.catalog !== catalog || listedNow.has(l.catalog_id));
        if (held.present === 1 || stillListed) continue;
        retire.run(held.id);
      }
      move.run(r.path, prev.fileId);
      moved++;
    }
  })();
  return moved;
}

/** This catalog's ids whose file has moved away from where the catalog last listed it, and where it is now. */
export function movedFromListing(db: Database, catalog: string): Map<string, { location: string; path: string }> {
  const rows = db
    .prepare(`SELECT ce.catalog_id AS id, ce.location, f.path FROM catalog_entry ce JOIN audio_file f ON f.id = ce.file_id WHERE ce.catalog = ? AND f.path <> ce.location`)
    .all(catalog) as { id: string; location: string; path: string }[];
  return new Map(rows.map((r) => [r.id, r]));
}

/**
 * After scanning: record which file each listing points at, and forget
 * listings this catalog no longer has. The file rows themselves stay.
 */
export function recordCatalogEntries(
  db: Database,
  catalog: string,
  refs: CatalogRef[],
  files: Map<string, FileRow>,
): void {
  const stamp = new Date().toISOString();
  const upsert = db.prepare(
    `INSERT INTO catalog_entry (catalog, catalog_id, file_id, location, seen_at, names) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(catalog, catalog_id) DO UPDATE SET file_id = excluded.file_id, location = excluded.location, seen_at = excluded.seen_at, names = excluded.names`,
  );
  // Swept by id, not by timestamp: two runs inside one millisecond would
  // share a stamp and the sweep would keep listings that are gone.
  const listed = new Set(refs.map((r) => r.catalogId));
  const drop = db.prepare(`DELETE FROM catalog_entry WHERE catalog = ? AND catalog_id = ?`);
  db.transaction(() => {
    for (const r of refs) {
      const file = files.get(r.path);
      if (file) upsert.run(catalog, r.catalogId, file.id, r.location ?? r.path, stamp, r.names ? JSON.stringify(r.names) : null);
    }
    for (const { catalog_id } of db.prepare(`SELECT catalog_id FROM catalog_entry WHERE catalog = ?`).all(catalog) as { catalog_id: string }[]) {
      if (!listed.has(catalog_id)) drop.run(catalog, catalog_id);
    }
  })();
}
