/**
 * Restoring a whole library onto a new Mac from Booth Cloud.
 *
 *  1. prepare: download a snapshot and its history logs into the restore
 *     folder, decrypt, unzip, check the database, and say which places its
 *     music lived in (Booth's folder, Apple Music, each folder source, kept
 *     originals, other) with how much is in each;
 *  2. map places: the person keeps or changes where each place goes; the
 *     staging copy's paths are rewritten to match and every file is marked
 *     missing until it's back;
 *  3. stage the swap: the staging copy becomes this Mac's database at the
 *     next start (see db/pendingSwap.ts), only if this Mac has no library;
 *  4. after the start: Booth-made files (covers, analysis) and then every
 *     file come back through the restore engine, in the background.
 *
 * Progress lives in `<data folder>/restore/state.json`. While its phase is
 * `prepared` or `files`, library syncs are paused: a sync before the files
 * are back would find them all gone.
 */
import { Database } from 'bun:sqlite';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { mkdir, rename, rm, utimes, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { decodeTime } from 'ulid';
import { copyPathFor, type Place } from '../backup/library';
import { runMigrations } from '../db/migrate';
import { holdsLibrary, pendingPath } from '../db/pendingSwap';
import { CloudBackupError, type CloudBackupClient } from './client';
import { decryptBytes } from './format';
import type { LibraryKeys } from './keys';

export interface PlaceSummary { name: string; oldPath: string; files: number; bytes: number }
export interface RestoreState { phase: 'prepared' | 'files' | 'done'; snapshot: string; places?: Record<string, string> }

export const OTHER = 'Other';
/** Places whose folder is a Booth setting: moving the place moves the setting. */
const PLACE_SETTINGS: Record<string, string> = { Booth: 'BOOTH_LIBRARY_PATH', 'Booth Inbox': 'BOOTH_INBOX_PATH', 'Kept Originals': 'BOOTH_KEPT_ORIGINALS_PATH' };

export const restoreDir = (dataDir: string) => join(dataDir, 'restore');
export const stagingPath = (dir: string) => join(dir, 'booth.db');
const statePath = (dir: string) => join(dir, 'state.json');

export function readRestoreState(dir: string): RestoreState | null {
  try {
    return JSON.parse(readFileSync(statePath(dir), 'utf8')) as RestoreState;
  } catch {
    return null;
  }
}

export function writeRestoreState(dir: string, s: RestoreState): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(statePath(dir), JSON.stringify(s, null, 2));
}

/** A new-Mac restore is under way (syncs stay paused). */
export function restoreInProgress(dataDir: string): boolean {
  const s = readRestoreState(restoreDir(dataDir));
  return !!s && s.phase !== 'done';
}

/** The snapshots a restore can start from, newest first, with when each was made. */
export async function listSnapshots(client: CloudBackupClient): Promise<{ name: string; at: string; size: number }[]> {
  const snaps = await client.snapshots();
  return snaps
    .map((s) => ({ name: s.name, size: s.size, at: (() => { try { return new Date(decodeTime(s.name.split('/').pop()!)).toISOString(); } catch { return s.uploadedAt; } })() }))
    .sort((a, b) => b.at.localeCompare(a.at));
}

async function fetchDecrypted(client: CloudBackupClient, keys: LibraryKeys, name: string): Promise<Uint8Array> {
  const url = (await client.downloadUrls([name])).get(name);
  if (!url) throw new Error(`Booth Cloud doesn’t hold ${name}`);
  const enc = new Uint8Array(await new Response(await client.fetchObject(url)).arrayBuffer());
  return decryptBytes(keys, name, enc);
}

/** The places in a snapshot, most specific first, so a folder inside another goes to its own place. */
function placesOf(db: Database): Place[] {
  const rows = db.prepare(`SELECT name, path FROM backup_place`).all() as { name: string; path: string }[];
  return rows.sort((a, b) => b.path.length - a.path.length);
}

/** Which place `path` is in, and the rest of it under that place. */
function placeOf(path: string, places: Place[]): { name: string; rest: string } {
  const rel = copyPathFor(path, places);
  const i = rel.indexOf(sep);
  return { name: rel.slice(0, i), rest: rel.slice(i + 1) };
}

export async function prepareRestore(
  deps: { client: CloudBackupClient; keys: LibraryKeys; dir: string },
  snapshot: string,
): Promise<{ places: PlaceSummary[]; tracks: number; releases: number; playlists: number }> {
  const { client, keys, dir } = deps;
  const listed = (await client.snapshots()).find((s) => s.name === snapshot);
  if (!listed) throw new Error('That snapshot isn’t in Booth Cloud any more.');
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const staging = stagingPath(dir);
  writeFileSync(staging, Bun.gunzipSync(await fetchDecrypted(client, keys, snapshot) as Uint8Array<ArrayBuffer>));
  for (const log of listed.logs) {
    const file = log.endsWith('-a') ? 'annotations.log' : log.endsWith('-p') ? 'playlists.log' : null;
    if (file) writeFileSync(join(dir, file), Bun.gunzipSync(await fetchDecrypted(client, keys, log) as Uint8Array<ArrayBuffer>));
  }
  const db = new Database(staging);
  try {
    const ok = (db.prepare(`PRAGMA integrity_check`).get() as { integrity_check: string }).integrity_check;
    if (ok !== 'ok') throw new Error(`The snapshot didn’t pass its check: ${ok}`);
    db.exec('PRAGMA journal_mode = DELETE');
    runMigrations(db);
    const places = placesOf(db);
    const sums = new Map<string, PlaceSummary>();
    for (const p of places) sums.set(p.name, { name: p.name, oldPath: (p as { path: string }).path, files: 0, bytes: 0 });
    const files = db.prepare(`SELECT f.path, c.size FROM audio_file f JOIN cloud_file c ON c.file_id = f.id`).all() as { path: string; size: number }[];
    for (const f of files) {
      const { name } = placeOf(f.path, places);
      const s = sums.get(name) ?? sums.set(name, { name, oldPath: '/', files: 0, bytes: 0 }).get(name)!;
      s.files++;
      s.bytes += f.size;
    }
    const count = (t: string) => (db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number }).n;
    const out = { places: [...sums.values()].filter((s) => s.files > 0), tracks: count('track'), releases: count('release'), playlists: count('playlist') };
    writeRestoreState(dir, { phase: 'prepared', snapshot });
    return out;
  } finally {
    db.close();
  }
}

