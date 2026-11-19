/**
 * Shared fixture for the edit verify scripts: an in-memory library with one
 * release of three tracks, and ApplyDeps that record what they were asked to
 * do instead of touching the history logs, files or Discogs.
 */
import { Database } from 'bun:sqlite';
import { ulid } from 'ulid';
import { runMigrations } from '../src/lib/server/db/migrate';
import type { ApplyDeps } from '../src/lib/server/edits/apply';
import type { EditBody, EditEntry } from '../src/lib/server/edits/types';

export interface DepsLog {
  journal: { kind: string; id: string; body: unknown; origin: string; at: string }[];
  ownedTracks: string[][];
  ownedReleases: string[];
  discogsSyncs: number;
}

export function makeFixture() {
  const db = new Database(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  runMigrations(db);
  const artist = ulid();
  db.prepare(`INSERT INTO artist (id, name) VALUES (?, 'Artist')`).run(artist);
  const release = ulid();
  db.prepare(`INSERT INTO release (id, title, artist_id, year) VALUES (?, 'LP', ?, 2001)`).run(release, artist);
  const tracks = ['A1', 'A2', 'B1'].map((pos) => {
    const id = ulid();
    db.prepare(`INSERT INTO track (id, title, artist_id, album, release_id, position, duration_ms) VALUES (?, ?, ?, 'LP', ?, ?, 300000)`)
      .run(id, `${pos} tune`, artist, release, pos);
    return id;
  });

  const log: DepsLog = { journal: [], ownedTracks: [], ownedReleases: [], discogsSyncs: 0 };
  const deps: ApplyDeps & { log: DepsLog } = {
    localOrigin: 'desktop',
    journal: {
      annotation: (_db, kind, id, action, value, meta) => log.journal.push({ kind, id, body: { action, value }, origin: meta.origin, at: meta.at }),
      styleColor: (style, slot, meta) => log.journal.push({ kind: 'style', id: style, body: { action: 'color', slot }, origin: meta.origin, at: meta.at }),
      playlist: (_db, playlistId, body, meta) => log.journal.push({ kind: 'playlist', id: playlistId, body, origin: meta.origin, at: meta.at }),
    },
    ownedWrites: {
      tracks: (_db, ids) => log.ownedTracks.push(ids),
      release: (_db, id) => log.ownedReleases.push(id),
    },
    requestDiscogsSync: () => { log.discogsSyncs++; },
    log,
  };

  const base = Date.parse('2026-11-18T10:00:00.000Z');
  const at = (n: number) => new Date(base + n * 1000).toISOString();
  const entry = (body: EditBody, when: string, origin = 'phone'): EditEntry => ({ at: when, origin, body });
  const rowCounts = () => ({
    tracks: (db.prepare(`SELECT COUNT(*) AS n FROM track`).get() as { n: number }).n,
    releases: (db.prepare(`SELECT COUNT(*) AS n FROM release`).get() as { n: number }).n,
  });
  return { db, artist, release, tracks, deps, at, entry, rowCounts };
}
