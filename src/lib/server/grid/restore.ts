/**
 * After a local sync: managed copies whose BOOTH_DECK field holds a grid edit or
 * cues the library knows nothing about (a library rebuilt from the files) get
 * them back. The database stays the truth: only audio with no grid edit and no
 * cue set gets restored, and never while the track has a tag write waiting (a
 * cleared edit not yet written out would otherwise come back).
 */
import type { Database } from 'bun:sqlite';
import { normalize, validSpec } from '$lib/deck/gridEdit';
import { validCues } from '$lib/deck/cueEdit';
import { decodeDeckTag } from './deckTag';
import { rowsByAudio } from './perAudio';
import { saveGridEdit } from './edits';
import { saveBoothCues } from './cues';

export function restoreDeckFromTags(db: Database): number {
	let rows: { id: string; fingerprint: string | null; tags: string }[];
	try {
		rows = db
			.prepare(
				`SELECT f.id, f.fingerprint, f.tags FROM audio_file f
				  WHERE f.ownership = 'booth' AND f.present = 1 AND f.tags LIKE '%"DECK"%'
				    AND NOT EXISTS (SELECT 1 FROM source_link sl JOIN owned_write w ON w.track_id = sl.entity_id
				                     WHERE sl.source = 'local' AND sl.entity_kind = 'track' AND sl.external_id = f.id)`,
			)
			.all() as typeof rows;
	} catch {
		return 0;
	}
	let n = 0;
	for (const f of rows) {
		if (rowsByAudio(db, 'grid_edit', [f]).size || rowsByAudio(db, 'cue_set', [f]).size) continue;
		let deck: string | undefined;
		try { deck = JSON.parse(f.tags)?.booth?.DECK; } catch { continue; }
		const d = decodeDeckTag(deck);
		if (!d) continue;
		// The tag rounds the first beat to 0.001 ms, which can push it a hair past the period: normalise first.
		const spec = d.grid ? normalize(d.grid.firstBeatMs, d.grid.firstBeatInBar, d.grid.tempoCenti) : null;
		const grid = d.grid && spec && validSpec(spec) ? { ...spec, kind: d.grid.kind, base: d.grid.base } : null;
		const cues = d.cues && validCues(d.cues) ? d.cues : null;
		if (!grid && !cues) continue;
		db.transaction(() => {
			if (grid) saveGridEdit(db, f, grid, grid.kind, grid.base);
			if (cues) saveBoothCues(db, f, cues);
		})();
		n++;
	}
	return n;
}
