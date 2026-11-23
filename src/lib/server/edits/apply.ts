import type { Database } from 'bun:sqlite';
import { applyAnnotation } from './annotations';
import { applyFinding } from './findings';
import { applyFolder } from './folders';
import { applyPlaylist } from './playlists';
import { factKey, factStamp, isNewer, recordFact, sweptFactKeys } from './facts';
import { applied, refused, type ApplyDeps, type ApplyResult } from './result';
import type { EditEntry } from './types';

export type { ApplyDeps, ApplyResult, ApplyStatus, JournalSink } from './result';

/**
 * One way in for every hand-made edit, wherever it was made. The desktop
 * routes call this with origin 'desktop'; edits from the phone arrive later
 * with origin 'phone' and run the same code, so the history logs and managed
 * files can't tell the difference except by origin.
 */
export function applyEdit(db: Database, entry: EditEntry, deps: ApplyDeps): ApplyResult {
  // One canonical form of the time, so string comparison of stamps is time order
  // whatever offset or precision the device wrote.
  const ms = Date.parse(entry.at);
  if (Number.isNaN(ms)) return refused('invalid time', 400);
  const body = entry.body;
  if (body.type === 'discogs.changed') {
    // No competing fact, and the sync runs on its own: outside the transaction.
    deps.requestDiscogsSync(db);
    return { ...applied(), at: new Date(ms).toISOString() };
  }

  // The domain write and its fact stamp land together or not at all.
  return db.transaction((): ApplyResult => {
    const key = factKey(body);
    const keys = key ? [key, ...sweptFactKeys(db, body)] : [];
    const stored = keys.map((k) => factStamp(db, k));
    let at = new Date(ms).toISOString();
    if (entry.origin === deps.localOrigin) {
      // The person just did this here, so it applies. Stamp it just after the
      // latest known change it overrides (a fast phone clock can be ahead), so
      // it wins by the same rule on the cloud too, not only here.
      const latest = Math.max(-Infinity, ...stored.map((s) => (s ? Date.parse(s.at) : -Infinity)));
      if (latest + 1 > ms) at = new Date(latest + 1).toISOString();
    } else {
      const incoming = { at, origin: entry.origin };
      if (key && !isNewer(incoming, stored[0])) return { status: 'stale' };
      if (stored.slice(1).some((s) => s && isNewer(s, incoming))) {
        return { status: 'stale', reason: 'a newer edit to a track it would move or remove' };
      }
    }
    const meta = { at, origin: entry.origin };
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
      case 'folder.create':
      case 'folder.rename':
      case 'folder.move':
      case 'folder.delete':
        result = applyFolder(db, body, meta, deps);
        break;
      default:
        result = applyPlaylist(db, body, meta, deps);
    }
    if (result.status !== 'applied') return result;
    if (key) recordFact(db, key, meta);
    return { ...result, at };
  })();
}
