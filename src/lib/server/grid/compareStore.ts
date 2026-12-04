/**
 * One row per track both rekordbox and Booth have analysed: how the two grids
 * differ, for the import summary ("disagree on N of your M tracks") and the
 * compare view. Built through the deck's `gridCandidates`, so the deck and the
 * table never disagree. A row is recomputed only when the track's analysis time
 * or rekordbox's grid changed.
 */
import { createHash } from 'node:crypto';
import type { Database } from 'bun:sqlite';
import { loadAnalysis } from '../analysis/store';
import { rekordboxShiftMs } from '../analysis/grid';
import { gridCandidates } from '../deck/deckData';
import type { GridSection } from '../cdj/rekordbox-xml';
import { playingFiles, tracksPlaying, type PlayingFile } from './edits';
import { hasUsableCues } from './rekordboxChoice';

export type GridDiff = 'agree' | 'bar1' | 'tempo' | 'drift' | 'half_beat' | 'offset' | 'variable';
export interface GridComparison { diff: GridDiff; aligned: number | null; boothBpm: number | null; rekordboxBpm: number | null }

const CHUNK = 500;

const marks = (n: number) => Array(n).fill('?').join(',');

/** All rows, or only those for the given tracks (in chunks), keyed by track. */
function byTrack<R>(db: Database, sql: string, col: string, args: string[], trackIds: string[] | null, key: (r: R) => string): Map<string, R> {
	if (!trackIds) return new Map((db.prepare(sql).all(...args) as R[]).map((r) => [key(r), r]));
	const out = new Map<string, R>();
	const where = sql.includes(' WHERE ') ? ' AND' : ' WHERE';
	for (let i = 0; i < trackIds.length; i += CHUNK) {
		const part = trackIds.slice(i, i + CHUNK);
		for (const r of db.prepare(`${sql}${where} ${col} IN (${marks(part.length)})`).all(...args, ...part) as R[]) out.set(key(r), r);
	}
	return out;
}

const facets = (db: Database, key: string, trackIds: string[] | null): Map<string, string> => {
	const rows = byTrack<{ entity_id: string; value: string }>(db, `SELECT entity_id, value FROM source_facets WHERE entity_kind = 'track' AND source = 'rekordbox' AND key = ?`, 'entity_id', [key], trackIds, (r) => r.entity_id);
	return new Map([...rows].map(([k, r]) => [k, r.value]));
};

function parseList<T>(raw: string | undefined): T[] {
	try {
		const v = raw ? JSON.parse(raw) : [];
		return Array.isArray(v) ? v : [];
	} catch {
		return [];
	}
}

/**
 * How rekordbox's grid (its sections, rekordbox's clock) compares with Booth's for the file a track plays.
 * null: Booth has no grid for the file (not analysed, no steady beat). Shared by the stored refresh and the import preview.
 */
export function compareOne(db: Database, file: PlayingFile, trackId: string, sections: GridSection[]): GridComparison | null {
	if (!sections.length) return null;
	const a = loadAnalysis(db, file.id, { waveforms: false });
	if (!a || a.status !== 'ok' || !a.grid) return null;
	const durationMs = a.durationMs ?? (db.prepare(`SELECT duration_ms FROM track WHERE id = ?`).get(trackId) as { duration_ms: number | null } | null)?.duration_ms ?? null;
	// The stored shift, as the deck does; ffprobe only for a file with none.
	const shift = a.shiftMs ?? (file.present ? rekordboxShiftMs(file.path) : 0);
	const c = gridCandidates(a.grid, sections, shift, durationMs);
	if (!c?.comparison) return null;
	return { diff: c.variableTempo ? 'variable' : (c.comparison.diff as GridDiff), aligned: c.comparison.aligned, boothBpm: c.comparison.boothBpm, rekordboxBpm: c.comparison.rekordboxBpm };
}

interface Existing { track_id: string; file_id: string; analysed_at: string; rekordbox_key: string; has_cues: number }

export function refreshComparisons(db: Database, opts: { trackIds?: string[]; fileIds?: string[] } = {}): { compared: number; changed: number } {
	// Scoped (one file's new analysis, say): read only those tracks' facets and rows, not the library's.
	const scope = opts.trackIds || opts.fileIds ? [...new Set([...(opts.trackIds ?? []), ...(opts.fileIds ?? []).flatMap((f) => tracksPlaying(db, f))])] : null;
	const grids = facets(db, 'grid', scope);
	const cues = facets(db, 'cues', scope);
	const existing = byTrack<Existing>(db, `SELECT track_id, file_id, analysed_at, rekordbox_key, has_cues FROM grid_compare`, 'track_id', [], scope, (r) => r.track_id);
	const candidates = [...new Set([...grids.keys(), ...existing.keys()])];

	const del = db.prepare(`DELETE FROM grid_compare WHERE track_id = ?`);
	const upsert = db.prepare(
		`INSERT OR REPLACE INTO grid_compare (track_id, file_id, analysed_at, rekordbox_key, diff, aligned, booth_bpm, rekordbox_bpm, has_cues)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
	);
	const analysedAtOf = db.prepare(`SELECT analysed_at FROM file_analysis WHERE file_id = ? AND status = 'ok' AND grid_period_ms IS NOT NULL`);
	const setHasCues = db.prepare(`UPDATE grid_compare SET has_cues = ? WHERE track_id = ?`);
	let compared = 0;
	let changed = 0;

	db.transaction(() => {
		for (let i = 0; i < candidates.length; i += CHUNK) {
			const ids = candidates.slice(i, i + CHUNK);
			const files = playingFiles(db, ids);
			for (const trackId of ids) {
				const raw = grids.get(trackId);
				const file = files.get(trackId);
				const at = raw && file ? (analysedAtOf.get(file.id) as { analysed_at: string } | null)?.analysed_at : undefined;
				const sections = at ? parseList<GridSection>(raw) : [];
				const old = existing.get(trackId);
				if (!file || !at || !sections.length) {
					if (old) {
						del.run(trackId);
						changed++;
					}
					continue;
				}
				const key = createHash('sha1').update(raw!).digest('hex');
				const hasCues = hasUsableCues(cues.get(trackId)) ? 1 : 0;
				if (old && old.file_id === file.id && old.analysed_at === at && old.rekordbox_key === key) {
					compared++;
					if (old.has_cues !== hasCues) {
						setHasCues.run(hasCues, trackId);
						changed++;
					}
					continue;
				}
				const c = compareOne(db, file, trackId, sections);
				if (!c) {
					if (old) {
						del.run(trackId);
						changed++;
					}
					continue;
				}
				upsert.run(trackId, file.id, at, key, c.diff, c.aligned, c.boothBpm, c.rekordboxBpm, hasCues);
				compared++;
				changed++;
			}
		}
	})();
	return { compared, changed };
}

/** total: tracks rekordbox gives a grid; compared: those with a comparison row; disagree: rows that aren't agree. */
export function comparisonCounts(db: Database): { total: number; compared: number; disagree: number } {
	const total = (db.prepare(`SELECT COUNT(DISTINCT entity_id) AS n FROM source_facets WHERE entity_kind = 'track' AND source = 'rekordbox' AND key = 'grid'`).get() as { n: number }).n;
	const r = db.prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(diff != 'agree'), 0) AS d FROM grid_compare`).get() as { n: number; d: number };
	return { total, compared: r.n, disagree: r.d };
}
