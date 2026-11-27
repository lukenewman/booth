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
const { readCues } = await import('../src/lib/server/cdj/cues');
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
assert(analysisKeyFor(db, 'f1', 't1', mp3, 20000, rb) === 'none', 'no analysis yet: key none');
const planned = { fileId: 'f1', usbPath: '/Contents/A/B/tone.mp3', desired: { trackId: 't1', path: mp3, durationMs: 20000 }, analysisKey: 'none' } as never;
assert(analysisFiles(db, planned, copied, rb) === null, 'no analysis: no files');

mkdirSync(join(dir, 'analysis'), { recursive: true });
const w = waveforms(new Float32Array(22050 * 20).map((_, i) => Math.sin(i / 7) * 0.5), 22050);
writeFileSync(waveformPath('f1') + '.tmp', encodeWaveforms(w));
saveAnalysis(db, 'f1', { size: 1, mtimeMs: 1 }, { status: 'ok', durationMs: 20000, grid: { periodMs: 500, offsetMs: 100, barPhase: 0, shiftMs: 0 }, bpm: 120, waveforms: w }, waveformPath('f1') + '.tmp');
const key = analysisKeyFor(db, 'f1', 't1', mp3, 20000, rb);
const { ANALYSIS_VERSION } = await import('../src/lib/server/analysis/analyzeFile');
assert(key.startsWith(`booth:${ANALYSIS_VERSION}:`), `Booth's analysis key (${key})`);
const files = analysisFiles(db, { ...(planned as object), analysisKey: key } as never, copied, rb)!;
assert(readPath(readSections(files.dat).sections[0].bytes) === '/Contents/A/B/tone.mp3', 'analysis names the stick path');
assert(readBeatGrid(files.dat)!.beats[0].tempoCenti === 12000 && files.tempoCenti === 12000, 'grid carries the stored tempo');
assert(readSections(files.ext).sections.some((s) => s.tag === 'PWV5'), 'colour waveform present');
assert(readCues(files.ext).length === 0, 'no cues imported: empty cue lists');

// Cues from rekordbox's collection export go on, and change the key.
const cues = [
	{ start: 1.5, num: 0, name: 'Drop', rgb: [230, 40, 40] },
	{ start: 4, num: 4, name: '', rgb: [48, 90, 255] },
	{ start: 8, num: -1, name: 'Out' },
];
db.prepare(`INSERT INTO source_facets (entity_kind, entity_id, source, key, value) VALUES ('track', 't1', 'rekordbox', 'cues', ?)`).run(JSON.stringify(cues));
const cuedKey = analysisKeyFor(db, 'f1', 't1', mp3, 20000, rb);
assert(cuedKey.startsWith(`${key}:cues:`), `cues extend the key (${cuedKey})`);
const cued = analysisFiles(db, { ...(planned as object), analysisKey: cuedKey } as never, copied, rb)!;
const back = readCues(cued.ext);
assert(back.length === 3 && back.some((c) => c.num === 0 && c.name === 'Drop' && c.start === 1.5) && back.some((c) => c.num === 4) && back.some((c) => c.num === -1 && c.name === 'Out'), 'hot A, hot E and a memory cue in the .EXT');
const datCues = readSections(cued.dat).sections.filter((s) => s.tag === 'PCOB');
const count = (s: { bytes: Uint8Array }) => new DataView(s.bytes.buffer, s.bytes.byteOffset).getUint16(18);
assert(datCues.length === 2 && count(datCues[0]) === 1 && count(datCues[1]) === 1, '.DAT holds hot A (not E) and the memory cue');
const firstPcpt = datCues[0].bytes.indexOf(0x50, 24); // 'P' of PCPT
const hintByte = new DataView(datCues[0].bytes.buffer, datCues[0].bytes.byteOffset).getUint32(firstPcpt + 48);
assert(hintByte > 0, `MP3 cue carries a seek offset (${hintByte})`);
db.prepare(`UPDATE source_facets SET value = ? WHERE entity_id = 't1' AND key = 'cues'`).run(JSON.stringify(cues.slice(0, 1)));
assert(analysisKeyFor(db, 'f1', 't1', mp3, 20000, rb) !== cuedKey, 'editing cues changes the key');
if (process.env.KEEP_ANLZ) {
	writeFileSync(join(process.env.KEEP_ANLZ, 'cued.DAT'), cued.dat);
	writeFileSync(join(process.env.KEEP_ANLZ, 'cued.EXT'), cued.ext);
}
// Your grid edit replaces Booth's grid on the stick, shifted onto rekordbox's clock there and only there.
const { saveGridEdit } = await import('../src/lib/server/grid/edits');
const { loadAnalysis } = await import('../src/lib/server/analysis/store');
db.prepare(`UPDATE file_analysis SET start_ms = 25 WHERE file_id = 'f1'`).run();
const keyBefore = analysisKeyFor(db, 'f1', 't1', mp3, 20000, rb);
const spec = { tempoCenti: 12400, firstBeatMs: 200, firstBeatInBar: 2 };
saveGridEdit(db, { id: 'f1', fingerprint: null }, spec, 'edited', 'booth');
const editKey = analysisKeyFor(db, 'f1', 't1', mp3, 20000, rb);
assert(editKey !== keyBefore && editKey.includes(':grid:'), 'an edit changes the analysis key');
const edited = analysisFiles(db, { ...(planned as object), analysisKey: editKey } as never, copied, rb)!;
const beats = readBeatGrid(edited.dat)!.beats;
const shift = loadAnalysis(db, 'f1', { waveforms: false })!.shiftMs!;
assert(Math.abs(shift - (25 + 19.6)) < 1e-9, 'shift from the stored start time');
assert(beats[0].tempoCenti === 12400 && Math.abs(beats[0].timeMs - (200 + shift)) <= 1 && beats[0].beatInBar === 2, `stick grid is the edit plus the shift (${beats[0].timeMs} vs ${(200 + shift).toFixed(1)})`);
assert(edited.tempoCenti === 12400, 'tempo for the cue writer is the edit’s');

// A corrected shift (BOO-153) changes the key and moves the stick grid by the change, while the edit row is untouched.
db.prepare(`UPDATE file_analysis SET start_ms = 30 WHERE file_id = 'f1'`).run();
const shiftedKey = analysisKeyFor(db, 'f1', 't1', mp3, 20000, rb);
assert(shiftedKey !== editKey, 'a new shift changes the key');
const moved = readBeatGrid(analysisFiles(db, { ...(planned as object), analysisKey: shiftedKey } as never, copied, rb)!.dat)!.beats;
assert(Math.abs(moved[0].timeMs - beats[0].timeMs - 5) <= 1, `stick grid moved by the shift change only (${moved[0].timeMs - beats[0].timeMs})`);
// A gridless row from before version 2 (no start time, no stored shift): its key carries no shift, so no ffprobe per sync.
db.prepare(`INSERT INTO audio_file (id, path) VALUES ('f9', '/nowhere/x.mp3')`).run();
db.prepare(`INSERT INTO file_analysis (file_id, version, status, has_waveform, analysed_at) VALUES ('f9', 1, 'no_pulse', 1, 'then')`).run();
assert(analysisKeyFor(db, 'f9', 't9', '/nowhere/x.mp3', 20000, rb) === 'booth:1:then', `gridless key has no shift (${analysisKeyFor(db, 'f9', 't9', '/nowhere/x.mp3', 20000, rb)})`);
if (failures) process.exit(1);
