/**
 * What the deck draws for a track: which audio file plays, its grid (Booth's or
 * rekordbox's, by the last rekordbox import's choices, as the shown BPM is chosen) and its cues,
 * all moved onto the audio element's time base. Booth's grid and rekordbox's grid
 * and cues are kept on rekordbox's time base, which runs `shiftMs` later than a
 * browser's (rekordbox keeps the encoder delay browsers drop). Then your edit
 * over either. Edits are on the decoded-audio clock already and are never
 * shifted here.
 */
import type { Database } from 'bun:sqlite';
import { existsSync } from 'node:fs';
import { loadAnalysis } from '../analysis/store';
import { beatsFromStored, GRID_UNSURE_BELOW, rekordboxShiftMs, type StoredGrid } from '../analysis/grid';
import { gridEditFor, playingFile, type PlayingFile } from '../grid/edits';
import { boothCueSetFor } from '../grid/cues';
import { readyMarksFor } from '../grid/ready';
import { readImportChoices, usesRekordboxGrid } from '../grid/rekordboxChoice';
import { prepOf } from '$lib/deck/prep';
import { HOT_CUES, MAX_CUE_NAME } from '$lib/deck/cueEdit';
import { toDeckGrid } from '$lib/deck/gridEdit';
import type { DeckCue, DeckGrid, DeckTrack } from '$lib/deck/types';
import type { Cue } from '../cdj/cues';
import { beatsOfGrid, beatsOfSections, compareGrids, isVariableTempo, type Beat } from '$lib/deck/compareGrids';
import type { GridSection } from '../cdj/rekordbox-xml';

function facet<T>(db: Database, trackId: string, key: string): T | null {
	const row = db.prepare(`SELECT value FROM source_facets WHERE entity_kind = 'track' AND entity_id = ? AND source = 'rekordbox' AND key = ?`).get(trackId, key) as { value: string } | null;
	if (!row) return null;
	try {
		return JSON.parse(row.value) as T;
	} catch {
		return null;
	}
}

/** Files without a stored shift (no grid) still need one for rekordbox's cues; ffprobe once per file. */
const shiftCache = new Map<string, number>();
function shiftFor(file: PlayingFile, stored: number | undefined): number {
	if (stored !== undefined) return stored;
	let s = shiftCache.get(file.id);
	if (s === undefined) {
		s = file.present ? rekordboxShiftMs(file.path) : 0;
		shiftCache.set(file.id, s);
	}
	return s;
}

/** A fixed grid from any beat on it: moved to the first beat at or after zero, bar place carried along. */
function gridFrom(beatMs: number, beatInBar: number, periodMs: number, tempoCenti: number, source: DeckGrid['source']): DeckGrid {
	const k = Math.ceil(-beatMs / periodMs);
	const firstBeatMs = beatMs + k * periodMs;
	const firstBeatInBar = ((((beatInBar - 1 + k) % 4) + 4) % 4) + 1;
	return { periodMs, firstBeatMs, firstBeatInBar, bpm: tempoCenti / 100, tempoCenti, source };
}

type Candidates = NonNullable<DeckTrack['candidates']>;

/** Booth's grid from the stored analysis, on the decoded-audio clock (clock 1). Null until analysed or without a steady beat. */
export function boothCandidate(stored: StoredGrid | null | undefined, durationMs: number | null): DeckGrid | null {
	if (!stored || !durationMs) return null;
	const beats = beatsFromStored(stored, durationMs);
	if (!beats.length) return null;
	return gridFrom(beats[0].timeMs - stored.shiftMs, beats[0].beatInBar, 6_000_000 / beats[0].tempoCenti, beats[0].tempoCenti, 'booth');
}

/** rekordbox's first section as a grid on clock 1 (its shift taken off). */
export function rekordboxCandidate(sections: GridSection[], shiftMs: number): DeckGrid {
	const s = sections[0];
	return gridFrom(s.start * 1000 - shiftMs, s.beat, 60000 / s.bpm, Math.round(s.bpm * 100), 'rekordbox');
}

/**
 * Booth's and rekordbox's grids for one track as clock-1 candidates, and how they differ. Booth's beats come
 * from the stored analysis, rekordbox's from ALL its sections minus the file's shift. Sections are sorted first; none gives null. Pure given its inputs.
 */
export function gridCandidates(stored: StoredGrid | null | undefined, sections: GridSection[], shiftMs: number, durationMs: number | null): Candidates | null {
	const booth = boothCandidate(stored, durationMs);
	if (!sections.length) return null;
	const sorted = [...sections].sort((x, y) => x.start - y.start);
	const rekordbox = rekordboxCandidate(sorted, shiftMs);
	const secs = sorted.map((s) => ({ startMs: s.start * 1000 - shiftMs, bpm: s.bpm, beatInBar: s.beat }));
	let comparison: Candidates['comparison'] = null;
	if (booth && durationMs) {
		const rbBeats: Beat[] = beatsOfSections(secs, durationMs).filter((b) => b.ms >= 0);
		comparison = compareGrids(beatsOfGrid(booth, durationMs), booth.bpm, rbBeats, sorted[0].bpm);
	}
	return { booth, rekordbox, variableTempo: isVariableTempo(secs), comparison };
}

