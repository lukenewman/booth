/**
 * Folder edits through applyEdit, and what the playlist log records. Load-bearing claims:
 *  - create/rename/move/delete and playlist.folder apply with the ids they name;
 *  - a move into a descendant is refused (400); an edit naming a folder that's gone is "missing";
 *  - deleting a folder holding gigs, smart playlists and a subfolder keeps them all, one level up;
 *  - every playlist whose folder path changes gets a `folder` event with its new path, and replay carries it;
 *  - entry.addMissing adds a missing row with the given names, journalled with no track.
 * Run: bun verify scripts/verify-edit-folders.ts
 */
import { applyEdit } from '../src/lib/server/edits/apply';
import { validateEditBody } from '../src/lib/server/edits/validate';
import { getPlaylist, listPlaylists } from '../src/lib/server/library/playlists';
import { listFolders } from '../src/lib/server/library/playlistFolders';
import { replayPlaylistEvents } from '../src/lib/server/backup/playlistJournal';
import { makeFixture } from './edits-fixture';

function fail(msg: string): never { console.error(`FAIL: ${msg}`); process.exit(1); }
function assert(cond: unknown, msg: string): asserts cond { if (!cond) fail(msg); }

const { db, deps, at, entry } = makeFixture();
const apply = (body: Parameters<typeof entry>[0], n: number, origin = 'desktop') => applyEdit(db, entry(body, at(n), origin), deps);
// The fixture records each log call as { kind, id, body }: body is what the real log would append.
const playlistEvents = () => deps.log.journal.filter((e) => e.kind === 'playlist') as { id: string; at: string; body: { action: string } & Record<string, unknown> }[];
const folderEvents = () => playlistEvents().filter((e) => e.body.action === 'folder').map((e) => ({ playlistId: e.id, path: e.body.path as string[] }));

let r = apply({ type: 'folder.create', folderId: 'F1', name: 'categories', parentId: null }, 1);
assert(r.status === 'applied', `create: ${r.status} ${r.reason}`);
r = apply({ type: 'folder.create', folderId: 'F2', name: 'deep', parentId: 'F1' }, 2);
assert(r.status === 'applied', `nested create: ${r.status} ${r.reason}`);
r = apply({ type: 'folder.create', folderId: 'F3', name: 'orphan', parentId: 'NOPE' }, 3);
assert(r.status === 'missing', `a missing parent is missing: ${r.status}`);
for (const [id, name, minutes, rule] of [['P1', 'ambient', null, null], ['P2', 'Club', 120, null], ['P3', 'Smart', null, { starred: true }]] as const) {
  apply({ type: 'playlist.create', playlistId: id, unsortedId: `U${id}`, name, targetMinutes: minutes, rule }, 4);
}
r = apply({ type: 'playlist.folder', playlistId: 'P1', folderId: 'F1' }, 5);
assert(r.status === 'applied' && folderEvents().at(-1)!.playlistId === 'P1' && folderEvents().at(-1)!.path.join('/') === 'categories', 'playlist.folder applies and logs the path');
apply({ type: 'playlist.folder', playlistId: 'P2', folderId: 'F2' }, 6);
apply({ type: 'playlist.folder', playlistId: 'P3', folderId: 'F2' }, 7);
r = apply({ type: 'playlist.folder', playlistId: 'P1', folderId: 'NOPE' }, 8);
assert(r.status === 'missing', 'a folder that doesn\'t exist is missing');
console.log('ok create and place');

r = apply({ type: 'folder.move', folderId: 'F1', parentId: 'F2' }, 9);
assert(r.status === 'refused' && r.code === 400, `a move into a descendant is refused: ${r.status} ${r.code}`);
const before = folderEvents().length;
r = apply({ type: 'folder.rename', folderId: 'F2', name: 'deeper' }, 10);
assert(r.status === 'applied', 'rename');
const renamed = folderEvents().slice(before);
assert(renamed.length === 2 && renamed.every((e) => e.path.join('/') === 'categories/deeper'), `each playlist under it logs its new path, got ${JSON.stringify(renamed)}`);
console.log('ok move refusal and rename');

r = apply({ type: 'folder.delete', folderId: 'F1' }, 11);
assert(r.status === 'applied', 'delete');
const ps = new Map(listPlaylists(db).map((p) => [p.id, p]));
assert(ps.size === 3 && ps.get('P1')!.folderId === null && ps.get('P2')!.folderId === 'F2' && ps.get('P3')!.folderId === 'F2', 'everything kept, one level up');
assert(listFolders(db).find((f) => f.id === 'F2')!.parentId === null, 'the subfolder moved up');
const replayed = replayPlaylistEvents(playlistEvents().map((e) => ({ at: e.at, playlistId: e.id, playlistName: '', unsortedId: '', ...e.body })) as never);
assert(replayed.get('P1')!.folderPath!.length === 0 && replayed.get('P2')!.folderPath!.join('/') === 'deeper', `replay carries the paths, got ${JSON.stringify([...replayed.values()].map((p) => [p.name, p.folderPath]))}`);
r = apply({ type: 'folder.rename', folderId: 'F1', name: 'gone' }, 12, 'phone');
assert(r.status === 'missing', 'a phone edit to a deleted folder is missing, not a crash');
console.log('ok delete keeps everything');

r = apply({ type: 'entry.addMissing', playlistId: 'P1', entryId: 'E1', artist: 'Someone', title: 'Cloud only', album: null, position: null }, 13);
assert(r.status === 'applied', `addMissing: ${r.status} ${r.reason}`);
const e = getPlaylist(db, 'P1')!.sections.flatMap((s) => s.entries).find((x) => x.entryId === 'E1')!;
assert(e && e.track === null && e.snapshot.title === 'Cloud only', 'a missing row with the given names');
const logged = playlistEvents().at(-1)!.body as { action: string; trackId: string | null };
assert(logged.action === 'track-add' && logged.trackId === null, 'journalled with no track');
r = apply({ type: 'entry.addMissing', playlistId: 'P3', entryId: 'E2', artist: 'a', title: 'b', album: null, position: null }, 14);
assert(r.status === 'refused' && r.code === 409, 'not on a smart playlist');
console.log('ok missing entries');

for (const body of [
  { type: 'folder.create', folderId: 'X', name: 'n', parentId: null },
  { type: 'folder.move', folderId: 'X', parentId: null },
  { type: 'playlist.folder', playlistId: 'P', folderId: null },
  { type: 'entry.addMissing', playlistId: 'P', entryId: 'E', artist: 'a', title: 't', album: null, position: null },
]) assert(validateEditBody(body).ok, `valid: ${body.type}`);
assert(!validateEditBody({ type: 'folder.create', folderId: 'X', name: 'n' }).ok, 'parentId is required (null for the top level)');
console.log('ok validation');

console.log('PASS verify-edit-folders');
