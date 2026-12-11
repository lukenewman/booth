/**
 * BPM display helpers, shared by client and server.
 *
 * The server-side resolver (`$lib/server/library/bpm`) imports `bun:sqlite`, so
 * anything a Svelte component needs has to live here instead.
 */
import { pitchToRate, type PitchRange } from './pitch';

/** Where a BPM reading came from. Mirrors the server resolver's providers. */
export type BpmProvider = 'edit' | 'booth' | 'rekordbox' | 'analysis' | 'tag' | 'tapped';

export interface ResolvedBpm {
  value: number;
  provider: BpmProvider;
}

/** Within this of a whole number, a tempo is shown as the whole number (BOO-317). */
export const WHOLE_BPM_MARGIN = 0.05;

/**
 * Display form. A tempo within a twentieth of a whole number is that number:
 * 124.98 and 127.01 are 125 and 127 to a DJ, and "125.0" is noise. Otherwise
 * the tenth, which is what DJs read off a fractional tempo. The exact tempo
 * stays in the grid and on the stick; the deck's BPM field shows it.
 */
export function formatBpm(value: number): string {
  const whole = Math.round(value);
  return Math.abs(value - whole) < WHOLE_BPM_MARGIN + 1e-9 ? String(whole) : value.toFixed(1);
}

/** The tempo a track is actually playing at under a given pitch. */
export function pitchedBpm(base: number, pitchPercent: number): number {
  return base * pitchToRate(pitchPercent);
}

/**
 * The tempo range a fader can reach from a resting BPM — the "what can I mix
 * this with" question the readout exists to answer.
 */
export function bpmRange(base: number, range: PitchRange): { min: number; max: number } {
  return { min: base * pitchToRate(-range), max: base * pitchToRate(range) };
}

/** "117.8–138.2", with an en dash because it is a range, not a subtraction. */
export function formatBpmRange(base: number, range: PitchRange): string {
  const { min, max } = bpmRange(base, range);
  return `${min.toFixed(1)}–${max.toFixed(1)}`;
}

/** Human label for provenance, shown where there is room to explain a number. */
export function bpmProviderLabel(provider: BpmProvider): string {
  switch (provider) {
    case 'edit':
      return 'from your grid';
    case 'booth':
      return "from Booth's analysis";
    case 'rekordbox':
      return 'from rekordbox';
    case 'analysis':
      return 'estimated';
    case 'tag':
      return 'from file tag';
    case 'tapped':
      return 'tapped by ear';
  }
}
