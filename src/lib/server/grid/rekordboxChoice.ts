/**
 * What the person chose at the last rekordbox import, and the one rule that reads it: is
 * rekordbox's grid in use for this track? Your own grid edit outranks both; this decides
 * between rekordbox's grid and Booth's beneath it. Pure SQL (Booth Cloud reads it too).
 */
import type { Database } from 'bun:sqlite';
import { hasTable } from '../db/hasTable';
import { HOT_CUES } from '$lib/deck/cueEdit';

/**
 * Whether rekordbox's raw cue JSON (the `cues` facet) holds a cue Booth brings over: a memory cue or
 * a hot cue up to pad H. Cues only on pads past H come over as nothing, so they don't count as cues.
 */
export function hasUsableCues(raw: string | null | undefined): boolean {
	if (!raw) return false;
	try {
		const v = JSON.parse(raw);
		return Array.isArray(v) && v.some((c) => typeof c?.num === 'number' && c.num < HOT_CUES);
	} catch {
		return false; // a broken facet counts as none
	}
}

export interface ImportChoices {
	/** rekordbox's grid on every track it has analysed. */
	grids: boolean;
	/** rekordbox's cues and loops come over as an imported cue set. */
	cues: boolean;
	/** Under cues: rekordbox's grid on the tracks it gave cues. */
	cuesGrid: boolean;
}

export const DEFAULT_CHOICES: ImportChoices = { grids: false, cues: true, cuesGrid: true };

/** null: never chosen (no import since the update), so nothing of rekordbox's grid is used. */
export function readImportChoices(db: Database): ImportChoices | null {
	if (!hasTable(db, 'rekordbox_choice')) return null;
	const r = db.prepare(`SELECT grids, cues, cues_grid FROM rekordbox_choice WHERE id = 1`).get() as { grids: number; cues: number; cues_grid: number } | null;
	return r ? { grids: !!r.grids, cues: !!r.cues, cuesGrid: !!r.cues_grid } : null;
}

export function saveImportChoices(db: Database, c: ImportChoices): void {
	db.prepare(
		`INSERT INTO rekordbox_choice (id, grids, cues, cues_grid) VALUES (1, ?, ?, ?)
		 ON CONFLICT(id) DO UPDATE SET grids = excluded.grids, cues = excluded.cues, cues_grid = excluded.cues_grid, chosen_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
	).run(c.grids ? 1 : 0, c.cues ? 1 : 0, c.cuesGrid ? 1 : 0);
}

/** hasGrid: rekordbox analysed the track. hasCues: rekordbox's last import gave it at least one cue up to pad H. */
export function usesRekordboxGrid(c: ImportChoices | null, hasGrid: boolean, hasCues: boolean): boolean {
	if (!c || !hasGrid) return false;
	return c.grids || (c.cues && c.cuesGrid && hasCues);
}

const CHUNK = 500;

/** The tracks among trackIds whose rekordbox grid is in use under the saved choices. */
export function rekordboxGridTracks(db: Database, trackIds: string[]): Set<string> {
	const out = new Set<string>();
	const c = readImportChoices(db);
	if (!c || !(c.grids || (c.cues && c.cuesGrid)) || !trackIds.length) return out;
	for (let i = 0; i < trackIds.length; i += CHUNK) {
		const ids = trackIds.slice(i, i + CHUNK);
		const rows = db
			.prepare(
				`SELECT entity_id, MAX(key = 'grid') AS g, MAX(CASE WHEN key = 'cues' THEN value END) AS q FROM source_facets
				 WHERE entity_kind = 'track' AND source = 'rekordbox' AND key IN ('grid', 'cues')
				   AND entity_id IN (${ids.map(() => '?').join(',')})
				 GROUP BY entity_id`,
			)
			.all(...ids) as { entity_id: string; g: number; q: string | null }[];
		for (const r of rows) if (usesRekordboxGrid(c, !!r.g, hasUsableCues(r.q))) out.add(r.entity_id);
	}
	return out;
}
