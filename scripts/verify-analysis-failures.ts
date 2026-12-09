// Why files couldn't be analyzed (BOO-265): stored errors sorted into reasons,
// grouped with their tracks, and a retry that the queue picks up once.
// In-memory database and a temp folder only.
import { Database } from 'bun:sqlite';
import { mkdtempSync, writeFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const dir = mkdtempSync(join(tmpdir(), 'booth-failures-'));
process.env.BOOTH_ANALYSIS_PATH = join(dir, 'analysis');
const { runMigrations } = await import('../src/lib/server/db/migrate');
const { failureReason, analysisFailures, retryFailures } = await import('../src/lib/server/analysis/failures');
const { saveAnalysis } = await import('../src/lib/server/analysis/store');
const q = await import('../src/lib/server/analysis/queue');

let failures = 0;
const assert = (c: boolean, m: string) => (c ? console.log('ok:', m) : (console.error('FAIL:', m), failures++));

// What ffmpeg and the worker actually say (captured 2026-12-09).
const cases: [string | null, string, string][] = [
	['ffmpeg exited 183: Error opening input file x.mp3. Error opening input files: Invalid data found when processing input', '/m/x.mp3', 'damaged'],
	['ffmpeg exited 187: Error opening input file x.m4a. Error opening input files: End of file', '/m/x.m4a', 'damaged'],
	['ffmpeg exited 1: anything at all', '/m/Song.M4P', 'protected'],
	['ffmpeg exited 1: Decoder (codec drms) not found for input stream #0:0', '/m/x.m4a', 'protected'],
	['ffmpeg exited 1: x.flac: Operation not permitted', '/m/x.flac', 'no-access'],
	['ffmpeg not found: the app ships its own; under bun dev, brew install ffmpeg', '/m/x.mp3', 'no-ffmpeg'],
	['Out of memory', '/m/x.mp3', 'too-big'],
	['analysis worker stopped', '/m/x.mp3', 'too-big'],
	['ffmpeg exited 1: Decoder (codec wmapro) not found for input stream #0:0', '/m/x.wma', 'unsupported'],
	['something new', '/m/x.mp3', 'other'],
	[null, '/m/x.mp3', 'other'],
];
for (const [err, path, want] of cases) assert(failureReason(err, path) === want, `${want}: ${err ?? '(no message)'}`);

const db = new Database(':memory:');
db.exec('PRAGMA foreign_keys = ON');
runMigrations(db);
db.prepare(`INSERT INTO artist (id, name) VALUES ('ar', 'Artist')`).run();
const add = (k: string, ext: string, present = 1) => {
	const path = join(dir, `${k}.${ext}`);
	writeFileSync(path, `audio ${k}`);
	const st = statSync(path);
	db.prepare(`INSERT INTO audio_file (id, path, size, mtime_ms, present) VALUES (?, ?, ?, ?, ?)`).run(`f${k}`, path, st.size, Math.round(st.mtimeMs), present);
	db.prepare(`INSERT INTO track (id, title, artist_id) VALUES (?, ?, 'ar')`).run(`t${k}`, k);
	db.prepare(`INSERT INTO source_link (entity_kind, entity_id, source, external_id, match_method) VALUES ('track', ?, 'local', ?, 'test')`).run(`t${k}`, `f${k}`);
	return { size: st.size, mtimeMs: Math.round(st.mtimeMs) };
};
saveAnalysis(db, 'fa', add('a', 'm4p'), { failed: 'ffmpeg exited 1: whatever' });
saveAnalysis(db, 'fb', add('b', 'm4p'), { failed: 'ffmpeg exited 1: whatever' });
saveAnalysis(db, 'fc', add('c', 'mp3'), { failed: 'ffmpeg exited 1: c.mp3: Operation not permitted' });
saveAnalysis(db, 'fd', add('d', 'mp3', 0), { failed: 'ffmpeg exited 183: Invalid data found when processing input' });
saveAnalysis(db, 'fe', add('e', 'mp3'), { status: 'no_grid', durationMs: 1000, grid: null, bpm: null, startMs: 0, confidence: null, waveforms: null });

const groups = analysisFailures(db);
assert(groups.map((g) => `${g.reason}:${g.count}`).join(',') === 'protected:2,no-access:1', 'grouped by reason, in order; a missing file and a good one are left out');
assert(groups[0].tracks[0].artist === 'Artist' && groups[0].tracks.map((t) => t.title).join() === 'a,b', 'each group lists its tracks with artist and title');

// Requested-only analysis: the failed row is all that keeps the file wanted.
q.__setEnvironmentForTests({ ffmpeg: true });
const pending = () => q.pendingFiles(db, { everything: false }).map((f) => f.fileId);
assert(!pending().includes('fc'), 'a failed file is not retried on its own');
assert(retryFailures(db, 'no-access') === 1, 'retry marks the no-access file');
assert(pending().join() === 'fc', 'the queue picks it up, even when only asked-for files are analysed');
saveAnalysis(db, 'fc', { size: statSync(join(dir, 'c.mp3')).size, mtimeMs: Math.round(statSync(join(dir, 'c.mp3')).mtimeMs) }, { failed: 'ffmpeg exited 1: Operation not permitted' });
assert(!pending().includes('fc'), 'failing again stops it: no retry loop');

if (failures) {
	console.error(`\n${failures} failed`);
	process.exit(1);
}
console.log('\nall ok');
