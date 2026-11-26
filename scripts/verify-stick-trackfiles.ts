// A track's audio (copied or converted) and analysis files (Booth's, or none) for the stick.
import { Database } from 'bun:sqlite';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const dir = mkdtempSync(join(tmpdir(), 'booth-trackfiles-'));
process.env.BOOTH_ANALYSIS_PATH = join(dir, 'analysis');
const { runMigrations } = await import('../src/lib/server/db/migrate');
const { saveAnalysis, waveformPath } = await import('../src/lib/server/analysis/store');
const { waveforms, encodeWaveforms } = await import('../src/lib/server/analysis/waveform');
const { readSections, readPath, readBeatGrid } = await import('../src/lib/server/cdj/anlz');
const { analysisKeyFor, analysisFiles, copyAudio } = await import('../src/lib/server/stick/trackFiles');

let failures = 0;
const assert = (c: boolean, m: string) => (c ? console.log('ok:', m) : (console.error('FAIL:', m), failures++));
const ffmpeg = (args: string[]) => Bun.spawnSync(['ffmpeg', '-y', '-loglevel', 'error', ...args]).exitCode === 0;
const probe = (p: string, e: string) => Bun.spawnSync(['ffprobe', '-v', 'error', '-show_entries', e, '-of', 'csv=p=0', p]).stdout.toString().trim();

const mp3 = join(dir, 'tone.mp3'), flac = join(dir, 'tone.flac');
assert(ffmpeg(['-f', 'lavfi', '-i', 'sine=frequency=440:duration=20', '-metadata', 'title=Tone', '-c:a', 'libmp3lame', '-b:a', '192k', mp3]), 'made an MP3');
assert(ffmpeg(['-f', 'lavfi', '-i', 'sine=frequency=440:duration=20', '-metadata', 'title=Tone', flac]), 'made a FLAC');

const aif = join(dir, 'out/tone.aif');
await copyAudio(flac, aif, 'aiff');
assert(probe(aif, 'stream=codec_name') === 'pcm_s16be', 'FLAC converted to 16-bit AIFF');
assert(probe(aif, 'format_tags=title') === 'Tone', 'title tag kept');
const copied = join(dir, 'out/tone.mp3');
await copyAudio(mp3, copied, null);
assert(existsSync(copied) && !existsSync(`${copied}.part`), 'plain copy, no leftover .part');

const db = new Database(':memory:');
runMigrations(db);
db.prepare(`INSERT INTO audio_file (id, path) VALUES ('f1', ?)`).run(mp3);
const rb = new Map();
assert(analysisKeyFor(db, 'f1', mp3, 20000, rb) === 'none', 'no analysis yet: key none');
const planned = { fileId: 'f1', usbPath: '/Contents/A/B/tone.mp3', desired: { path: mp3, durationMs: 20000 }, analysisKey: 'none' } as never;
assert(analysisFiles(db, planned, copied, rb) === null, 'no analysis: no files');

mkdirSync(join(dir, 'analysis'), { recursive: true });
const w = waveforms(new Float32Array(22050 * 20).map((_, i) => Math.sin(i / 7) * 0.5), 22050);
writeFileSync(waveformPath('f1') + '.tmp', encodeWaveforms(w));
saveAnalysis(db, 'f1', { size: 1, mtimeMs: 1 }, { status: 'ok', durationMs: 20000, grid: { periodMs: 500, offsetMs: 100, barPhase: 0, shiftMs: 0 }, bpm: 120, waveforms: w }, waveformPath('f1') + '.tmp');
const key = analysisKeyFor(db, 'f1', mp3, 20000, rb);
assert(key.startsWith('booth:1:'), `Booth's analysis key (${key})`);
const files = analysisFiles(db, { ...(planned as object), analysisKey: key } as never, copied, rb)!;
assert(readPath(readSections(files.dat).sections[0].bytes) === '/Contents/A/B/tone.mp3', 'analysis names the stick path');
assert(readBeatGrid(files.dat)!.beats[0].tempoCenti === 12000 && files.tempoCenti === 12000, 'grid carries the stored tempo');
assert(readSections(files.ext).sections.some((s) => s.tag === 'PWV5'), 'colour waveform present');
if (failures) process.exit(1);
