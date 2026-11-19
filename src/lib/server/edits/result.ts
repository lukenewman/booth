import type { Database } from 'bun:sqlite';
import type { AnnotationEvent, JournalMeta } from '$lib/server/backup/journal';
import type { PlaylistEventBody } from '$lib/server/backup/playlistJournal';

/**
 * What applying an edit needs from its surroundings, and what it answers.
 * Disk-touching work (history logs, managed-file writes, a Discogs sync) is
 * injected, so the edit modules stay importable by Booth Cloud, which has no
 * disk (checked by scripts/verify-cloud-safe-imports.ts).
 */

export interface JournalSink {
  annotation(db: Database, kind: 'track' | 'release', id: string, action: AnnotationEvent['action'], value: string | null, meta: Required<JournalMeta>): void;
  styleColor(style: string, slot: number | null, meta: Required<JournalMeta>): void;
  playlist(db: Database, playlistId: string, body: PlaylistEventBody, meta: Required<JournalMeta>): void;
}

export interface ApplyDeps {
  /** Edits from this origin always apply: the person just made them here. */
  localOrigin: string;
  journal: JournalSink;
  ownedWrites: { tracks(db: Database, trackIds: string[]): void; release(db: Database, releaseId: string): void };
  requestDiscogsSync(db: Database): void;
}

export type ApplyStatus = 'applied' | 'stale' | 'missing' | 'refused';

export interface ApplyResult {
  status: ApplyStatus;
  /** Why, for missing and refused; shown to the person or logged. */
  reason?: string;
  /** HTTP status the desktop route answers a refusal with. */
  code?: 400 | 409;
  /** What the matching desktop route returns. */
  data?: unknown;
  /**
   * The time the edit was applied and recorded at, for an applied edit. A
   * laptop edit can be stamped later than its own clock said (see applyEdit);
   * this is the time to send on, so the cloud judges the same edit.
   */
  at?: string;
}

export const applied = (data?: unknown): ApplyResult => ({ status: 'applied', data });
export const missing = (reason: string): ApplyResult => ({ status: 'missing', reason });
export const refused = (reason: string, code: 400 | 409 = 400): ApplyResult => ({ status: 'refused', reason, code });
