// The Vinyl / Digital filter on Browse: the pure helpers, and that the `source`
// filter it maps onto gives the right releases and a queue matching the list.
import { Database } from 'bun:sqlite';
import { runMigrations } from '../src/lib/server/db/migrate';
import { listReleases, listTracks, listTrackIds } from '../src/lib/server/library/queries';
import { ALL_FORMATS, formatFilterToParams, formatSource, parseFormatFilter, toggleFormat } from '../src/lib/formatFilter';

function eq(a: unknown, e: unknown, m: string) {
  if (JSON.stringify(a) !== JSON.stringify(e)) { console.error(`FAIL ${m}: got ${JSON.stringify(a)}, want ${JSON.stringify(e)}`); process.exit(1); }
}
const db = new Database(':memory:');
db.exec('PRAGMA foreign_keys = ON');
runMigrations(db);
db.prepare(`INSERT INTO artist (id, name) VALUES ('a', 'A')`).run();
const link = db.prepare(`INSERT INTO source_link (entity_kind, entity_id, source, external_id, match_method) VALUES (?, ?, ?, ?, 'test')`);
// V: vinyl only (Discogs), D: digital only (local file), B: both.
for (const [id, sources] of [['V', ['discogs']], ['D', ['local']], ['B', ['discogs', 'local']]] as const) {
  db.prepare(`INSERT INTO release (id, title, artist_id) VALUES (?, ?, 'a')`).run(id, id);
  db.prepare(`INSERT INTO track (id, title, artist_id, release_id) VALUES (?, ?, 'a', ?)`).run(`t${id}`, `t${id}`, id);
  for (const s of sources) {
    link.run('release', id, s, `${s}-r-${id}`);
    link.run('track', `t${id}`, s, `${s}-t-${id}`);
  }
}

const rel = (source: string | undefined) => listReleases(db, { limit: 50, offset: 0, sort: 'artist', source }).items.map((r) => r.id).sort();

eq(formatSource(ALL_FORMATS), undefined, 'both = no filter');
eq(formatSource({ vinyl: true, digital: false }), 'discogs', 'vinyl');
eq(formatSource({ vinyl: false, digital: true }), 'local', 'digital');
eq(toggleFormat({ vinyl: true, digital: false }, 'vinyl'), { vinyl: true, digital: false }, 'last one stays on');
eq(toggleFormat(ALL_FORMATS, 'digital'), { vinyl: true, digital: false }, 'turn one off');
eq(toggleFormat({ vinyl: true, digital: false }, 'digital'), ALL_FORMATS, 'turn one back on');
const p = new URLSearchParams(); formatFilterToParams(ALL_FORMATS, p); eq(p.toString(), '', 'both omitted');
const pv = new URLSearchParams(); formatFilterToParams({ vinyl: true, digital: false }, pv); eq(pv.toString(), 'format=vinyl', 'vinyl in url');
eq(parseFormatFilter(new URLSearchParams('format=digital')), { vinyl: false, digital: true }, 'parse');
eq(parseFormatFilter(new URLSearchParams('format=vinyl')), { vinyl: true, digital: false }, 'parse vinyl');
eq(parseFormatFilter(new URLSearchParams('format=nonsense')), ALL_FORMATS, 'junk = both');
eq(parseFormatFilter(new URLSearchParams('')), ALL_FORMATS, 'absent = both');
eq(rel(formatSource(ALL_FORMATS)), ['B', 'D', 'V'], 'both shows everything');
eq(rel('discogs'), ['B', 'V'], 'vinyl releases include the both record');
eq(rel('local'), ['B', 'D'], 'digital releases include the both record');
eq(
  listTrackIds(db, { source: 'local', sort: 'artist' }),
  listTracks(db, { limit: 50, offset: 0, sort: 'artist', source: 'local' }).items.map((t) => t.id),
  'queue matches list',
);
console.log('ok verify-format-filter');
