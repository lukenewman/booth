/**
 * The songs in playlist folders that were on a stick before Booth: which can
 * move into Booth's place instead of being copied again, and which are safe to
 * clear afterwards. "The same song" means the same audio by fingerprint, never
 * a matching name or size, and a song is only cleared while the same audio is
 * known to be somewhere else: in Booth's area on the stick, or in a library
 * file off it. A library file that lives on the stick itself (a folder source
 * pointing at it) is never moved or cleared, and doesn't make a copy safe to
 * clear. Anything not recognised stays, and so does its folder. Nor does a song
 * ever go on top of one already at its path, unless Booth put that there: that
 * part, where each copy may go, is worked out for every sync (BOO-330).
 */
import type { Database } from 'bun:sqlite';
import { existsSync, mkdirSync, readdirSync, realpathSync, renameSync, rmSync, rmdirSync, statSync } from 'node:fs';
import { basename, dirname, extname, join } from 'node:path';
import { audioFingerprint } from '../library/fingerprint';
import { isSong } from './onStick';
import { safeSegment } from './paths';
import { stickName, type PlannedTrack } from './plan';
import { convertedFingerprint } from './trackFiles';

export interface OldSong {
	/** Relative to the stick. */
	path: string;
	/** null: couldn't be read, or holds no audio. */
	fingerprint: string | null;
}

export interface Reuse {
	songs: OldSong[];
	/** File id → where its audio is on the stick now: a song in an old folder, or already at the path it will have. */
	moves: Map<string, string>;
	/** File id → the library file's fingerprint, for the planned copies (with no folders, only those it had to work out). */
	fingerprints: Map<string, string>;
	/** File id → another usbPath, for planned copies whose own is taken by something that isn't Booth's. */
	paths: Map<string, string>;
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

/** "/a/b.mp3" → "/a/b (2).mp3", as stickPathFor numbers them. */
const numbered = (path: string, n: number) => `${path.slice(0, path.length - extname(path).length)} (${n})${extname(path)}`;

/** A copy's path before stickPathFor numbered it; its own path when that isn't what the number is. */
function unnumbered(p: PlannedTrack): string {
	const name = stickName(p.desired.path, p.convert);
	const ext = extname(name);
	const stem = safeSegment(name.slice(0, name.length - ext.length), 100);
	const at = basename(p.usbPath, extname(p.usbPath));
	return at.startsWith(`${stem} (`) && /^\d+\)$/.test(at.slice(stem.length + 2)) ? `${dirname(p.usbPath)}/${stem}${ext}` : p.usbPath;
}

/**
 * Files on the stick a copy of this track could be: at its path first, then any numbered version of the name. A number
 * already in its path is dropped first, since tracks sharing a name may be planned in another order than last time.
 */
function songsNamedFor(root: string, p: PlannedTrack): string[] {
	const dir = dirname(p.usbPath);
	const base = fold(basename(unnumbered(p)));
	const ext = extname(base);
	const stem = base.slice(0, base.length - ext.length);
	const isNamed = (name: string) => name === base || (name.startsWith(`${stem} (`) && name.endsWith(`)${ext}`) && /^\d+$/.test(name.slice(stem.length + 2, name.length - ext.length - 1)));
	try {
		const first = fold(basename(p.usbPath));
		return readdirSync(join(root, dir), { withFileTypes: true }).filter((e) => e.isFile() && isNamed(fold(e.name))).map((e) => e.name)
			.sort((a, b) => Number(fold(b) === first) - Number(fold(a) === first) || a.length - b.length || (a < b ? -1 : 1)).map((name) => `${dir}/${name}`);
	} catch {
		return [];
	}
}

/**
 * What's already on the stick for the planned copies: songs in `folders` that can move into place, copies already
 * there, and a path for each that isn't taken by something of yours. `folders` may be empty.
 * Reads only: nothing on the stick or in the library changes. Cut short by `signal`, it promises nothing. */
