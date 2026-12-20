import type { Database } from 'bun:sqlite';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { env } from '$lib/server/env';
import { checkMusicXml, expandHome } from './music_library';

/**
 * Reading the Music app's library live (BOO-259). Newer Music apps no longer
 * offer to share their library export, and one exported by hand never
 * updates, so Booth reads the library itself: a small bundled helper
 * (packaging/music-library) asks Apple's library framework for it and writes
 * a copy shaped like the export into Booth's data folder. That copy's path is
 * what ITUNES_XML_PATH holds when Booth reads live, so everything that reads
 * the export reads the copy, refreshed first.
 */

const dataDir = () => dirname(env.BOOTH_DB_PATH ?? join(homedir(), '.booth', 'booth.db'));

/** Booth's own copy of the library, rewritten before every read. */
export const liveSnapshotPath = () => join(dataDir(), 'music-library.xml');

/** Whether this library path is Booth's live copy rather than an export someone picked. */
export function isLiveSnapshot(path: string | undefined | null): boolean {
  return !!path?.trim() && resolve(expandHome(path.trim())) === liveSnapshotPath();
}

let helper: string | null | undefined;

/**
 * The helper: the app's own (BOOTH_MUSIC_HELPER, set by the desktop app and
 * the Intel zip), else under `bun dev` the repo's build of it, built on first
 * use (again when its source changed) when the Swift compiler is there. Null when there's none to run.
 */
export function musicHelperPath(): string | null {
  if (helper !== undefined) return helper;
  if (process.platform !== 'darwin') return (helper = null);
  const set = env.BOOTH_MUSIC_HELPER?.trim();
  if (set) return (helper = existsSync(set) ? set : null);
  const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
  const dir = join(process.cwd(), 'packaging', 'music-library');
  const built = join(dir, 'out', arch, 'booth-music-library');
  if (existsSync(join(dir, 'build.sh'))) {
    Bun.spawnSync([join(dir, 'build.sh'), arch], { stdout: 'ignore', stderr: 'ignore' });
  }
  return (helper = existsSync(built) ? built : null);
}

export type LiveRead =
  | { ok: true; path: string; trackCount: number; playlists: number }
  | { ok: false; problem: 'no_helper' | 'unreadable'; message: string };

/**
 * A cold read is slow: when macOS's library service hasn't been asked for a
 * few minutes, handing over the tracks' file locations took ~3 minutes for
 * 4.6k tracks (warm: about a second). The cap is for a read that never ends,
 * or a macOS permission prompt left unanswered.
 */
const TIMEOUT_MS = 10 * 60_000;
/** A sync reuses a copy this recent: drops and the sync button come often, and each read could be a cold one. */
export const REUSE_MS = 5 * 60_000;
/** How old a copy an interrupted first import carries on from. */
const RESUME_MS = 24 * 60 * 60_000;

let inFlight: Promise<LiveRead> | null = null;
let last: { at: number; result: LiveRead } | null = null;

/**
 * Write a fresh copy of the library to Booth's data folder, or reuse one read
 * within `maxAgeMs`. Reads at the same time share one.
 */
export function readLiveLibrary(opts: { maxAgeMs?: number } = {}): Promise<LiveRead> {
  if (inFlight) return inFlight;
  if (last && last.result.ok && Date.now() - last.at < (opts.maxAgeMs ?? 0)) return Promise.resolve(last.result);
  inFlight = runHelper().then((result) => {
    last = { at: Date.now(), result };
    return result;
  }).finally(() => { inFlight = null; });
  return inFlight;
}

