// Grid edits per audio file: found by file id, else by fingerprint; dropped when the audio changes.
import { Database } from 'bun:sqlite';
import { runMigrations } from '../src/lib/server/db/migrate';
import { collate } from '../src/lib/server/library/collate';
import { clearGridEdit, fileBelongsTo, gridEditFor, gridEditsFor, playingFile, playingFiles, saveGridEdit } from '../src/lib/server/grid/edits';

let failures = 0;
const assert = (c: boolean, m: string) => (c ? console.log('ok:', m) : (console.error('FAIL:', m), failures++));

const db = new Database(':memory:');
db.exec('PRAGMA foreign_keys = ON');
runMigrations(db);
collate(db, 'local', {
	releases: [{ externalId: 'alb', title: 'Album', artist: 'Artist', year: 2020 }],
	tracks: ['one', 'two'].map((k, i) => ({ externalId: `f-${k}`, title: k, artist: 'Artist', album: 'Album', position: String(i + 1), filePath: `/m/${k}.mp3`, releaseExternalId: 'alb' })),
});
db.prepare(`INSERT INTO audio_file (id, path, fingerprint) VALUES ('f-one', '/m/one.mp3', 'fp1'), ('f-two', '/m/two.mp3', NULL)`).run();
const id = Object.fromEntries((db.prepare(`SELECT id, title FROM track`).all() as { id: string; title: string }[]).map((r) => [r.title, r.id]));
const spec = { tempoCenti: 12400, firstBeatMs: 123.4, firstBeatInBar: 2 };

// Which file a track plays: the linked file; a file_path match key wins (a takeover points it at the managed copy).
assert(playingFile(db, id.one)?.id === 'f-one', 'linked file');
assert(playingFiles(db, [id.one, id.two]).get(id.two)?.id === 'f-two', 'batch agrees');
db.prepare(`INSERT INTO audio_file (id, path, fingerprint) VALUES ('f-copy', '/booth/one.mp3', 'fp1')`).run();
db.prepare(`DELETE FROM match_key WHERE entity_kind = 'track' AND entity_id = ? AND key_type = 'file_path'`).run(id.one);
db.prepare(`INSERT INTO match_key (entity_kind, entity_id, key_type, key_value) VALUES ('track', ?, 'file_path', '/booth/one.mp3')`).run(id.one);
assert(playingFile(db, id.one)?.id === 'f-copy' && playingFiles(db, [id.one]).get(id.one)?.id === 'f-copy', 'match key wins, single and batch');
assert(playingFile(db, id.one, 'f-one')?.id === 'f-one', 'a chosen file wins');
assert(fileBelongsTo(db, id.one, 'f-one') && fileBelongsTo(db, id.one, 'f-copy') && !fileBelongsTo(db, id.one, 'f-two'), 'fileBelongsTo');

// Save and read back.
const one = { id: 'f-one', fingerprint: 'fp1' };
saveGridEdit(db, one, spec, 'edited', 'booth');
const e = gridEditFor(db, one);
assert(e?.tempoCenti === 12400 && e.firstBeatMs === 123.4 && e.firstBeatInBar === 2 && e.kind === 'edited' && e.base === 'booth', 'round trip');
saveGridEdit(db, one, { ...spec, firstBeatMs: 130 }, 'confirmed', 'booth');
assert(gridEditFor(db, one)?.firstBeatMs === 130 && gridEditFor(db, one)?.kind === 'confirmed', 'save replaces');

// Same audio elsewhere (the managed copy) finds it by fingerprint, even once the original's row is gone.
assert(gridEditFor(db, { id: 'f-copy', fingerprint: 'fp1' })?.firstBeatMs === 130, 'copy finds the edit by fingerprint');
db.prepare(`DELETE FROM source_link WHERE external_id = 'f-one'`).run();
db.prepare(`DELETE FROM audio_file WHERE id = 'f-one'`).run();
assert(gridEditFor(db, { id: 'f-copy', fingerprint: 'fp1' })?.firstBeatMs === 130, 'edit survives the original row being deleted');
assert(gridEditsFor(db, [{ id: 'f-copy', fingerprint: 'fp1' }]).get('f-copy')?.firstBeatMs === 130, 'batch finds it too');

// Different audio: the file's fingerprint changed, so the old times point at the wrong music.
saveGridEdit(db, { id: 'f-two', fingerprint: 'fpA' }, spec, 'edited', 'booth');
assert(gridEditFor(db, { id: 'f-two', fingerprint: 'fpA' }) !== null, 'same audio keeps it');
assert(gridEditFor(db, { id: 'f-two', fingerprint: 'fpB' }) === null, 'different audio drops it');
assert(gridEditFor(db, { id: 'f-two', fingerprint: null }) !== null, 'unknown fingerprint (not read yet) keeps it');

// ↺ on the copy clears the edit it found through the original, so it can't come back.
clearGridEdit(db, { id: 'f-copy', fingerprint: 'fp1' });
assert(gridEditFor(db, { id: 'f-copy', fingerprint: 'fp1' }) === null, 'clear removes edits found by fingerprint too');
assert(gridEditFor(db, { id: 'f-two', fingerprint: 'fpA' }) !== null, "clear leaves other files' edits alone");

// Edit the original, take over, edit the copy, undo the takeover: the newer edit (made on the copy) is the one the original shows.
db.prepare(`INSERT INTO audio_file (id, path, fingerprint) VALUES ('f-orig', '/m/orig.mp3', 'fpU'), ('f-dup', '/booth/orig.mp3', 'fpU')`).run();
saveGridEdit(db, { id: 'f-orig', fingerprint: 'fpU' }, { ...spec, firstBeatMs: 1 }, 'edited', 'booth');
saveGridEdit(db, { id: 'f-dup', fingerprint: 'fpU' }, { ...spec, firstBeatMs: 2 }, 'edited', 'booth');
db.prepare(`DELETE FROM audio_file WHERE id = 'f-dup'`).run();
assert(gridEditFor(db, { id: 'f-orig', fingerprint: 'fpU' })?.firstBeatMs === 2, 'after undoing a takeover, the newer edit from the copy wins');
if (failures) process.exit(1);
console.log('all ok');
