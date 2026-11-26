// Reading the history a player wrote into a stick's export.pdb, so a sync can
// carry it into the database it rebuilds.
//   bun scripts/verify-pdb-read.ts [real export.pdb to also read]
import { readFileSync } from 'node:fs';
import { PAGE_SIZE, Table, buildDatabase, rawRow, hex, deviceString } from '../src/lib/server/cdj/pdb';
import { historyEntryRow, readHistory, readTableRows } from '../src/lib/server/cdj/pdbRead';

let failures = 0;
const assert = (c: boolean, m: string) => (c ? console.log('ok:', m) : (console.error('FAIL:', m), failures++));

/** A history playlist row as rekordbox lays it out: id, then a DeviceSQL string name. */
const historyPlaylistRow = (id: number, name: string) => () => {
	const s = deviceString(name).bytes;
	const out = new Uint8Array(4 + s.length);
	new DataView(out.buffer).setUint32(0, id, true);
	out.set(s, 4);
	return out;
};
const db = buildDatabase(
	Object.values(Table).map((type) => ({
		type,
		rows:
			type === Table.historyPlaylists ? [historyPlaylistRow(1, 'HISTORY 001'), historyPlaylistRow(2, 'HISTORY 002')]
			: type === Table.historyEntries ? [historyEntryRow({ trackId: 5, playlistId: 1, entryIndex: 1 }), historyEntryRow({ trackId: 7, playlistId: 2, entryIndex: 1 }), historyEntryRow({ trackId: 9, playlistId: 2, entryIndex: 2 })]
			: type === Table.genres ? [rawRow(hex('01000000')), rawRow(hex('02000000'))]
			: [],
	})),
);
const h = readHistory(db);
assert(h.playlists.length === 2, 'two history playlists');
assert(JSON.stringify(h.entries.map((e) => [e.trackId, e.playlistId, e.entryIndex])) === '[[5,1,1],[7,2,1],[9,2,2]]', 'three history entries with their fields');
assert(readTableRows(db, Table.genres).length === 2, 'any table reads');

// Mark the second entry deleted: clear its presence bit in the entries' data page.
const copy = db.slice();
const v = new DataView(copy.buffer);
const tables = v.getUint32(8, true);
for (let k = 0; k < tables; k++) {
	if (v.getUint32(28 + 16 * k, true) !== Table.historyEntries) continue;
	const dataPage = v.getUint32(28 + 16 * k + 12, true); // last page = the one data page
	const base = dataPage * PAGE_SIZE + PAGE_SIZE;
	v.setUint16(base - 4, v.getUint16(base - 4, true) & ~0b10, true);
}
assert(readHistory(copy).entries.length === 2 && !readHistory(copy).entries.some((e) => e.trackId === 7), 'a deleted row is skipped');
assert(readHistory(new Uint8Array(0)).entries.length === 0, 'an empty or damaged file reads as no history');

const real = process.argv[2];
if (real) {
	const r = readHistory(readFileSync(real));
	const byPlaylist = new Map<number, number>();
	for (const e of r.entries) byPlaylist.set(e.playlistId, (byPlaylist.get(e.playlistId) ?? 0) + 1);
	console.log(`real stick: ${r.playlists.length} history playlists, ${r.entries.length} entries`, Object.fromEntries(byPlaylist));
}
if (failures) process.exit(1);
