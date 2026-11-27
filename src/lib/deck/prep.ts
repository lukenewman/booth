/**
 * Is a track gig-ready? Its grid is trusted (yours, rekordbox's, or Booth's with
 * enough confidence) and it has at least one cue; or you marked it ready. Shared
 * by the server (track rows, the deck) and the deck store (after a local edit).
 */
import type { DeckTrack } from './types';

/** Below this confidence Booth's grid says "grid unsure" (calibrated 2026-11-27, see docs/CONTEXT.md). */
export const GRID_UNSURE_BELOW = 0.35;

export interface PrepFacts {
	/** The file isn't analysed yet. */
	analysing: boolean;
	/** Whose grid is shown, or none. */
	gridSource: 'edit' | 'booth' | 'rekordbox' | null;
	confidence: number | null;
	cueCount: number;
	marked: boolean;
}

export interface Prep { ready: boolean; marked: boolean; analysing: boolean; gridUnsure: boolean; noGrid: boolean; noCues: boolean }

export function prepOf(f: PrepFacts): Prep {
	const gridUnsure = f.gridSource === 'booth' && f.confidence !== null && f.confidence < GRID_UNSURE_BELOW;
	const noGrid = f.gridSource === null && !f.analysing;
	const noCues = f.cueCount === 0;
	return { ready: f.marked || (!f.analysing && !gridUnsure && !noGrid && !noCues), marked: f.marked, analysing: f.analysing, gridUnsure, noGrid, noCues };
}

/** In "needs prep": has a file and isn't ready. */
export const needsPrep = (p: Prep | null | undefined): boolean => !!p && !p.ready;

/** What's missing, for the deck header and row tooltips. */
export function prepSummary(p: Prep): string {
	if (p.marked) return 'Marked ready';
	if (p.ready) return 'Ready';
	return [p.analysing && 'Analysing…', p.noGrid && 'No grid', p.gridUnsure && 'Grid unsure', p.noCues && 'No cues'].filter(Boolean).join(' · ');
}

/** After a local edit in the deck: the same rule over what the deck now shows. */
export function refreshPrep(t: DeckTrack): Prep | null {
	if (!t.prep) return null;
	return prepOf({ analysing: t.prep.analysing, gridSource: t.grid?.source ?? null, confidence: t.confidence, cueCount: t.cues.length, marked: t.prep.marked });
}
