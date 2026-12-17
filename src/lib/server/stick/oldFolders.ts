/**
 * The songs in playlist folders that were on a stick before Booth: which can
 * move into Booth's place instead of being copied again, and which are safe to
 * clear afterwards. "The same song" means the same audio by fingerprint, never
 * a matching name or size, and a song is only cleared while the same audio is
 * known to be somewhere else: in Booth's area on the stick, or in a library
 * file off it. A library file that lives on the stick itself (a folder source
 * pointing at it) is never moved or cleared, and doesn't make a copy safe to
 * clear. Anything not recognised stays, and so does its folder.
 */
import type { Database } from 'bun:sqlite';
import { existsSync, mkdirSync, readdirSync, realpathSync, renameSync, rmSync, rmdirSync, statSync } from 'node:fs';
import { basename, dirname, extname, join } from 'node:path';
import { audioFingerprint } from '../library/fingerprint';
import { isSong } from './onStick';
import type { PlannedTrack } from './plan';

export interface OldSong {
	/** Relative to the stick. */
	path: string;
	/** null: couldn't be read, or holds no audio. */
	fingerprint: string | null;
}

export interface Reuse {
	songs: OldSong[];
	/** File id → where its audio is on the stick now: a song in an old folder, or already at its usbPath. */
	moves: Map<string, string>;
	/** File id → the library file's fingerprint, for the planned copies. */
	fingerprints: Map<string, string>;
}

/** The MD5 of nothing: what any file with no audio in it fingerprints as, so never proof of a match. */
const NO_AUDIO = 'd41d8cd98f00b204e9800998ecf8427e';

/** FAT and exFAT ignore case, and macOS may hand back accents either way round. */
const fold = (p: string) => p.normalize('NFC').toLowerCase();

/** null when it can't be read, has no audio, or ffmpeg is missing. */
async function fingerprintOf(path: string): Promise<string | null> {
	const fp = await audioFingerprint(path).catch(() => null);
	return fp === NO_AUDIO ? null : fp;
}

interface LibraryFile { path: string; fingerprint: string | null; size: number | null; mtime_ms: number | null }

/** A library file's fingerprint as it is on disk now: the stored one while the file is unchanged. */
async function libraryFingerprint(path: string, row: LibraryFile | null): Promise<string | null> {
	let s;
	try {
		s = statSync(path);
	} catch {
		return null;
	}
	if (row?.fingerprint && row.size === s.size && row.mtime_ms === Math.floor(s.mtimeMs)) return row.fingerprint === NO_AUDIO ? null : row.fingerprint;
	return fingerprintOf(path);
}

const realDir = (dir: string): string => {
	try {
		return realpathSync(dir);
	} catch {
		return dir;
	}
};

/** Where a path is on the stick, folded for comparing, or null when it isn't on it (following links either way). */
function onStickPath(root: string): (path: string) => string | null {
	const roots = [...new Set([root, realDir(root)])].map((r) => `${fold(r).replace(/\/+$/, '')}/`);
	const dirs = new Map<string, string>();
	return (path) => {
		const dir = dirname(path);
		if (!dirs.has(dir)) dirs.set(dir, realDir(dir));
		for (const p of [path, join(dirs.get(dir)!, basename(path))].map(fold)) for (const r of roots) if (p.startsWith(r)) return p.slice(r.length);
		return null;
	};
}

/** Library files that live on the stick itself, as folded stick paths. */
function libraryOnStick(db: Database, root: string): Set<string> {
	const where = onStickPath(root);
	const rows = db.prepare(`SELECT path FROM audio_file`).all() as { path: string }[];
	return new Set(rows.map((r) => where(r.path)).filter((p): p is string => p !== null));
}

function songsIn(root: string, folder: string): string[] {
	try {
		return readdirSync(join(root, folder), { withFileTypes: true }).filter((e) => e.isFile() && isSong(e.name)).map((e) => `${folder}/${e.name}`).sort();
	} catch {
		return [];
	}
}

