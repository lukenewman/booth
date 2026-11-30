import { Database } from 'bun:sqlite';
import { runMigrations } from '../src/lib/server/db/migrate';
import {
  createPlaylist, getPlaylist, listPlaylists, addTrack, addRelease, createSection, setTargetMinutes,
  reorderTracks, removeTrack, setPlaylistRule, copySmartPlaylist, SmartPlaylistError,
} from '../src/lib/server/library/playlists';
import { validateRule, ruleSummary, addedBounds } from '../src/lib/smartRule';

function eq(a: unknown, e: unknown, m: string) {
  if (JSON.stringify(a) !== JSON.stringify(e)) { console.error(`FAIL ${m}: got ${JSON.stringify(a)}, want ${JSON.stringify(e)}`); process.exit(1); }
}
const db = new Database(':memory:');
db.exec('PRAGMA foreign_keys = ON');
runMigrations(db);
db.prepare(`INSERT INTO artist (id, name) VALUES ('a', 'A')`).run();
const release = (id: string, genre: string | null, style?: string) => {
  db.prepare(`INSERT INTO release (id, title, artist_id) VALUES (?, ?, 'a')`).run(id, id);
  if (genre) db.prepare(`INSERT INTO release_genre (release_id, kind, name, position, origin) VALUES (?, 'genre', ?, 0, 'discogs')`).run(id, genre);
  if (style) db.prepare(`INSERT INTO release_genre (release_id, kind, name, position, origin) VALUES (?, 'style', ?, 0, 'discogs')`).run(id, style);
};
const track = (id: string, releaseId: string, added: string, starred = false) => {
  db.prepare(`INSERT INTO track (id, title, artist_id, release_id, starred_at) VALUES (?, ?, 'a', ?, ?)`).run(id, id, releaseId, starred ? 'now' : null);
  db.prepare(`INSERT INTO source_facets (entity_kind, entity_id, source, key, value) VALUES ('track', ?, 'local', 'dateAdded', ?)`).run(id, JSON.stringify(added));
};
release('rE', 'Electronic', 'Deep House'); release('rJ', 'Jazz'); release('rU', null);
track('e1', 'rE', '2026-01-01'); track('e2', 'rE', '2026-03-01', true); track('j1', 'rJ', '2026-02-01'); track('u1', 'rU', '2026-04-01');

const ids = (pid: string) => getPlaylist(db, pid)!.tracks.map((t) => t.id);
const electronic = createPlaylist(db, 'All electronic', null, { genres: { include: ['Electronic'], exclude: [] } });
eq(ids(electronic.id), ['e2', 'e1'], 'include genre, newest added first');
const det = getPlaylist(db, electronic.id)!;
eq([det.isGig, det.rule, det.sections.length, det.crate.length], [false, { genres: { include: ['Electronic'], exclude: [] } }, 1, 0], 'smart detail shape');
eq(listPlaylists(db).find((p) => p.id === electronic.id)?.trackCount, 2, 'summary counts evaluated tracks');

const notElectronic = createPlaylist(db, 'Not electronic', null, { genres: { include: [], exclude: ['Electronic'] } });
eq(ids(notElectronic.id), ['j1'], 'exclude leaves out untagged');
const starred = createPlaylist(db, 'Starred deep house', null, { styles: { include: ['Deep House'], exclude: [] }, starred: true });
eq(ids(starred.id), ['e2'], 'style + starred');
const empty = createPlaylist(db, 'Empty', null, {});
eq(ids(empty.id), [], 'empty rule matches nothing');

release('rE2', 'Electronic'); track('e3', 'rE2', '2026-05-01');
eq(ids(electronic.id), ['e3', 'e2', 'e1'], 'evaluated on open');

for (const [name, fn] of [
  ['addTrack', () => addTrack(db, electronic.id, 'j1')],
  ['addRelease', () => addRelease(db, electronic.id, 'rJ')],
  ['createSection', () => createSection(db, electronic.id, 'Openers')],
  ['setTargetMinutes', () => setTargetMinutes(db, electronic.id, 90)],
  ['reorderTracks', () => reorderTracks(db, electronic.id, ['e1', 'e2'])],
  ['removeTrack', () => removeTrack(db, electronic.id, 'e1')],
] as const) {
  let err: unknown = null;
  try { fn(); } catch (e) { err = e; }
  eq(err instanceof SmartPlaylistError, true, `${name} refused`);
}
eq(listPlaylists(db).find((p) => p.id === electronic.id)?.isGig, false, 'never becomes a gig');

setPlaylistRule(db, electronic.id, { genres: { include: ['Jazz'], exclude: [] } });
eq(ids(electronic.id), ['j1'], 'rule updated');

const copy = copySmartPlaylist(db, starred.id);
const copied = getPlaylist(db, copy.id)!;
eq([copied.rule, copied.tracks.map((t) => t.id), copied.name], [null, ['e2'], 'Starred deep house (copy)'], 'copy is a plain playlist');
addTrack(db, copy.id, 'j1');
eq(getPlaylist(db, copy.id)!.tracks.length, 2, 'copy is editable');

