// BPM range on the library filter and in smart-playlist rules (BOO-271). In-memory database, fake data.
import { Database } from 'bun:sqlite';
import { runMigrations } from '../src/lib/server/db/migrate';
import { listReleases, listTracks, listTrackIds, listFilteredTrackIds } from '../src/lib/server/library/queries';
import { parseGenreFilter, genreFilterToParams, isEmptyGenreFilter, type GenreFilter } from '../src/lib/genreFilter';
import { parseBpmParam, bpmRangeSummary } from '../src/lib/bpmFilter';
import { validateRule, ruleSummary, ruleToFilter, isEmptyRule } from '../src/lib/smartRule';

function eq(a: unknown, e: unknown, m: string) {
  if (JSON.stringify(a) !== JSON.stringify(e)) { console.error(`FAIL ${m}: got ${JSON.stringify(a)}, want ${JSON.stringify(e)}`); process.exit(1); }
}

// Parsing
eq(parseBpmParam('122-128'), { min: 122, max: 128 }, 'range');
eq(parseBpmParam('128-122'), { min: 122, max: 128 }, 'backwards range swaps');
eq(parseBpmParam('122-'), { min: 122 }, 'open top');
eq(parseBpmParam('-128'), { max: 128 }, 'open bottom');
eq(parseBpmParam('125'), { min: 125, max: 125 }, 'single value');
eq(parseBpmParam('-'), undefined, 'both open is no filter');
eq(parseBpmParam('fast'), undefined, 'junk ignored');
eq(parseBpmParam('5-9000'), { min: 20, max: 400 }, 'clamped to plausible tempi');
eq(bpmRangeSummary({ min: 122, max: 128 }), '122–128 BPM', 'summary');

const db = new Database(':memory:');
db.exec('PRAGMA foreign_keys = ON');
runMigrations(db);
db.prepare(`INSERT INTO artist (id, name) VALUES ('a', 'A')`).run();
for (const r of ['House', 'Jazz']) db.prepare(`INSERT INTO release (id, title, artist_id) VALUES (?, ?, 'a')`).run(r, r);
const track = db.prepare(`INSERT INTO track (id, title, artist_id, release_id) VALUES (?, ?, 'a', ?)`);
const tag = db.prepare(`INSERT INTO source_facets (entity_kind, entity_id, source, key, value) VALUES ('track', ?, 'local', 'bpm', ?)`);
// House: 124, 128.4 (rounds to 128, in), 128.6 (rounds to 129, out), one with no BPM. Jazz: 92, and a tapped 126.
for (const [id, rel, bpm] of [['h124', 'House', '124'], ['h1284', 'House', '128.4'], ['h1286', 'House', '128.6'], ['hNone', 'House', null], ['j92', 'Jazz', '92'], ['jTap', 'Jazz', null]] as const) {
  track.run(id, id, rel);
  if (bpm) tag.run(id, bpm);
}
db.prepare(`UPDATE track SET tapped_bpm = 126 WHERE id = 'jTap'`).run();
db.prepare(`INSERT INTO release_genre (release_id, kind, name, position, origin) VALUES ('House', 'genre', 'Electronic', 0, 'discogs'), ('Jazz', 'genre', 'Jazz', 0, 'discogs')`).run();

const trk = (genre: GenreFilter) => listTracks(db, { limit: 50, offset: 0, sort: 'artist', genre }).items.map((t) => t.id).sort();
const rel = (genre: GenreFilter) => listReleases(db, { limit: 50, offset: 0, sort: 'artist', genre }).items.map((r) => r.id).sort();

eq(trk({ bpm: { min: 122, max: 128 } }), ['h124', 'h1284', 'jTap'], 'range matches as shown rounded; tap counts; no BPM never matches');
eq(trk({ bpm: { min: 129 } }), ['h1286'], 'open top');
eq(trk({ bpm: { max: 100 } }), ['j92'], 'open bottom');
eq(trk({ bpm: { min: 122, max: 128 }, genres: { include: ['Electronic'], exclude: [] } }), ['h124', 'h1284'], 'combines with genre');
eq(listTracks(db, { limit: 50, offset: 0, sort: 'artist', genre: { bpm: { min: 122, max: 128 } } }).total, 3, 'total follows the filter');
eq(rel({ bpm: { min: 90, max: 95 } }), ['Jazz'], 'a release matches when any track does');
eq(rel({ bpm: { min: 200 } }), [], 'no release in range');
eq(listFilteredTrackIds(db, { sort: 'artist', genre: { bpm: { min: 122, max: 128 } } }).sort(), ['h124', 'h1284', 'jTap'], 'filtered ids');
// listTrackIds only returns playable tracks; none here have files, so it must at least not throw.
listTrackIds(db, { sort: 'artist', genre: { bpm: { min: 122, max: 128 } } });

// URL round trip, alongside genres
const f: GenreFilter = { genres: { include: ['Electronic'], exclude: [] }, bpm: { min: 122, max: 128 } };
const p = new URLSearchParams();
genreFilterToParams(f, p);
eq(p.get('bpm'), '122-128', 'url form');
eq(parseGenreFilter(new URLSearchParams(p.toString())), f, 'url round trip');
eq(isEmptyGenreFilter({ bpm: { min: 122 } }), false, 'a bpm-only filter is not empty (save as smart playlist shows)');

// Smart rules
const rule = validateRule({ genres: { include: ['Electronic'], exclude: [] }, bpm: { min: 128, max: 122 } });
eq(rule?.bpm, { min: 122, max: 128 }, 'rule bpm normalised');
eq(ruleSummary(rule!), 'electronic · 122–128 BPM', 'rule summary');
eq(validateRule({ bpm: { min: 'fast' } }), null, 'bad rule bpm refused');
eq(isEmptyRule({ bpm: { max: 100 } }), false, 'bpm-only rule is a rule');
eq(listFilteredTrackIds(db, { sort: 'artist', genre: ruleToFilter(rule!) }).sort(), ['h124', 'h1284'], 'rule evaluates with bpm');
eq(validateRule({ bpm: {} })?.bpm, undefined, 'empty bpm dropped');

console.log('ok verify-bpm-filter');