export function deckTrack(db: Database, trackId: string, fileId?: string): DeckTrack | null {
	const track = db.prepare(`SELECT id, duration_ms FROM track WHERE id = ?`).get(trackId) as { id: string; duration_ms: number | null } | null;
	if (!track) return null;
	const file = playingFile(db, trackId, fileId);
	const empty: DeckTrack = {
		trackId, fileId: file?.id ?? null, durationMs: track.duration_ms, status: 'no_file', grid: null, cues: [], cueSource: null, waveformUrl: null,
		base: null, edit: null, editBase: null, confidence: null, gridUnsure: false, editable: false, prep: null, candidates: null,
	};
	if (!file) return empty;

	const a = loadAnalysis(db, file.id, { waveforms: false });
	// Only rekordbox's grid and cues need this; ffprobe when there's no stored shift, so not for every open.
	const shift = () => shiftFor(file, a?.shiftMs ?? undefined);
	const out: DeckTrack = {
		...empty,
		durationMs: a?.durationMs ?? track.duration_ms,
		// `present` only changes on a library sync; an unplugged drive shows up here first.
		status: !file.present || !existsSync(file.path) ? 'missing' : a ? a.status : 'pending',
	};
	const analysedAt = a ? (db.prepare(`SELECT analysed_at, has_waveform FROM file_analysis WHERE file_id = ?`).get(file.id) as { analysed_at: string; has_waveform: number }) : null;
	if (analysedAt?.has_waveform) out.waveformUrl = `/api/deck/waveform/${encodeURIComponent(file.id)}?v=${encodeURIComponent(analysedAt.analysed_at)}`;

	const rbGrid = facet<GridSection[]>(db, trackId, 'grid');
	if (rbGrid?.length) out.candidates = gridCandidates(a?.grid, rbGrid, shift(), out.durationMs);
	const hasRbCues = !!db.prepare(`SELECT 1 FROM source_facets WHERE entity_kind = 'track' AND entity_id = ? AND source = 'rekordbox' AND key = 'cues'`).get(trackId);
	if (out.candidates && usesRekordboxGrid(readImportChoices(db), !!rbGrid?.length, hasRbCues)) out.base = out.candidates.rekordbox;
	else out.base = out.candidates ? out.candidates.booth : boothCandidate(a?.grid, out.durationMs);
	const edit = gridEditFor(db, file);
	out.edit = edit?.kind ?? null;
	out.editBase = edit && edit.base !== 'none' ? edit.base : null;
	out.grid = edit ? toDeckGrid(edit, 'edit') : out.base;
	out.confidence = a?.confidence ?? null;
	out.gridUnsure = out.grid?.source === 'booth' && out.confidence !== null && out.confidence < GRID_UNSURE_BELOW;
	out.editable = (out.status === 'ok' || out.status === 'no_pulse' || out.status === 'no_grid') && out.waveformUrl !== null;

	// Booth's set wins from the first edit (even empty); it's on the decoded-audio clock already.
	const mine = boothCueSetFor(db, file);
	if (mine) {
		out.cueSource = 'booth';
		out.cues = mine;
	} else {
		const cues = facet<Cue[]>(db, trackId, 'cues');
		if (cues?.length) {
			out.cueSource = 'rekordbox';
			const sh = shift();
			// Shown as Booth would store them, so the first edit's copy-over is a valid set that matches the screen:
			// times to 0.1 ms, memory cues without colour (the players draw none), names cut to Booth's length,
			// pads past H left out, loops keeping their end.
			const r = (x: number) => Math.round(x * 10) / 10;
			out.cues = cues.filter((c) => c.num < HOT_CUES).map((c): DeckCue => ({
				ms: r(c.start * 1000 - sh),
				num: c.num,
				name: (c.name ?? '').slice(0, MAX_CUE_NAME),
				rgb: c.num < 0 ? null : c.colour ? [c.colour[1], c.colour[2], c.colour[3]] : (c.rgb ?? null),
				...(c.end !== undefined && c.end > c.start ? { end: r(c.end * 1000 - sh) } : {}),
			}));
		}
	}
	out.prep = prepOf({
		analysing: !a,
		gridSource: out.grid?.source ?? null,
		confidence: out.confidence,
		cueCount: out.cues.length,
		marked: readyMarksFor(db, [file]).has(file.id),
	});
	return out;
}
