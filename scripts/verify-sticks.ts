// Sticks Booth remembers: their selection, what was on them at the last sync,
// and how far behind they are now.
import { Database } from 'bun:sqlite';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { runMigrations } from '../src/lib/server/db/migrate';
import { collate } from '../src/lib/server/library/collate';
import { addTrack, createPlaylist, reorderTracks } from '../src/lib/server/library/playlists';
import { createFolder } from '../src/lib/server/library/playlistFolders';
import { behindBy, createStick, deleteStick, getStick, listSticks, recordSync, renameStick, setSelection, stickPriorityFiles } from '../src/lib/server/stick/sticks';
import { desiredState } from '../src/lib/server/stick/desired';

let failures = 0;
const assert = (c: boolean, m: string) => (c ? console.log('ok:', m) : (console.error('FAIL:', m), failures++));
const dir = mkdtempSync(join(tmpdir(), 'booth-sticks-'));
const db = new Database(':memory:');
db.exec('PRAGMA foreign_keys = ON');
runMigrations(db);
collate(db, 'local', {
	releases: [{ externalId: 'alb', title: 'A', artist: 'X', year: 2020 }],
	tracks: ['a', 'b', 'c'].map((k, i) => ({ externalId: `f-${k}`, title: k, artist: 'X', album: 'A', position: String(i + 1), filePath: join(dir, `${k}.mp3`), releaseExternalId: 'alb' })),
});
for (const k of ['a', 'b', 'c']) {
	writeFileSync(join(dir, `${k}.mp3`), k);
	db.prepare(`INSERT OR IGNORE INTO audio_file (id, path) VALUES (?, ?)`).run(`f-${k}`, join(dir, `${k}.mp3`));
}
const id = Object.fromEntries((db.prepare(`SELECT id, title FROM track`).all() as { id: string; title: string }[]).map((r) => [r.title, r.id]));
createFolder(db, { id: 'F', name: 'Sets', parentId: null });
const p1 = createPlaylist(db, 'One');
db.prepare(`UPDATE playlist SET folder_id = 'F' WHERE id = ?`).run(p1.id);
addTrack(db, p1.id, id.a);
addTrack(db, p1.id, id.b);

const s = createStick(db, 'Gig stick', 'stick-1');
assert(listSticks(db).length === 1 && getStick(db, 'stick-1')?.name === 'Gig stick', 'created');
renameStick(db, s.id, 'Saturday stick');
setSelection(db, s.id, { folderIds: ['F'], playlistIds: [] });
assert(getStick(db, s.id)?.name === 'Saturday stick' && getStick(db, s.id)?.selection.folderIds[0] === 'F', 'renamed and selected');
assert(behindBy(db, getStick(db, s.id)!).playlists === 1, 'never synced: its one playlist is behind');
assert(JSON.stringify(stickPriorityFiles(db).sort()) === '["f-a","f-b"]', "the stick's files go first in the analysis queue");

const fake = { ok: true as const, stickId: s.id, copied: 2, reanalysed: 0, removed: 0, kept: 0, conversions: 0, skipped: [], failed: [], playlistKeys: desiredState(db, getStick(db, s.id)!.selection).playlistKeys };
recordSync(db, s.id, fake);
assert(behindBy(db, getStick(db, s.id)!).playlists === 0 && getStick(db, s.id)?.lastSyncedAt !== null, 'just synced: not behind');
reorderTracks(db, p1.id, [id.b, id.a]);
assert(behindBy(db, getStick(db, s.id)!).playlists === 1, 'a reordered playlist puts it one behind');
const p2 = createPlaylist(db, 'Two');
addTrack(db, p2.id, id.c);
db.prepare(`UPDATE playlist SET folder_id = 'F' WHERE id = ?`).run(p2.id);
assert(behindBy(db, getStick(db, s.id)!).playlists === 2, 'a playlist added to its folder: two behind');
// The stick page lists what still needs prep, from the selection (works unplugged).
process.env.BOOTH_FAKE_VOLUMES = mkdtempSync(join(tmpdir(), 'booth-sticks-vols-'));
const { stickPage } = await import('../src/lib/server/stick/service');
const { markReady } = await import('../src/lib/server/grid/ready');
const before = (await stickPage(db, s.id))!;
assert(before.prep.total === 3 && before.prep.needs === before.prep.tracks.length && before.prep.tracks.every((t) => t.prep && !t.prep.ready), 'stick page lists the tracks that need prep');
const nBefore = before.prep.needs;
markReady(db, { id: 'f-a', fingerprint: null });
const after = (await stickPage(db, s.id))!;
assert(after.prep.needs === nBefore - 1 && !after.prep.tracks.some((t) => t.id === id.a), 'a track marked ready leaves the list');

// A stick whose record was deleted (its PIONEER folder thrown away) is still that stick, by its drive (BOO-268).
{
	const { setUpVolume, sticksOverview, mountedVolume, restoreRecord } = await import('../src/lib/server/stick/service');
	const { forgetVolumeCache } = await import('../src/lib/server/stick/volumes');
	const { readRecord } = await import('../src/lib/server/stick/record');
	const { mkdirSync, rmSync } = await import('node:fs');
	const drive = join(process.env.BOOTH_FAKE_VOLUMES!, 'SCHTICK');
	mkdirSync(drive);
	forgetVolumeCache();
	const set = (await setUpVolume(db, 'fake-SCHTICK', 'SCHTICK'))!;
	assert(getStick(db, set.id)!.volumeUuid === 'fake-SCHTICK', 'setting a drive up remembers which drive it is');
	rmSync(join(drive, 'PIONEER'), { recursive: true });
	forgetVolumeCache();
	const o = await sticksOverview(db);
	assert(o.volumes.length === 0, 'the drive is not offered as a new drive to set up');
	const m = o.sticks.find((x) => x.id === set.id)?.mounted;
	assert(!!m && m.mountPoint === drive && (m as { recordLost?: boolean }).recordLost === true, 'the stick shows as plugged in, its record lost');
	restoreRecord((await mountedVolume(db, set.id))!);
	assert(readRecord(drive)?.stickId === set.id, 'before a sync, the record goes back with the same stick id');
	forgetVolumeCache();
	assert((await mountedVolume(db, set.id))?.recordLost === undefined, 'then it is recognised by its record again');
	// A second stick set up on the same drive (the old duplicate) takes the drive over; the first stops claiming it.
	rmSync(join(drive, 'PIONEER'), { recursive: true });
	forgetVolumeCache();
	const again = createStick(db, 'SCHTICK');
	const { rememberVolume } = await import('../src/lib/server/stick/sticks');
	rememberVolume(db, again.id, 'fake-SCHTICK');
	assert(getStick(db, set.id)!.volumeUuid === null && (await sticksOverview(db)).sticks.filter((x) => x.mounted).length === 1, 'one drive is one stick');
	deleteStick(db, set.id);
	deleteStick(db, again.id);
}

deleteStick(db, s.id);
assert(listSticks(db).length === 0, 'deleted');
if (failures) process.exit(1);
