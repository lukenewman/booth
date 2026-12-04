import { Database } from 'bun:sqlite';

/**
 * Deletes what never leaves the Mac from a snapshot copy before it is uploaded: the dev-only
 * grid verdicts. secure_delete overwrites the freed pages so the rows aren't recoverable from the file.
 */
export function stripLocalOnly(path: string): void {
	const db = new Database(path);
	try {
		if (db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'grid_verdict'`).get()) {
			db.exec(`PRAGMA secure_delete = ON; DELETE FROM grid_verdict;`);
		}
	} finally {
		db.close();
	}
}
