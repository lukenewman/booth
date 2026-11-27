// Booth's per-file analysis: stored against the audio file, waveforms renamed
// into place only with their row, gone when the file's row goes.
import { Database } from 'bun:sqlite';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const dir = mkdtempSync(join(tmpdir(), 'booth-analysis-'));
process.env.BOOTH_ANALYSIS_PATH = dir;
const { runMigrations } = await import('../src/lib/server/db/migrate');
const { saveAnalysis, loadAnalysis, waveformPath } = await import('../src/lib/server/analysis/store');
const { quietChanges } = await import('../src/lib/server/db/quietWrites');
const { waveforms, encodeWaveforms } = await import('../src/lib/server/analysis/waveform');

let failures = 0;
const assert = (c: boolean, m: string) => (c ? console.log('ok:', m) : (console.error('FAIL:', m), failures++));
const db = new Database(':memory:');
db.exec('PRAGMA foreign_keys = ON');
runMigrations(db);
db.prepare(`INSERT INTO audio_file (id, path, size, mtime_ms) VALUES ('f1', '/x/a.mp3', 100, 5), ('f2', '/x/b.mp3', 200, 6)`).run();

const w = waveforms(Float32Array.from({ length: 22050 * 2 }, (_, i) => Math.sin(i / 5) * 0.5), 22050);
const grid = { periodMs: 500, offsetMs: 120, barPhase: 1, shiftMs: 19.6 };
const tmp = waveformPath('f1') + '.tmp';
writeFileSync(tmp, encodeWaveforms(w));
const quietBefore = quietChanges();
saveAnalysis(db, 'f1', { size: 100, mtimeMs: 5 }, { status: 'ok', durationMs: 2000, grid, bpm: 120, startMs: 0, confidence: 0.9, waveforms: w }, tmp);
const got = loadAnalysis(db, 'f1')!;
assert(got.status === 'ok' && got.bpm === 120, 'row stored with its tempo');
assert(got.grid?.periodMs === 500 && got.grid.barPhase === 1 && got.grid.shiftMs === 19.6, 'grid round-trips');
assert(!existsSync(tmp) && existsSync(waveformPath('f1')), 'waveform renamed into place');
assert(Buffer.compare(Buffer.from(got.waveforms!.detail), Buffer.from(w.detail)) === 0, 'waveforms load back');
assert(quietChanges() > quietBefore, 'analysis writes are counted as quiet (cloud ignores them)');

saveAnalysis(db, 'f2', { size: 200, mtimeMs: 6 }, { failed: 'ffmpeg exited 1' });
const failed = loadAnalysis(db, 'f2')!;
assert(failed.status === 'failed' && failed.error === 'ffmpeg exited 1' && failed.waveforms === null, 'a failure is recorded with no waveform');

// A save whose temp waveform vanished stores no waveform rather than throwing.
saveAnalysis(db, 'f2', { size: 200, mtimeMs: 6 }, { status: 'no_pulse', durationMs: 2000, grid: null, bpm: null, startMs: 0, confidence: null, waveforms: w }, waveformPath('f2') + '.tmp');
assert(loadAnalysis(db, 'f2')!.status === 'no_pulse' && loadAnalysis(db, 'f2')!.waveforms === null, 'missing temp waveform → row without waveform');

// The encoder delay and the grid's confidence are stored; the shift onto rekordbox's clock is worked out from them.
db.prepare(`INSERT INTO audio_file (id, path, size, mtime_ms) VALUES ('f3', '/x/c.mp3', 300, 7)`).run();
saveAnalysis(db, 'f3', { size: 300, mtimeMs: 7 }, { status: 'ok', durationMs: 2000, grid: { ...grid, shiftMs: 99 }, bpm: 120, startMs: 25.1, confidence: 0.83, waveforms: w });
const back = loadAnalysis(db, 'f3', { waveforms: false })!;
assert(back.startMs === 25.1 && back.confidence === 0.83, 'start and confidence stored');
assert(Math.abs(back.shiftMs! - (25.1 + 19.6)) < 1e-9 && Math.abs(back.grid!.shiftMs - (25.1 + 19.6)) < 1e-9, 'shift worked out from the start time and format, not stored');

// A DJ mix (over half an hour) is skipped before decoding: its length is recorded, nothing else.
const { analyzeFile, MIX_MS } = await import('../src/lib/server/analysis/analyzeFile');
const mixPath = join(dir, 'mix.mp3');
Bun.spawnSync(['ffmpeg', '-v', 'error', '-f', 'lavfi', '-i', 'anullsrc=r=8000:cl=mono', '-t', String(MIX_MS / 1000 + 60), '-b:a', '8k', mixPath]);
const t0 = performance.now();
const mix = await analyzeFile(mixPath, null);
assert(mix.status === 'mix' && Math.abs(mix.durationMs - (MIX_MS + 60_000)) < 1000 && mix.grid === null && mix.waveforms === null, `a ${(MIX_MS + 60_000) / 60_000}-minute file is a mix`);
assert(performance.now() - t0 < 2000, 'and is not decoded');
db.prepare(`INSERT INTO audio_file (id, path, size, mtime_ms) VALUES ('f4', ?, 400, 8)`).run(mixPath);
saveAnalysis(db, 'f4', { size: 400, mtimeMs: 8 }, mix, waveformPath('f4') + '.tmp');
const mixRow = loadAnalysis(db, 'f4')!;
assert(mixRow.status === 'mix' && mixRow.durationMs === mix.durationMs && mixRow.waveforms === null, 'a mix is stored with its length, no waveform');

db.prepare(`DELETE FROM audio_file WHERE id = 'f1'`).run();
assert(loadAnalysis(db, 'f1') === null, 'analysis goes with its file row');
if (failures) process.exit(1);
