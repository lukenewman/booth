// Booth's analysed tempo outranks rekordbox's unless the library-wide setting
// says rekordbox (BOO-116), and a 'rekordbox' setting with no rekordbox
// connected behaves as 'booth' so BPM never goes blank.
import { Database } from 'bun:sqlite';
import { runMigrations } from '../src/lib/server/db/migrate';
import { analysisSourceFrom, resolveBpm, resolveBpmForTracks, setBpmSource } from '../src/lib/server/library/bpm';

let failures = 0;
const assert = (c: boolean, m: string) => (c ? console.log('ok:', m) : (console.error('FAIL:', m), failures++));

const all = [
	{ source: 'booth-analysis', key: 'bpm', value: '124.5' },
	{ source: 'rekordbox', key: 'bpm', value: '124.0' },
	{ source: 'local', key: 'bpmAnalyzed', value: '125' },
	{ source: 'local', key: 'bpm', value: '126' },
	{ source: 'booth', key: 'bpm', value: '127' },
];
assert(resolveBpm(all, 'booth')?.provider === 'booth', "booth setting: Booth's analysis wins");
assert(resolveBpm(all, 'rekordbox')?.provider === 'rekordbox', "rekordbox setting: rekordbox's tempo wins");
assert(resolveBpm(all.slice(2), 'booth')?.provider === 'analysis', 'with neither, the old estimate fills in');
assert(resolveBpm(all.filter((f) => f.source !== 'rekordbox'), 'rekordbox')?.provider === 'booth', "rekordbox setting, track rekordbox never saw: Booth's analysis");

assert(analysisSourceFrom({ BOOTH_ANALYSIS_SOURCE: 'rekordbox', REKORDBOX_XML_PATH: '/x/rekordbox.xml' }) === 'rekordbox', 'rekordbox chosen and connected');
assert(analysisSourceFrom({ BOOTH_ANALYSIS_SOURCE: 'rekordbox' }) === 'booth', 'rekordbox chosen but not connected behaves as booth');
assert(analysisSourceFrom({}) === 'booth', 'default is booth');

// From the database: track → its local file → Booth's analysis of it.
const db = new Database(':memory:');
runMigrations(db);
db.prepare(`INSERT INTO artist (id, name) VALUES ('a1', 'Artist')`).run();
db.prepare(`INSERT INTO track (id, title, artist_id) VALUES ('t1', 'Song', 'a1')`).run();
db.prepare(`INSERT INTO audio_file (id, path) VALUES ('f1', '/x/song.mp3')`).run();
db.prepare(`INSERT INTO source_link (entity_kind, entity_id, source, external_id, match_method) VALUES ('track', 't1', 'local', 'f1', 'test')`).run();
db.prepare(`INSERT INTO file_analysis (file_id, version, status, bpm) VALUES ('f1', 1, 'ok', 124.5)`).run();
db.prepare(`INSERT INTO source_facets (entity_kind, entity_id, source, key, value) VALUES ('track', 't1', 'rekordbox', 'bpm', '124.0')`).run();
setBpmSource('booth');
const r = resolveBpmForTracks(db, ['t1']).get('t1');
assert(r?.value === 124.5 && r.provider === 'booth', `from the database, booth setting (got ${JSON.stringify(r)})`);
setBpmSource('rekordbox');
assert(resolveBpmForTracks(db, ['t1']).get('t1')?.provider === 'rekordbox', 'from the database, rekordbox setting');
db.prepare(`UPDATE file_analysis SET status = 'no_pulse', bpm = NULL`).run();
setBpmSource('booth');
assert(resolveBpmForTracks(db, ['t1']).get('t1')?.provider === 'rekordbox', "a pulseless analysis doesn't hide rekordbox's tempo");
// A database without the analysis table (an older snapshot on Booth Cloud) still resolves.
const old = new Database(':memory:');
runMigrations(old);
old.exec('DROP TABLE file_analysis');
old.prepare(`INSERT INTO source_facets (entity_kind, entity_id, source, key, value) VALUES ('track', 't9', 'local', 'bpm', '99')`).run();
assert(resolveBpmForTracks(old, ['t9']).get('t9')?.value === 99, 'no analysis table: still resolves');
if (failures) process.exit(1);
