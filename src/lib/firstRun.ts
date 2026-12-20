// The first run's rules (BOO-251): what each connected source is doing and when Continue opens. Shared by server and page, so no server imports.
import type { NavValue } from './nav';

/** The first-visit notes, in the order someone would meet them. */
export const NOTE_KEYS = ['gig', 'stick', 'settings', 'intake'] as const;
export type NoteKey = (typeof NOTE_KEYS)[number];
export type SourceChoice = 'itunes' | 'rekordbox' | 'folder' | 'discogs';
export type ArrivalState = 'working' | 'done' | 'empty' | 'offline' | 'failed';

export interface ArrivingSource {
  id: string;
  kind: SourceChoice;
  name: string;
  state: ArrivalState;
  /** Tracks from iTunes or rekordbox, files in a folder, releases from Discogs. */
  items: number;
  /** Why the last sync or import failed, while it stands. */
  problem: string | null;
}

export interface FirstRunView {
  step: 'question' | 'coming-in' | 'done';
  releases: number;
  tracks: number;
  sources: ArrivingSource[];
  canContinue: boolean;
  /** Notes still to show. Always empty for someone set up before this shipped. */
  notes: NoteKey[];
  /** Whether to share usage numbers (BOO-243) was never answered, and they're past the source question. */
  askUsage: boolean;
}

export interface ArrivalInput {
  syncing: boolean;
  /** The newest sync that finished; one Booth quit in the middle of doesn't count. */
  lastRun: { error: string | null } | null;
  /** Whether a sync has looked at it: false for a folder added since the last one. */
  read: boolean;
  online: boolean | null;
  items: number;
}

export function arrivalState(i: ArrivalInput): ArrivalState {
  if (!i.lastRun) return 'working';
  // iTunes and every folder share one sync: adding a folder mustn't make the ones already in look unfinished.
  const alreadyIn = i.lastRun.error === null && i.read && i.items > 0;
  if (i.syncing && !alreadyIn) return 'working';
  if (i.lastRun.error !== null) return 'failed';
  if (!i.read) return 'working';
  if (i.online === false) return 'offline';
  return i.items === 0 ? 'empty' : 'done';
}

/** Open once anything is in, or any source has finished, even empty or failed: nobody gets stuck. */
export function canContinue(v: Pick<FirstRunView, 'releases' | 'tracks' | 'sources'>): boolean {
  return v.releases > 0 || v.tracks > 0 || v.sources.some((s) => s.state !== 'working');
}

export const stillArriving = (v: Pick<FirstRunView, 'sources'> | null) => !!v?.sources.some((s) => s.state === 'working');

/**
 * Whether a newer view means Browse is out of date: releases landed, or a source that was working
 * stopped. Not tracks alone: Discogs adds tracklists one record at a time, for many minutes.
 */
export function broughtIn(was: FirstRunView | null, now: FirstRunView): boolean {
  if (!was) return false;
  if (was.releases !== now.releases) return true;
  const working = new Set(was.sources.filter((s) => s.state === 'working').map((s) => s.id));
  return now.sources.some((s) => s.state !== 'working' && working.has(s.id));
}

/** The note for a place in the app, if it has one. Browse, Untagged and plain playlists don't. */
export function noteFor(nav: NavValue, isGig: boolean): NoteKey | null {
  if (nav.section === 'hub') return 'settings';
  if (nav.section === 'stick') return 'stick';
  if (nav.section === 'playlist') return isGig ? 'gig' : null;
  return nav.section === 'library' && nav.item === 'unvetted' ? 'intake' : null;
}
