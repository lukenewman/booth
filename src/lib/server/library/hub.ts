import type { Database } from 'bun:sqlite';
import { folderStatus } from './folders';
import { lastRekordboxImport } from './rekordbox';
import { tildePath } from '../sources/local/music_library';
import { ATTENTION_ORDER, type AttentionKind, type AttentionRow, type HubSummary } from '$lib/hub';

const count = (db: Database, sql: string, ...params: string[]): number => (db.prepare(sql).get(...params) as { n: number }).n;

/** The same last import the rekordbox panel shows, so the two agree (before the first import on request, the last sync that read the export). */
function rekordboxImportedAt(db: Database): string | null {
  const last = lastRekordboxImport(db);
  return last && !('error' in last) ? last.at : null;
}

/** What the Your library page needs that no other endpoint answers: which sources are connected, open findings per kind, how far moving files has got. */
export function libraryHub(
  db: Database,
  settings: { itunesXml: string | null; rekordboxXml: string | null; discogsToken: boolean; bandcampUser: string | null },
): HubSummary {
  const synced = (source: string) => (db.prepare(`SELECT last_synced_at AS at FROM source_state WHERE source = ?`).get(source) as { at: string | null } | null)?.at ?? null;
  const folders = folderStatus(db).map((f) => ({ id: f.id, path: tildePath(f.path), online: f.online }));
  const appleMusic = !!settings.itunesXml;
  const rekordbox = !!settings.rekordboxXml;
  const bandcamp = !!settings.bandcampUser;

  // Duplicates and failed takeovers count per finding; missing and unsupported per distinct file (a file can sit in two findings).
  const perFinding = db.prepare(`SELECT kind, COUNT(*) AS n FROM finding WHERE state = 'open' AND kind IN ('duplicate', 'takeover') GROUP BY kind`).all() as { kind: AttentionKind; n: number }[];
  const perFile = db
    .prepare(`SELECT f.kind, COUNT(DISTINCT j.value) AS n FROM finding f, json_each(f.file_ids) j WHERE f.state = 'open' AND f.kind IN ('missing', 'unsupported') GROUP BY f.kind`)
    .all() as { kind: AttentionKind; n: number }[];
  const byKind = new Map([...perFinding, ...perFile].map((r) => [r.kind, r.n]));
  const attention: AttentionRow[] = ATTENTION_ORDER.filter((k) => (byKind.get(k) ?? 0) > 0).map((k) => ({ kind: k, count: byKind.get(k)! }));

  const localTracks = `FROM track t JOIN source_link sl ON sl.source = 'local' AND sl.entity_kind = 'track' AND sl.entity_id = t.id`;
  const files = {
    releases: count(db, `SELECT COUNT(DISTINCT t.release_id) AS n ${localTracks} WHERE t.release_id IS NOT NULL`),
    managed: count(db, `SELECT COUNT(DISTINCT t.release_id) AS n ${localTracks} JOIN audio_file c ON c.id = sl.external_id WHERE t.release_id IS NOT NULL AND c.copy_of IS NOT NULL`),
    handedOver: count(db, `SELECT COUNT(DISTINCT unit) AS n FROM handover_file WHERE place = 'kept' AND complete = 1 AND unit NOT LIKE 'track:%'`),
    keptOriginals: count(db, `SELECT COUNT(*) AS n FROM handover_file WHERE place = 'kept'`),
  };

  return {
    sources: {
      appleMusic,
      rekordbox,
      discogs: { connected: settings.discogsToken, lastSyncedAt: synced('discogs') },
      bandcamp,
      folders,
      localLastSyncedAt: synced('local'),
      rekordboxImportedAt: synced('rekordbox') ?? rekordboxImportedAt(db),
      anyConnected: appleMusic || rekordbox || bandcamp || settings.discogsToken || folders.length > 0,
    },
    attention,
    files,
    hasLibrary: count(db, `SELECT (EXISTS (SELECT 1 FROM release) OR EXISTS (SELECT 1 FROM track)) AS n`) > 0,
  };
}
