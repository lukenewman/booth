// What a drive already holds before Booth sets it up: plain playlist folders
// and rekordbox playlists, and which of Booth's playlists they match by name.
import { Database } from 'bun:sqlite';
import { mkdirSync, mkdtempSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { runMigrations } from '../src/lib/server/db/migrate';
import { createPlaylist } from '../src/lib/server/library/playlists';
import { createFolder, setPlaylistFolder } from '../src/lib/server/library/playlistFolders';
import { buildDatabase, playlistTreeRow, Table } from '../src/lib/server/cdj/pdb';
import { matchOnStick, scanStick, type OnStick } from '../src/lib/server/stick/onStick';

let failures = 0;
const assert = (c: boolean, m: string) => (c ? console.log('ok:', m) : (console.error('FAIL:', m), failures++));
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const dir = mkdtempSync(join(tmpdir(), 'booth-found-'));
const put = (root: string, path: string, body: string | Uint8Array = '') => {
	mkdirSync(dirname(join(root, path)), { recursive: true });
	writeFileSync(join(root, path), body);
};

// 1. Plain folders.
{
	const root = join(dir, 'plain');
	for (const f of [
		'House/a.mp3', 'Sets/Deep/b.wav', 'loose.mp3', 'Contents/Artist/Album/c.mp3', 'PIONEER/d.mp3', '.hidden/e.mp3',
		'System Volume Information/f.mp3', 'Leftovers/._a.mp3', 'Leftovers/.DS_Store', 'Papers/notes.txt',
	]) put(root, f);
	const found = await scanStick(root);
	const folders = [...found.folders].sort((a, b) => a.path.localeCompare(b.path));
	assert(same(folders, [{ path: 'House', name: 'House', parent: null }, { path: 'Sets/Deep', name: 'Deep', parent: 'Sets' }]), `folders with songs directly inside, and nothing else (${JSON.stringify(folders)})`);
	assert(found.rekordbox === null, 'no export reads as null');
	assert(await scanStick(join(dir, 'not there')).then(() => false, () => true), 'a drive that has gone is an error, not an empty stick');
}

// 2. rekordbox playlists.
{
	const root = join(dir, 'rb');
	const tree = [
		playlistTreeRow({ id: 1, parentId: 0, sortOrder: 0, isFolder: true, name: 'Gigs' }),
		playlistTreeRow({ id: 2, parentId: 1, sortOrder: 0, isFolder: false, name: 'Friday' }),
		playlistTreeRow({ id: 3, parentId: 0, sortOrder: 1, isFolder: false, name: 'House' }),
	];
	put(root, 'PIONEER/rekordbox/export.pdb', buildDatabase(Object.values(Table).map((type) => ({ type, rows: type === Table.playlistTree ? tree : [] }))));
	const rb = (await scanStick(root)).rekordbox?.sort((a, b) => a.name.localeCompare(b.name));
	assert(same(rb, [{ name: 'Friday', parent: 'Gigs' }, { name: 'House', parent: null }]), `rekordbox playlists with their folders (${JSON.stringify(rb)})`);
	put(join(dir, 'bad'), 'PIONEER/rekordbox/export.pdb', 'garbage');
	assert(same((await scanStick(join(dir, 'bad'))).rekordbox, []), 'a damaged export has no known playlists');
	put(join(dir, 'bad2'), 'PIONEER/rekordbox/export.pdb', new Uint8Array(4096 * 60).fill(0xff));
	assert(same((await scanStick(join(dir, 'bad2'))).rekordbox, []), 'nor does a big damaged one');
}

// 3. Matching.
const newDb = () => {
	const db = new Database(':memory:');
	db.exec('PRAGMA foreign_keys = ON');
	runMigrations(db);
	return db;
};
const folder = (path: string) => ({ path, name: path.split('/').at(-1)!, parent: path.split('/').at(-2) ?? null });
const on = (folders: string[], rekordbox: OnStick['rekordbox'] = null): OnStick => ({ folders: folders.map(folder), rekordbox });
{
	const db = newDb();
	const house = createPlaylist(db, 'house');
	const drum = createPlaylist(db, 'Drum / Bass');
	const cafe = createPlaylist(db, 'Café');
	const m = matchOnStick(db, on(['HOUSE', 'Drum _ Bass', 'Café', 'Nothing like it']));
	assert(same(m.folders.map((f) => f.playlistId), [house.id, drum.id, cafe.id, null]), `names match despite capitals, stripped characters and accents (${JSON.stringify(m.folders)})`);
	assert(same([...m.playlistIds].sort(), [house.id, drum.id, cafe.id].sort()) && m.rekordbox === null, 'the matched playlists are listed');
	const both = matchOnStick(db, on(['House'], [{ name: 'House', parent: null }, { name: 'Unknown one', parent: null }]));
	assert(same(both.playlistIds, [house.id]) && same(both.rekordbox, { playlists: 2, matched: 1 }), 'a playlist found twice is listed once, and rekordbox is counted');
}
{
	const db = newDb();
	createFolder(db, { id: 'S', name: 'Sets', parentId: null });
	createFolder(db, { id: 'O', name: 'Old', parentId: null });
	const inSets = createPlaylist(db, 'Deep');
	const inOld = createPlaylist(db, 'Deep');
	setPlaylistFolder(db, inSets.id, 'S');
	setPlaylistFolder(db, inOld.id, 'O');
	const m = matchOnStick(db, on(['Sets/Deep', 'Deep']));
	assert(same(m.folders.map((f) => f.playlistId), [inSets.id, null]), 'the enclosing folder decides between two of a name, or neither');
}
{
	const db = newDb();
	createPlaylist(db, '???');
	createPlaylist(db, '...');
	assert(same(matchOnStick(db, on(['___'])).playlistIds, []), 'names made only of symbols match nothing');
}

// 4. Setting a drive up remembers the match and ticks it, and writes only Booth's record.
{
	process.env.BOOTH_FAKE_VOLUMES = join(dir, 'volumes');
	const { setUpVolume } = await import('../src/lib/server/stick/service');
	const { forgetVolumeCache } = await import('../src/lib/server/stick/volumes');
	const { deleteStick, getStick, setClearFolders, setSelection } = await import('../src/lib/server/stick/sticks');
	const db = newDb();
	const house = createPlaylist(db, 'House');
	const deep = createPlaylist(db, 'Deep');
	const drive = join(dir, 'volumes/USED');
	for (const f of ['House/a.mp3', 'Sets/Deep/b.wav', 'Mystery/c.mp3']) put(drive, f, f);
	const listing = () =>
		readdirSync(drive, { recursive: true, withFileTypes: true }).filter((e) => e.isFile())
			.map((e) => join(e.parentPath, e.name)).map((p) => `${p.slice(drive.length + 1)} ${statSync(p).size} ${statSync(p).mtimeMs}`).sort();
	const before = listing();
	const s = (await setUpVolume(db, 'fake-USED', 'Used', await scanStick(drive)))!;
	assert(same([...s.selection.playlistIds].sort(), [house.id, deep.id].sort()) && same(s.selection.folderIds, []), 'the matching playlists start ticked, never a folder');
	assert(s.clearFolders === false && s.found?.folders.length === 3, 'clearing the old folders starts off, and what was found is kept');
	const added = listing().filter((l) => !before.includes(l));
	assert(before.every((l) => listing().includes(l)) && added.length === 1 && added[0].startsWith('PIONEER/booth/stick.json '), `only Booth's record is written (${added.join(', ')})`);
	setClearFolders(db, s.id, true);
	assert(getStick(db, s.id)!.clearFolders === true, 'the choice to clear is remembered');

	// A drive Booth already knows keeps its ticks.
	setSelection(db, s.id, { folderIds: [], playlistIds: [deep.id] });
	forgetVolumeCache();
	const again = (await setUpVolume(db, 'fake-USED', 'Used', await scanStick(drive)))!;
	assert(again.id === s.id && same(again.selection.playlistIds, [deep.id]), 'set up again: its ticks stay');
	deleteStick(db, s.id);
	forgetVolumeCache();
	const back = (await setUpVolume(db, 'fake-USED', 'Used', await scanStick(drive)))!;
	assert(back.id === s.id && same(back.selection.playlistIds, []) && back.found === null, 'a drive with a record already starts with nothing ticked');

	// No scan (it failed): set up as before.
	mkdirSync(join(dir, 'volumes/PLAIN'));
	forgetVolumeCache();
	const plain = (await setUpVolume(db, 'fake-PLAIN', 'Plain', null))!;
	assert(plain.found === null && same(plain.selection, { folderIds: [], playlistIds: [] }), 'a failed scan sets the drive up with nothing ticked');
}

if (failures) process.exit(1);
