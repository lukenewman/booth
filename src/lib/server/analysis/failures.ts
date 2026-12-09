/**
 * Why files couldn't be analyzed, grouped for people (BOO-265). The queue keeps
 * whatever the worker or ffmpeg said; this sorts those messages into a few
 * reasons a collector can act on. Only files in the library count (present, from
 * a local track): a missing file isn't a failed analysis, it's shown as missing.
 */
import type { Database } from 'bun:sqlite';
import type { FailureReason } from '../../analysisFailures';

export { RETRYABLE, type FailureReason } from '../../analysisFailures';

export interface FailedTrack {
	trackId: string;
	fileId: string;
	title: string;
	artist: string;
	path: string;
	error: string;
}

export interface FailureGroup {
	reason: FailureReason;
	count: number;
	tracks: FailedTrack[];
}

/** Sorts one stored error (and the file's path) into a reason. Order matters: the first match wins. */
export function failureReason(error: string | null, path: string): FailureReason {
	const e = (error ?? '').toLowerCase();
	// Apple Music downloads and pre-2009 iTunes Store purchases: FairPlay, which ffmpeg can't decode.
	if (path.toLowerCase().endsWith('.m4p') || /\bdrms\b|drm|protected/.test(e)) return 'protected';
	if (e.includes('operation not permitted') || e.includes('permission denied')) return 'no-access';
	if (e.startsWith('ffmpeg not found')) return 'no-ffmpeg';
	if (e.includes('out of memory') || e.includes('analysis worker stopped')) return 'too-big';
	if (/decoder .*not found|unknown (?:decoder|format)|not supported|unsupported|could not find codec|no decoder/.test(e)) return 'unsupported';
	if (/invalid data|moov atom|end of file|corrupt|truncated|error while decoding|header missing|output file is empty|does not contain any stream/.test(e)) return 'damaged';
	return 'other';
}

const ORDER: FailureReason[] = ['protected', 'no-access', 'no-ffmpeg', 'unsupported', 'damaged', 'too-big', 'other'];

/** Every file in the library whose analysis failed for good, grouped by reason, the reasons in a fixed order. */
export function analysisFailures(db: Database): FailureGroup[] {
	const rows = db
		.prepare(
			`SELECT sl.entity_id AS trackId, f.id AS fileId, t.title, COALESCE(ar.name, '') AS artist, f.path, COALESCE(a.error, '') AS error
			   FROM file_analysis a
			   JOIN audio_file f ON f.id = a.file_id
			   JOIN source_link sl ON sl.source = 'local' AND sl.entity_kind = 'track' AND sl.external_id = f.id
			   JOIN track t ON t.id = sl.entity_id
			   LEFT JOIN artist ar ON ar.id = t.artist_id
			  WHERE a.status = 'failed' AND f.present = 1
			  ORDER BY artist COLLATE NOCASE, t.title COLLATE NOCASE`,
		)
		.all() as FailedTrack[];
	const groups = new Map<FailureReason, FailedTrack[]>();
	for (const r of rows) {
		const reason = failureReason(r.error, r.path);
		const list = groups.get(reason) ?? [];
		list.push(r);
		groups.set(reason, list);
	}
	return ORDER.filter((r) => groups.has(r)).map((reason) => ({ reason, count: groups.get(reason)!.length, tracks: groups.get(reason)! }));
}

/**
 * Marks one reason's failed files for another go. Their stored version is
 * cleared rather than the row deleted: the row is what keeps a file wanted when
 * Booth only analyzes what was asked for, and the next result (or failure) sets
 * the version again, so it isn't retried in a loop.
 */
export function retryFailures(db: Database, reason: FailureReason): number {
	const ids = analysisFailures(db).find((g) => g.reason === reason)?.tracks.map((t) => t.fileId) ?? [];
	const mark = db.prepare(`UPDATE file_analysis SET version = 0 WHERE file_id = ? AND status = 'failed'`);
	db.transaction(() => { for (const id of ids) mark.run(id); })();
	return ids.length;
}
