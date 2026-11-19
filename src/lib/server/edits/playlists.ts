import type { Database } from 'bun:sqlite';
import type { JournalMeta } from '$lib/server/backup/journal';
import { refused, type ApplyDeps, type ApplyResult } from './result';
import type { PlaylistEdit } from './types';

/** Playlist edits. Task 6 and Task 7 of the groundwork plan fill this in. */
export function applyPlaylist(_db: Database, body: PlaylistEdit, _meta: Required<JournalMeta>, _deps: ApplyDeps): ApplyResult {
  return refused(`${body.type} is not supported yet`, 400);
}
