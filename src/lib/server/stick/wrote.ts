/**
 * The record's fingerprint of what Booth wrote for a track (BOO-212): the cues and
 * grid as its own files read back, and hashes of the edits that count as yours,
 * so a later sync can tell a player's change from yours. Re-analysis, rekordbox
 * imports and shift corrections don't touch the hashes.
 */
import type { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import type { LocalAnalysis } from '../cdj/anlz';
import { boothCueRowsFor, type CueOrigin } from '../grid/cues';
import { gridEditFor } from '../grid/edits';
import type { Wrote } from './record';
import { readStickAnalysis } from './stickAnalysis';
import { analysisFiles, type AnalysisTarget } from './trackFiles';

/** Cue set origins that count as yours. */
export const YOUR_CUE_ORIGINS: readonly CueOrigin[] = ['mine', 'player'];

const hash12 = (v: unknown) => createHash('sha1').update(JSON.stringify(v)).digest('hex').slice(0, 12);

export function yourEdits(db: Database, fileId: string): Wrote['mine'] {
	const f = db.prepare(`SELECT id, fingerprint FROM audio_file WHERE id = ?`).get(fileId) as { id: string; fingerprint: string | null } | null;
	if (!f) return { cues: null, grid: null };
	const set = boothCueRowsFor(db, [f]).get(f.id);
	const cues =
		set && YOUR_CUE_ORIGINS.includes(set.origin)
			? hash12(
					set.cues
						.map((c) => [c.num, c.ms, c.end ?? null, c.name, c.rgb ?? null] as const)
						.sort((a, b) => a[0] - b[0] || a[1] - b[1] || (a[2] ?? -1) - (b[2] ?? -1) || (a[3] < b[3] ? -1 : a[3] > b[3] ? 1 : 0) || JSON.stringify(a[4]).localeCompare(JSON.stringify(b[4]))),
				)
			: null;
	const e = gridEditFor(db, f);
	return { cues, grid: e ? hash12([e.tempoCenti, e.firstBeatMs, e.firstBeatInBar]) : null };
}

export function wroteFrom(db: Database, fileId: string, files: { dat: Uint8Array; ext: Uint8Array }): Wrote {
	const { cues, grid, listsDisagree, sections } = readStickAnalysis(files);
	return { cues, grid, mine: yourEdits(db, fileId), ...(listsDisagree ? { listsDisagree } : {}), sections };
}

/** What Booth would write for this track now, read back; null when it would write no analysis. Reads no stick audio. */
export function wroteNow(db: Database, root: string, target: AnalysisTarget, rbIndex: Map<string, LocalAnalysis[]>): Wrote | null {
	const files = analysisFiles(db, target, join(root, target.usbPath), rbIndex, { fingerprintOnly: true });
	return files ? wroteFrom(db, target.fileId, files) : null;
}
