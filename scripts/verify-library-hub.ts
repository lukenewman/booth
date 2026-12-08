// The library hub: its pure rules (attention sentences, Your files steps, backup flag, analysis ETA) and the server summary.
import { Database } from 'bun:sqlite';
import { runMigrations } from '../src/lib/server/db/migrate';
import { collate } from '../src/lib/server/library/collate';
import { libraryHub } from '../src/lib/server/library/hub';
import { syncedLabel, importedLabel, backedUpLabel, analysisEtaMinutes, attentionSentence, attentionTotal, backupNeedsYou, filesHidden, filesSteps, handoverOpensAt, playersName, hubLocks, hubNextCard } from '../src/lib/hub';

let failures = 0;
const assert = (c: boolean, m: string) => (c ? console.log('ok:', m) : (console.error('FAIL:', m), failures++));

// Pure rules
assert(attentionSentence({ kind: 'duplicate', count: 203 }) === '203 tracks have duplicate files', 'duplicate sentence');
assert(attentionSentence({ kind: 'missing', count: 1 }) === '1 track has a missing file', 'singular');
assert(attentionSentence({ kind: 'missing', count: 9 }) === '9 tracks have missing files', 'missing plural');
assert(attentionSentence({ kind: 'unsupported', count: 2 }) === '2 tracks have files Booth can’t read', 'unsupported plural');
assert(attentionSentence({ kind: 'takeover', count: 1 }) === '1 release couldn’t be copied', 'takeover singular');
assert(attentionSentence({ kind: 'duplicate', count: 1 }) === '1 track has duplicate files', 'duplicate singular');
assert(attentionTotal([{ kind: 'duplicate', count: 2 }, { kind: 'missing', count: 9 }]) === 11, 'badge sums rows');

const none = { releases: 0, managed: 0, handedOver: 0, keptOriginals: 0 };
assert(filesSteps(none, false, true)[0].key === 'backup' && filesSteps(none, false, true)[0].mark === 'current', 'back up first while no backup');
assert(filesSteps(none, true, true).every((s) => s.key !== 'backup'), 'backup step gone once one exists');
assert(filesSteps(none, true, true)[0].key === 'manage' && filesSteps(none, true, true)[0].mark === 'current', 'manage is current with nothing managed');
assert(filesSteps(none, true, true)[0].note === 'Start with a few releases, or pick specific ones from their pages', 'not started note');
assert(!filesSteps(none, true, true).some((s) => /NaN|undefined/.test(s.note)), 'no NaN with 0 releases');
const some = { releases: 1515, managed: 17, handedOver: 0, keptOriginals: 0 };
assert(filesSteps(some, true, true)[0].note === '17 of 1,515 releases so far', 'manage note counts');
assert(handoverOpensAt(some) === 758, 'half, rounded up');
const ho = filesSteps(some, true, true).find((s) => s.key === 'handover')!;
assert(ho.locked && ho.note === 'Opens once Booth manages half your library (17 of 758 so far)', 'hand-over greyed with count');
assert(ho.mark === 'later', 'locked hand-over is later');
const open = filesSteps({ ...some, managed: 758 }, true, true).find((s) => s.key === 'handover')!;
assert(!open.locked && open.note === 'One release at a time from its details', 'opens at half');
assert(filesSteps({ ...some, managed: 758 }, true, true).find((s) => s.key === 'manage')!.mark === 'current', 'manage stays current while not all managed');
assert(filesSteps(some, true, true).find((s) => s.key === 'clear')!.locked, 'clear-out always locked (BOO-165)');
assert(filesSteps(some, true, true).find((s) => s.key === 'clear')!.note === 'After a holding period, once your backup is checked. Coming later.', 'clear note');
assert(filesSteps(some, false, true).filter((s) => s.mark === 'current').length === 1, 'exactly one current step');
assert(filesSteps(some, false, true).find((s) => s.key === 'manage')!.mark === 'later', 'manage waits behind backup');
assert(handoverOpensAt({ ...none, releases: 1 }) === 1, 'one release opens at one');
assert(!filesHidden(some, true) && !filesHidden(none, true), 'shown while not finished or not started');
assert(filesHidden({ releases: 3, managed: 3, handedOver: 3, keptOriginals: 0 }, true), 'hidden when all managed, handed over, nothing waiting');
assert(!filesHidden({ releases: 3, managed: 3, handedOver: 3, keptOriginals: 5 }, true), 'kept originals keep it shown');