export async function findReusable(
	db: Database,
	root: string,
	folders: string[],
	copies: PlannedTrack[],
	opts: {
		onProgress?: (done: number, total: number) => void;
		signal?: AbortSignal;
		/** Stick paths Booth wrote itself, which a copy may replace. */
		own?: Iterable<string>;
		/** Every stick path this sync uses, so a renumbered one doesn't land on another track's. */
		taken?: Iterable<string>;
	} = {},
): Promise<Reuse> {
	const found = [...new Set(folders)].flatMap((f) => songsIn(root, f));
	const songs: OldSong[] = [];
	opts.onProgress?.(0, found.length);
	for (const path of found) {
		if (opts.signal?.aborted) break;
		songs.push({ path, fingerprint: await fingerprintOf(join(root, path)) });
		opts.onProgress?.(songs.length, found.length);
	}

	const isLibraryFile = libraryOnStick(db, root);
	const free = songs.filter((s) => !isLibraryFile.has(fold(s.path)));
	const row = db.prepare(`SELECT path, fingerprint, size, mtime_ms FROM audio_file WHERE id = ?`);
	const moves = new Map<string, string>();
	const fingerprints = new Map<string, string>();
	const paths = new Map<string, string>();
	const promised = new Set<string>();
	const own = new Set([...(opts.own ?? [])].map(fold));
	const planned = new Set(copies.map((p) => fold(p.usbPath)));
	/** Paths spoken for: other tracks' on the stick, then each copy's as it's settled. */
	const taken = new Set([...(opts.taken ?? [])].map(fold).filter((p) => !planned.has(p)));
	const settle = (p: PlannedTrack, path: string) => {
		taken.add(fold(path));
		if (path !== p.usbPath) paths.set(p.fileId, path);
	};

	// First, the copies whose audio is already on the stick, at their path or a numbered one beside it: Booth's own,
	// from a sync cut short or one whose record was deleted. All of these before any new path is given out.
	const there = new Set<string>();
	const nearby = new Map(copies.map((p) => [p.fileId, songsNamedFor(root, p)]));
	const checks = found.length ? 0 : [...nearby.values()].filter((n) => n.length).length;
	let checked = 0;
	for (const p of copies) {
		if (opts.signal?.aborted) break;
		const beside = nearby.get(p.fileId)!;
		// Clearing the folders needs every fingerprint; otherwise only a song that might be this one is worth reading.
		if (!folders.length && !beside.length) continue;
		const fp = await libraryFingerprint(p.desired.path, row.get(p.fileId) as LibraryFile | null);
		if (fp) fingerprints.set(p.fileId, fp);
		let wanted: string | null | undefined = p.convert ? undefined : fp;
		for (const path of beside) {
			// A library file living there is yours: taking it on as Booth's copy would mean deleting it one day.
			if (taken.has(fold(path)) || isLibraryFile.has(fold(path.slice(1)))) continue;
			wanted ??= p.convert && fp ? await convertedFingerprint(p.desired.path, p.convert).catch(() => null) : null;
			if (!wanted) break;
			if ((await fingerprintOf(join(root, path))) !== wanted) continue;
			settle(p, path);
			there.add(p.fileId);
			moves.set(p.fileId, path);
			break;
		}
		if (checks && beside.length) opts.onProgress?.(++checked, checks);
	}

	// Then the rest: at their own path if it's free or Booth's, else beside what's there.
	const usable = (path: string) => !taken.has(fold(path)) && !isLibraryFile.has(fold(path.slice(1))) && (!existsSync(join(root, path)) || own.has(fold(path)));
	const rest = copies.filter((p) => !there.has(p.fileId));
	const crowded = rest.filter((p) => {
		if (!usable(p.usbPath)) return true;
		settle(p, p.usbPath);
		return false;
	});
	for (const p of crowded) {
		const base = unnumbered(p);
		let path = base;
		for (let n = 2; !usable(path); n++) path = numbered(base, n);
		settle(p, path);
	}

	for (const p of rest) {
		const fp = fingerprints.get(p.fileId);
		if (!fp || p.convert) continue;
		const ext = extname(p.usbPath).toLowerCase();
		const song = free.find((s) => s.fingerprint === fp && !promised.has(s.path) && extname(s.path).toLowerCase() === ext);
		if (!song) continue;
		promised.add(song.path);
		moves.set(p.fileId, song.path);
	}
	if (opts.signal?.aborted) moves.clear();
	return { songs, moves, fingerprints, paths };
}

/** The `._` file macOS keeps beside a file on a FAT drive. */
const companion = (path: string) => join(dirname(path), `._${basename(path)}`);

/** Moves one song to usbPath; true when the right audio is there afterwards. Never onto another file. */
export function moveIntoPlace(root: string, from: string, usbPath: string): boolean {
	const src = join(root, from);
	const dest = join(root, usbPath);
	try {
		if (src !== dest) {
			if (existsSync(dest)) return false;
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
