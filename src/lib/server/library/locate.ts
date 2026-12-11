import type { Database } from 'bun:sqlite';
import { existsSync, realpathSync, statSync } from 'node:fs';
import { withLibraryLock } from './lock';
import { isAudioFile } from '../sources/local/ingest_paths';
import type { MusicApp } from '../handover/music';

/**
 * Pointing Booth at a missing file (BOO-262).
 *
 * The file row keeps its id, so the track, its stars, notes, playlist places
 * and findings stay as they are; only its path changes. A catalog that still
 * lists the old path (Music.app's export is written by hand, so it can lag)
 * is read as the new path through `located_file`.
 * Music.app itself is pointed at the file too when it lists it, so the next
 * export agrees; if it can't be, the alias alone keeps Booth right.
 *
 * Only for a file a catalog lists and Booth doesn't own: Booth's own copies
 * must stay inside Booth's folder, and a folder source never lists a file
 * that isn't there.
 */
export class LocateError extends Error {
  constructor(message: string, readonly code: 'refused' | 'different' = 'refused') { super(message); }
}

export interface LocateTarget { fileId: string; path: string; musicId: string | null }

/** The missing file of a missing finding, if Booth can be pointed at it; else why not. */
export function locateTarget(db: Database, findingId: string): LocateTarget {
  const f = db.prepare(`SELECT kind, file_ids FROM finding WHERE id = ?`).get(findingId) as { kind: string; file_ids: string } | null;
  if (!f) throw new LocateError('Booth doesn’t have this problem on its list any more.');
  if (f.kind !== 'missing') throw new LocateError('Only a missing file can be located.');
  const fileId = (JSON.parse(f.file_ids) as string[])[0];
  const row = db.prepare(`SELECT id, path, present, excluded, ownership FROM audio_file WHERE id = ?`).get(fileId) as
    { id: string; path: string; present: number; excluded: number; ownership: string } | null;
  if (!row) throw new LocateError('Booth doesn’t know this file any more.');
  if (row.excluded) throw new LocateError('This track was removed from the library.');
  if (row.ownership === 'booth') throw new LocateError('This is Booth’s own copy, which lives in Booth’s folder. Put it back there, or restore it from a backup.');
  const listings = db.prepare(`SELECT catalog, catalog_id FROM catalog_entry WHERE file_id = ?`).all(fileId) as { catalog: string; catalog_id: string }[];
  if (!listings.length) throw new LocateError('No app lists this file, so there’s nothing to point at it.');
  return { fileId, path: row.path, musicId: listings.find((l) => l.catalog === 'music')?.catalog_id ?? null };
}

const nfc = (p: string) => p.normalize('NFC');
const real = (p: string) => { try { return realpathSync(p); } catch { return p; } };
/** `path` is `root` or under it, with links on either side resolved. */
const inside = (path: string, root: string | undefined) => {
  if (!root) return false;
  const p = nfc(real(path));
  const r = nfc(real(root)).replace(/\/$/, '');
  return p === r || p.startsWith(r + '/');
};
const heldBy = (db: Database, path: string, except: string) =>
  (db.prepare(`SELECT id, path FROM audio_file`).all() as { id: string; path: string }[]).find((r) => r.id !== except && nfc(r.path) === nfc(path));

export interface LocateOpts {
  /** The picked file. */
  path: string;
  /** Use it even though its audio isn't the same as the file Booth had. */
  anyway?: boolean;
  fingerprint: (path: string) => Promise<string>;
  /** Booth's folder and the drop folder: a file there is Booth's, never a stand-in. */
  boothRoots: string[];
}

/**
 * Records the new place. The caller runs a sync afterwards, which reads the
 * file there, clears the finding and lets playback find it.
 */
export async function locateMissingFile(db: Database, findingId: string, opts: LocateOpts): Promise<LocateTarget & { to: string }> {
  const target = locateTarget(db, findingId);
  const to = opts.path;
  if (!existsSync(to) || !statSync(to).isFile()) throw new LocateError('That file isn’t there.');
  if (!isAudioFile(to)) throw new LocateError('That isn’t a music file Booth can read.');
  if (opts.boothRoots.some((r) => inside(to, r))) throw new LocateError('That file is in Booth’s own folder. Pick the file where it was moved to, outside Booth’s folder.');
  if (nfc(to) === nfc(target.path)) throw new LocateError('That’s the place Booth already looks, and the file isn’t there.');
  const already = 'That file is already in your library as another track.';
  if (heldBy(db, to, target.fileId)) throw new LocateError(already);

  // The picked file's audio against what Booth had. Read outside the lock: it can take a moment.
  const had = (db.prepare(`SELECT fingerprint FROM audio_file WHERE id = ?`).get(target.fileId) as { fingerprint: string | null }).fingerprint;
  if (had && !opts.anyway) {
    let now: string | null = null;
    try { now = await opts.fingerprint(to); } catch { /* unreadable: treat as different */ }
    if (now !== had) throw new LocateError('This isn’t the same file Booth had: the audio differs (another copy, or a different encoding).', 'different');
  }

  await withLibraryLock(() => {
    // Again under the lock: a sync may have added it meanwhile.
    if (heldBy(db, to, target.fileId)) throw new LocateError(already);
    db.transaction(() => {
      db.prepare(`UPDATE audio_file SET path = ?, present = 1, missing_since = NULL WHERE id = ?`).run(to, target.fileId);
      db.prepare(`UPDATE match_key SET key_value = ? WHERE key_type = 'file_path' AND key_value = ?`).run(to, target.path);
      // Earlier aliases onto the old path now lead here; the old path itself does too.
      db.prepare(`UPDATE located_file SET to_path = ? WHERE file_id = ?`).run(to, target.fileId);
      db.prepare(`INSERT OR REPLACE INTO located_file (from_path, to_path, file_id) VALUES (?, ?, ?)`).run(nfc(target.path), to, target.fileId);
      // Fixed by hand: a settled "leave as is" doesn't stay settled about a file that's back.
      db.prepare(`UPDATE finding SET state = 'cleared', cleared_at = ? WHERE id = ?`).run(new Date().toISOString(), findingId);
    })();
  });
  return { ...target, to };
}

/** Tell Music.app the new place. Never fails the locate: returns why it couldn't, or null. */
export async function pointMusicAt(music: MusicApp, musicId: string, path: string): Promise<string | null> {
  try {
    await music.setLocation(musicId, path);
    return null;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

/**
 * Old path (NFC) → where the user located it, for catalogs that still list
 * the old path. Kept after the export catches up, so history keyed by the
 * old place (the recovered date added) still finds the track. An alias stops
 * applying once a file is at the old path again: then the listing means that
 * file.
 */
export function locatedPaths(db: Database): Map<string, string> {
  const rows = db.prepare(`SELECT from_path, to_path FROM located_file`).all() as { from_path: string; to_path: string }[];
  return new Map(rows.filter((r) => !existsSync(r.from_path)).map((r) => [r.from_path, r.to_path]));
}

/** The reverse: where a located file used to be, else the path itself. */
export function locatedFrom(db: Database): (path: string) => string {
  const rows = db.prepare(`SELECT from_path, to_path FROM located_file ORDER BY located_at`).all() as { from_path: string; to_path: string }[];
  // The first place wins: that's where the history was recorded.
  const back = new Map<string, string>();
  for (const r of rows) if (!back.has(nfc(r.to_path))) back.set(nfc(r.to_path), r.from_path);
  return (path) => back.get(nfc(path)) ?? path;
}
