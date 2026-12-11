/**
 * Bringing a player's edits home (BOO-212): a track changed only on the player
 * becomes your edits, in Booth's form. The player's whole cue set replaces
 * Booth's, taken off rekordbox's clock onto the decoded-audio one (the reverse of
 * the stick writer). The grid the player showed (beats plus its nudge) becomes
 * your grid edit, and is pinned when cues come back without one, so it can't
 * shift under them later. A variable-tempo grid can't be one tempo, so it isn't.
 */
import type { Database } from 'bun:sqlite';
import type { DeckCue, GridEditKind, GridSpec } from '$lib/deck/types';
import { HOT_CUE_PALETTE } from '$lib/deck/cuePalette';
import { normalize, validSpec } from '$lib/deck/gridEdit';
import { hotColourCode } from '../cdj/cues';
import { saveBoothCues } from '../grid/cues';
import { clearGridEdit, gridEditFor, saveGridEdit, tracksPlaying } from '../grid/edits';
import type { ReadBackTrack } from './readback';
import { sameAnalysis, samePlayerView } from './stickAnalysis';
import { shiftOf, stickCues } from './trackFiles';

export interface BroughtBack {
	fileId: string;
	/** null: the cues didn't change on the player. */
	cues: DeckCue[] | null;
	grid: { spec: GridSpec; kind: GridEditKind; base: 'booth' | 'rekordbox' } | null;
	/** Cues came back over a variable-tempo grid, which can't be pinned. */
	notPinned: boolean;
	/** The player's whole version had no single-tempo grid under it: drop your grid edit. */
	clearGrid?: boolean;
}

const round1 = (x: number) => Math.round(x * 10) / 10;
const fileRef = (db: Database, fileId: string) => db.prepare(`SELECT id, fingerprint FROM audio_file WHERE id = ?`).get(fileId) as { id: string; fingerprint: string | null } | null;

/**
 * What saving this track's player version means, in Booth's form. Reads only. Call for case 'player' with no hold,
 * or with `whole` for a player pick on the choose screen: then the stick's whole version (all its cues, its grid)
 * replaces yours, whatever changed, and no fingerprint is needed.
 */
export function playerVersion(db: Database, t: ReadBackTrack, lib: { trackId: string; path: string }, recordKey: string, opts: { whole?: boolean } = {}): BroughtBack {
	const whole = !!opts.whole;
	if (!whole && !t.wrote) throw new Error(`no fingerprint to bring ${t.fileId} back against`);
	const shift = shiftOf(db, t.fileId, lib.path);
	const f = fileRef(db, t.fileId);
	const edit = f ? gridEditFor(db, f) : null;

	let cues: DeckCue[] | null = null;
	if (whole || !sameAnalysis({ cues: t.stick.cues, grid: null }, { cues: t.wrote!.cues, grid: null })) {
		// What Booth puts out now, on the stick's clock: a cue the player left alone keeps its exact colour
		// (green and no colour share code 0 on the stick, so the code alone can't say which).
		const out = stickCues(db, t.fileId, lib.trackId, lib.path).cues;
		cues = t.stick.cues.map((c): DeckCue => {
			let rgb: DeckCue['rgb'] = null;
			if (c.num >= 0) {
				const same = out.find((o) => o.num === c.num && Math.abs(o.start * 1000 - c.ms) <= 1);
				if (same && hotColourCode(same) === c.colour) rgb = same.rgb ?? null;
				else if (c.colour) rgb = HOT_CUE_PALETTE.find((p) => p.code === c.colour)?.rgb ?? null;
			}
			return {
				num: c.num,
				ms: round1(Math.max(0, c.ms - shift)),
				name: c.name,
				rgb,
				...(c.endMs !== null ? { end: round1(Math.max(0, c.endMs - shift)) } : {}),
			};
		});
	}

	let grid: BroughtBack['grid'] = null;
	const g = t.stick.grid;
	const gridMoved = whole || !samePlayerView({ cues: [], grid: g }, { cues: [], grid: t.wrote!.grid });
	if (g && !g.variable && (gridMoved || (cues && !edit))) {
		const spec = normalize(g.firstBeatMs + g.offsetMs - shift, g.firstBeatInBar, g.tempoCenti);
		const base = edit && edit.base !== 'none' ? edit.base : recordKey.startsWith('rekordbox:') ? 'rekordbox' : 'booth';
		if (validSpec(spec)) grid = { spec, kind: g.offsetMs === 0 ? 'confirmed' : 'edited', base };
	}
	if (whole) return { fileId: t.fileId, cues, grid, notPinned: !!g?.variable, ...(!grid && edit ? { clearGrid: true } : {}) };
	return { fileId: t.fileId, cues, grid, notPinned: !!cues && !edit && !!g?.variable };
}

/** Saves every one in one transaction; returns the tracks whose managed copies need their tags rewritten. */
export function saveBroughtBack(db: Database, all: BroughtBack[]): string[] {
	const tracks = new Set<string>();
	db.transaction(() => {
		for (const b of all) {
			const f = fileRef(db, b.fileId);
			if (!f) throw new Error(`no library file ${b.fileId}`);
			if (b.cues) saveBoothCues(db, f, b.cues, 'player');
			if (b.grid) saveGridEdit(db, f, b.grid.spec, b.grid.kind, b.grid.base);
			else if (b.clearGrid) clearGridEdit(db, f);
			if (b.cues || b.grid || b.clearGrid) for (const id of tracksPlaying(db, b.fileId)) tracks.add(id);
		}
	})();
	return [...tracks];
}
