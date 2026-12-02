/**
 * What choosing a folder for Booth's copies means, for the first takeover's
 * question (BOO-182): which drive, how much room, and how much the library
 * would need if Booth managed all of it.
 */
import type { Database } from 'bun:sqlite';
import { existsSync, statfsSync } from 'node:fs';
import { dirname } from 'node:path';

export interface FolderSpace {
	/** "Macintosh HD" style name of the drive, or null for the Mac's own disk. */
	drive: string | null;
	/** Free space on that drive, or null when no part of the path exists. */
	freeBytes: number | null;
	/** Audio files your tracks use, together: what managing everything would copy. */
	libraryBytes: number;
	libraryFiles: number;
}

export function folderSpace(db: Database, path: string): FolderSpace {
	// The folder may not exist yet: measure the nearest folder above it that does.
	let at = path;
	while (!existsSync(at) && dirname(at) !== at) at = dirname(at);
	let freeBytes: number | null = null;
	try {
		const s = statfsSync(at);
		freeBytes = Number(s.bavail) * Number(s.bsize);
	} catch {
		// Unreadable: say nothing about space.
	}
	const m = /^\/Volumes\/([^/]+)/.exec(path);
	const lib = db
		.prepare(
			`SELECT COUNT(*) AS files, COALESCE(SUM(f.size), 0) AS bytes FROM audio_file f
			  WHERE f.present = 1
			    AND EXISTS (SELECT 1 FROM source_link sl WHERE sl.source = 'local' AND sl.entity_kind = 'track' AND sl.external_id = f.id)`,
		)
		.get() as { files: number; bytes: number };
	return { drive: m ? m[1] : null, freeBytes, libraryBytes: lib.bytes, libraryFiles: lib.files };
}