/** Reads only: nothing on the stick or in the library changes. Cut short by `signal`, it promises nothing. */
export async function findReusable(
	db: Database,
	root: string,
	folders: string[],
	copies: PlannedTrack[],
	opts: { onProgress?: (done: number, total: number) => void; signal?: AbortSignal } = {},
): Promise<Reuse> {
	const paths = [...new Set(folders)].flatMap((f) => songsIn(root, f));
	const songs: OldSong[] = [];
	opts.onProgress?.(0, paths.length);
	for (const path of paths) {
		if (opts.signal?.aborted) break;
		songs.push({ path, fingerprint: await fingerprintOf(join(root, path)) });
		opts.onProgress?.(songs.length, paths.length);
	}

	const isLibraryFile = libraryOnStick(db, root);
	const free = songs.filter((s) => !isLibraryFile.has(fold(s.path)));
	const row = db.prepare(`SELECT path, fingerprint, size, mtime_ms FROM audio_file WHERE id = ?`);
	const moves = new Map<string, string>();
	const fingerprints = new Map<string, string>();
	const promised = new Set<string>();
	for (const p of copies) {
		if (opts.signal?.aborted) break;
		const fp = await libraryFingerprint(p.desired.path, row.get(p.fileId) as LibraryFile | null);
		if (!fp) continue;
		fingerprints.set(p.fileId, fp);
		if (p.convert) continue;
		// Moved by an earlier sync that was cut short before it could write that down.
		if (existsSync(join(root, p.usbPath)) && (await fingerprintOf(join(root, p.usbPath))) === fp) {
			moves.set(p.fileId, p.usbPath);
			continue;
		}
		const ext = extname(p.usbPath).toLowerCase();
		const song = free.find((s) => s.fingerprint === fp && !promised.has(s.path) && extname(s.path).toLowerCase() === ext);
		if (!song) continue;
		promised.add(song.path);
		moves.set(p.fileId, song.path);
	}
	if (opts.signal?.aborted) moves.clear();
	return { songs, moves, fingerprints };
}

/** The `._` file macOS keeps beside a file on a FAT drive. */
const companion = (path: string) => join(dirname(path), `._${basename(path)}`);

/** Moves one song to usbPath; true when the right audio is there afterwards. */
export function moveIntoPlace(root: string, from: string, usbPath: string): boolean {
	const src = join(root, from);
	const dest = join(root, usbPath);
	try {
		if (src !== dest) {
			mkdirSync(dirname(dest), { recursive: true });
			renameSync(src, dest);
		}
	} catch {
		return false;
	}
	try {
		if (src !== dest) rmSync(companion(src), { force: true });
	} catch {
		// The song has moved; a stray companion file is harmless.
	}
	return existsSync(dest);
}

/** macOS's own droppings: a folder holding only these is empty as far as anyone's concerned. */
const isDropping = (name: string) => name === '.DS_Store' || name.startsWith('._');

/** Removes the folder if it's empty, then its parents while they are too; never the stick's top. */
function removeIfEmpty(root: string, folder: string): void {
	for (let f = folder; f && f !== '.'; f = dirname(f)) {
		const dir = join(root, f);
		try {
			const names = readdirSync(dir);
			if (!names.every(isDropping)) return;
			for (const n of names) rmSync(join(dir, n), { force: true });
			rmdirSync(dir);
		} catch {
			return;
		}
	}
}

/**
 * Removes songs whose audio is safe elsewhere, and folders left empty. Returns
 * the songs left behind, as paths on the stick; library files living there
 * aren't listed, since they're in the library and belong where they are.
 * `onStick`: fingerprints of audio known to be in Booth's area.
 */
export async function clearOldFolders(db: Database, root: string, folders: string[], songs: OldSong[], onStick: Set<string>): Promise<string[]> {
	const isLibraryFile = libraryOnStick(db, root);
	const where = onStickPath(root);
	const withAudio = db.prepare(`SELECT path, fingerprint, size, mtime_ms FROM audio_file WHERE fingerprint = ? AND excluded = 0`);
	const inLibrary = async (fp: string): Promise<boolean> => {
		for (const f of withAudio.all(fp) as LibraryFile[]) if (where(f.path) === null && (await libraryFingerprint(f.path, f)) === fp) return true;
		return false;
	};
	const left: string[] = [];
	for (const s of songs) {
		const path = join(root, s.path);
		if (!existsSync(path) || isLibraryFile.has(fold(s.path))) continue;
		const fp = s.fingerprint === NO_AUDIO ? null : s.fingerprint;
		if (!fp || !(onStick.has(fp) || (await inLibrary(fp)))) {
			left.push(s.path);
			continue;
		}
		try {
			rmSync(path);
			rmSync(companion(path), { force: true });
		} catch {
			if (existsSync(path)) left.push(s.path);
		}
	}
	// Deepest first, so a folder inside another goes before the one around it.
	for (const f of [...new Set(folders)].sort((a, b) => b.split('/').length - a.split('/').length)) removeIfEmpty(root, f);
	return left;
}
