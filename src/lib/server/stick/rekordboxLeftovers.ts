/**
 * What rekordbox left on a stick Booth takes over: the audio its export listed
 * and the analysis files that name those tracks. A takeover keeps them unless
 * asked otherwise, because a borrowed stick's music may exist nowhere else.
 * Only files under /Contents (audio) and /PIONEER/USBANLZ (analysis) that the
 * old database lists, or that name a listed track, count; anything Booth is
 * keeping on the stick is never one of them.
 */
import { existsSync, readFileSync, readdirSync, rmSync, rmdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { anlzFolder, readPath, readSections } from '../cdj/anlz';
import { readTrackFiles } from '../cdj/pdbRead';

export interface Leftovers {
	/** Stick-relative paths of rekordbox's audio files. */
	audio: string[];
	/** Stick-relative paths of analysis files naming those tracks. */
	analysis: string[];
	bytes: number;
}

export interface Keep {
	/** Stick paths Booth's tracks use. */
	usbPaths: Iterable<string>;
	/** Booth's analysis slots, as `<folder>/<stem>`. */
	slots: Iterable<string>;
}

const fold = (p: string) => p.toLowerCase(); // FAT and exFAT ignore case
const ANLZ_FILE = /^(ANLZ\d{4})\.(DAT|EXT|2EX)$/i;

const sizeOf = (path: string) => {
	try {
		return statSync(path).size;
	} catch {
		return null;
	}
};

/** The audio rekordbox's export listed that Booth isn't keeping, still on the stick. */
function leftoverTracks(root: string, oldPdb: Uint8Array, keep: Keep) {
	const kept = new Set([...keep.usbPaths].map(fold));
	const out: { path: string; analyzePath: string; size: number }[] = [];
	const seen = new Set<string>();
	for (const t of readTrackFiles(oldPdb)) {
		const p = t.filePath;
		if (!/^\/Contents\//i.test(p) || p.split('/').includes('..') || kept.has(fold(p)) || seen.has(fold(p))) continue;
		seen.add(fold(p));
		const size = sizeOf(join(root, p));
		if (size !== null) out.push({ path: p, analyzePath: t.analyzePath, size });
	}
	return out;
}

/** Counts only: cheap enough for the stick page, which refreshes every few seconds. */
export function countLeftovers(root: string, oldPdb: Uint8Array, keep: Keep): { tracks: number; bytes: number } {
	const tracks = leftoverTracks(root, oldPdb, keep);
	return { tracks: tracks.length, bytes: tracks.reduce((n, t) => n + t.size, 0) };
}

export function findLeftovers(root: string, oldPdb: Uint8Array, keep: Keep): Leftovers {
	const tracks = leftoverTracks(root, oldPdb, keep);
	const slots = new Set([...keep.slots].map(fold));
	const analysis = new Set<string>();
	for (const t of tracks) {
		// The folder the path hashes to (where players look, and where they save their own analysis),
		// and wherever the old database said the analysis was.
		const folders = new Set([anlzFolder(t.path)]);
		if (/^\/PIONEER\/USBANLZ\//i.test(t.analyzePath) && !t.analyzePath.split('/').includes('..')) folders.add(dirname(t.analyzePath));
		for (const folder of folders) {
			let names: string[];
			try {
				names = readdirSync(join(root, folder));
			} catch {
				continue;
			}
			for (const name of names) {
				const m = name.match(ANLZ_FILE);
				if (!m || slots.has(fold(`${folder}/${m[1]}`))) continue;
				try {
					const ppth = readSections(readFileSync(join(root, folder, name))).sections.find((s) => s.tag === 'PPTH');
					if (ppth && fold(readPath(ppth.bytes)) === fold(t.path)) analysis.add(`${folder}/${name}`);
				} catch {
					// Unreadable: not provably rekordbox's, so it stays.
				}
			}
		}
	}
	const files = [...analysis];
	return { audio: tracks.map((t) => t.path), analysis: files, bytes: tracks.reduce((n, t) => n + t.size, 0) + files.reduce((n, f) => n + (sizeOf(join(root, f)) ?? 0), 0) };
}

/** Deletes the leftovers and any folders they leave empty under /Contents and /PIONEER/USBANLZ. */
export function removeLeftovers(root: string, l: Leftovers): void {
	for (const f of [...l.audio, ...l.analysis]) {
		rmSync(join(root, f), { force: true });
		const top = join(root, f.toLowerCase().startsWith('/contents/') ? 'Contents' : 'PIONEER/USBANLZ');
		for (let d = dirname(join(root, f)); d.startsWith(`${top}/`); d = dirname(d)) {
			try {
				if (!existsSync(d) || readdirSync(d).length) break;
				rmdirSync(d);
			} catch {
				break;
			}
		}
	}
}
