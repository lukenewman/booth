// The deck's cue and ready routes: save on the playing file, refuse bad input and uneditable files.
// Runs the route handlers against a throwaway database (BOOTH_DB_PATH set before any import opens one).
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const dir = mkdtempSync(join(tmpdir(), 'booth-deck-routes-'));
process.env.BOOTH_DB_PATH = join(dir, 'test.db');
process.env.BOOTH_SETTINGS_PATH = join(dir, 'settings.json');
process.env.BOOTH_BACKUP_PATH = join(dir, 'backup');
process.env.BOOTH_RECORDINGS_PATH = join(dir, 'recordings');
process.env.BOOTH_ANALYSIS_PATH = join(dir, 'analysis');
process.env.BOOTH_NO_SYNC = '1';

const { getDb } = await import('../src/lib/server/db');
const { collate } = await import('../src/lib/server/library/collate');

let failures = 0;
const assert = (c: boolean, m: string) => (c ? console.log('ok:', m) : (console.error('FAIL:', m), failures++));

const db = getDb();
if (!db.filename.startsWith(dir)) throw new Error(`refusing to run against ${db.filename}`);
collate(db, 'local', {
	releases: [{ externalId: 'alb', title: 'Album', artist: 'Artist', year: 2020 }],
	tracks: ['one', 'other-track'].map((k, i) => ({ externalId: `f-${k}`, title: k, artist: 'Artist', album: 'Album', position: String(i + 1), filePath: join(dir, `${k}.mp3`), releaseExternalId: 'alb' })),
});
for (const k of ['one', 'other-track']) {
	writeFileSync(join(dir, `${k}.mp3`), k);
	db.prepare(`INSERT INTO audio_file (id, path, fingerprint, present) VALUES (?, ?, ?, 1)`).run(`f-${k}`, join(dir, `${k}.mp3`), `fp-${k}`);
	db.prepare(
		`INSERT INTO file_analysis (file_id, version, status, duration_ms, bpm, grid_period_ms, grid_offset_ms, grid_bar_phase, grid_shift_ms, has_waveform, grid_confidence)
		 VALUES (?, 2, 'ok', 200000, 120, 500, 120, 1, 0, 1, 0.9)`,
	).run(`f-${k}`);
}
const trackId = (db.prepare(`SELECT id FROM track WHERE title = 'one'`).get() as { id: string }).id;

const cuesRoute = await import('../src/routes/api/deck/track/[trackId]/cues/+server');
const readyRoute = await import('../src/routes/api/deck/track/[trackId]/ready/+server');
const { validCues } = await import('../src/lib/deck/cueEdit');

assert(validCues([{ num: 0, ms: 10, name: '', rgb: null }, { num: -1, ms: 20, name: 'x', rgb: null }]), 'a hot and a memory cue');
assert(!validCues([{ num: 0, ms: 10, name: '', rgb: null }, { num: 0, ms: 20, name: '', rgb: null }]), 'two cues on pad A refused');
assert(!validCues([{ num: 8, ms: 10, name: '', rgb: null }]), 'pad past H refused');
assert(validCues([{ num: 0, ms: -44.657, name: '', rgb: null }]), "rekordbox's cue a hair before zero once shifted (copied over on the first edit) is accepted");
assert(!validCues([{ num: -1, ms: -5000, name: '', rgb: null }]), 'a time well before the track refused');
assert(!validCues([{ num: 0, ms: 10, name: 'x'.repeat(65), rgb: null }]), 'long name refused');
assert(validCues([{ num: 0, ms: 10, name: '', rgb: [255, 55, 111] }]), "rekordbox's own colours (outside the 16) are kept on the copy-over");
assert(!validCues([{ num: 0, ms: 10, name: '', rgb: [1, 2, 300] }]) && !validCues([{ num: 0, ms: 10, name: '', rgb: [1, 2] as never }]), 'a colour out of range refused');
assert(!validCues([{ num: -1, ms: 10, name: '', rgb: [48, 90, 255] }]), 'memory cues have no colour');
assert(validCues([{ num: 2, ms: 1000, end: 3000, name: '', rgb: null }, { num: -1, ms: 1000, end: 2000, name: '', rgb: null }]), 'hot and memory loops');
assert(!validCues([{ num: 2, ms: 1000, end: 1000, name: '', rgb: null }]), 'a loop that ends where it starts refused');

