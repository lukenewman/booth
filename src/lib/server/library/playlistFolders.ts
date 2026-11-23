import type { Database } from 'bun:sqlite';
import { ulid } from 'ulid';

/**
 * Playlist folders: a tree of names that playlists (plain, smart, gigs) sit
 * in. Only the edits layer calls the writers here (folder.* and
 * playlist.folder edits), so every change is journalled and reaches the cloud.
 */
export interface PlaylistFolder { id: string; name: string; parentId: string | null }

export function listFolders(db: Database): PlaylistFolder[] {
  return db.prepare(`SELECT id, name, parent_id AS parentId FROM playlist_folder ORDER BY name COLLATE NOCASE`).all() as PlaylistFolder[];
}

export const folderExists = (db: Database, id: string) => !!db.prepare(`SELECT 1 FROM playlist_folder WHERE id = ?`).get(id);

const parentOf = (db: Database, id: string) =>
  (db.prepare(`SELECT parent_id FROM playlist_folder WHERE id = ?`).get(id) as { parent_id: string | null } | null)?.parent_id ?? null;

/** Names from the top level down to this folder; [] for the top level. */
export function folderPath(db: Database, folderId: string | null): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (let id = folderId; id && !seen.has(id); id = parentOf(db, id)) {
    seen.add(id);
    const row = db.prepare(`SELECT name FROM playlist_folder WHERE id = ?`).get(id) as { name: string } | null;
    if (!row) break;
    out.unshift(row.name);
  }
  return out;
}

export function createFolder(db: Database, f: { id: string; name: string; parentId: string | null }): void {
  db.prepare(`INSERT INTO playlist_folder (id, name, parent_id) VALUES (?, ?, ?)`).run(f.id, f.name.trim(), f.parentId);
}

export function renameFolder(db: Database, id: string, name: string): void {
  db.prepare(`UPDATE playlist_folder SET name = ? WHERE id = ?`).run(name.trim(), id);
}

/** Is `folderId` the same as, or somewhere under, `ancestorId`? */
export function isWithin(db: Database, folderId: string, ancestorId: string): boolean {
  const seen = new Set<string>();
  for (let id: string | null = folderId; id && !seen.has(id); id = parentOf(db, id)) {
    if (id === ancestorId) return true;
    seen.add(id);
  }
  return false;
}

export function moveFolder(db: Database, id: string, parentId: string | null): void {
  if (parentId && isWithin(db, parentId, id)) throw new Error('a folder can’t go inside itself');
  db.prepare(`UPDATE playlist_folder SET parent_id = ? WHERE id = ?`).run(parentId, id);
}

/** Every playlist in this folder or any folder under it. */
export function playlistsUnder(db: Database, folderId: string): string[] {
  return (db
    .prepare(
      `WITH RECURSIVE sub(id) AS (SELECT ? UNION SELECT f.id FROM playlist_folder f JOIN sub ON f.parent_id = sub.id)
       SELECT p.id FROM playlist p JOIN sub ON p.folder_id = sub.id`,
    )
    .all(folderId) as { id: string }[]).map((r) => r.id);
}

/** Its playlists and subfolders move up one level; no playlist is deleted. Returns the playlists whose path changed. */
export function deleteFolder(db: Database, id: string): string[] {
  const changed = playlistsUnder(db, id);
  const parent = parentOf(db, id);
  db.transaction(() => {
    db.prepare(`UPDATE playlist SET folder_id = ? WHERE folder_id = ?`).run(parent, id);
    db.prepare(`UPDATE playlist_folder SET parent_id = ? WHERE parent_id = ?`).run(parent, id);
    db.prepare(`DELETE FROM playlist_folder WHERE id = ?`).run(id);
  })();
  return changed;
}

export function setPlaylistFolder(db: Database, playlistId: string, folderId: string | null): void {
  db.prepare(`UPDATE playlist SET folder_id = ? WHERE id = ?`).run(folderId, playlistId);
}

/** Find, or create, the folder chain with these names (restore rebuilds folders this way). Null for []. */
export function ensureFolderPath(db: Database, path: string[]): string | null {
  let parent: string | null = null;
  for (const name of path) {
    const found = db
      .prepare(`SELECT id FROM playlist_folder WHERE name = ? AND parent_id IS ?`)
      .get(name, parent) as { id: string } | null;
    if (found) { parent = found.id; continue; }
    const id = ulid();
    createFolder(db, { id, name, parentId: parent });
    parent = id;
  }
  return parent;
}
/** Restore: put a playlist that sits nowhere into the folder chain these names describe. Additive, like every restore. */
export function restorePlaylistFolder(db: Database, playlistId: string, path: string[] | undefined): boolean {
  if (!path?.length) return false;
  const row = db.prepare(`SELECT folder_id FROM playlist WHERE id = ?`).get(playlistId) as { folder_id: string | null } | null;
  if (!row || row.folder_id) return false;
  setPlaylistFolder(db, playlistId, ensureFolderPath(db, path));
  return true;
}
