/**
 * A WAV copy of the MP3 that's playing. Chrome only estimates where a time sits
 * in a variable-bitrate MP3, so after a seek the audio could be up to ~2 s away
 * from where the element says it is (measured 2026-11-30, BOO-160), which put
 * the deck's playhead and the music apart. A WAV seeks exactly, and ffmpeg's
 * decode is the same one Booth's analysis uses, so it sits on the same clock as
 * the grid and the waveforms.
 *
 * Only the two most recently played copies are kept (the one playing and the
 * one before, which the element may still be reading), and the folder is
 * emptied when the server starts.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, utimesSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { ffmpegPath } from './ffmpeg';

const KEEP = 2;

function dir(): string {
	return process.env.BOOTH_PLAY_CACHE_PATH || join(homedir(), '.booth/play-cache');
}

let cleared = false;
function ready(): string {
	const d = dir();
	if (!cleared) {
		rmSync(d, { recursive: true, force: true });
		cleared = true;
	}
	mkdirSync(d, { recursive: true });
	return d;
}

export const needsPlayCopy = (path: string) => path.toLowerCase().endsWith('.mp3');

const inflight = new Map<string, Promise<string | null>>();

/** The WAV to serve in place of `path`, made on first use; null if it can't be made (serve the original). */
export function playCopy(path: string): Promise<string | null> {
	let st;
	try {
		st = statSync(path);
	} catch {
		return Promise.resolve(null);
	}
	const d = ready();
	const key = createHash('sha1').update(`${path}\0${st.size}\0${st.mtimeMs}`).digest('hex');
	const out = join(d, `${key}.wav`);
	if (existsSync(out)) {
		touch(out);
		return Promise.resolve(out);
	}
	let p = inflight.get(key);
	if (!p) {
		p = make(path, out).finally(() => inflight.delete(key));
		inflight.set(key, p);
	}
	return p;
}

async function make(src: string, out: string): Promise<string | null> {
	const part = `${out}.part`;
	try {
		const proc = Bun.spawn([ffmpegPath(), '-v', 'error', '-y', '-i', src, '-map', '0:a:0', '-c:a', 'pcm_s16le', '-f', 'wav', part], { stdout: 'ignore', stderr: 'pipe' });
		if ((await proc.exited) !== 0) {
			console.warn(`[playCopy] ffmpeg failed for ${src}: ${(await new Response(proc.stderr).text()).trim().split('\n').pop()}`);
			rmSync(part, { force: true });
			return null;
		}
		renameSync(part, out);
		prune(out);
		return out;
	} catch (e) {
		console.warn(`[playCopy] ${src}: ${(e as Error).message}`);
		rmSync(part, { force: true });
		return null;
	}
}

function touch(p: string) {
	const now = new Date();
	try { utimesSync(p, now, now); } catch { /* gone already */ }
}

/** Drop all but the most recently used copies. An open copy survives deletion on macOS, so one still being read keeps playing. */
function prune(keep: string) {
	const d = dir();
	const copies = readdirSync(d)
		.filter((f) => f.endsWith('.wav'))
		.map((f) => join(d, f))
		.flatMap((p) => { try { return [{ p, t: statSync(p).mtimeMs }]; } catch { return []; } })
		.sort((a, b) => b.t - a.t);
	for (const { p } of copies.slice(KEEP)) if (p !== keep) rmSync(p, { force: true });
}
