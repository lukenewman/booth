import type { Database } from 'bun:sqlite';
import { applyAnnotation } from './annotations';
import { applyFinding } from './findings';
import { applyPlaylist } from './playlists';
import { factKey, factStamp, isNewer, recordFact } from './facts';
import { applied, type ApplyDeps, type ApplyResult } from './result';
import type { EditEntry } from './types';

export type { ApplyDeps, ApplyResult, ApplyStatus, JournalSink } from './result';

/**
 * One way in for every hand-made edit, wherever it was made. The desktop
 * routes call this with origin 'desktop'; edits from the phone arrive later
 * with origin 'phone' and run the same code, so the history logs and managed
 * files can't tell the difference except by origin.
 */
export function applyEdit(db: Database, entry: EditEntry, deps: ApplyDeps): ApplyResult {
  const key = factKey(entry.body);
  const stamp = { at: entry.at, origin: entry.origin };
  if (key && entry.origin !== deps.localOrigin && !isNewer(stamp, factStamp(db, key))) {
    return { status: 'stale' };
  }
  const meta = { at: entry.at, origin: entry.origin };
  const body = entry.body;
  let result: ApplyResult;
  switch (body.type) {
    case 'track.star':
    case 'track.note':
    case 'track.bpm':
    case 'release.vet':
    case 'release.tags':
    case 'style.color':
      result = applyAnnotation(db, body, meta, deps);
      break;
    case 'finding.settle':
      result = applyFinding(db, body);
      break;
    case 'discogs.changed':
      deps.requestDiscogsSync(db);
      result = applied();
      break;
    default:
      result = applyPlaylist(db, body, meta, deps);
  }
  if (result.status === 'applied' && key) recordFact(db, key, stamp);
  return result;
}