// No player connected (BOO-189): no hand-over step, and hand-over doesn't keep the card shown.
assert(filesSteps(some, true, false).every((s) => s.key !== 'handover'), 'no hand-over step without a player');
assert(filesSteps(some, true, false).map((s) => s.key).join() === 'manage,clear', 'manage then clear without a player');
assert(filesHidden({ releases: 3, managed: 3, handedOver: 0, keptOriginals: 0 }, false), 'hidden when all managed and no player');
assert(!filesHidden({ releases: 3, managed: 3, handedOver: 0, keptOriginals: 0 }, true), 'shown while a player waits for hand-over');
assert(playersName({ appleMusic: true, rekordbox: true }) === 'iTunes and rekordbox', 'both players named');
assert(playersName({ appleMusic: false, rekordbox: true }) === 'rekordbox', 'one player named');
assert(playersName({ appleMusic: false, rekordbox: false }) === null, 'no players');

assert(backupNeedsYou({ destinations: 0, daysSince: null, lastBackupAt: null }, 0), 'no destination flags');
assert(backupNeedsYou(null, 0), 'no backup status flags');
assert(!backupNeedsYou({ destinations: 1, daysSince: 30, lastBackupAt: 'x' }, 0), 'stale is fine while Booth manages nothing');
assert(backupNeedsYou({ destinations: 1, daysSince: 7, lastBackupAt: 'x' }, 4), 'stale flags once Booth manages files');
assert(!backupNeedsYou({ destinations: 1, daysSince: 6, lastBackupAt: 'x' }, 4), 'recent is fine');
assert(backupNeedsYou({ destinations: 1, daysSince: null, lastBackupAt: null }, 4), 'never backed up flags once managing');

assert(analysisEtaMinutes(null, { at: 0, done: 10, total: 100 }) === null, 'no ETA from one sample');
assert(analysisEtaMinutes({ at: 0, done: 0 }, { at: 30_000, done: 50, total: 100 }) === null, 'no ETA under 60 s');
assert(analysisEtaMinutes({ at: 0, done: 0 }, { at: 60_000, done: 10, total: 100 }) === 9, '10/min, 90 left → 9');
assert(analysisEtaMinutes({ at: 0, done: 0 }, { at: 60_000, done: 7, total: 100 }) === 14, 'rounded up');
assert(analysisEtaMinutes({ at: 0, done: 5 }, { at: 120_000, done: 5, total: 100 }) === null, 'no progress → no ETA');

const now = new Date(2026, 11, 1, 18, 30);
assert(syncedLabel(new Date(2026, 11, 1, 16, 5).toISOString(), now) === 'last synced 16:05', 'today shows the time');
assert(syncedLabel(new Date(2026, 10, 28, 9, 0).toISOString(), now) === 'last synced 28 Nov', 'earlier shows the day');
assert(importedLabel(new Date(2026, 11, 1, 16, 5).toISOString(), now) === 'last imported 16:05' && importedLabel(null, now) === 'not imported yet', 'rekordbox says when it was imported');
assert(syncedLabel(null, now) === 'not synced yet', 'never synced');
assert(backedUpLabel(0) === 'backed up today' && backedUpLabel(1) === 'backed up yesterday' && backedUpLabel(2) === 'backed up 2 days ago', 'backup age');
assert(backedUpLabel(null) === 'not backed up yet', 'not backed up yet');

