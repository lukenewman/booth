/**
 * Rows created on one device keep their ids on another. Load-bearing claims:
 *  - createPlaylist, createSection and addTrack use the ids they're given;
 *  - without ids they still make fresh ones (desktop behaviour unchanged);
 *  - adding a track that's already there keeps the existing entry's id.
 *
 * Run: bun verify scripts/verify-playlist-ids.ts
 */
import { Database } from 'bun:sqlite';
import { ulid } from 'ulid';
import { runMigrations } from '../src/lib/server/db/migrate';
import { addTrack, createPlaylist, createSection, getPlaylist, isGigNow } from '../src/lib/server/library/playlists';

function fail(msg: string): never { console.error(`FAIL: ${msg}`); process.exit(1); }
function assert(cond: unknown, msg: string): asserts cond { if (!cond) fail(msg); }

const db = new Database(':memory:');
db.exec('PRAGMA foreign_keys = ON');
runMigrations(db);
const artist = ulid();
db.prepare(`INSERT INTO artist (id, name) VALUES (?, 'Artist')`).run(artist);
const release = ulid();
db.prepare(`INSERT INTO release (id, title, artist_id, year) VALUES (?, 'LP', ?, 2001)`).run(release, artist);
const track = ulid();
db.prepare(`INSERT INTO track (id, title, artist_id, album, release_id, position, duration_ms) VALUES (?, 'A1', ?, 'LP', ?, 'A1', 300000)`).run(track, artist, release);

const ids = { id: 'PHONE-PLAYLIST', unsortedId: 'PHONE-UNSORTED' };
const p = createPlaylist(db, 'From phone', null, null, ids);
assert(p.id === ids.id, `playlist uses the given id: ${p.id}`);
const d = getPlaylist(db, p.id)!;
assert(d.sections[0].id === ids.unsortedId, `Unsorted uses the given id: ${d.sections[0].id}`);

const s = createSection(db, p.id, 'Warm-up', 'PHONE-SECTION');
assert(s.id === 'PHONE-SECTION', `section uses the given id: ${s.id}`);

const added = addTrack(db, p.id, track, s.id, 'PHONE-ENTRY');
assert(added.added && added.entryId === 'PHONE-ENTRY', `entry uses the given id: ${added.entryId}`);
const again = addTrack(db, p.id, track, undefined, 'OTHER-ENTRY');
assert(!again.added && again.entryId === 'PHONE-ENTRY', 'a track already there keeps its entry id');

const plain = createPlaylist(db, 'Desktop');
assert(plain.id !== ids.id && plain.id.length === 26, 'without ids, a fresh ULID');
assert(createSection(db, plain.id, 'Peak').id.length === 26, 'section without id gets a ULID');

assert(isGigNow(db, p.id) === true, 'a playlist with a named section is a gig');
assert(isGigNow(db, plain.id) === true, 'and so is the other one now it has a section');

console.log('OK: playlist rows keep ids chosen by the device that made them');