eq(validateRule({ genres: { include: ['Techno'], exclude: [] } }), null, 'style is not a genre');
eq(validateRule({ styles: { include: ['Deep House'], exclude: [] } }), { styles: { include: ['Deep House'], exclude: [] } }, 'valid style rule');
eq(validateRule({ starred: 'yes' }), null, 'bad starred');
eq(validateRule('x'), null, 'not an object');
eq(ruleSummary({ genres: { include: ['Electronic'], exclude: ['Jazz'] }, styles: { include: ['Deep House', 'Techno'], exclude: [] }, starred: true }),
  'electronic · not jazz · deep house, techno · starred', 'summary');
// Starred three-way and date added (BOO-140). Real facet values are full
// toISOString() instants; these tracks use that shape.
const local = (y: number, m: number, d: number, h = 12) => new Date(y, m - 1, d, h).toISOString();
const daysAgo = (n: number) => new Date(Date.now() - n * 86400_000).toISOString();
release('rD', 'Reggae');
track('d1', 'rD', local(2020, 10, 5)); track('d2', 'rD', local(2022, 3, 5, 0)); track('d3', 'rD', local(2022, 3, 5, 23), true);
track('d4', 'rD', daysAgo(3)); track('d5', 'rD', daysAgo(40), true);
const disco = { genres: { include: ['Reggae'], exclude: [] } };
const dp = (rule: object) => ids(createPlaylist(db, 'd', null, { ...disco, ...rule } as never).id);
eq(dp({ starred: false }), ['d4', 'd2', 'd1'], 'unstarred only');
eq(dp({ starred: true }), ['d5', 'd3'], 'starred only');
eq(dp({}), ['d4', 'd5', 'd3', 'd2', 'd1'], 'either');
eq(dp({ added: { mode: 'last', n: 30, unit: 'day' } }), ['d4'], 'last 30 days');
eq(dp({ added: { mode: 'last', n: 2, unit: 'month' } }), ['d4', 'd5'], 'last 2 months');
eq(dp({ added: { mode: 'last', n: 1, unit: 'week' }, starred: true }), [], 'last week + starred');
eq(dp({ added: { mode: 'between', from: '2022-03-05', to: '2022-03-05' } }), ['d3', 'd2'], 'between is inclusive, whole local day');
eq(dp({ added: { mode: 'before', date: '2022-03-05' } }), ['d1'], 'before excludes the day');
eq(dp({ added: { mode: 'after', date: '2022-03-05' } }), ['d4', 'd5'], 'after excludes the day');
eq(dp({ added: { mode: 'after', date: '2022-03-04' }, starred: false }), ['d4', 'd2'], 'after + unstarred');
// A Discogs-only track has no date added: a date rule never matches it.
db.prepare(`INSERT INTO track (id, title, artist_id, release_id) VALUES ('dz', 'dz', 'a', 'rD')`).run();
eq(dp({ added: { mode: 'before', date: '2030-01-01' } }).includes('dz'), false, 'undated never matches a date rule');
eq(dp({}).includes('dz'), true, 'undated still matches without one');

eq(validateRule({ starred: false }), { starred: false }, 'unstarred kept');
eq(validateRule({ added: { mode: 'between', from: '2024-05-01', to: '2024-01-01' } }), { added: { mode: 'between', from: '2024-01-01', to: '2024-05-01' } }, 'between normalised');
eq(validateRule({ added: { mode: 'before', date: '2024-02-30' } }), null, 'impossible day');
eq(validateRule({ added: { mode: 'last', n: 0, unit: 'day' } }), null, 'n must be positive');
eq(validateRule({ added: { mode: 'last', n: 3, unit: 'year' } }), null, 'bad unit');
eq(validateRule({ added: { mode: 'soon' } }), null, 'bad mode');
const now = new Date(2026, 2, 31, 15);
const m1 = addedBounds({ mode: 'last', n: 1, unit: 'month' }, now).from!;
eq([m1.getMonth(), m1.getDate(), m1.getHours()], [1, 28, 15], 'a month before 31 Mar is 28 Feb, same time');
const m14 = addedBounds({ mode: 'last', n: 14, unit: 'month' }, now).from!;
eq([m14.getFullYear(), m14.getMonth(), m14.getDate()], [2025, 0, 31], '14 months crosses the year');
eq(ruleSummary({ starred: false, added: { mode: 'last', n: 30, unit: 'day' } }), 'unstarred · added in the last 30 days', 'summary: unstarred + last');
eq(ruleSummary({ added: { mode: 'last', n: 1, unit: 'week' } }), 'added in the last week', 'summary: singular');

// Journal: a rule replays, and a smart playlist's baseline carries no entries —
// replaying it must never turn evaluated tracks into stored membership.
const { replayPlaylistEvents, baselineFromDetail } = await import('../src/lib/server/backup/playlistJournal');
const base = { playlistId: 'p', playlistName: 'S', unsortedId: 'u' };
const replayed = replayPlaylistEvents([
  { at: '1', ...base, action: 'create', targetMinutes: null, rule: { genres: { include: ['Electronic'], exclude: [] } } },
  { at: '2', ...base, action: 'rule', rule: { genres: { include: ['Jazz'], exclude: [] } } },
] as never);
eq(replayed.get('p')?.rule, { genres: { include: ['Jazz'], exclude: [] } }, 'rule replays');
const bl = baselineFromDetail(getPlaylist(db, starred.id)!);
eq([bl.rule, Object.keys(bl.entries).length, bl.sections.map((x) => x.entryIds.length)], [{ styles: { include: ['Deep House'], exclude: [] }, starred: true }, 0, [0]], 'smart baseline has rule, no entries');
console.log('ok verify-smart-playlists');
