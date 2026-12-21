// The background analysis queue: what's pending, priorities, worker deaths,
// battery and fast mode. Workers are faked in-process; the real worker is
// smoke-tested separately (see the plan, Task 7/8).
import { Database } from 'bun:sqlite';
import { mkdtempSync, rmSync, utimesSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const dir = mkdtempSync(join(tmpdir(), 'booth-queue-'));
process.env.BOOTH_ANALYSIS_PATH = join(dir, 'analysis');
const { runMigrations } = await import('../src/lib/server/db/migrate');
const q = await import('../src/lib/server/analysis/queue');
const { loadAnalysis } = await import('../src/lib/server/analysis/store');
const { waveforms, encodeWaveforms } = await import('../src/lib/server/analysis/waveform');

let failures = 0;
const assert = (c: boolean, m: string) => (c ? console.log('ok:', m) : (console.error('FAIL:', m), failures++));
const settle = async (until: () => boolean, ms = 3000) => {
	const t = Date.now();
	while (!until() && Date.now() - t < ms) await Bun.sleep(10);
};

const db = new Database(':memory:');
db.exec('PRAGMA foreign_keys = ON');
runMigrations(db);
const files = ['a', 'b', 'c'].map((k, i) => {
	const path = join(dir, `${k}.mp3`);
	writeFileSync(path, `audio ${k}`);
	db.prepare(`INSERT INTO audio_file (id, path, size, mtime_ms, first_seen_at) VALUES (?, ?, 1, 1, ?)`).run(`f${k}`, path, `2026-01-0${i + 1}`);
	db.prepare(`INSERT INTO source_link (entity_kind, entity_id, source, external_id, match_method) VALUES ('track', ?, 'local', ?, 'test')`).run(`t${k}`, `f${k}`);
	return { id: `f${k}`, path };
});
// A file no track uses (a hand-over copy, say) is never analysed.
writeFileSync(join(dir, 'orphan.mp3'), 'x');
db.prepare(`INSERT INTO audio_file (id, path) VALUES ('forphan', ?)`).run(join(dir, 'orphan.mp3'));

const fakeWave = encodeWaveforms(waveforms(new Float32Array(22050), 22050));
let dieOn: string | null = null;
let failOn: string | null = null;
/** The worker takes this file and never answers. */
let hangOn: string | null = null;
/** How many of the next workers hang while starting up, never saying they're ready. */
let hangStarting = 0;
let killed = 0;
/** Runs as a worker finishes a file, before the queue hears of it. */
let beforeResult: (fileId: string) => void = () => {};
/** How many of the next workers die while starting up, before they say they're ready. */
let dieStarting = 0;
let spawned = 0;
const seen: string[] = [];
const spawner: q.WorkerSpawner = () => {
	spawned++;
	let onLine: (m: any) => void = () => {};
	let onExit: (code: number) => void = () => {};
	let dead = false;
	const diesStarting = dieStarting > 0;
	if (diesStarting) dieStarting--;
	const hangsStarting = hangStarting > 0;
	if (hangsStarting) hangStarting--;
	return {
		send(job: { fileId: string; path: string; wavePath: string }) {
			queueMicrotask(() => {
				if (dead) return;
				seen.push(job.fileId);
				if (job.fileId === dieOn) {
					dead = true;
					onExit(1);
					return;
				}
				if (job.fileId === hangOn) return;
				beforeResult(job.fileId);
				if (job.fileId === failOn) return onLine({ fileId: job.fileId, ok: false, error: 'no good' });
				writeFileSync(`${job.wavePath}.tmp`, fakeWave);
				onLine({ fileId: job.fileId, ok: true, tookMs: 1234, analysis: { status: 'ok', durationMs: 1000, grid: { periodMs: 500, offsetMs: 0, barPhase: 0, shiftMs: 0 }, bpm: 120 } });
			});
		},
		onLine(cb) { onLine = cb; if (!diesStarting && !hangsStarting) queueMicrotask(() => cb({ ready: true, grids: true })); },
		onExit(cb) { onExit = cb; if (diesStarting) queueMicrotask(() => { dead = true; cb(137); }); },
		kill() { dead = true; killed++; },
	};
};
q.__setEnvironmentForTests({ cores: 10, memGb: 32, onBattery: false, gridsSupported: true, modelReady: true });

// On request (BOO-181): nothing is pending until it's asked for, on a stick, or the whole library is on.
const { requestAnalysis } = await import('../src/lib/server/analysis/requests');
db.prepare(`INSERT INTO artist (id, name) VALUES ('ar', 'Artist')`).run();
db.prepare(`INSERT INTO release (id, title, artist_id) VALUES ('rel', 'Release', 'ar')`).run();
for (const k of ['a', 'b', 'c']) db.prepare(`INSERT INTO track (id, title, artist_id, release_id) VALUES (?, ?, 'ar', ?)`).run(`t${k}`, k, k === 'c' ? null : 'rel');
assert(q.analysisScope() === 'requested', 'on request by default');
assert(q.pendingFiles(db).length === 0, 'nothing pending at connect');
assert(JSON.stringify(q.pendingFiles(db, { priority: ['fb'] }).map((f) => f.fileId)) === '["fb"]', 'a stick or deck file is pending without asking');
const asked = requestAnalysis(db, { kind: 'release', id: 'rel' });
assert(asked.files === 2 && asked.analysed === 0, 'a release asks for its tracks\' files');
assert(JSON.stringify(q.pendingFiles(db).map((f) => f.fileId)) === '["fb","fa"]', 'requested files are pending');
assert(requestAnalysis(db, { kind: 'track', id: 'tc' }).files === 1, 'a single track can be asked for');
assert(requestAnalysis(db, { kind: 'track', id: 'nope' }).files === 0, 'an unknown track asks for nothing');
db.prepare(`DELETE FROM analysis_request`).run();
q.setAnalysisScope('library');
assert(q.pendingFiles(db).length === 3, 'the whole library when switched on');

// Priority first, then newest first.
assert(JSON.stringify(q.pendingFiles(db).map((f) => f.fileId)) === '["fc","fb","fa"]', 'newest files first; orphan copies skipped');
assert(q.pendingFiles(db, { priority: ['fa'] })[0].fileId === 'fa', 'priority files first');

q.startAnalysisQueue(db, spawner);
await settle(() => q.analysisStatus().done === 3);
assert(q.analysisStatus().done === 3 && q.analysisStatus().total === 3, 'all three analysed');
assert(loadAnalysis(db, 'fa')?.bpm === 120 && existsSync(join(dir, 'analysis', 'fa.wave')), 'results stored with waveforms');
const tookMs = (id: string) => (db.prepare(`SELECT took_ms FROM file_analysis WHERE file_id = ?`).get(id) as { took_ms: number | null }).took_ms;
assert(tookMs('fa') === 1234, 'how long it took is kept');
await settle(() => q.analysisStatus().running === 0);
assert(q.analysisStatus().running === 0, 'workers are stopped when nothing is left (frees their memory)');

// A file that changes is analysed again; one that vanished isn't, until it's back.
utimesSync(files[0].path, new Date(), new Date(Date.now() + 5000));
rmSync(files[1].path);
assert(JSON.stringify(q.pendingFiles(db).map((f) => f.fileId)) === '["fa"]', 'changed file pending again; missing file not pending');
writeFileSync(files[1].path, 'audio b, edited and back');
assert(q.pendingFiles(db).some((f) => f.fileId === 'fb'), 'a file back on disk with new contents is pending again');

// A worker that dies mid-file: counted, replaced, the rest carry on.
dieOn = 'fa';
const before = spawned;
q.kickAnalysisQueue();
await settle(() => loadAnalysis(db, 'fb')?.fileSize !== 1 && loadAnalysis(db, 'fa')?.attempts === 1);
assert(loadAnalysis(db, 'fa')?.attempts === 1 && loadAnalysis(db, 'fa')?.status === 'failed', 'a worker death is counted against its file');
assert(tookMs('fa') === null, 'and the time of its last good analysis goes');
assert(spawned > before, 'a replacement worker is spawned');
await settle(() => q.analysisStatus().running === 0);
assert(loadAnalysis(db, 'fb')?.status === 'ok', 'the other file still finished');
q.kickAnalysisQueue();
await settle(() => loadAnalysis(db, 'fa')?.attempts === 2);
await settle(() => q.analysisStatus().running === 0);
assert(!q.pendingFiles(db).some((f) => f.fileId === 'fa'), 'after two deaths an unchanged file is left alone');

// A file that failed only because there was no ffmpeg is tried again once there is one (BOO-248); other failures aren't.
const { saveAnalysis } = await import('../src/lib/server/analysis/store');
const { FFMPEG_MISSING } = await import('../src/lib/server/analysis/decode');
const { statSync } = await import('node:fs');
const stamp = (p: string) => ({ size: statSync(p).size, mtimeMs: Math.round(statSync(p).mtimeMs) });
saveAnalysis(db, 'fb', stamp(files[1].path), { failed: FFMPEG_MISSING });
saveAnalysis(db, 'fc', stamp(files[2].path), { failed: 'ffmpeg exited 1: Invalid data found when processing input' });
q.__setEnvironmentForTests({ ffmpeg: false });
assert(!q.pendingFiles(db).some((f) => f.fileId === 'fb'), 'no ffmpeg: a file that failed for want of it waits');
q.__setEnvironmentForTests({ ffmpeg: true });
const retried = q.pendingFiles(db).map((f) => f.fileId);
assert(retried.includes('fb') && !retried.includes('fc'), 'with ffmpeg: retried; an unreadable file is not');
// A time stored without its fraction of a millisecond (Bun before 1.4) is the same file, not a changed one.
utimesSync(files[2].path, 1700000000, 1700000000.1239);
saveAnalysis(db, 'fc', { size: statSync(files[2].path).size, mtimeMs: 1700000000123 }, { failed: 'ffmpeg exited 1: Invalid data found when processing input' });
assert(!q.pendingFiles(db).some((f) => f.fileId === 'fc'), 'a time stored by an older Bun does not make a file look changed');
assert(q.analysisStatus().failed === 3, `failed files are counted (fa, fb, fc): ${q.analysisStatus().failed}`);

// Workers: one normally; fast mode sized to the machine; one on battery unless allowed.
assert(q.workerTarget() === 1, 'normal mode runs one worker');
q.setQueueMode('fast', false);
assert(q.workerTarget() === 5, 'fast mode: within memory, ~5 GB a worker (10 cores, 32 GB → 5)');
q.__setEnvironmentForTests({ cores: 6, memGb: 64 });
assert(q.workerTarget() === 4, 'fast mode: capped at cores − 2 (6 cores → 4)');
q.__setEnvironmentForTests({ cores: 10, memGb: 16 });
assert(q.workerTarget() === 2, 'a 16 GB Mac runs two');
q.__setEnvironmentForTests({ onBattery: true });
assert(q.workerTarget() === 1, 'on battery fast mode drops to one worker');
assert(q.analysisStatus().maxWorkers === 2, 'and still says what this Mac could do plugged in');
q.setQueueMode('fast', true);
assert(q.workerTarget() === 2, 'unless allowed on battery');
q.setQueueMode('normal', false);

// Restart: a leftover temp waveform with no row is ignored, and the file is analysed.
db.prepare(`DELETE FROM file_analysis WHERE file_id = 'fc'`).run();
writeFileSync(join(dir, 'analysis', 'fc.wave.tmp'), 'half written');
assert(q.pendingFiles(db).some((f) => f.fileId === 'fc'), 'a file with only a leftover temp waveform is pending');
// Back on request: files already analysed are still kept current when they change.
q.setAnalysisScope('requested');
utimesSync(files[1].path, new Date(), new Date(Date.now() + 9000));
assert(q.pendingFiles(db).some((f) => f.fileId === 'fb'), 'on request, an analysed file that changed is pending again');

// A worker that reports failure keeps no time (BOO-243).
failOn = 'fb';
q.kickAnalysisQueue();
await settle(() => loadAnalysis(db, 'fb')?.error === 'no good');
assert(loadAnalysis(db, 'fb')?.error === 'no good' && tookMs('fb') === null, 'a failed analysis has no time');
failOn = null;

// A worker that dies while starting up (BOO-320): replaced, up to a limit, and no file is blamed.
q.setAnalysisScope('library');
await settle(() => q.analysisStatus().running === 0);
const redo = () => db.prepare(`DELETE FROM file_analysis`).run();
dieOn = null;
redo();
dieStarting = 2;
let from = spawned;
q.kickAnalysisQueue();
assert(q.analysisStatus().running === 1 && !q.analysisStatus().stalled, 'waiting to start a replacement still counts as running');
await settle(() => q.analysisStatus().analysed === 3);
assert(q.analysisStatus().analysed === 3, 'two startup deaths: a replacement finishes the work');
assert(spawned - from === 3, `one replacement for each death: ${spawned - from}`);
await settle(() => q.analysisStatus().running === 0);
assert(!q.analysisStatus().stalled, 'finished is not stalled');

redo();
dieStarting = Infinity;
from = spawned;
q.kickAnalysisQueue();
await settle(() => q.analysisStatus().stalled);
await Bun.sleep(50);
assert(q.analysisStatus().stalled && q.analysisStatus().running === 0, 'dying every time: stalled');
assert(spawned - from === 3, `and no more than three tries: ${spawned - from}`);
assert((db.prepare(`SELECT COUNT(*) AS c FROM file_analysis`).get() as { c: number }).c === 0, 'no file is blamed for it');
dieStarting = 0;
q.kickAnalysisQueue();
assert(!q.analysisStatus().stalled, 'the next sync tries again');
await settle(() => q.analysisStatus().analysed === 3);
assert(q.analysisStatus().analysed === 3, 'and gets through the files');
await settle(() => q.analysisStatus().running === 0);

// Faster: several dying together is one try, and the next try is a single worker, which needs less memory.
redo();
q.__setEnvironmentForTests({ cores: 10, memGb: 32, onBattery: false });
dieStarting = 3;
from = spawned;
q.setQueueMode('fast', false);
q.kickAnalysisQueue();
await settle(() => q.analysisStatus().analysed === 3);
assert(q.analysisStatus().analysed === 3 && spawned - from === 4, `all three die at once: one more does the work: ${spawned - from}`);
await settle(() => q.analysisStatus().running === 0);
redo();
dieStarting = 2;
from = spawned;
q.kickAnalysisQueue();
await settle(() => q.analysisStatus().analysed === 3);
await settle(() => q.analysisStatus().running === 0);
assert(q.analysisStatus().analysed === 3 && spawned - from === 3, `two of three die: the one that started does the work: ${spawned - from}`);

// The same audio in another file (a takeover's copy): its analysis and waveform are taken over, no decode.
{
	q.setQueueMode('normal', false);
	redo();
	q.kickAnalysisQueue();
	await settle(() => q.analysisStatus().analysed === 3 && q.analysisStatus().running === 0);
	const { statSync, writeFileSync: write, readFileSync } = await import('node:fs');
	const { waveformPath } = await import('../src/lib/server/analysis/store');
	const real = (p: string) => { const s = statSync(p); return { size: s.size, mtime: Math.floor(s.mtimeMs) }; };
	const a = real(files[0].path);
	db.prepare(`UPDATE audio_file SET fingerprint = 'fp-a', size = ?, mtime_ms = ? WHERE id = 'fa'`).run(a.size, a.mtime);
	const addCopy = (id: string, fresh: boolean) => {
		const path = join(dir, `${id}.mp3`);
		write(path, 'audio a, retagged');
		const s = real(path);
		db.prepare(`INSERT INTO audio_file (id, path, fingerprint, size, mtime_ms, ownership, copy_of, first_seen_at) VALUES (?, ?, 'fp-a', ?, ?, 'booth', 'fa', '2026-02-01')`).run(id, path, fresh ? s.size : 999, s.mtime);
		db.prepare(`INSERT INTO track (id, title, artist_id) VALUES (?, ?, 'ar')`).run(`t${id}`, id);
		db.prepare(`INSERT INTO source_link (entity_kind, entity_id, source, external_id, match_method) VALUES ('track', ?, 'local', ?, 'test')`).run(`t${id}`, id);
		return s;
	};
	const copy = addCopy('fcopy', true);
	addCopy('fstale', false); // its row doesn't match the disk: its fingerprint can't be trusted
	seen.length = 0;
	q.kickAnalysisQueue();
	await settle(() => q.analysisStatus().running === 0 && seen.includes('fstale'));
	const got = loadAnalysis(db, 'fcopy');
	assert(!seen.includes('fcopy'), `the copy is not decoded (decoded: ${seen.join(',')})`);
	assert(got?.status === 'ok' && got.bpm === 120 && got.fileSize === copy.size, 'the copy carries the original’s analysis, against its own size');
	assert(existsSync(waveformPath('fcopy')) && readFileSync(waveformPath('fcopy')).equals(readFileSync(waveformPath('fa'))), 'and a copy of its waveform');
	assert(seen.includes('fstale'), 'a file whose row is stale is decoded as usual');
	assert(!q.pendingFiles(db).some((f) => f.fileId === 'fcopy'), 'and the copy is no longer pending');
	for (const id of ['fcopy', 'fstale']) rmSync(join(dir, `${id}.mp3`));
}

// Nothing that goes wrong with one result stops the rest (BOO-352).
{
	redo();
	const errors: string[] = [];
	const realError = console.error;
	console.error = (...a: unknown[]) => void errors.push(a.map(String).join(' '));
	db.exec(`CREATE TRIGGER no_save BEFORE INSERT ON file_analysis WHEN NEW.file_id = 'fb' BEGIN SELECT RAISE(ABORT, 'simulated save failure'); END`);
	q.kickAnalysisQueue();
	await settle(() => q.analysisStatus().running === 0);
	console.error = realError;
	assert(q.analysisStatus().running === 0 && q.analysisStatus().analysed === 2, `a result that can't be saved: the other files still finish (${JSON.stringify(q.analysisStatus())})`);
	assert(errors.some((e) => e.includes('fb') && e.includes('simulated save failure')), `and the reason is logged: ${errors.join(' | ')}`);
	assert(!loadAnalysis(db, 'fb') && q.pendingFiles(db).some((f) => f.fileId === 'fb'), 'the file is not blamed: it stays pending');
	db.exec(`DROP TRIGGER no_save`);
	q.kickAnalysisQueue();
	await settle(() => q.analysisStatus().analysed === 3 && q.analysisStatus().running === 0);
	assert(loadAnalysis(db, 'fb')?.status === 'ok', 'and the next kick analyses it');

	// A file removed from the library while a worker is on it.
	const gone = join(dir, 'gone.mp3');
	writeFileSync(gone, 'audio gone');
	db.prepare(`INSERT INTO audio_file (id, path, size, mtime_ms, first_seen_at) VALUES ('fgone', ?, 1, 1, '2026-03-01')`).run(gone);
	db.prepare(`INSERT INTO source_link (entity_kind, entity_id, source, external_id, match_method) VALUES ('track', 'tgone', 'local', 'fgone', 'test')`).run();
	redo();
	beforeResult = (id) => { if (id === 'fgone') db.prepare(`DELETE FROM audio_file WHERE id = 'fgone'`).run(); };
	console.error = () => {};
	q.kickAnalysisQueue();
	await settle(() => q.analysisStatus().running === 0);
	console.error = realError;
	beforeResult = () => {};
	db.prepare(`DELETE FROM source_link WHERE external_id = 'fgone'`).run();
	assert(q.analysisStatus().running === 0 && q.analysisStatus().analysed === 3, 'a file removed mid-analysis: the rest still finish');
}

// A worker that never answers is replaced, and its file counted like a death (BOO-352).
{
	const wait = q.QUIET_CHECKS;
	redo();
	hangOn = 'fb';
	const wasKilled = killed;
	q.kickAnalysisQueue();
	await settle(() => seen.at(-1) === 'fb');
	for (let k = 0; k < wait - 1; k++) q.checkWorkers();
	assert(q.analysisStatus().running === 1 && !loadAnalysis(db, 'fb'), 'a slow worker is given time');
	q.checkWorkers();
	assert(killed > wasKilled && loadAnalysis(db, 'fb')?.attempts === 1, 'a worker quiet too long is stopped, counted against its file');
	await settle(() => q.analysisStatus().running === 0);
	assert(loadAnalysis(db, 'fa')?.status === 'ok' && loadAnalysis(db, 'fc')?.status === 'ok', 'and a new one does the rest');
	hangOn = null;

	redo();
	hangStarting = 1;
	from = spawned;
	q.kickAnalysisQueue();
	for (let k = 0; k < wait; k++) q.checkWorkers();
	await settle(() => q.analysisStatus().analysed === 3 && q.analysisStatus().running === 0);
	assert(q.analysisStatus().analysed === 3 && spawned - from === 2, `a worker that hangs starting up is replaced too, and no file is blamed: ${spawned - from}`);
}

// Files that can't be opened are not a stall.
redo();
dieStarting = Infinity;
for (const f of files) rmSync(f.path);
q.kickAnalysisQueue();
await Bun.sleep(50);
assert(!q.analysisStatus().stalled, 'files out of reach: not stalled');
q.stopAnalysisQueue();
if (failures) process.exit(1);
