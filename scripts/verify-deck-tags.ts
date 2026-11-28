// The grid edit and Booth's cues in a managed file's BOOTH_DECK field: written with the other facts, compared by
// the startup check, and read back into an empty library (a rebuild from the files).
import { Database } from 'bun:sqlite';
import { runMigrations } from '../src/lib/server/db/migrate';
import { collate } from '../src/lib/server/library/collate';
import { decodeDeckTag, encodeDeckTag } from '../src/lib/server/grid/deckTag';
import { restoreDeckFromTags } from '../src/lib/server/grid/restore';
import { toTagWrite, BOOTH_KEYS } from '../src/lib/server/library/tag_schema';
import { tagDifferences } from '../src/lib/server/takeover/rebuild';
import { factsForTrack } from '../src/lib/server/takeover/engine';
import { gridEditFor, saveGridEdit, clearGridEdit } from '../src/lib/server/grid/edits';
import { boothCueSetFor, saveBoothCues } from '../src/lib/server/grid/cues';

let failures = 0;
const assert = (c: boolean, m: string) => (c ? console.log('ok:', m) : (console.error('FAIL:', m), failures++));

const edit = { tempoCenti: 12450, firstBeatMs: 123.4567, firstBeatInBar: 3, kind: 'edited' as const, base: 'booth' as const, editedAt: 'x' };
const cues = [{ num: 0, ms: 1000.04, name: 'In "quotes"', rgb: [48, 90, 255] as [number, number, number] }, { num: -1, ms: 64000, name: '', rgb: null }];
const s = encodeDeckTag(edit, cues)!;
const d = decodeDeckTag(s)!;
assert(d.grid!.tempoCenti === 12450 && d.grid!.firstBeatInBar === 3 && Math.abs(d.grid!.firstBeatMs - 123.457) < 1e-9 && d.grid!.kind === 'edited', 'grid round trip (first beat to 0.001 ms)');
assert(d.cues!.length === 2 && d.cues![0].name === 'In "quotes"' && d.cues![0].rgb![2] === 255 && d.cues![0].ms === 1000, 'cues round trip (0.1 ms)');
assert(encodeDeckTag(null, null) === undefined, 'nothing to carry: no field');
const withLoop = decodeDeckTag(encodeDeckTag(null, [{ num: 2, ms: 1000, end: 3000.04, name: '', rgb: null }]))!;
assert(withLoop.cues![0].end === 3000, 'a loop end round trips');
assert(!encodeDeckTag(null, [{ num: 2, ms: 1000, name: '', rgb: null }])!.includes('null'), 'a plain cue carries no end');
assert(decodeDeckTag(encodeDeckTag(null, [])!)!.cues!.length === 0, 'an empty set is carried (every cue deleted)');
assert(encodeDeckTag(d.grid ? { ...d.grid, editedAt: 'y' } : null, d.cues) === s, 'encoding is stable, so the startup check settles');
assert(decodeDeckTag('not json') === null && decodeDeckTag('{"v":99}') === null, 'junk and unknown versions ignored');

// Written with the other facts; removed when the write states everything and there's nothing to carry.
assert(toTagWrite({ starred: false, deck: s }).custom[BOOTH_KEYS.deck] === s, 'written');
assert(toTagWrite({ starred: false }).remove.includes(BOOTH_KEYS.deck), 'removed when gone');

// A managed copy in a library.
const db = new Database(':memory:');
db.exec('PRAGMA foreign_keys = ON');
runMigrations(db);
collate(db, 'local', {
	releases: [{ externalId: 'alb', title: 'Album', artist: 'Artist', year: 2020 }],
	tracks: [{ externalId: 'f-copy', title: 'one', artist: 'Artist', album: 'Album', position: '1', filePath: '/booth/one.mp3', releaseExternalId: 'alb' }],
});
const tagsWith = (deck: string | undefined) => JSON.stringify({ title: 'one', artist: 'Artist', booth: deck ? { DECK: deck } : {} });
db.prepare(`INSERT INTO audio_file (id, path, fingerprint, ownership, present, tags) VALUES ('f-copy', '/booth/one.mp3', 'fp1', 'booth', 1, ?)`).run(tagsWith(s));
const trackId = (db.prepare(`SELECT id FROM track`).get() as { id: string }).id;
const file = { id: 'f-copy', fingerprint: 'fp1' };

// Rebuild: the library knows nothing about this audio, the file does.
assert(restoreDeckFromTags(db) === 1, 'one file restored');
assert(gridEditFor(db, file)?.tempoCenti === 12450 && boothCueSetFor(db, file)?.length === 2, 'grid edit and cues back from the tag');
assert(restoreDeckFromTags(db) === 0, 'nothing to do the second time');

// Facts and the startup check agree once restored.
const facts = factsForTrack(db, trackId);
assert(facts.deck === s, 'facts carry the same field');
assert(!tagDifferences(facts, { ...JSON.parse(tagsWith(s)) }).some((x) => x.field === 'deck'), 'tag matches: no rewrite');
saveBoothCues(db, file, []);
assert(tagDifferences(factsForTrack(db, trackId), JSON.parse(tagsWith(s))).some((x) => x.field === 'deck'), 'an edit makes the tag out of date');

// The database is the truth: a stale tag never overrides it, and a cleared edit waiting to be written isn't resurrected.
clearGridEdit(db, file);
db.prepare(`INSERT INTO owned_write (track_id) VALUES (?)`).run(trackId);
db.prepare(`DELETE FROM cue_set WHERE file_id = 'f-copy'`).run(); // nothing left in the DB for this audio…
assert(restoreDeckFromTags(db) === 0 && gridEditFor(db, file) === null, '…but a write is waiting: the tag is not read back');

if (failures) { console.error(`${failures} failed`); process.exit(1); }
console.log('all ok');
