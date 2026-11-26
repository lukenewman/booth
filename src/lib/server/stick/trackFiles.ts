/**
 * A track's files on the stick: its audio (copied, or converted for players
 * that can't play the original) and its analysis files. The analysis is
 * Booth's by default; with the setting on rekordbox, rekordbox's own files for
 * tracks it has analysed (copied with the path rewritten, so hand-fixed grids
 * survive). A track with neither goes on without analysis and the player
 * analyses it itself.
 */
import type { Database } from 'bun:sqlite';
import { copyFileSync, mkdirSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { loadAnalysis } from '../analysis/store';
import { beatsFromStored } from '../analysis/grid';
import { buildAnalysisFiles } from '../cdj/anlzBuild';
import { withPath, type LocalAnalysis } from '../cdj/anlz';
import { vbrIndex } from '../cdj/vbr';
import { bpmSource } from '../library/bpm';
import type { PlannedTrack } from './plan';

/** rekordbox's analysis for a file: same name, and a grid ending inside the track (as the spike matched). */
function rekordboxFor(path: string, durationMs: number | null, rbIndex: Map<string, LocalAnalysis[]>): LocalAnalysis | null {
	const fits = (rbIndex.get(basename(path).normalize('NFC')) ?? []).filter((c) => {
		const last = c.grid?.beats.at(-1)?.timeMs;
		return last !== undefined && (durationMs == null || (last <= durationMs && last > durationMs - 20_000));
	});
	return fits.length === 1 ? fits[0] : null;
}

/** Which analysis a track should carry; a different key on the next sync means rewrite its analysis. */
export function analysisKeyFor(db: Database, fileId: string, path: string, durationMs: number | null, rbIndex: Map<string, LocalAnalysis[]>): string {
	if (bpmSource() === 'rekordbox') {
		const rb = rekordboxFor(path, durationMs, rbIndex);
		if (rb) return `rekordbox:${rb.dir}:${Math.round(statSync(join(rb.dir, 'ANLZ0000.DAT')).mtimeMs)}`;
	}
	const row = db.prepare(`SELECT version, analysed_at, has_waveform FROM file_analysis WHERE file_id = ? AND status IN ('ok', 'no_pulse', 'no_grid')`).get(fileId) as
		| { version: number; analysed_at: string; has_waveform: number }
		| null;
	return row?.has_waveform ? `booth:${row.version}:${row.analysed_at}` : 'none';
}

/** Copies (or converts) a track's audio to `dest` through a `.part` file, so a pulled stick never holds a half file under the real name. */
export async function copyAudio(src: string, dest: string, convert: 'aiff' | 'mp3' | null): Promise<void> {
	mkdirSync(dirname(dest), { recursive: true });
	const part = `${dest}.part`;
	try {
		if (!convert) {
			copyFileSync(src, part);
		} else {
			const codec = convert === 'aiff' ? ['-f', 'aiff', '-c:a', 'pcm_s16be', '-write_id3v2', '1'] : ['-f', 'mp3', '-c:a', 'libmp3lame', '-b:a', '320k', '-id3v2_version', '3'];
			const run = async (withArt: boolean) => {
				const maps = withArt ? ['-map', '0:a:0', '-map', '0:v?', '-c:v', 'copy', '-disposition:v', 'attached_pic'] : ['-map', '0:a:0'];
				const p = Bun.spawn(['ffmpeg', '-y', '-loglevel', 'error', '-i', src, ...maps, '-map_metadata', '0', ...codec, part], { stdout: 'ignore', stderr: 'pipe' });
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

/** The track's .DAT and .EXT for the stick, or null when it has no analysis. */
export function analysisFiles(
	db: Database,
	t: PlannedTrack,
	stickFile: string,
	rbIndex: Map<string, LocalAnalysis[]>,
): { dat: Uint8Array; ext: Uint8Array; tempoCenti: number } | null {
	if (t.analysisKey.startsWith('rekordbox:')) {
		const rb = rekordboxFor(t.desired.path, t.desired.durationMs, rbIndex);
		if (rb) {
			const dat = withPath(readFileSync(join(rb.dir, 'ANLZ0000.DAT')), t.usbPath);
			const ext = withPath(readFileSync(join(rb.dir, 'ANLZ0000.EXT')), t.usbPath);
			return { dat, ext, tempoCenti: rb.grid?.beats[0]?.tempoCenti ?? 0 };
		}
	}
	const a = loadAnalysis(db, t.fileId);
	if (!a?.waveforms) return null;
	const beats = a.grid ? beatsFromStored(a.grid, a.durationMs ?? t.desired.durationMs ?? 0) : [];
	const { dat, ext } = buildAnalysisFiles({ usbPath: t.usbPath, beats, waveforms: a.waveforms, vbr: vbrIndex(stickFile) });
	return { dat, ext, tempoCenti: beats[0]?.tempoCenti ?? 0 };
}
