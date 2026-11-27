// Booth's cue sets and ready marks per audio file: found by id, else by fingerprint; ignored when the audio changed.
import { Database } from 'bun:sqlite';
import { runMigrations } from '../src/lib/server/db/migrate';
import { collate } from '../src/lib/server/library/collate';
import { boothCueSetFor, boothCuesFor, clearBoothCues, saveBoothCues } from '../src/lib/server/grid/cues';
import { clearReady, markReady, readyMarksFor } from '../src/lib/server/grid/ready';
import { backfillFingerprint } from '../src/lib/server/grid/perAudio';
import { gridEditFor, saveGridEdit, tracksPlaying } from '../src/lib/server/grid/edits';
import type { DeckCue } from '../src/lib/deck/types';

let failures = 0;
const assert = (c: boolean, m: string) => (c ? console.log('ok:', m) : (console.error('FAIL:', m), failures++));

const db = new Database(':memory:');
db.exec('PRAGMA foreign_keys = ON');
runMigrations(db);
collate(db, 'local', {
	releases: [{ externalId: 'alb', title: 'Album', artist: 'Artist', year: 2020 }],
	tracks: [{ externalId: 'f-one', title: 'one', artist: 'Artist', album: 'Album', position: '1', filePath: '/m/one.mp3', releaseExternalId: 'alb' }],
});
db.prepare(`INSERT INTO audio_file (id, path, fingerprint) VALUES ('f-one', '/m/one.mp3', 'fp1'), ('f-copy', '/booth/one.mp3', 'fp1'), ('f-new', '/m/new.mp3', NULL)`).run();
const trackId = (db.prepare(`SELECT id FROM track`).get() as { id: string }).id;

const cues: DeckCue[] = [
	{ num: 0, ms: 1000, name: 'Intro', rgb: [48, 90, 255] },
	{ num: -1, ms: 64000.5, name: '', rgb: null },
];
const one = { id: 'f-one', fingerprint: 'fp1' };
const copy = { id: 'f-copy', fingerprint: 'fp1' };

assert(boothCueSetFor(db, one) === null, 'no set until an edit');
saveBoothCues(db, one, cues);
assert(JSON.stringify(boothCueSetFor(db, one)) === JSON.stringify(cues), 'round trip');
assert(JSON.stringify(boothCueSetFor(db, copy)) === JSON.stringify(cues), 'a copy (same audio) finds it by fingerprint');
saveBoothCues(db, copy, []);
assert(boothCueSetFor(db, copy)?.length === 0, 'an empty set is a set');
assert(boothCueSetFor(db, one)?.length === 0, "saving on the copy drops the original's set");
assert(boothCueSetFor(db, { id: 'f-one', fingerprint: 'fpOther' }) === null, 'different audio ignores it');
assert(boothCuesFor(db, [one, { id: 'f-new', fingerprint: null }]).size === 1, 'batch: only files with a set');
clearBoothCues(db, one);
assert(boothCueSetFor(db, copy) === null, 'clear removes sets found by fingerprint too');

// Ready marks follow the same rules.
markReady(db, one);
assert(readyMarksFor(db, [one, copy]).size === 2, 'mark found by id and by fingerprint');
clearReady(db, copy);
assert(readyMarksFor(db, [one]).size === 0, 'clear removes it for the same audio everywhere');

// Grid edits still behave (moved onto the shared lookup).
saveGridEdit(db, one, { tempoCenti: 12000, firstBeatMs: 10, firstBeatInBar: 1 }, 'edited', 'booth');
assert(gridEditFor(db, copy)?.tempoCenti === 12000, 'grid edit still found by fingerprint');

// An edit saved before the file was fingerprinted gets the fingerprint when the scan reads it (BOO-157).
const fresh = { id: 'f-new', fingerprint: null };
saveBoothCues(db, fresh, cues);
markReady(db, fresh);
saveGridEdit(db, fresh, { tempoCenti: 12800, firstBeatMs: 0, firstBeatInBar: 1 }, 'edited', 'booth');
backfillFingerprint(db, 'f-new', 'fpN');
db.prepare(`INSERT INTO audio_file (id, path, fingerprint) VALUES ('f-new-copy', '/booth/new.mp3', 'fpN')`).run();
const newCopy = { id: 'f-new-copy', fingerprint: 'fpN' };
assert(boothCueSetFor(db, newCopy)?.length === 2 && readyMarksFor(db, [newCopy]).size === 1 && gridEditFor(db, newCopy)?.tempoCenti === 12800, 'backfilled rows follow a copy');

// Which tracks play a file: the linked track, and any whose file_path key points at it.
assert(tracksPlaying(db, 'f-one').includes(trackId), 'tracksPlaying finds the linked track');

if (failures) { console.error(`${failures} failed`); process.exit(1); }
console.log('all ok');
