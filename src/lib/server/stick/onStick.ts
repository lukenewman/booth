/**
 * What a drive already holds before Booth takes it on: plain playlist folders
 * (any folder with songs directly inside) and the playlists in a rekordbox
 * export, matched to Booth's playlists by name. Reads only. Names are compared
 * as Booth would write them on a stick, ignoring capitals, because that's how
 * they got there; when two playlists share a name the folder around them decides.
 */
import type { Database } from 'bun:sqlite';
import { existsSync } from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { readPlaylists } from '../cdj/pdbRead';
import { listFolders } from '../library/playlistFolders';
import { isAudioFile } from '../sources/local/ingest_paths';
import { safeSegment } from './paths';

export interface FoundFolder {
	/** Relative to the drive, '/'-separated. */
	path: string;
	name: string;
	parent: string | null;
}

export interface OnStick {
	folders: FoundFolder[];
	/** null: no export. An export that can't be read has no known playlists. */
	rekordbox: { name: string; parent: string | null }[] | null;
}

export interface Matched {
	folders: (FoundFolder & { playlistId: string | null })[];
	rekordbox: { playlists: number; matched: number } | null;
	/** Booth's playlists found either way, each once. */
	playlistIds: string[];
}

/** Never playlists: what macOS and Windows keep on a drive. */
const SYSTEM = new Set(['system volume information', '$recycle.bin', 'found.000', 'lost.dir']);
/** At the top of the drive: where rekordbox and Booth keep theirs. */
const PLAYER = new Set(['contents', 'pioneer']);

/** Hidden files, including the `._` companions macOS leaves beside each file on a FAT drive, aren't songs. */
export const isSong = (name: string) => !name.startsWith('.') && isAudioFile(name);

async function foldersIn(root: string): Promise<FoundFolder[]> {
	const out: FoundFolder[] = [];
	const walk = async (parts: string[]): Promise<void> => {
		let entries;
		try {
			entries = await readdir(join(root, ...parts), { withFileTypes: true });
		} catch (e) {
			// One unreadable folder is skipped; a drive that can't be read at all is an error.
			if (!parts.length) throw e;
			return;
		}
		if (parts.length && entries.some((e) => e.isFile() && isSong(e.name))) {
			out.push({ path: parts.join('/'), name: parts.at(-1)!, parent: parts.at(-2) ?? null });
		}
		for (const e of entries) {
			const lower = e.name.toLowerCase();
			if (!e.isDirectory() || e.name.startsWith('.') || SYSTEM.has(lower) || (!parts.length && PLAYER.has(lower))) continue;
			await walk([...parts, e.name]);
		}
	};
	await walk([]);
	return out;
}

async function rekordboxIn(root: string): Promise<OnStick['rekordbox']> {
	const path = join(root, 'PIONEER/rekordbox/export.pdb');
	if (!existsSync(path)) return null;
	try {
		return readPlaylists(await readFile(path));
	} catch {
		return [];
	}
}

/** Throws when the drive can't be read. */
export async function scanStick(root: string): Promise<OnStick> {
	return { folders: await foldersIn(root), rekordbox: await rekordboxIn(root) };
}

/** A name as compared: null when it has no letter or number, since all of those clean up to the same thing. */
const keyOf = (name: string): string | null => (/[\p{L}\p{N}]/u.test(name) ? safeSegment(name).toLowerCase() : null);

export function matchOnStick(db: Database, found: OnStick): Matched {
	const folderName = new Map(listFolders(db).map((f) => [f.id, f.name]));
	const byKey = new Map<string, { id: string; folder: string | null }[]>();
	for (const p of db.prepare(`SELECT id, name, folder_id AS folderId FROM playlist`).all() as { id: string; name: string; folderId: string | null }[]) {
		const key = keyOf(p.name);
		if (key) byKey.set(key, [...(byKey.get(key) ?? []), { id: p.id, folder: p.folderId ? (folderName.get(p.folderId) ?? null) : null }]);
	}
	const sameFolder = (a: string | null, b: string | null) => (a === null || b === null ? a === b : keyOf(a) !== null && keyOf(a) === keyOf(b));
	const match = (f: { name: string; parent: string | null }): string | null => {
		const key = keyOf(f.name);
		let fits = key ? (byKey.get(key) ?? []) : [];
		if (fits.length > 1) fits = fits.filter((p) => sameFolder(p.folder, f.parent));
		return fits.length === 1 ? fits[0].id : null;
	};
	const folders = found.folders.map((f) => ({ ...f, playlistId: match(f) }));
	const exported = found.rekordbox?.map(match) ?? null;
	return {
		folders,
		rekordbox: exported && { playlists: exported.length, matched: exported.filter(Boolean).length },
		playlistIds: [...new Set([...folders.map((f) => f.playlistId), ...(exported ?? [])].filter((id): id is string => id !== null))],
	};
}
