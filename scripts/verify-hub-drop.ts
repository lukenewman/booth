/**
 * The hub's drop and storage blocks (BOO-242): what the last drops brought in,
 * read from local sync runs. Scratch database in a temp directory only.
 */
import { Database } from 'bun:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runMigrations } from '../src/lib/server/db/migrate';
import { libraryHub } from '../src/lib/server/library/hub';

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) {
    console.error(`FAIL: ${msg}`);
    process.exit(1);
  }
}

const dir = mkdtempSync(join(tmpdir(), 'booth-hub-drop-'));
const db = new Database(join(dir, 'scratch.db'));
runMigrations(db);

const settings = { itunesXml: null, rekordboxXml: null, discogsToken: false, bandcampUser: null };
const live = {
  drop: { path: '~/Music/Booth/Add to Library', lastCheckedAt: null, waiting: 0, stuck: [], syncing: false },
  storage: { path: '~/Music/Booth/Library', chosen: false, hasFiles: false },
};
const hub = () => libraryHub(db, settings, live);

let n = 0;
const run = (startedAt: string, ingest: unknown, source = 'local') => {
  db.prepare(`INSERT INTO sync_run (id, source, started_at, finished_at, summary) VALUES (?, ?, ?, ?, ?)`).run(`r${++n}`, source, startedAt, startedAt, JSON.stringify(ingest === undefined ? {} : { ingest }));
};

// Nothing yet.
let h = hub();
assert(h.drop.lastImport === null && h.drop.recent.length === 0, 'no runs, no import');
assert(h.drop.path === live.drop.path && h.storage.path === live.storage.path, 'the live paths come through');
assert(h.storage.bytes === 0 && h.storage.releases === 0, 'empty storage reads as zero');

// An old run with no `added`, a newer one that only waited, a newest one that filed things.
run('2026-12-01T10:00:00.000Z', { ingested: 2, waiting: 0, failed: [], tracked: 2 });
run('2026-12-02T10:00:00.000Z', { ingested: 0, waiting: 3, failed: [], tracked: 2 });
run('2026-12-03T10:00:00.000Z', { ingested: 3, waiting: 0, failed: [{ path: '/x/y/Broken.mp3', error: 'unreadable' }], tracked: 5, alreadyHave: 1, alreadyHaveNames: ['dupe.mp3'], added: [{ artist: 'A', album: 'B', tracks: 3 }] });
run('2026-12-04T10:00:00.000Z', { ingested: 9, added: [{ artist: 'Other', album: null, tracks: 9 }] }, 'discogs');
h = hub();
assert(h.drop.lastImport?.at === '2026-12-03T10:00:00.000Z', `lastImport is the newest local run that ingested, got ${JSON.stringify(h.drop.lastImport)}`);
assert(h.drop.lastImport.added[0].tracks === 3, 'with what it added');
assert(h.drop.recent.length === 2, `the wait-only run is skipped, got ${h.drop.recent.length}`);
assert(h.drop.recent[0].at > h.drop.recent[1].at, 'newest first');
assert(JSON.stringify(h.drop.recent[0].failed) === JSON.stringify([{ name: 'Broken.mp3', error: 'unreadable' }]), 'failed entries carry the base name only');
assert(h.drop.recent[0].alreadyHave[0] === 'dupe.mp3', 'already-have names come through');
assert(h.drop.recent[1].added.length === 0 && h.drop.recent[1].alreadyHave.length === 0, 'an old run without added reads as empty');

// At most five.
for (let i = 5; i <= 10; i++) run(`2026-12-${String(i).padStart(2, '0')}T10:00:00.000Z`, { ingested: 1, added: [{ artist: `A${i}`, album: null, tracks: 1 }] });
h = hub();
assert(h.drop.recent.length === 5, `recent is capped at five, got ${h.drop.recent.length}`);
assert(h.drop.recent[0].added[0].artist === 'A10', 'newest first');

// A long quiet spell after an import must not bury it: idle runs carry no ingest activity.
for (let i = 11; i <= 20; i++) run(`2026-12-${i}T10:00:00.000Z`, { ingested: 0, waiting: 0, failed: [], tracked: 5 });
h = hub();
assert(h.drop.lastImport?.added[0].artist === 'A10', `the last import survives ten idle runs, got ${JSON.stringify(h.drop.lastImport)}`);
assert(h.drop.recent.length === 5 && h.drop.recent[0].added[0].artist === 'A10', 'idle runs stay out of recent');

// Storage bytes: Booth-owned, present files only.
const file = db.prepare(`INSERT INTO audio_file (id, path, size, ownership, present) VALUES (?, ?, ?, ?, ?)`);
file.run('f1', '/b/1.mp3', 100, 'booth', 1);
file.run('f2', '/b/2.mp3', 50, 'booth', 1);
file.run('f3', '/b/3.mp3', 700, 'booth', 0);
file.run('f4', '/m/4.mp3', 900, 'in_place', 1);
assert(hub().storage.bytes === 150, `bytes count Booth’s present files only, got ${hub().storage.bytes}`);

// Storage releases: distinct releases with a track on a present Booth-owned file, dropped or copied.
db.prepare(`INSERT INTO artist (id, name) VALUES ('a1', 'Someone')`).run();
const rel = db.prepare(`INSERT INTO release (id, title, artist_id) VALUES (?, ?, 'a1')`);
const trk = db.prepare(`INSERT INTO track (id, title, artist_id, release_id) VALUES (?, ?, 'a1', ?)`);
const link = db.prepare(`INSERT INTO source_link (entity_kind, entity_id, source, external_id, match_method) VALUES ('track', ?, 'local', ?, 'file')`);
for (const r of ['r1', 'r2', 'r3']) rel.run(r, r);
// r1: two dropped tracks on present Booth files (no managed copy) -> one release.
trk.run('t1', 't1', 'r1'); link.run('t1', 'f1');
trk.run('t2', 't2', 'r1'); link.run('t2', 'f2');
// r2: its only file is gone. r3: its file is not Booth's.
trk.run('t3', 't3', 'r2'); link.run('t3', 'f3');
trk.run('t4', 't4', 'r3'); link.run('t4', 'f4');
assert(hub().storage.releases === 1, `a release of dropped files counts, absent and in-place ones don't; got ${hub().storage.releases}`);

db.close();
rmSync(dir, { recursive: true, force: true });
console.log('OK: hub drop');