type Route = { PUT: (e: never) => Promise<Response> | Response };
const put = (route: Route, body: unknown) => route.PUT({ params: { trackId }, request: new Request('http://x', { method: 'PUT', body: JSON.stringify(body) }) } as never);
const r1 = await put(cuesRoute, { fileId: 'f-one', cues: [{ num: 0, ms: 1000, name: 'Intro', rgb: null }] });
const t1 = await r1.json();
assert(t1.cueSource === 'booth' && t1.cues.length === 1 && t1.prep.noCues === false, 'save returns the deck view with Booth’s cue');
assert(!!db.prepare(`SELECT 1 FROM owned_write WHERE track_id = ?`).get(trackId), 'a cue edit queues the track’s tag write');
const del = await cuesRoute.DELETE({ params: { trackId }, url: new URL(`http://x?file=f-one`) } as never);
assert((await del.json()).cueSource !== 'booth', "DELETE brings rekordbox's (or no) cues back");
const r2 = await put(readyRoute, { fileId: 'f-one' });
assert((await r2.json()).prep.marked === true, 'mark ready');
const r3 = await readyRoute.DELETE({ params: { trackId }, url: new URL(`http://x?file=f-one`) } as never);
assert((await r3.json()).prep.marked === false, 'unmark ready');
let threw = 0;
try { await put(cuesRoute, { fileId: 'f-other-track', cues: [] }); } catch (e) { threw = (e as { status: number }).status; }
assert(threw === 404, "another track's file is refused");
threw = 0;
try { await put(cuesRoute, { fileId: 'f-one', cues: [{ num: 9, ms: 0, name: '', rgb: null }] }); } catch (e) { threw = (e as { status: number }).status; }
assert(threw === 400, 'bad cues refused');

// Picking a grid in compare mode: a confirmed edit says whose grid it is, whatever was showing.
const gridRoute = await import('../src/routes/api/deck/track/[trackId]/grid/+server');
const spec = { tempoCenti: 12000, firstBeatMs: 120, firstBeatInBar: 1 };
const g1 = await (await put(gridRoute, { fileId: 'f-one', spec, kind: 'confirmed', base: 'rekordbox' })).json();
assert(g1.edit === 'confirmed' && g1.editBase === 'rekordbox', "a pick of rekordbox's grid is saved as rekordbox's, though Booth's was showing");
const g2 = await (await put(gridRoute, { fileId: 'f-one', spec, kind: 'confirmed' })).json();
assert(g2.editBase === 'booth', 'without a base the edit is on whatever was showing');
threw = 0;
try { await put(gridRoute, { fileId: 'f-one', spec, kind: 'confirmed', base: 'mine' }); } catch (e) { threw = (e as { status: number }).status; }
assert(threw === 400, 'an unknown base refused');
await gridRoute.DELETE({ params: { trackId }, url: new URL(`http://x?file=f-one`) } as never);

// "Mark ready anyway" is for exactly the tracks Booth can't help with: no waveform (analysis failed) still lets you mark it.
db.prepare(`UPDATE file_analysis SET status = 'failed', has_waveform = 0 WHERE file_id = 'f-one'`).run();
const r4 = await put(readyRoute, { fileId: 'f-one' });
assert((await r4.json()).prep.marked === true, 'a file without a waveform can still be marked ready');
threw = 0;
try { await put(cuesRoute, { fileId: 'f-one', cues: [] }); } catch (e) { threw = (e as { status: number }).status; }
assert(threw === 409, 'but its cues stay uneditable');
threw = 0;
try { await put(readyRoute, { fileId: 'f-other-track' }); } catch (e) { threw = (e as { status: number }).status; }
assert(threw === 404, "another track's file can't be marked through this track");

if (failures) console.error(`${failures} failed`);
else console.log('all ok');
process.exit(failures ? 1 : 0);
