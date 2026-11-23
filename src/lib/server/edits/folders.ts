import type { Database } from 'bun:sqlite';
import type { JournalMeta } from '$lib/server/backup/journal';
import { createFolder, deleteFolder, folderExists, folderPath, isWithin, moveFolder, playlistsUnder, renameFolder } from '$lib/server/library/playlistFolders';
import { applied, missing, refused, type ApplyDeps, type ApplyResult } from './result';
import type { FolderEdit } from './types';

type Meta = Required<JournalMeta>;

/** Log the current folder path of every playlist named, so a restore can put each back in its folder. */
export function journalPaths(db: Database, playlistIds: string[], meta: Meta, deps: ApplyDeps): void {
  const folderOf = db.prepare(`SELECT folder_id FROM playlist WHERE id = ?`);
  for (const id of playlistIds) {
    const row = folderOf.get(id) as { folder_id: string | null } | null;
    if (row) deps.journal.playlist(db, id, { action: 'folder', path: folderPath(db, row.folder_id) }, meta);
  }
}

export function applyFolder(db: Database, body: FolderEdit, meta: Meta, deps: ApplyDeps): ApplyResult {
  if (body.type === 'folder.create') {
    if (folderExists(db, body.folderId)) return { status: 'stale', reason: 'folder already exists' };
    if (!body.name.trim()) return refused('name required');
    if (body.parentId && !folderExists(db, body.parentId)) return missing(`folder not found: ${body.parentId}`);
    createFolder(db, { id: body.folderId, name: body.name, parentId: body.parentId });
    return applied({ id: body.folderId, name: body.name.trim(), parentId: body.parentId });
  }
  if (!folderExists(db, body.folderId)) return missing(`folder not found: ${body.folderId}`);
  switch (body.type) {
    case 'folder.rename': {
      if (!body.name.trim()) return refused('name required');
      renameFolder(db, body.folderId, body.name);
      journalPaths(db, playlistsUnder(db, body.folderId), meta, deps);
      return applied();
    }
    case 'folder.move': {
      if (body.parentId && !folderExists(db, body.parentId)) return missing(`folder not found: ${body.parentId}`);
      if (body.parentId && isWithin(db, body.parentId, body.folderId)) return refused('a folder can’t go inside itself');
      moveFolder(db, body.folderId, body.parentId);
      journalPaths(db, playlistsUnder(db, body.folderId), meta, deps);
      return applied();
    }
    case 'folder.delete': {
      const changed = deleteFolder(db, body.folderId);
      journalPaths(db, changed, meta, deps);
      return applied();
    }
  }
}
