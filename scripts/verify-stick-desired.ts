// What a stick should hold, from ticked folders and playlists: the folder tree,
// gigs as folders of sections, smart playlists as they stand, one entry per file.
import { Database } from 'bun:sqlite';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { runMigrations } from '../src/lib/server/db/migrate';
import { collate } from '../src/lib/server/library/collate';
import { addTrack, createPlaylist, createSection, reorderTracks } from '../src/lib/server/library/playlists';
import { createFolder } from '../src/lib/server/library/playlistFolders';
import { desiredState, type DesiredNode } from '../src/lib/server/stick/desired';

let failures = 0;
const assert = (c: boolean, m: string) => (c ? console.log('ok:', m) : (console.error('FAIL:', m), failures++));
const dir = mkdtempSync(join(tmpdir(), 'booth-desired-'));
const db = new Database(':memory:');
db.exec('PRAGMA foreign_keys = ON');
runMigrations(db);

const names = ['one', 'two', 'three', 'four', 'gone'];
collate(db, 'local', {
	releases: [{ externalId: 'alb', title: 'Album', artist: 'Artist', year: 2020 }],
	tracks: names.map((k, i) => ({ externalId: `f-${k}`, title: k, artist: 'Artist', album: 'Album', position: String(i + 1), filePath: join(dir, `${k}.mp3`), releaseExternalId: 'alb' })),
});
collate(db, 'discogs', {
	releases: [{ externalId: 'd1', title: 'Vinyl', artist: 'Other', year: 1990 }],
	tracks: [{ externalId: 'd-t1', title: 'vinyl only', artist: 'Other', album: 'Vinyl', position: 'A1', releaseExternalId: 'd1' }],
});
for (const k of names) {
	if (k !== 'gone') writeFileSync(join(dir, `${k}.mp3`), k);
	db.prepare(`INSERT OR IGNORE INTO audio_file (id, path) VALUES (?, ?)`).run(`f-${k}`, join(dir, `${k}.mp3`));
}
const id = Object.fromEntries((db.prepare(`SELECT id, title FROM track`).all() as { id: string; title: string }[]).map((r) => [r.title, r.id]));

// Folders: A contains B. Playlists: P1 in A, P2 in B, P3 at top, a gig in A, a smart playlist at top.
createFolder(db, { id: 'A', name: 'Gigs', parentId: null });
createFolder(db, { id: 'B', name: 'Old', parentId: 'A' });
const p1 = createPlaylist(db, 'Warmup');
const p2 = createPlaylist(db, 'Archive');
const p3 = createPlaylist(db, 'Loose');
db.prepare(`UPDATE playlist SET folder_id = 'A' WHERE id = ?`).run(p1.id);
db.prepare(`UPDATE playlist SET folder_id = 'B' WHERE id = ?`).run(p2.id);
for (const t of ['one', 'two']) addTrack(db, p1.id, id[t]);
addTrack(db, p2.id, id['two']); // shared with P1
addTrack(db, p2.id, id['gone']); // file missing on disk
addTrack(db, p3.id, id['vinyl only']); // no file at all
const gig = createPlaylist(db, 'Saturday', 120);
db.prepare(`UPDATE playlist SET folder_id = 'A' WHERE id = ?`).run(gig.id);
const early = createSection(db, gig.id, 'Early');
const peak = createSection(db, gig.id, 'Peak');
addTrack(db, gig.id, id['three'], early.id);
addTrack(db, gig.id, id['four'], peak.id);
db.prepare(`UPDATE track SET starred_at = '2026-01-01' WHERE id = ?`).run(id['four']);
const smart = createPlaylist(db, 'Starred', null, { starred: true });

const d = desiredState(db, { folderIds: ['A'], playlistIds: [smart.id] });
const shape = (n: DesiredNode): unknown => (n.kind === 'folder' ? { [n.name]: n.children.map(shape) } : `${n.name}:${n.fileIds.length}`);
const tree = JSON.stringify(d.tree.map(shape));
assert(tree === JSON.stringify([{ Gigs: [{ Old: ['Archive:1'] }, { Saturday: ['Early:1', 'Peak:1', 'Saturday:2'] }, 'Warmup:2'] }, 'Starred:1']), `tree (${tree})`);
assert(d.tracks.size === 4, `shared file appears once (${d.tracks.size} files)`);
assert(d.tracks.get('f-two')?.title === 'two' && d.tracks.get('f-one')?.year === 2020, 'track facts');
assert(d.skipped.some((s) => s.reason === 'missing' && s.label.includes('gone')), 'missing file listed');
assert(!d.skipped.some((s) => s.label.includes('vinyl only')), 'P3 is not ticked, so its vinyl track is not mentioned');
const withP3 = desiredState(db, { folderIds: [], playlistIds: [p3.id] });
assert(withP3.skipped.some((s) => s.reason === 'no file' && s.label.includes('vinyl only')), 'a track with no file listed when its playlist is ticked');
assert(JSON.stringify(withP3.tree.map(shape)) === '["Loose:0"]' && withP3.empty.join() === 'Loose', 'a playlist with nothing playable goes on empty, and is named as empty (BOO-267)');
const nobody = createPlaylist(db, 'Nobody starred', null, { starred: true, genres: { include: ['Nope'], exclude: [] } });
const sm = desiredState(db, { folderIds: [], playlistIds: [nobody.id] });
assert(JSON.stringify(sm.tree.map(shape)) === '["Nobody starred:0"]' && sm.empty.join() === 'Nobody starred', 'so does a smart playlist matching nothing right now');
assert(d.empty.length === 0, 'nothing is named empty when every ticked playlist has tracks');

// A playlist added to a ticked folder later comes along; order changes change only that key.
const before = d.playlistKeys;
reorderTracks(db, p1.id, [id['two'], id['one']]);
const after = desiredState(db, { folderIds: ['A'], playlistIds: [smart.id] }).playlistKeys;
assert(before[p1.id] !== after[p1.id] && before[p2.id] === after[p2.id], 'reordering changes only that playlist key');
const p4 = createPlaylist(db, 'New one');
addTrack(db, p4.id, id['one']);
db.prepare(`UPDATE playlist SET folder_id = 'B' WHERE id = ?`).run(p4.id);
assert(JSON.stringify(desiredState(db, { folderIds: ['A'], playlistIds: [] }).tree.map(shape)).includes('New one:1'), 'a playlist added to a ticked folder comes along');
if (failures) process.exit(1);
