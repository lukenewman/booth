/**
 * A track's files on the stick: its audio (copied, or converted for players
 * that can't play the original) and its analysis files. The analysis is
 * Booth's by default; with the setting on rekordbox, rekordbox's own files for
 * tracks it has analysed (copied with the path rewritten, so hand-fixed grids
 * survive). A track with neither goes on without analysis and the player
 * analyses it itself. Either way the track carries Booth's cues where you've
 * set any, else the hot and memory cues rekordbox's collection export gave it,
 * Booth's shifted onto rekordbox's clock. Your grid edit, where there is one,
 * replaces whichever grid would have gone (Booth's or rekordbox's), shifted
 * onto rekordbox's clock here and only here.
 */
import type { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { loadAnalysis } from '../analysis/store';
import { beatsFromStored, rekordboxShiftMs, storedFromSpec } from '../analysis/grid';
import { gridEditFor, type StoredGridEdit } from '../grid/edits';
import { boothCueSetFor, rekordboxCuesFallback } from '../grid/cues';
import { buildAnalysisFiles } from '../cdj/anlzBuild';
import { withBeatGrid, withPath, type LocalAnalysis } from '../cdj/anlz';
import { vbrIndex } from '../cdj/vbr';
import { withCues, type Cue } from '../cdj/cues';
import { mp3Frames, seekHint } from '../cdj/mp3';
import { rekordboxGridTracks } from '../grid/rekordboxChoice';
import type { PlannedTrack } from './plan';
import type { DesiredTrack } from './desired';
import { ffmpegPath } from '../ffmpeg';

/** What building a track's analysis files needs to know about it. */
export type AnalysisTarget = Pick<PlannedTrack, 'fileId' | 'usbPath' | 'analysisKey'> & { desired: Pick<DesiredTrack, 'trackId' | 'path' | 'durationMs'> };

/** rekordbox's analysis for a file: same name, and a grid ending inside the track (as the spike matched). */
function rekordboxFor(path: string, durationMs: number | null, rbIndex: Map<string, LocalAnalysis[]>): LocalAnalysis | null {
	const fits = (rbIndex.get(basename(path).normalize('NFC')) ?? []).filter((c) => {
		const last = c.grid?.beats.at(-1)?.timeMs;
		return last !== undefined && (durationMs == null || (last <= durationMs && last > durationMs - 20_000));
	});
	return fits.length === 1 ? fits[0] : null;
}

/** The file's shift onto rekordbox's clock: from its stored start time, else probed. */
export function shiftOf(db: Database, fileId: string, path: string): number {
	return loadAnalysis(db, fileId, { waveforms: false })?.shiftMs ?? rekordboxShiftMs(path);
}

function editOf(db: Database, fileId: string): StoredGridEdit | null {
	const f = db.prepare(`SELECT id, fingerprint FROM audio_file WHERE id = ?`).get(fileId) as { id: string; fingerprint: string | null } | null;
	return f ? gridEditFor(db, f) : null;
}

const gridKey = (e: StoredGridEdit, shift: number) =>
	createHash('sha1').update(JSON.stringify([e.tempoCenti, e.firstBeatMs, e.firstBeatInBar, shift.toFixed(1)])).digest('hex').slice(0, 12);

const hash12 = (v: unknown) => createHash('sha1').update(JSON.stringify(v)).digest('hex').slice(0, 12);

/**
 * The cues a track's stick files carry: Booth's set for the file where one exists
 * (even empty), shifted onto rekordbox's clock here and only here; else rekordbox's
 * from its collection export. The key changes whenever what goes out does.
 * rekordbox's keep their old key form, so tracks nobody edited aren't rewritten.
 */
export function stickCues(db: Database, fileId: string, trackId: string, path: string): { cues: Cue[]; key: string | null } {
	const f = db.prepare(`SELECT id, fingerprint FROM audio_file WHERE id = ?`).get(fileId) as { id: string; fingerprint: string | null } | null;
	const mine = f ? boothCueSetFor(db, f) : null;
	if (mine) {
		const shift = mine.length ? shiftOf(db, fileId, path) : 0;
		const cues = mine.map((c): Cue => ({ start: Math.max(0, c.ms + shift) / 1000, num: c.num, name: c.name, ...(c.rgb ? { rgb: c.rgb } : {}), ...(c.end !== undefined ? { end: (c.end + shift) / 1000 } : {}) }));
		return { cues, key: `bcues:${hash12([mine, shift.toFixed(1)])}` };
	}
	const cues = rekordboxCuesFallback(db, [trackId]).get(trackId) ?? [];
	return { cues, key: cues.length ? `cues:${hash12(cues)}` : null };
}

/**
 * Which analysis a track should carry; a different key on the next sync means rewrite its analysis.
 * Cues add a hash of themselves (see stickCues), so editing them, in Booth or rekordbox,
 * rewrites the files; a track without cues keeps the key it had before cues were carried. A grid edit adds a hash
 * of itself and the shift it's written with, so editing it, or correcting the shift,
 * rewrites the files.
 */
export function analysisKeyFor(db: Database, fileId: string, trackId: string, path: string, durationMs: number | null, rbIndex: Map<string, LocalAnalysis[]>): string {
	let base = baseAnalysisKey(db, fileId, trackId, path, durationMs, rbIndex);
	if (base !== 'none') {
		const e = editOf(db, fileId);
		if (e) base += `:grid:${gridKey(e, shiftOf(db, fileId, path))}`;
	}
	if (base === 'none') return base;
	const c = stickCues(db, fileId, trackId, path);
	return c.key ? `${base}:${c.key}` : base;
}

function baseAnalysisKey(db: Database, fileId: string, trackId: string, path: string, durationMs: number | null, rbIndex: Map<string, LocalAnalysis[]>): string {
	// rekordbox's own analysis files where its grid is in use for the track (variable tempo included); an empty index means none is.
	if (rbIndex.size && rekordboxGridTracks(db, [trackId]).has(trackId)) {
		const rb = rekordboxFor(path, durationMs, rbIndex);
		if (rb) return `rekordbox:${rb.dir}:${Math.round(statSync(join(rb.dir, 'ANLZ0000.DAT')).mtimeMs)}`;
	}
	const row = db.prepare(`SELECT version, analysed_at, has_waveform, grid_period_ms FROM file_analysis WHERE file_id = ? AND status IN ('ok', 'no_pulse', 'no_grid')`).get(fileId) as
		| { version: number; analysed_at: string; has_waveform: number; grid_period_ms: number | null }
		| null;
	if (!row?.has_waveform) return 'none';
	// Only a grid is written on rekordbox's clock, so only then does the shift belong in the key (and a gridless file needs no ffprobe).
	return row.grid_period_ms != null ? `booth:${row.version}:${row.analysed_at}:s${shiftOf(db, fileId, path).toFixed(1)}` : `booth:${row.version}:${row.analysed_at}`;
}

/** Fills the files' cue lists (both are built or copied with empty ones). MP3 cues carry a seek hint into the stick copy, unless only fingerprinting. */
function withTrackCues(db: Database, t: AnalysisTarget, stickFile: string | null, files: { dat: Uint8Array; ext: Uint8Array; tempoCenti: number }) {
	const cues = stickCues(db, t.fileId, t.desired.trackId, t.desired.path).cues;
	if (!cues.length) return files;
	const frames = stickFile && /\.mp3$/i.test(stickFile) ? mp3Frames(stickFile) : null;
	const seek = frames ? (s: number) => seekHint(frames, s) : undefined;
	const bpm = files.tempoCenti / 100;
	return { dat: withCues(files.dat, 'DAT', cues, bpm, seek), ext: withCues(files.ext, 'EXT', cues, bpm, seek), tempoCenti: files.tempoCenti };
}

/** How each conversion encodes audio. */
const ENCODE = { aiff: ['-c:a', 'pcm_s16be'], mp3: ['-c:a', 'libmp3lame', '-b:a', '320k'] };

/** The fingerprint (as audioFingerprint's) that copyAudio's converted file has, without writing it. */
export async function convertedFingerprint(src: string, convert: 'aiff' | 'mp3'): Promise<string | null> {
	const p = Bun.spawn([ffmpegPath(), '-loglevel', 'error', '-i', src, '-map', '0:a:0', ...ENCODE[convert], '-f', 'md5', '-'], { stdout: 'pipe', stderr: 'ignore' });
	const out = await new Response(p.stdout).text();
	return (await p.exited) === 0 ? (out.match(/MD5=([0-9a-f]{32})/)?.[1] ?? null) : null;
}

/** Copies (or converts) a track's audio to `dest` through a `.part` file, so a pulled stick never holds a half file under the real name.
 * A plain copy streams in chunks, reporting bytes as it goes and leaving the server free to answer progress checks meanwhile. */
export async function copyAudio(src: string, dest: string, convert: 'aiff' | 'mp3' | null, onBytes?: (copied: number) => void): Promise<void> {
	mkdirSync(dirname(dest), { recursive: true });
	const part = `${dest}.part`;
	try {
		if (!convert) {
			await streamCopy(src, part, onBytes);
		} else {
			const codec = convert === 'aiff' ? ['-f', 'aiff', ...ENCODE.aiff, '-write_id3v2', '1'] : ['-f', 'mp3', ...ENCODE.mp3, '-id3v2_version', '3'];
			const run = async (withArt: boolean) => {
				const maps = withArt ? ['-map', '0:a:0', '-map', '0:v?', '-c:v', 'copy', '-disposition:v', 'attached_pic'] : ['-map', '0:a:0'];
				const p = Bun.spawn([ffmpegPath(), '-y', '-loglevel', 'error', '-i', src, ...maps, '-map_metadata', '0', ...codec, part], { stdout: 'ignore', stderr: 'pipe' });
				const code = await p.exited;
				return { code, err: await new Response(p.stderr).text() };
			};
			let r = await run(true);
			if (r.code !== 0) r = await run(false); // Some pictures don't fit the target container: go without.
			if (r.code !== 0) throw new Error(`couldn't convert: ${r.err.trim().split('\n').at(-1)}`);
		}
		renameSync(part, dest);
	} catch (e) {
		rmSync(part, { force: true });
		throw e;
	}
}

async function streamCopy(src: string, dest: string, onBytes?: (copied: number) => void): Promise<void> {
	const from = await open(src, 'r');
	const to = await open(dest, 'w');
	try {
		const buf = Buffer.allocUnsafe(1 << 20);
		let copied = 0;
		for (;;) {
			const { bytesRead } = await from.read(buf, 0, buf.length, null);
			if (!bytesRead) break;
			let off = 0;
			while (off < bytesRead) off += (await to.write(buf, off, bytesRead - off)).bytesWritten;
			copied += bytesRead;
			onBytes?.(copied);
		}
	} finally {
		await from.close();
		await to.close();
	}
}

/**
 * The track's .DAT and .EXT for the stick, or null when it has no analysis.
 * fingerprintOnly: for reading back what Booth writes, not for the stick. No stick
 * audio is read: an empty VBR index and no seek hints, which the reader ignores anyway.
 */
export function analysisFiles(
	db: Database,
	t: AnalysisTarget,
	stickFile: string,
	rbIndex: Map<string, LocalAnalysis[]>,
	opts: { fingerprintOnly?: boolean } = {},
): { dat: Uint8Array; ext: Uint8Array; tempoCenti: number } | null {
	const audio = opts.fingerprintOnly ? null : stickFile;
	const e = t.analysisKey.includes(':grid:') ? editOf(db, t.fileId) : null;
	const editBeats = (e: StoredGridEdit, durationMs: number) => beatsFromStored(storedFromSpec(e, shiftOf(db, t.fileId, t.desired.path)), durationMs);
	if (t.analysisKey.startsWith('rekordbox:')) {
		const rb = rekordboxFor(t.desired.path, t.desired.durationMs, rbIndex);
		if (rb) {
			let dat = withPath(readFileSync(join(rb.dir, 'ANLZ0000.DAT')), t.usbPath);
			let ext = withPath(readFileSync(join(rb.dir, 'ANLZ0000.EXT')), t.usbPath);
			if (e) {
				const beats = editBeats(e, t.desired.durationMs ?? rb.grid?.beats.at(-1)?.timeMs ?? 0);
				dat = withBeatGrid(dat, beats);
				ext = withBeatGrid(ext, beats);
				return withTrackCues(db, t, audio, { dat, ext, tempoCenti: e.tempoCenti });
			}
			return withTrackCues(db, t, audio, { dat, ext, tempoCenti: rb.grid?.beats[0]?.tempoCenti ?? 0 });
		}
	}
	const a = loadAnalysis(db, t.fileId);
	if (!a?.waveforms) return null;
	const durationMs = a.durationMs ?? t.desired.durationMs ?? 0;
	const beats = e ? editBeats(e, durationMs) : a.grid ? beatsFromStored(a.grid, durationMs) : [];
	const { dat, ext } = buildAnalysisFiles({ usbPath: t.usbPath, beats, waveforms: a.waveforms, vbr: audio ? vbrIndex(audio) : new Uint8Array(4 * 401) });
	return withTrackCues(db, t, audio, { dat, ext, tempoCenti: beats[0]?.tempoCenti ?? 0 });
}
