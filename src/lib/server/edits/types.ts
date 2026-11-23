import type { SmartRule } from '$lib/smartRule';

/**
 * Booth Cloud edits: a statement of what a person did, where, and when, so any
 * device can apply it later and reach the same answer. Every hand-made edit on
 * the desktop goes through these too, so a phone edit applied on the laptop
 * runs the same code.
 *
 * Every row an edit creates uses an id chosen by the device where it was made
 * (playlist, Unsorted section, section, entry). That is what lets a later edit
 * on another device refer to it. Crate rows are addressed by (playlist,
 * release), which the schema keeps unique.
 */

/** Where an edit was made. Later: a device name. */
export type Origin = 'desktop' | 'phone' | 'web' | (string & {});

export type AnnotationEdit =
  | { type: 'track.star'; trackId: string; starred: boolean }
  | { type: 'track.note'; trackId: string; note: string | null }
  | { type: 'track.bpm'; trackId: string; bpm: number | null }
  | { type: 'release.vet'; releaseId: string; vetted: boolean }
  | { type: 'release.tags'; releaseId: string; tags: { genres: string[]; styles: string[] } | null }
  | { type: 'style.color'; style: string; slot: number };

export type PlaylistEdit =
  | { type: 'playlist.create'; playlistId: string; unsortedId: string; name: string; targetMinutes: number | null; rule: SmartRule | null }
  | { type: 'playlist.rename'; playlistId: string; name: string }
  | { type: 'playlist.delete'; playlistId: string }
  | { type: 'playlist.target'; playlistId: string; minutes: number | null }
  | { type: 'playlist.vinylOnly'; playlistId: string; on: boolean }
  | { type: 'playlist.rule'; playlistId: string; rule: SmartRule }
  | { type: 'section.add'; playlistId: string; sectionId: string; name: string }
  | { type: 'section.rename'; playlistId: string; sectionId: string; name: string }
  | { type: 'section.delete'; playlistId: string; sectionId: string }
  | { type: 'section.order'; playlistId: string; sectionIds: string[] }
  | { type: 'entry.add'; playlistId: string; entryId: string; trackId: string; sectionId: string | null }
  | { type: 'entry.remove'; playlistId: string; entryId: string }
  | { type: 'entry.move'; playlistId: string; entryId: string; sectionId: string; index: number }
  /** The Unsorted section's order, as track ids (what the playlist view sends). */
  | { type: 'entry.order'; playlistId: string; trackIds: string[] }
  | { type: 'crate.add'; playlistId: string; releaseId: string }
  | { type: 'crate.remove'; playlistId: string; releaseId: string }
  /** Which folder a playlist sits in; null for the top level. */
  | { type: 'playlist.folder'; playlistId: string; folderId: string | null }
  /** An entry for a track Booth doesn't have (an import): a missing row with these names, reconnected by relink later. */
  | { type: 'entry.addMissing'; playlistId: string; entryId: string; artist: string; title: string; album: string | null; position: string | null };

/** Settling actions that only record a decision. Keep-one and forget touch files and stay desktop-only. */
export const DECISION_SETTLES = ['keep_both', 'leave', 'acknowledge'] as const;
export type FindingEdit = { type: 'finding.settle'; findingId: string; action: (typeof DECISION_SETTLES)[number] };

/** The cloud already changed the Discogs collection; the desktop only needs to sync. */
export type DiscogsEdit = { type: 'discogs.changed'; discogsReleaseId: number; change: 'add' | 'remove' };

export type FolderEdit =
  | { type: 'folder.create'; folderId: string; name: string; parentId: string | null }
  | { type: 'folder.rename'; folderId: string; name: string }
  | { type: 'folder.move'; folderId: string; parentId: string | null }
  | { type: 'folder.delete'; folderId: string };

export type EditBody = AnnotationEdit | PlaylistEdit | FolderEdit | FindingEdit | DiscogsEdit;

export interface EditEntry {
  /** When the edit was made, by the clock of the device where it was made (ISO8601). */
  at: string;
  origin: Origin;
  body: EditBody;
  /** Assigned by the cloud on arrival; absent for an edit applied where it was made. */
  id?: string;
}
