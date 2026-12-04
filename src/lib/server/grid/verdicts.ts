/**
 * Dev-only: whose grid is right, judged by ear one disagreeing track at a time, tallied by kind
 * of difference. Answers whether "Import beat grids" should narrow to some kinds.
 * Verdicts never leave the Mac: the Booth Cloud snapshot drops the table.
 */
import type { Database } from 'bun:sqlite';
import { deckTrack } from '../deck/deckData';
import type { GridDiff } from './compareStore';
import { playingFile } from './edits';

export type Verdict = 'booth' | 'rekordbox' | 'both_wrong' | 'cant_tell';
export const VERDICTS: Verdict[] = ['booth', 'rekordbox', 'both_wrong', 'cant_tell'];

export interface TallyRow { diff: GridDiff; booth: number; rekordbox: number; both_wrong: number; cant_tell: number; remaining: number }

/** The stored comparison, else the deck's live one (a track compared since the last import). */
function currentDiff(db: Database, trackId: string): { fileId: string; diff: GridDiff } | null {
	const row = db.prepare(`SELECT file_id, diff FROM grid_compare WHERE track_id = ?`).get(trackId) as { file_id: string; diff: GridDiff } | null;
	if (row) return { fileId: row.file_id, diff: row.diff };
	const c = deckTrack(db, trackId)?.candidates;
	const file = playingFile(db, trackId);
	if (!c?.comparison || !file) return null;
	return { fileId: file.id, diff: c.variableTempo ? 'variable' : (c.comparison.diff as GridDiff) };
}

export function saveVerdict(db: Database, trackId: string, verdict: Verdict): void {
	if (!VERDICTS.includes(verdict)) throw new Error(`unknown verdict ${verdict}`);
	const cur = currentDiff(db, trackId);
	if (!cur) throw new Error('no comparison for this track');
	db.prepare(`INSERT OR REPLACE INTO grid_verdict (track_id, file_id, diff, verdict) VALUES (?, ?, ?, ?)`).run(trackId, cur.fileId, cur.diff, verdict);
}

/**
 * A verdict counts under the track's kind of difference now, which can change after a new analysis,
 * a new rekordbox grid or a change to the classifier; under the kind it was judged at only when the
 * track has no comparison any more.
 */
const KIND_NOW = `COALESCE((SELECT c.diff FROM grid_compare c WHERE c.track_id = v.track_id), v.diff)`;

export function verdictFor(db: Database, trackId: string): Verdict | null {
	return (db.prepare(`SELECT verdict FROM grid_verdict WHERE track_id = ?`).get(trackId) as { verdict: Verdict } | null)?.verdict ?? null;
}

/** An unjudged disagreeing track, from the kind with the fewest verdicts so far (ties by name). */
export function nextDisagreeing(db: Database, rand: () => number = Math.random): string | null {
	const kinds = db
		.prepare(
			`SELECT c.diff, (SELECT COUNT(*) FROM grid_verdict v WHERE ${KIND_NOW} = c.diff) AS judged
			   FROM grid_compare c LEFT JOIN grid_verdict v ON v.track_id = c.track_id
			  WHERE c.diff != 'agree' AND v.track_id IS NULL
			  GROUP BY c.diff ORDER BY judged, c.diff LIMIT 1`,
		)
		.get() as { diff: string } | null;
	if (!kinds) return null;
	const ids = (db
		.prepare(`SELECT c.track_id FROM grid_compare c LEFT JOIN grid_verdict v ON v.track_id = c.track_id WHERE c.diff = ? AND v.track_id IS NULL ORDER BY c.track_id`)
		.all(kinds.diff) as { track_id: string }[]).map((r) => r.track_id);
	return ids[Math.min(ids.length - 1, Math.floor(rand() * ids.length))];
}

export function tally(db: Database): TallyRow[] {
	const out = new Map<GridDiff, TallyRow>();
	const row = (diff: GridDiff) => out.get(diff) ?? out.set(diff, { diff, booth: 0, rekordbox: 0, both_wrong: 0, cant_tell: 0, remaining: 0 }).get(diff)!;
	for (const r of db
		.prepare(`SELECT kind AS diff, verdict, COUNT(*) AS n FROM (SELECT ${KIND_NOW} AS kind, verdict FROM grid_verdict v) WHERE kind != 'agree' GROUP BY kind, verdict`)
		.all() as { diff: GridDiff; verdict: Verdict; n: number }[]) {
		row(r.diff)[r.verdict] = r.n;
	}
	for (const r of db
		.prepare(`SELECT c.diff, COUNT(*) AS n FROM grid_compare c LEFT JOIN grid_verdict v ON v.track_id = c.track_id WHERE c.diff != 'agree' AND v.track_id IS NULL GROUP BY c.diff`)
		.all() as { diff: GridDiff; n: number }[]) {
		row(r.diff).remaining = r.n;
	}
	return [...out.values()].sort((a, b) => a.diff.localeCompare(b.diff));
}
