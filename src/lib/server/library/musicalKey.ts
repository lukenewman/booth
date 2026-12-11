import type { Database } from 'bun:sqlite';
import { keyName, parseKey, type ResolvedKey } from '$lib/musicalKey';
import { playingFiles } from '../grid/edits';

/**
 * Which key a track shows (BOO-143), best first: Booth's analysis of the file
 * the track plays, then rekordbox's where Booth hasn't analysed it, then the
 * file's own key tag. Booth's leads because two blind listening rounds over the
 * tracks where they disagreed went to Booth 21–7 (docs/CONTEXT.md, "Key
 * detection"). Unlike tempo, rekordbox's grid being in use doesn't move this:
 * the key isn't tied to the grid that plays.
 *
 * Plain SQL, so Booth Cloud answers it the same way; each part is guarded,
 * since a snapshot from an older desktop may lack the analysis key columns.
 */
export function resolveKeyForTracks(db: Database, trackIds: string[]): Map<string, ResolvedKey> {
	const out = new Map<string, ResolvedKey>();
	if (trackIds.length === 0) return out;
	const files = playingFiles(db, trackIds);
	const byFile = new Map<string, string[]>(); // file id → track ids (one file can back several tracks)
	for (const [t, f] of files) byFile.set(f.id, [...(byFile.get(f.id) ?? []), t]);
	const fileIds = [...byFile.keys()];
	const marks = (n: number) => Array(n).fill('?').join(',');
	const set = (trackId: string, key: string | null, provider: ResolvedKey['provider']) => {
		if (key && !out.has(trackId)) out.set(trackId, { key, provider });
	};

	if (fileIds.length) {
		try {
			const rows = db
				.prepare(`SELECT file_id, key FROM file_analysis WHERE key IS NOT NULL AND file_id IN (${marks(fileIds.length)})`)
				.all(...fileIds) as { file_id: string; key: string }[];
			for (const r of rows) for (const t of byFile.get(r.file_id) ?? []) set(t, r.key, 'booth');
		} catch {
			// No analysis key here: the other opinions stand.
		}
	}

	const rb = db
		.prepare(
			`SELECT entity_id AS id, value FROM source_facets
			  WHERE entity_kind = 'track' AND source = 'rekordbox' AND key = 'key' AND entity_id IN (${marks(trackIds.length)})`,
		)
		.all(...trackIds) as { id: string; value: string }[];
	for (const r of rb) {
		let v: unknown = null;
		try { v = JSON.parse(r.value); } catch { /* leave it blank */ }
		const k = typeof v === 'string' ? parseKey(v) : null;
		set(r.id, k ? keyName(k) : null, 'rekordbox');
	}

	if (fileIds.length) {
		try {
			const rows = db
				.prepare(
					`SELECT id, json_extract(tags, '$.key') AS key FROM audio_file
					  WHERE tags IS NOT NULL AND json_extract(tags, '$.key') IS NOT NULL AND id IN (${marks(fileIds.length)})`,
				)
				.all(...fileIds) as { id: string; key: string }[];
			for (const r of rows) {
				const k = parseKey(String(r.key));
				for (const t of byFile.get(r.id) ?? []) set(t, k ? keyName(k) : null, 'tag');
			}
		} catch {
			// Tags unreadable as JSON: no tag key.
		}
	}
	return out;
}