// Server summary on the fixture
const db = new Database(':memory:');
db.exec('PRAGMA foreign_keys = ON');
runMigrations(db);
collate(db, 'local', {
	releases: [
		{ externalId: 'relA', title: 'A', artist: 'Artist', year: 2020 },
		{ externalId: 'relB', title: 'B', artist: 'Artist', year: 2021 },
		{ externalId: 'relC', title: 'C', artist: 'Artist', year: 2022 },
	],
	tracks: [
		{ externalId: 'ca1', title: 'a1', artist: 'Artist', album: 'A', position: '1', filePath: '/booth/a1.mp3', releaseExternalId: 'relA' },
		{ externalId: 'fa2', title: 'a2', artist: 'Artist', album: 'A', position: '2', filePath: '/m/a2.mp3', releaseExternalId: 'relA' },
		{ externalId: 'fb1', title: 'b1', artist: 'Artist', album: 'B', position: '1', filePath: '/m/b1.mp3', releaseExternalId: 'relB' },
		{ externalId: 'fc1', title: 'c1', artist: 'Artist', album: 'C', position: '1', filePath: '/m/c1.mp3', releaseExternalId: 'relC' },
		{ externalId: 'cl1', title: 'loose', artist: 'Artist', filePath: '/booth/loose.mp3' },
	],
});
db.prepare(
	`INSERT OR IGNORE INTO audio_file (id, path) VALUES ('fa1', '/m/a1.mp3'), ('fa2', '/m/a2.mp3'), ('fb1', '/m/b1.mp3'), ('fc1', '/m/c1.mp3'), ('fl1', '/m/loose.mp3'), ('fa0', '/m/a0.mp3')`,
).run();
// collate made rows for the linked files; mark the two Booth copies.
db.prepare(`INSERT OR IGNORE INTO audio_file (id, path) VALUES ('ca1', '/booth/a1.mp3'), ('cl1', '/booth/loose.mp3')`).run();
db.prepare(`UPDATE audio_file SET ownership = 'booth', copy_of = 'fa1' WHERE id = 'ca1'`).run();
db.prepare(`UPDATE audio_file SET ownership = 'booth', copy_of = 'fl1' WHERE id = 'cl1'`).run();
const relA = (db.prepare(`SELECT entity_id FROM source_link WHERE entity_kind = 'release' AND external_id = 'relA'`).get() as { entity_id: string }).entity_id;
db.prepare(
	`INSERT INTO handover_file (original_id, unit, from_path, kept_path, place, complete) VALUES ('fa1', ?, '/m/a1.mp3', '/k/a1.mp3', 'kept', 1), ('fa0', ?, '/m/a0.mp3', '/k/a0.mp3', 'kept', 1)`,
).run(relA, relA);
const finding = db.prepare(`INSERT INTO finding (id, kind, subject_key, file_ids, state) VALUES (?, ?, ?, ?, ?)`);
finding.run('d1', 'duplicate', 'k1', JSON.stringify(['x1', 'x2', 'x3']), 'open');
finding.run('d2', 'duplicate', 'k2', JSON.stringify(['x4', 'x5']), 'open');
finding.run('m1', 'missing', 'k3', JSON.stringify(['y1', 'y2']), 'open');
finding.run('m2', 'missing', 'k4', JSON.stringify(['y2', 'y3']), 'open');
finding.run('m3', 'missing', 'k5', JSON.stringify(['y9']), 'settled');
finding.run('t1', 'takeover', 'k6', JSON.stringify(['z1']), 'open');
db.prepare(`INSERT OR REPLACE INTO source_state (source, last_synced_at) VALUES ('local', '2026-12-01T16:05:00.000Z'), ('discogs', '2026-11-28T10:00:00.000Z')`).run();
const offlineId = 'fs-off';
db.prepare(`INSERT INTO folder_source (id, path) VALUES ('fs-on', '/tmp/on'), (?, '/Volumes/Gone/Music')`).run(offlineId);
db.prepare(`INSERT INTO sync_run (id, source, summary) VALUES ('r1', 'local', ?)`).run(
	JSON.stringify({ folders: [{ root: '/tmp/on', files: 2, online: true }, { root: '/Volumes/Gone/Music', files: 0, online: false }] }),
);

