/**
 * Analysis on request (BOO-181). Booth no longer analyses the whole library on
 * its own: a first connect would have a laptop decoding thousands of files for
 * hours. The queue takes what someone asked for (a track, a release, a
 * playlist), files already analysed (kept current), files headed to a stick and
 * the deck's open track; "everything" is a setting.
 */
import type { Database } from 'bun:sqlite';
import { desiredState } from '../stick/desired';

export type AnalysisTarget = { kind: 'track' | 'release' | 'playlist'; id: string };

export interface RequestResult {
	/** Playable files the target has. */
	files: number;
	/** Of those, already analysed (current or not). */
	analysed: number;
}

/** The local audio files behind a track, a release's tracks, or a playlist (a gig, a smart playlist as it stands). */
export function filesFor(db: Database, target: AnalysisTarget): string[] {
	if (target.kind === 'playlist') return [...desiredState(db, { folderIds: [], playlistIds: [target.id] }).tracks.keys()];
	const sql =
		target.kind === 'track'
			? `SELECT sl.external_id AS id FROM source_link sl WHERE sl.entity_kind = 'track' AND sl.source = 'local' AND sl.entity_id = ?`
			: `SELECT sl.external_id AS id FROM track t JOIN source_link sl ON sl.entity_kind = 'track' AND sl.source = 'local' AND sl.entity_id = t.id
			    WHERE t.release_id = ?`;
	const ids = (db.prepare(sql).all(target.id) as { id: string }[]).map((r) => r.id);
	if (!ids.length) return [];
	const present = db.prepare(`SELECT id FROM audio_file WHERE present = 1 AND id IN (${ids.map(() => '?').join(',')})`).all(...ids) as { id: string }[];
	return present.map((r) => r.id);
}

/** Records the target's files as wanted. The caller kicks the queue. */
export function requestAnalysis(db: Database, target: AnalysisTarget): RequestResult {
	const files = filesFor(db, target);
	if (!files.length) return { files: 0, analysed: 0 };
	const insert = db.prepare(`INSERT OR IGNORE INTO analysis_request (file_id) VALUES (?)`);
	db.transaction(() => {
		for (const f of files) insert.run(f);
	})();
	const analysed = (
		db.prepare(`SELECT COUNT(*) AS n FROM file_analysis WHERE status != 'failed' AND file_id IN (${files.map(() => '?').join(',')})`).get(...files) as { n: number }
	).n;
	return { files: files.length, analysed };
}
