/**
 * Playlist folders: storage and tree operations. Load-bearing claims:
 *  - folders nest; a playlist sits in one or at the top level;
 *  - a folder can't move into itself or a descendant;
 *  - deleting a folder moves its playlists and subfolders up one level, deleting no playlist;
 *  - ensureFolderPath finds or creates a folder chain by names (restore uses it).
 * Run: bun verify scripts/verify-playlist-folders.ts
 */
import { Database } from 'bun:sqlite';
import { runMigrations } from '../src/lib/server/db/migrate';
import { createPlaylist, listPlaylists } from '../src/lib/server/library/playlists';
import {
  createFolder, deleteFolder, ensureFolderPath, restorePlaylistFolder, folderPath, isWithin, listFolders, moveFolder, playlistsUnder, renameFolder, setPlaylistFolder,
} from '../src/lib/server/library/playlistFolders';

function fail(msg: string): never { console.error(`FAIL: ${msg}`); process.exit(1); }
function assert(cond: unknown, msg: string): asserts cond { if (!cond) fail(msg); }

const db = new Database(':memory:');
db.exec('PRAGMA foreign_keys = ON');
runMigrations(db);

createFolder(db, { id: 'F1', name: 'categories', parentId: null });
createFolder(db, { id: 'F2', name: 'deep', parentId: 'F1' });
const a = createPlaylist(db, 'ambient');
const b = createPlaylist(db, 'jungle / breaks');
const g = createPlaylist(db, 'Club night', 120);
setPlaylistFolder(db, a.id, 'F1');
setPlaylistFolder(db, b.id, 'F2');
setPlaylistFolder(db, g.id, 'F2');
const byId = () => new Map(listPlaylists(db).map((p) => [p.id, p]));
assert(byId().get(a.id)!.folderId === 'F1' && byId().get(b.id)!.folderId === 'F2', 'playlists sit in their folders');
assert(JSON.stringify(folderPath(db, 'F2')) === JSON.stringify(['categories', 'deep']), `path is names from the top, got ${folderPath(db, 'F2')}`);
assert(JSON.stringify(playlistsUnder(db, 'F1').sort()) === JSON.stringify([a.id, b.id, g.id].sort()), 'playlistsUnder looks at every depth');
console.log('ok nesting');

assert(isWithin(db, 'F2', 'F1') && !isWithin(db, 'F1', 'F2'), 'isWithin follows parents');
let err: unknown;
try { moveFolder(db, 'F1', 'F2'); } catch (e) { err = e; }
assert(err instanceof Error, 'a folder can\'t move into its own descendant');
try { moveFolder(db, 'F1', 'F1'); err = null; } catch (e) { err = e; }
assert(err instanceof Error, 'or into itself');
renameFolder(db, 'F2', 'deeper');
assert(folderPath(db, 'F2').at(-1) === 'deeper', 'renamed');
console.log('ok moves and renames');

const changed = deleteFolder(db, 'F1');
const after = byId();
assert(after.size === 3, 'no playlist deleted');
assert(after.get(a.id)!.folderId === null, 'a playlist moves up to the top level');
assert(listFolders(db).find((f) => f.id === 'F2')!.parentId === null && after.get(b.id)!.folderId === 'F2', 'the subfolder moves up, keeping its playlists');
assert(changed.includes(a.id) && changed.includes(b.id) && changed.includes(g.id), `every playlist whose path changed is reported, got ${changed}`);
console.log('ok delete moves things up');

const id = ensureFolderPath(db, ['crates', 'old usb']);
assert(id && JSON.stringify(folderPath(db, id)) === JSON.stringify(['crates', 'old usb']), 'creates a missing chain');
assert(ensureFolderPath(db, ['crates', 'old usb']) === id, 'finds it the second time');
assert(ensureFolderPath(db, []) === null, 'an empty path is the top level');
console.log('ok ensureFolderPath');

// --- restore puts a playlist back in its folder, by names, and leaves a placed one alone ---
{
  const p = createPlaylist(db, 'restored');
  assert(restorePlaylistFolder(db, p.id, ['crates', 'old usb', 'new']) === true, 'placed');
  const placed = byId().get(p.id)!.folderId!;
  assert(JSON.stringify(folderPath(db, placed)) === JSON.stringify(['crates', 'old usb', 'new']), 'into the named chain, reusing what exists');
  assert(restorePlaylistFolder(db, p.id, ['elsewhere']) === false && byId().get(p.id)!.folderId === placed, 'a playlist already in a folder is left alone');
  assert(restorePlaylistFolder(db, createPlaylist(db, 'top').id, []) === false, 'an empty path changes nothing');
  console.log('ok restore');
}

console.log('PASS verify-playlist-folders');
