import type { Database } from 'bun:sqlite';
import { unitFilter } from '../takeover/engine';

/**
 * Where a release's hand-over stands, including tracks a hand-back still has to point Music.app home for. rekordbox is relocated by the user, so
 * its state comes from the last rekordbox import: 'none' when rekordbox has
 * none of the release's tracks, 'waiting' while any still lists another path
 * than Booth's copy, 'done' when all list the copies.
 */
export function handoverState(db: Database, unit: string): { handedOver: boolean; at: string | null; files: number; musicPending: number; rekordbox: 'none' | 'waiting' | 'done'; rekordboxWaiting: number } {
  const h = db.prepare(`SELECT COUNT(*) AS n, MIN(handed_over_at) AS at FROM handover_file WHERE unit = ? AND place = 'kept' AND complete = 1`).get(unit) as { n: number; at: string | null };
  // Tracks whose originals are home but which Music.app may still play from Booth's copies: a hand-back to finish.
  const musicPending = (db.prepare(`SELECT COUNT(*) AS n FROM handover_file WHERE unit = ? AND place = 'home' AND music_on_copy = 1`).get(unit) as { n: number }).n;
  const [where, param] = unitFilter(unit);
  const rb = db
    .prepare(
      `SELECT f.path AS copy, sf.value AS location FROM track t
         JOIN source_link sl ON sl.source = 'local' AND sl.entity_kind = 'track' AND sl.entity_id = t.id
         JOIN audio_file f ON f.id = sl.external_id
         JOIN source_facets sf ON sf.entity_kind = 'track' AND sf.entity_id = t.id AND sf.source = 'rekordbox' AND sf.key = 'location'
        WHERE ${where}`,
    )
    .all(param) as { copy: string; location: string }[];
  const waiting = rb.filter((r) => (JSON.parse(r.location) as string).normalize('NFC') !== r.copy.normalize('NFC')).length;
  return { handedOver: h.n > 0, at: h.at, files: h.n, musicPending, rekordbox: !rb.length ? 'none' : waiting ? 'waiting' : 'done', rekordboxWaiting: waiting };
}
