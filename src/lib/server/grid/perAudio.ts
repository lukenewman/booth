/**
 * Rows kept per audio file (grid edits, Booth's cue sets, ready marks): found by
 * the file's id, else by its audio fingerprint, so a copy Booth made of the file
 * finds them after the original row goes. A row whose fingerprint differs from the
 * file's is ignored: the audio changed and its times would point at the wrong music.
 * One row per piece of audio: saving drops other files' rows with the same
 * fingerprint. Pure SQL (cloud-safe); a Booth Cloud snapshot from an older desktop
 * may lack the tables, so reads are guarded.
 */
import type { Database } from 'bun:sqlite';

export type PerAudioTable = 'grid_edit' | 'cue_set' | 'ready_mark';
export interface AudioRef { id: string; fingerprint: string | null }
type Base = { file_id: string; fingerprint: string | null };

const marks = (n: number) => Array(n).fill('?').join(',');
const sameAudio = (row: string | null, file: string | null) => row == null || file == null || row === file;
const NOW = `strftime('%Y-%m-%dT%H:%M:%fZ','now')`;

export function rowsByAudio<R extends Base>(db: Database, table: PerAudioTable, files: AudioRef[]): Map<string, R> {
	const out = new Map<string, R>();
	if (!files.length) return out;
	try {
		const direct = db.prepare(`SELECT * FROM ${table} WHERE file_id IN (${marks(files.length)})`).all(...files.map((f) => f.id)) as R[];
		const byId = new Map(direct.map((r) => [r.file_id, r]));
		const fps = [...new Set(files.map((f) => f.fingerprint).filter((x): x is string => !!x))];
		const byFp = new Map<string, R>();
		if (fps.length) {
			const rows = db.prepare(`SELECT * FROM ${table} WHERE fingerprint IN (${marks(fps.length)}) ORDER BY edited_at`).all(...fps) as R[];
			for (const r of rows) byFp.set(r.fingerprint!, r); // newest wins
		}
		for (const f of files) {
			const d = byId.get(f.id);
			if (d && sameAudio(d.fingerprint, f.fingerprint)) out.set(f.id, d);
			else if (f.fingerprint && byFp.has(f.fingerprint)) out.set(f.id, byFp.get(f.fingerprint)!);
		}
	} catch {
		// No such table (an older snapshot): nothing kept.
	}
	return out;
}

export function saveByAudio(db: Database, table: PerAudioTable, file: AudioRef, cols: Record<string, string | number | null>): void {
	if (file.fingerprint) db.prepare(`DELETE FROM ${table} WHERE fingerprint = ? AND file_id != ?`).run(file.fingerprint, file.id);
	const names = Object.keys(cols);
	const columns = ['file_id', 'fingerprint', ...names, 'edited_at'];
	const values = ['?', '?', ...names.map(() => '?'), NOW];
	const updates = ['fingerprint', ...names, 'edited_at'].map((n) => `${n} = excluded.${n}`);
	db.prepare(`INSERT INTO ${table} (${columns.join(', ')}) VALUES (${values.join(', ')}) ON CONFLICT (file_id) DO UPDATE SET ${updates.join(', ')}`)
		.run(file.id, file.fingerprint, ...names.map((n) => cols[n]));
}

/** Removes the file's row and any row it would find by fingerprint, so a cleared one can't come back through another copy. */
export function clearByAudio(db: Database, table: PerAudioTable, file: AudioRef): void {
	db.prepare(`DELETE FROM ${table} WHERE file_id = ? OR (? IS NOT NULL AND fingerprint = ?)`).run(file.id, file.fingerprint, file.fingerprint);
}

/** A row saved before its file was fingerprinted takes the fingerprint once the scan reads it, so it can follow a takeover. */
export function backfillFingerprint(db: Database, fileId: string, fingerprint: string): void {
	for (const t of ['grid_edit', 'cue_set', 'ready_mark'] as const) {
		try {
			db.prepare(`UPDATE ${t} SET fingerprint = ? WHERE file_id = ? AND fingerprint IS NULL`).run(fingerprint, fileId);
		} catch {
			// Table not there yet (a hot-reloaded server before its migration).
		}
	}
}