async function runHelper(): Promise<LiveRead> {
  const bin = musicHelperPath();
  if (!bin) return { ok: false, problem: 'no_helper', message: 'Booth can’t read the Music app’s library on this Mac.' };
  const out = liveSnapshotPath();
  try {
    const p = Bun.spawn([bin, out], { stdout: 'pipe', stderr: 'pipe', timeout: TIMEOUT_MS, killSignal: 'SIGKILL' });
    const [stdout, stderr, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
    if (p.signalCode === 'SIGKILL') return { ok: false, problem: 'unreadable', message: 'The Music library took too long to read. If macOS asked whether Booth may use your music library, allow it and try again.' };
    if (code !== 0) return { ok: false, problem: 'unreadable', message: stderr.trim() || `the library reader stopped (${code})` };
    const counts = JSON.parse(stdout.trim()) as { tracks: number; playlists: number };
    return { ok: true, path: out, trackCount: counts.tracks, playlists: counts.playlists };
  } catch (e) {
    return { ok: false, problem: 'unreadable', message: (e as Error).message };
  }
}

/**
 * The library file to read now: ITUNES_XML_PATH, refreshed first when it's
 * Booth's live copy. Null when no library is set. When the live read fails
 * (the library framework now and then stalls for minutes), the copy from the
 * last read stands in: it is the same library, only older, and the sync's
 * stale-input warning says so. Throws when there's no copy to fall back on.
 */
export async function currentMusicXml(): Promise<string | null> {
  const path = env.ITUNES_XML_PATH?.trim();
  if (!path) return null;
  if (!isLiveSnapshot(path)) return path;
  const r = await readLiveLibrary({ maxAgeMs: REUSE_MS });
  if (r.ok) return r.path;
  const previous = liveSnapshotPath();
  if (existsSync(previous)) {
    console.warn(`[music] live read failed, using the last copy: ${r.message}`);
    return previous;
  }
  throw new Error(`Booth couldn’t read the Music app’s library: ${r.message}`);
}

/**
 * Before a local sync takes the library lock: read the library now when it's
 * read live, so a slow read doesn't hold the lock (and with it takeovers and
 * file moves) for minutes. The sync then reuses this copy.
 */
export async function prepareLiveRead(opts: { firstImport?: boolean } = {}): Promise<void> {
  if (!isLiveSnapshot(env.ITUNES_XML_PATH)) return;
  // Booth was closed partway through the first import: carry on from the library as it was read then,
  // not another read that can take minutes with nothing to show (BOO-205).
  if (opts.firstImport && !last && !inFlight) {
    const copy = checkMusicXml(liveSnapshotPath());
    if (copy.ok && Date.now() - Date.parse(copy.modifiedAt) < RESUME_MS) {
      last = { at: Date.now(), result: { ok: true, path: copy.path, trackCount: copy.trackCount, playlists: 0 } };
    }
  }
  await readLiveLibrary({ maxAgeMs: REUSE_MS });
}

/**
 * How many of the Music tracks Booth has imported this library file still
 * lists. A library read live is whichever one the Music app has open; if
 * that's a different library from the one imported, syncing it would remove
 * every track (and its stars and playlists) that isn't in it.
 */
export function overlapWithImported(db: Database, xmlPath: string): { imported: number; matched: number } {
  const ids = new Set<string>();
  const text = readFileSync(xmlPath, 'utf8');
  for (const m of text.matchAll(/<key>Persistent ID<\/key>\s*<string>([0-9A-F]+)<\/string>/g)) ids.add(m[1]!);
  const rows = db.prepare(`SELECT catalog_id AS id FROM catalog_entry WHERE catalog = 'music'`).all() as { id: string }[];
  return { imported: rows.length, matched: rows.filter((r) => ids.has(r.id)).length };
}

/** Too few of the imported tracks left to be the same library: below half, once there's enough to judge. */
export function looksLikeAnotherLibrary(o: { imported: number; matched: number }): boolean {
  return o.imported >= 20 && o.matched < o.imported / 2;
}

export function anotherLibraryMessage(o: { imported: number; matched: number }): string {
  return `The Music app’s library has only ${o.matched} of the ${o.imported} iTunes tracks Booth imported, so it looks like a different library. Nothing was changed. If you opened another library in the Music app, open the usual one again.`;
}
