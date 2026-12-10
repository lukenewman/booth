/** Every time here is in ms on the decoded-audio clock, which is what the audio element plays (see docs/CONTEXT.md, 'Track deck': the clocks). */
import type { GridComparison } from './compareGrids';
import type { Prep } from './prep';

export interface DeckGrid {
	periodMs: number;
	/** The first beat at or after zero. */
	firstBeatMs: number;
	/** 1–4: that beat's place in its bar (1 = a bar line). */
	firstBeatInBar: number;
	/** To two decimals, as shown. */
	bpm: number;
	/** The tempo in hundredths of a BPM, what a stick carries. */
	tempoCenti: number;
	source: 'booth' | 'rekordbox' | 'edit';
}

/** A grid as an edit stores it: tempo in hundredths of a BPM, first beat at or after zero on the decoded-audio clock. */
export interface GridSpec { tempoCenti: number; firstBeatMs: number; firstBeatInBar: number }
export type GridEditKind = 'edited' | 'confirmed';

export interface DeckCue {
	ms: number;
	/** 0–7 hot cues A–H, -1 memory. */
	num: number;
	name: string;
	rgb: [number, number, number] | null;
	/** Loop end (rekordbox's loops, kept as they are; Booth doesn't make or resize loops). */
	end?: number;
}

export type DeckStatus = 'ok' | 'no_pulse' | 'no_grid' | 'mix' | 'failed' | 'pending' | 'missing' | 'no_file';

export interface DeckTrack {
	trackId: string;
	fileId: string | null;
	durationMs: number | null;
	status: DeckStatus;
	grid: DeckGrid | null;
	cues: DeckCue[];
	/** player: brought back from a player's edit on a Booth stick (counts as yours). */
	cueSource: 'booth' | 'player' | 'rekordbox' | null;
	/** Null until the file has stored waveforms. Changes when the analysis does, so it can be cached forever. */
	waveformUrl: string | null;
	/** The grid without your edit: what "↺" goes back to (Booth's or rekordbox's, per the setting). */
	base: DeckGrid | null;
	edit: GridEditKind | null;
	/** Whose grid your edit started from (or, for a pick in compare mode, which grid you picked); null without an edit. */
	editBase: 'booth' | 'rekordbox' | null;
	/** How well Booth's beats fit its grid, 0–1; null until the file is analysed at version 2. */
	confidence: number | null;
	gridUnsure: boolean;
	/** Grid editing is on: the file is reachable, analysed (not pending) and has a waveform to line up against. */
	editable: boolean;
	/** Gig-readiness by the shared rule; null when there's no audio file. */
	prep: Prep | null;
	/** Present whenever the track has a rekordbox grid. Both are clock-1 fixed grids; booth is null until analysed. */
	candidates: { booth: DeckGrid | null; rekordbox: DeckGrid; variableTempo: boolean; comparison: GridComparison | null } | null;
}
