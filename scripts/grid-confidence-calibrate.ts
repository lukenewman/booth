// scripts/grid-confidence-calibrate.ts
/**
 * Picks the "grid unsure" threshold: for each track in a beatgrid-truth sample,
 * Booth's grid (as analysis builds it) against rekordbox's, alongside the grid's
 * confidence. "Off" means a different tempo (beyond 0.1 BPM, octaves included)
 * or under half of rekordbox's beats within 25 ms. rekordbox's phase is wrong on
 * some of these (CONTEXT, "Beat grids"), so "off" is a proxy, not the truth.
 *
 *   bun scripts/grid-confidence-calibrate.ts TRUTH.jsonl BOOTH-BEATS.jsonl
 */
import { readFileSync } from 'node:fs';
import { fitGrid, gridConfidence, rekordboxShiftMs, storedGrid } from '../src/lib/server/analysis/grid';

const [truthPath, beatsPath] = process.argv.slice(2);
const jsonl = <T>(p: string): T[] => readFileSync(p, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const truth = new Map(jsonl<{ id: string; path: string; bpm: number; beatsMs: number[] }>(truthPath).map((t) => [t.id, t]));
const rows: { conf: number; inliers: number; off: boolean }[] = [];
for (const r of jsonl<{ id: string; beatsMs?: number[]; downbeatsMs?: number[] }>(beatsPath)) {
	const t = truth.get(r.id);
	const fitted = r.beatsMs ? fitGrid(r.beatsMs) : null;
	if (!t || !fitted || fitted.inliers < 0.5) continue; // no_pulse tracks are flagged already
	const g = storedGrid(fitted, r.downbeatsMs ?? [], rekordboxShiftMs(t.path));
	const anchor = g.offsetMs + g.shiftMs;
	const lock = t.beatsMs.filter((b) => Math.abs(b - (anchor + Math.round((b - anchor) / g.periodMs) * g.periodMs)) <= 25).length / t.beatsMs.length;
	const off = Math.abs(60000 / g.periodMs - t.bpm) > 0.1 || lock < 0.5;
	rows.push({ conf: gridConfidence(fitted, r.beatsMs!), inliers: fitted.inliers, off });
}
const offN = rows.filter((r) => r.off).length;
console.log(`${rows.length} gridded tracks, ${offN} off against rekordbox`);
for (const key of ['conf', 'inliers'] as const) {
	console.log(`\n${key}: threshold  flagged  off-caught  flagged-that-are-off`);
	for (let th = 0.3; th <= 0.951; th += 0.05) {
		const flagged = rows.filter((r) => r[key] < th);
		const caught = flagged.filter((r) => r.off).length;
		console.log(`  ${th.toFixed(2)}  ${((100 * flagged.length) / rows.length).toFixed(0).padStart(5)}%  ${((100 * caught) / Math.max(1, offN)).toFixed(0).padStart(8)}%  ${((100 * caught) / Math.max(1, flagged.length)).toFixed(0).padStart(8)}%`);
	}
}
