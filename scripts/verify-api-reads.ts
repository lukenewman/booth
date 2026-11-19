/**
 * The read handlers the desktop routes and Booth Cloud share. Load-bearing:
 *  - list handlers clamp limit/offset and parse filters the way the routes did;
 *  - detail handlers answer 404 with { message } for a missing id;
 *  - membership refuses a missing source or bad entityKind with 400.
 *
 * Run: bun verify scripts/verify-api-reads.ts
 */
import {
  readArtistDetail, readAttention, readGenres, readMembership, readPlaylistDetail, readPlaylists,
  readReleaseDetail, readReleases, readSyncRuns, readTrackDetail, readTrackIds, readTracks, readArtists,
} from '../src/lib/server/api/reads';
import { makeFixture } from './edits-fixture';

function fail(msg: string): never { console.error(`FAIL: ${msg}`); process.exit(1); }
function assert(cond: unknown, msg: string): asserts cond { if (!cond) fail(msg); }
const u = (q: string) => new URL(`http://x/api${q}`);

const { db, release, tracks } = makeFixture();

const releases = readReleases(db, u('/library/releases?limit=99999&offset=-5'));
assert(releases.status === 200, 'releases 200');
assert((releases.body as { items: unknown[] }).items.length === 1, 'one release listed');

const tracksRes = readTracks(db, u('/library/tracks?q=A1'));
assert(tracksRes.status === 200 && (tracksRes.body as { items: { id: string }[] }).items.some((t) => t.id === tracks[0]), 'track search finds A1');
assert(readArtists(db, u('/library/artists')).status === 200, 'artists 200');

assert(readReleaseDetail(db, release).status === 200, 'release detail 200');
const missing = readReleaseDetail(db, 'NOPE');
assert(missing.status === 404 && (missing.body as { message: string }).message === 'release not found: NOPE', 'release 404 message');
assert(readTrackDetail(db, 'NOPE').status === 404, 'track 404');
assert(readArtistDetail(db, 'NOPE').status === 404, 'artist 404');

// "Play all" lists only playable tracks, so give the fixture's tracks a local source link.
for (const t of tracks) {
  db.prepare(`INSERT INTO source_link (entity_kind, entity_id, source, external_id, match_method) VALUES ('track', ?, 'local', ?, 'test')`).run(t, `file:${t}`);
}
const ids = readTrackIds(db, u('/library/tracks/ids'));
assert((ids.body as { ids: string[] }).ids.length === 3, 'three track ids');

assert(readMembership(db, u('/library/membership')).status === 400, 'membership needs source');
assert(readMembership(db, u('/library/membership?source=local&entityKind=bad')).status === 400, 'membership checks kind');
assert(readMembership(db, u('/library/membership?source=local')).status === 200, 'membership 200');

assert(JSON.stringify(readAttention(db, u('/attention?count=1')).body) === '{"open":0}', 'attention count');
assert(readGenres(db).status === 200, 'genres 200');
assert(JSON.stringify(readPlaylists(db).body) === '{"items":[]}', 'no playlists');
assert(readPlaylistDetail(db, 'NOPE').status === 404, 'playlist 404');
assert(readSyncRuns(db, 'nope', u('/sources/nope/runs'), false).status === 404, 'unknown source 404');
assert(JSON.stringify(readSyncRuns(db, 'local', u('/sources/local/runs'), true).body) === '{"items":[]}', 'no runs');

console.log('OK: shared read handlers answer like the desktop routes');