/**
 * Rewrite the staging copy for where each place goes on this Mac. Every file
 * is marked missing until the restore puts it back. Returns the settings to
 * save (Booth's own folders). Throws on a target that isn't absolute or that
 * sits inside, or is, another place's target.
 */
export function mapPlaces(stagingDbPath: string, mapping: Record<string, string>): { settings: Record<string, string> } {
  const targets = Object.entries(mapping).filter(([name]) => name !== OTHER).map(([name, p]) => [name, p.replace(/\/+$/, '')] as const);
  for (const [name, p] of targets) if (!isAbsolute(p)) throw new Error(`Choose a folder for ${name}.`);
  for (const [a, pa] of targets) {
    for (const [b, pb] of targets) {
      if (a !== b && (pa === pb || pa.startsWith(pb + sep))) throw new Error(`${a} can’t go inside ${b}’s folder.`);
    }
  }
  const to = new Map(targets);
  const db = new Database(stagingDbPath);
  try {
    const places = placesOf(db);
    const settings: Record<string, string> = {};
    db.transaction(() => {
      const upd = db.prepare(`UPDATE audio_file SET path = ? WHERE id = ?`);
      for (const f of db.prepare(`SELECT id, path FROM audio_file`).all() as { id: string; path: string }[]) {
        const { name, rest } = placeOf(f.path, places);
        const root = to.get(name);
        if (name !== OTHER && root) upd.run(join(root, rest), f.id);
      }
      db.prepare(`UPDATE audio_file SET present = 0, missing_since = strftime('%Y-%m-%dT%H:%M:%fZ','now')`).run();
      for (const p of places as { name: string; path: string }[]) {
        const root = to.get(p.name);
        if (!root || root === p.path) continue;
        db.prepare(`UPDATE folder_source SET path = ? WHERE path = ?`).run(root, p.path);
        db.prepare(`UPDATE backup_place SET path = ? WHERE name = ?`).run(root, p.name);
      }
    })();
    for (const [name, key] of Object.entries(PLACE_SETTINGS)) {
      const root = to.get(name);
      if (root) settings[key] = root;
    }
    return { settings };
  } finally {
    db.close();
  }
}

/** Cover art and analysis outputs back under this Mac's folders, each with its recorded modified time. */
export async function restoreExtras(
  db: Database,
  deps: { client: CloudBackupClient; keys: LibraryKeys; roots: { artwork: string; analysis: string } },
): Promise<{ restored: number; failed: number }> {
  const rows = db.prepare(`SELECT root, rel_path, name, mtime_ms FROM cloud_extra`).all() as { root: 'artwork' | 'analysis'; rel_path: string; name: string; mtime_ms: number }[];
  const todo = rows.filter((r) => !existsSync(join(deps.roots[r.root], r.rel_path)));
  let restored = 0, failed = 0;
  const urls = todo.length ? await deps.client.downloadUrls([...new Set(todo.map((r) => r.name))]) : new Map<string, string>();
  for (const r of todo) {
    const target = join(deps.roots[r.root], r.rel_path);
    // A path that climbs out of its folder isn't one Booth wrote.
    if (relative(deps.roots[r.root], target).startsWith('..')) { failed++; continue; }
    const tmp = `${target}.booth-part`;
    try {
      const url = urls.get(r.name) ?? (await deps.client.downloadUrls([r.name])).get(r.name);
      if (!url) throw new Error('not held');
      const enc = new Uint8Array(await new Response(await deps.client.fetchObject(url)).arrayBuffer());
      const plain = await decryptBytes(deps.keys, r.name, enc);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(tmp, plain);
      await utimes(tmp, new Date(), new Date(r.mtime_ms));
      await rename(tmp, target);
      restored++;
    } catch (e) {
      await rm(tmp, { force: true });
      if (e instanceof CloudBackupError && e.code === 'allowance') throw e;
      failed++;
    }
  }
  return { restored, failed };
}

/** The history logs taken with the snapshot become this Mac's, unless it already has its own. */
export function placeLogs(dir: string, to: { annotations: string; playlists: string }): void {
  for (const [file, dest] of [['annotations.log', to.annotations], ['playlists.log', to.playlists]] as const) {
    const from = join(dir, file);
    if (!existsSync(from)) continue;
    if (existsSync(dest) && statSync(dest).size > 0) continue;
    mkdirSync(dirname(dest), { recursive: true });
    copyFileSync(from, dest);
  }
}

/** Make the staging copy this Mac's database at the next start. Refuses when this Mac has a library. */
export function stagePendingSwap(stagingDbPath: string, liveDbPath: string): void {
  if (holdsLibrary(liveDbPath)) throw new Error('This Mac already has a library; restoring would replace it.');
  const pending = pendingPath(liveDbPath);
  rmSync(pending, { force: true });
  const db = new Database(stagingDbPath);
  try {
    db.exec(`VACUUM INTO '${pending.replaceAll("'", "''")}'`);
  } finally {
    db.close();
  }
}
