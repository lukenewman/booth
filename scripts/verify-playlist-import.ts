/**
 * Importing picked playlists. Load-bearing claims:
 *  - picked playlists come in with their folders (ancestors created as needed), order kept;
 *  - an entry Booth has becomes a track entry; one it doesn't becomes a missing row; a duplicate is dropped;
 *  - importing again reuses folders already imported, and brings back nothing unpicked;
 *  - a folder imported before but deleted in Booth is created again, not referenced dead;
 *  - an import that fails partway leaves nothing behind, and the log ends with deletes for what it created.
 * Run: bun verify scripts/verify-playlist-import.ts
 */
import { listPlaylists, getPlaylist } from '../src/lib/server/library/playlists';
import { listFolders } from '../src/lib/server/library/playlistFolders';
import { applyEdit } from '../src/lib/server/edits/apply';
import { importPlaylists, importState, ImportError } from '../src/lib/server/library/playlistImport';
import type { SourcePlaylist } from '../src/lib/server/sources/local/musicPlaylists';
import { makeFixture } from './edits-fixture';

function fail(msg: string): never { console.error(`FAIL: ${msg}`); process.exit(1); }
function assert(cond: unknown, msg: string): asserts cond { if (!cond) fail(msg); }

const { db, deps } = makeFixture();
// Two tracks Booth has.
db.exec(`INSERT INTO artist (id, name) VALUES ('ar', 'Ann')`);
db.exec(`INSERT INTO track (id, title, artist_id) VALUES ('t1', 'One', 'ar'), ('t2', 'Two', 'ar')`);
const resolve = (key: string) => ({ K1: 't1', K2: 't2' } as Record<string, string>)[key] ?? null;
const e = (key: string, title: string) => ({ key, artist: 'Ann', title, album: null });
const items: SourcePlaylist[] = [
  { sourceId: 'F', name: 'categories', parentId: null, kind: 'folder', entries: [] },
  { sourceId: 'G', name: 'deep', parentId: 'F', kind: 'folder', entries: [] },
  { sourceId: 'P1', name: 'jungle / breaks', parentId: 'G', kind: 'plain', entries: [e('K2', 'Two'), e('K9', 'Cloud only'), e('K1', 'One'), e('K2', 'Two')] },
  { sourceId: 'P2', name: 'other', parentId: 'F', kind: 'plain', entries: [e('K1', 'One')] },
  { sourceId: 'S1', name: 'recent', parentId: null, kind: 'smart', entries: [e('K1', 'One')] },
];

// --- 1. one playlist, two folders deep ---------------------------------------------------------
let s = importPlaylists(db, deps, 'music', items, ['P1'], resolve);
assert(s.playlists === 1 && s.folders === 2 && s.tracks === 2 && s.missing === 1 && s.duplicates === 1, `summary, got ${JSON.stringify(s)}`);
const p1 = listPlaylists(db).find((p) => p.name === 'jungle / breaks')!;
const folders = listFolders(db);
assert(folders.length === 2 && folders.find((f) => f.id === p1.folderId)!.name === 'deep', 'in its folder, with the folder above it');
const entries = getPlaylist(db, p1.id)!.sections.flatMap((x) => x.entries);
assert(JSON.stringify(entries.map((x) => x.track?.id ?? `missing:${x.snapshot.title}`)) === JSON.stringify(['t2', 'missing:Cloud only', 't1']), `order kept, missing kept, duplicate dropped; got ${JSON.stringify(entries.map((x) => x.track?.id ?? x.snapshot.title))}`);
console.log('ok import');

// --- 2. again: folders reused, nothing unpicked, the state says what's in ----------------------
s = importPlaylists(db, deps, 'music', items, ['P2', 'S1'], resolve);
assert(s.playlists === 2 && s.folders === 0 && listFolders(db).length === 2, `folders reused, got ${JSON.stringify(s)}`);
assert(listPlaylists(db).length === 3 && listPlaylists(db).every((p) => !p.rule), 'the smart one comes in as a plain playlist');
const st = importState(db, 'music', items);
assert(st.get('P1')?.stillInBooth && st.get('S1')?.importedAt && st.has('G'), 'imported playlists and the folders made for them are known');
console.log('ok import again');

// --- 3. a folder deleted in Booth is created again on the next import that needs it --------------
const deep = listFolders(db).find((f) => f.name === 'deep')!;
applyEdit(db, { at: new Date().toISOString(), origin: 'desktop', body: { type: 'folder.delete', folderId: deep.id } }, deps);
applyEdit(db, { at: new Date().toISOString(), origin: 'desktop', body: { type: 'playlist.delete', playlistId: p1.id } }, deps);
assert(importState(db, 'music', items).get('P1')?.stillInBooth === false, 'a deleted import is known as not in Booth');
s = importPlaylists(db, deps, 'music', items, ['P1'], resolve);
const again = listPlaylists(db).find((p) => p.name === 'jungle / breaks')!;
assert(s.folders === 1 && listFolders(db).find((f) => f.id === again.folderId)?.name === 'deep', `the deleted folder is made again, got ${JSON.stringify(s)}`);
console.log('ok deleted folder recreated');

// --- 4. a failure partway leaves nothing --------------------------------------------------------
const countBefore = { p: listPlaylists(db).length, f: listFolders(db).length, r: (db.prepare(`SELECT COUNT(*) AS n FROM playlist_import`).get() as { n: number }).n };
const broken: SourcePlaylist[] = [
  { sourceId: 'N1', name: 'new one', parentId: null, kind: 'plain', entries: [e('K1', 'One')] },
  { sourceId: 'N2', name: '', parentId: null, kind: 'plain', entries: [] }, // no name: playlist.create refuses
];
let err: unknown;
try { importPlaylists(db, deps, 'music', broken, ['N1', 'N2'], resolve); } catch (x) { err = x; }
assert(err instanceof ImportError, `refused, got ${err}`);
const countAfter = { p: listPlaylists(db).length, f: listFolders(db).length, r: (db.prepare(`SELECT COUNT(*) AS n FROM playlist_import`).get() as { n: number }).n };
assert(JSON.stringify(countAfter) === JSON.stringify(countBefore), `nothing left behind, ${JSON.stringify(countBefore)} → ${JSON.stringify(countAfter)}`);
// Every playlist the log saw created but the database doesn't have must end with a delete, or a restore brings it back.
const events = deps.log.journal.filter((x) => x.kind === 'playlist') as { id: string; body: { action: string } }[];
for (const id of new Set(events.filter((x) => x.body.action === 'create').map((x) => x.id))) {
  if (db.prepare(`SELECT 1 FROM playlist WHERE id = ?`).get(id)) continue;
  assert(events.filter((x) => x.id === id).at(-1)!.body.action === 'delete', `the log closes ${id} with a delete`);
}
console.log('ok failure leaves nothing');

console.log('PASS verify-playlist-import');
