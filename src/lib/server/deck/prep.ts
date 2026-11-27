/**
 * Readiness for tracks, through the file each plays: its grid edit, Booth's
 * analysis (status, grid, confidence), rekordbox's grid (by the analysis setting)
 * and cues, Booth's cue set and the ready mark. Pure SQL so track rows on Booth
 * Cloud can carry it; every table read is guarded for older snapshots.
 */
import type { Database } from 'bun:sqlite';
import { prepOf, type Prep } from '$lib/deck/prep';
import { bpmSource } from '../library/bpm';
import { gridEditsFor, playingFiles } from '../grid/edits';
import { boothCuesFor, rekordboxCuesFor } from '../grid/cues';
import { readyMarksFor } from '../grid/ready';

const marks = (n: number) => Array(n).fill('?').join(',');

export function prepForTracks(db: Database, trackIds: string[]): Map<string, Prep> {
	const out = new Map<string, Prep>();
	const files = playingFiles(db, trackIds);
	if (!files.size) return out;
	const list = [...files.values()];
	const ids = [...new Set(list.map((f) => f.id))];
	const edits = gridEditsFor(db, list);
	const booth = boothCuesFor(db, list);
	const ready = readyMarksFor(db, list);
	const rbCues = rekordboxCuesFor(db, [...files.keys()]);

	let analysis = new Map<string, { status: string; grid_period_ms: number | null; grid_confidence: number | null }>();
	try {
		const rows = db.prepare(`SELECT file_id, status, grid_period_ms, grid_confidence FROM file_analysis WHERE file_id IN (${marks(ids.length)})`).all(...ids) as
			{ file_id: string; status: string; grid_period_ms: number | null; grid_confidence: number | null }[];
		analysis = new Map(rows.map((r) => [r.file_id, r]));
	} catch {
		/* no analysis table: everything reads as analysing */
	}
	const rbGrid = new Set<string>();
	if (bpmSource() === 'rekordbox') {
		const tids = [...files.keys()];
		for (const r of db.prepare(`SELECT entity_id, value FROM source_facets WHERE entity_kind = 'track' AND source = 'rekordbox' AND key = 'grid' AND entity_id IN (${marks(tids.length)})`).all(...tids) as { entity_id: string; value: string }[]) {
			try { if ((JSON.parse(r.value) as unknown[]).length) rbGrid.add(r.entity_id); } catch { /* none */ }
		}
	}

	for (const [trackId, f] of files) {
		const a = analysis.get(f.id);
		const gridSource = edits.has(f.id) ? 'edit' : rbGrid.has(trackId) ? 'rekordbox' : a?.status === 'ok' && a.grid_period_ms != null ? 'booth' : null;
		const cueCount = booth.has(f.id) ? booth.get(f.id)!.length : (rbCues.get(trackId)?.length ?? 0);
		out.set(trackId, prepOf({ analysing: !a, gridSource, confidence: a?.grid_confidence ?? null, cueCount, marked: ready.has(f.id) }));
	}
	return out;
}
