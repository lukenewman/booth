import type { Database } from 'bun:sqlite';
import { ulid } from 'ulid';
import { applyEdit } from '../edits/apply';
import type { ApplyDeps } from '../edits/result';
import type { EditBody } from '../edits/types';
import type { SourcePlaylist } from '../sources/local/musicPlaylists';
import { folderExists } from './playlistFolders';

/**
 * Importing playlists from another app, once. Picked playlists come in as
 * plain Booth playlists (a smart one as the tracks it holds now), inside the
 * folders above them, which are created as needed or reused when imported
 * before and still in Booth. Every change is an edit, so it is journalled like a hand edit. It only ever adds.
 *
 * All or nothing: the edits run in one transaction, and the playlist log
 * lines they produce are held until it commits. An import that fails, or a
 * Booth that's quit mid-import, leaves nothing in the database or the log,
 * so a restore can't bring back a playlist that never arrived. Imports reach
 * the phone with the next full snapshot, not as queued edits: a few thousand
 * entries would flood the outbox.
 */
export class ImportError extends Error {}

export interface ImportSummary { playlists: number; folders: number; tracks: number; missing: number; duplicates: number }

/** Music.app persistent id → Booth track, following a file onto Booth's copy. */
export function musicTrackFor(db: Database): (persistentId: string) => string | null {
  const q = db.prepare(
    `SELECT sl.entity_id FROM catalog_entry ce
       LEFT JOIN audio_file c ON c.copy_of = ce.file_id
       JOIN source_link sl ON sl.source = 'local' AND sl.entity_kind = 'track' AND sl.external_id IN (ce.file_id, c.id)
       -- A link can outlive its track (links have no foreign key): such an entry is missing, not a track.
       JOIN track t ON t.id = sl.entity_id
      WHERE ce.catalog = 'music' AND ce.catalog_id = ? LIMIT 1`,
  );
  return (id) => (q.get(id) as { entity_id: string } | null)?.entity_id ?? null;
}

const recordOf = (db: Database, source: string, sourceId: string) =>
  db.prepare(`SELECT booth_id, imported_at, kind FROM playlist_import WHERE source = ? AND source_id = ?`).get(source, sourceId) as { booth_id: string; imported_at: string; kind: string } | null;

/** What was imported before, and whether it's still in Booth. */
export function importState(db: Database, source: string, items: SourcePlaylist[]): Map<string, { importedAt: string; stillInBooth: boolean }> {
  const out = new Map<string, { importedAt: string; stillInBooth: boolean }>();
  for (const it of items) {
    const r = recordOf(db, source, it.sourceId);
    if (!r) continue;
    const still = r.kind === 'folder' ? folderExists(db, r.booth_id) : !!db.prepare(`SELECT 1 FROM playlist WHERE id = ?`).get(r.booth_id);
    out.set(it.sourceId, { importedAt: r.imported_at, stillInBooth: still });
  }
  return out;
}

export function importPlaylists(db: Database, deps: ApplyDeps, source: string, items: SourcePlaylist[], pick: string[], resolve: (key: string) => string | null): ImportSummary {
  const byId = new Map(items.map((i) => [i.sourceId, i]));
  const summary: ImportSummary = { playlists: 0, folders: 0, tracks: 0, missing: 0, duplicates: 0 };
  const at = new Date().toISOString();
  // Log lines wait for the commit (see above).
  const held: (() => void)[] = [];
  const holding: ApplyDeps = { ...deps, journal: { ...deps.journal, playlist: (...a) => { held.push(() => deps.journal.playlist(...a)); } } };
  const apply = (body: EditBody) => {
    const r = applyEdit(db, { at, origin: 'desktop', body }, holding);
    if (r.status !== 'applied') throw new ImportError(`${body.type}: ${r.reason ?? r.status}`);
    return r;
  };
  const remember = db.prepare(
    `INSERT INTO playlist_import (source, source_id, kind, booth_id) VALUES (?, ?, ?, ?)
     ON CONFLICT (source, source_id) DO UPDATE SET booth_id = excluded.booth_id, kind = excluded.kind, imported_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
  );
  const folders = new Map<string, string>();
  const folderFor = (sourceId: string | null): string | null => {
    if (!sourceId) return null;
    const it = byId.get(sourceId);
    if (!it || it.kind !== 'folder') return null;
    const known = folders.get(sourceId);
    if (known) return known;
    const rec = recordOf(db, source, sourceId);
    if (rec?.kind === 'folder' && folderExists(db, rec.booth_id)) { folders.set(sourceId, rec.booth_id); return rec.booth_id; }
    const parentId = folderFor(it.parentId);
    const folderId = ulid();
    apply({ type: 'folder.create', folderId, name: it.name || 'Untitled folder', parentId });
    remember.run(source, sourceId, 'folder', folderId);
    summary.folders++;
    folders.set(sourceId, folderId);
    return folderId;
  };

  try {
    db.transaction(() => {
      for (const sourceId of pick) {
        const it = byId.get(sourceId);
        if (!it || it.kind === 'folder') continue;
        const folderId = folderFor(it.parentId);
        const playlistId = ulid();
        apply({ type: 'playlist.create', playlistId, unsortedId: ulid(), name: it.name, targetMinutes: null, rule: null });
        if (folderId) apply({ type: 'playlist.folder', playlistId, folderId });
        const seen = new Set<string>();
        for (const e of it.entries) {
          let trackId = resolve(e.key);
          for (const key of e.sameSong ?? []) trackId ??= resolve(key);
          if (trackId && seen.has(trackId)) { summary.duplicates++; continue; }
          if (trackId) {
            seen.add(trackId);
            apply({ type: 'entry.add', playlistId, entryId: ulid(), trackId, sectionId: null });
            summary.tracks++;
          } else {
            apply({ type: 'entry.addMissing', playlistId, entryId: ulid(), artist: e.artist, title: e.title, album: e.album, position: null });
            summary.missing++;
          }
        }
        remember.run(source, sourceId, 'playlist', playlistId);
        summary.playlists++;
      }
    })();
  } catch (e) {
    throw e instanceof ImportError ? e : new ImportError(e instanceof Error ? e.message : String(e));
  }
  for (const write of held) write();
  return summary;
}