const s = libraryHub(db, { itunesXml: '/x/Library.xml', rekordboxXml: null, discogsToken: false, bandcampUser: null });
assert(s.sources.appleMusic && !s.sources.rekordbox && !s.sources.discogs.connected && !s.sources.bandcamp, 'connection flags from settings');
assert(s.sources.anyConnected, 'apple music counts as connected');
assert(s.sources.rekordboxImportedAt === null, 'no rekordbox import yet');
db.prepare(`INSERT INTO sync_run (id, source, finished_at, summary) VALUES ('r0', 'local', '2026-11-20T09:00:00.000Z', ?)`).run(
	JSON.stringify({ rekordbox: { path: '/x/rekordbox.xml', entries: 3, matched: 2, withGrid: 2, withCues: 1, unmatchedCount: 1, unmatched: [] } }),
);
assert(libraryHub(db, { itunesXml: null, rekordboxXml: '/x/rekordbox.xml', discogsToken: false, bandcampUser: null }).sources.rekordboxImportedAt === '2026-11-20T09:00:00.000Z', 'BOO-215: before the first import on request, the hub shows the last sync that read the export, as the rekordbox panel does');
db.prepare(`INSERT OR REPLACE INTO source_state (source, last_synced_at) VALUES ('rekordbox', '2026-12-01T10:00:00.000Z')`).run();
assert(libraryHub(db, { itunesXml: null, rekordboxXml: '/x/rekordbox.xml', discogsToken: false, bandcampUser: null }).sources.rekordboxImportedAt === '2026-12-01T10:00:00.000Z', 'the last rekordbox import time');
const emptyDb = new Database(':memory:');
runMigrations(emptyDb);
const empty = libraryHub(emptyDb, { itunesXml: null, rekordboxXml: null, discogsToken: false, bandcampUser: null });
assert(!empty.sources.anyConnected, 'empty install: nothing connected');
assert(JSON.stringify(empty.attention) === '[]' && JSON.stringify(empty.files) === JSON.stringify(none), 'empty install: nothing to attend, nothing to manage');
assert(libraryHub(emptyDb, { itunesXml: null, rekordboxXml: null, discogsToken: true, bandcampUser: null }).sources.anyConnected, 'a Discogs token counts');
assert(libraryHub(emptyDb, { itunesXml: null, rekordboxXml: null, discogsToken: false, bandcampUser: 'me' }).sources.anyConnected, 'a Bandcamp user counts');
assert(s.sources.folders.find((f) => f.id === offlineId)?.online === false, 'offline folder passes through');
assert(s.sources.folders.find((f) => f.id === 'fs-on')?.online === true, 'online folder passes through');
assert(s.sources.localLastSyncedAt === '2026-12-01T16:05:00.000Z', 'local sync time from source_state');
assert(s.sources.discogs.lastSyncedAt === '2026-11-28T10:00:00.000Z', 'discogs sync time from source_state');
// Fixture findings: 2 duplicate findings over 5 files, 3 missing over 3 files, 1 takeover; one settled missing finding ignored.
assert(
	JSON.stringify(s.attention) === JSON.stringify([{ kind: 'duplicate', count: 2 }, { kind: 'missing', count: 3 }, { kind: 'takeover', count: 1 }]),
	'attention per kind, open only, empty kinds omitted',
);
// Fixture: 3 releases with local tracks, 1 with a copy_of row, 1 complete hand-over unit, 2 kept originals, 1 loose managed track.
assert(JSON.stringify(s.files) === JSON.stringify({ releases: 3, managed: 1, handedOver: 1, keptOriginals: 2 }), 'files state; loose track not counted');
assert(s.hasLibrary === true, 'hasLibrary once releases exist');
assert(empty.hasLibrary === false, 'no hasLibrary on an empty database');

// First-run locks (BOO-245)
const none0 = { releases: 0, managed: 0, handedOver: 0, keptOriginals: 0 };
const day1 = hubLocks({ hasLibrary: false, files: none0 }, false);
assert(day1.sources === null && day1.cloud === null, 'Sources and Booth Cloud open on day one');
assert(day1.attention === 'After your first sync' && day1.analysis === 'After your first sync' && day1.backups === 'After your first sync' && day1.files === 'After your first sync', 'the rest wait for the first sync');
const synced = hubLocks({ hasLibrary: true, files: { ...none0, releases: 40 } }, false);
assert(synced.attention === null && synced.analysis === null && synced.backups === null, 'first sync opens attention, analysis, backups');
assert(synced.files === 'After you set up a backup', 'Your files waits for a backup');
assert(Object.values(hubLocks({ hasLibrary: true, files: { ...none0, releases: 40 } }, true)).every((l) => l === null), 'nothing locked once backed up');
assert(hubLocks({ hasLibrary: true, files: { releases: 40, managed: 3, handedOver: 0, keptOriginals: 0 } }, false).files === null, 'older install already managing files: Your files open without a backup');
assert(hubNextCard({ hasLibrary: false, files: none0 }, false) === 'sources', 'next: Sources before a sync');
assert(hubNextCard({ hasLibrary: true, files: { ...none0, releases: 40 } }, false) === 'backups', 'next: Backups after the sync');
assert(hubNextCard({ hasLibrary: true, files: { ...none0, releases: 40 } }, true) === null, 'next: none once backed up');

if (failures) {
	console.error(`${failures} failed`);
	process.exit(1);
}
console.log('all ok');
