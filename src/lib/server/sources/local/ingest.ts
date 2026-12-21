import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, renameSync, rmdirSync, rmSync, statSync, unlinkSync } from 'node:fs';
import { basename, dirname, extname, join, relative, resolve, sep } from 'node:path';
import { readTags, type FileTags } from '../../library/tags';
import type { FileRow } from '../../library/fileList';
import { WRITABLE } from '../../library/migration';
import type { BoothTrackFacts } from '../../library/tag_schema';
import { bandcampHostFrom } from '../../genres/bandcampHost';
import type { SourceRelease, SourceTrack } from '../types';
import { isSingleReleaseKey } from './release_key';
import { dedupePath, ingestTargetPath, isAudioFile, pickStable, SETTLE_MIN_MS, updateSeen, type Seen } from './ingest_paths';
import { freeBytes, freshDir, gb, holdsFiles, isStuck, isZip, readZipIndex, rememberStuck, unpackedSize, unpackZip, UNZIP_DIR, zipProblem, ZipProblem, zipTools } from './zip_drop';
import {
  DATE_ADDED_KEY,
  DATE_ADDED_ORIGIN_KEY,
} from './date_overlay';

/**
 * The drop folder: files land in the inbox, and ingest moves them into Booth's
 * own library tree where the local sync picks them up like any other file.
 *
 * Why a move rather than indexing in place: the inbox is a staging area, and an
 * inbox that is never emptied becomes the library — you lose the ability to see
 * at a glance what has not been dealt with, and every scan has to re-derive
 * which files it has already seen. Emptying it makes "is it in?" observable
 * without asking the database.
 */

export interface IngestSummary {
  /** Files moved into the library this pass. */
  ingested: number;
  /** Files seen but still settling — they will be picked up next pass. */
  waiting: number;
  /** Files that could not be ingested, with the reason; `zip` names the zip a track came from, or a zip that couldn't be unpacked. */
  failed: { path: string; error: string; zip?: string }[];
  /** Files whose audio is already in the library, left in the drop folder's "Already in Booth" folder. */
  alreadyHave: number;
  /** What this pass brought in, by album (a loose track on its own, named "Artist – Title" with no album). */
  added: AddedItem[];
  /** Base names of the drops Booth already had: left in "Already in Booth", or (from a zip) sent to the Trash with it. */
  alreadyHaveNames: string[];
  /** Zips whose every track is now in Booth, moved to the Trash with what was left of them. */
  unzipped: string[];
  /** Dropped folders whose every track is now in Booth, moved to the Trash with what was left in them (cover art, PDFs). */
  cleared: string[];
}

export interface AddedItem { artist: string; album: string | null; tracks: number }

/** Where a drop whose audio Booth already has waits, inside the drop folder. Never filed, never deleted. */
export const ALREADY_IN_BOOTH = 'Already in Booth';

/**
 * Set by ingest_env (which may read settings): called with Booth's folder after
 * a pass filed something into it, so a default nobody ever chose gets saved.
 */
export const ingestHooks: { filedInto?: (libraryRoot: string) => void } = {};

/** With these, a drop is checked against the library and tagged on arrival (BOO-77). */
export interface IngestDeps {
  fingerprint(path: string): Promise<string>;
  writeTags(path: string, facts: BoothTrackFacts): Promise<string>;
  /** Is this audio already a present file in the library? */
  known(fingerprint: string): boolean;
}

/**
 * What the last pass saw: each audio file's size and when it was first seen at
 * that size, for the settle check in `pickStable`. `now` is the clock, swappable
 * for a verify script.
 *
 * Process-local on purpose: it is a debounce, not state worth persisting. A
 * restart costs one extra pass before a half-copied file is ingested, which is
 * the safe direction to fail.
 */
export const settleState: { previous: Map<string, Seen>; zips: Map<string, Seen>; now: () => number } = { previous: new Map(), zips: new Map(), now: () => Date.now() };

/** Leave this much free beyond what a zip unpacks to. */
const UNPACK_HEADROOM = 200e6;

/** Folders a browser is still filling (Safari's `name.ext.download` package holds the partial file under its real name). */
export const isPartialDownloadDir = (name: string) => name.toLowerCase().endsWith('.download');

/** Current size of every audio file under the inbox, as one ingest pass sees them. */
/**
 * `skip` is Booth's folder: when it sits inside the inbox (a drop folder around
 * it), its files are library tracks, never drops.
 */
export function inboxSizes(inboxRoot: string, skip: string[] = []): Map<string, number> {
  const current = new Map<string, number>();
  for (const path of listAudioFiles(inboxRoot, { skip })) {
    try {
      current.set(path, statSync(path).size);
    } catch {
      // Vanished between listing and stat — a move finishing underneath us.
    }
  }
  return current;
}

/** Current size of every zip under the inbox, by the same walk rules as its audio. */
export function inboxZipSizes(inboxRoot: string, skip: string[] = []): Map<string, number> {
  const current = new Map<string, number>();
  for (const path of walkAudioFiles(inboxRoot, skip, isZip)) {
    try {
      current.set(path, statSync(path).size);
    } catch {
      // Vanished between listing and stat.
    }
  }
  return current;
}

/** Every audio file (or whatever `match` takes) under `root` in walk order, minus any folder in `skip`; one set of rules for listing and for asking whether any exist. */
function* walkAudioFiles(root: string, skipPaths: string[], match: (path: string) => boolean = isAudioFile): Generator<string> {
  if (!existsSync(root)) return;
  const skip = new Set(skipPaths.map((p) => resolve(p)));
  function* walk(dir: string): Generator<string> {
    // A folder the walk can't read (permissions, a vanished mount) is skipped,
    // not fatal: one locked subfolder must not stop every local sync.
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      // Skip dotted directories: Booth's own .tmp staging, Spotlight indexes,
      // and anything else that is not the user's music.
      if (entry.name.startsWith('.')) continue;
      // Never read a Booth backup back in as library files.
      if (entry.isDirectory() && (entry.name === 'Booth Backup' || entry.name === ALREADY_IN_BOOTH || isPartialDownloadDir(entry.name))) continue;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        // The drop folder can sit inside Booth's folder; its files are not tracks yet.
        if (!skip.has(resolve(path))) yield* walk(path);
      } else if (entry.isFile() && match(path)) yield path;
    }
  }
  yield* walk(root);
}

/** Every audio file under `root`, recursively, minus any folder in `skip`. Missing root reads as empty. */
export function listAudioFiles(root: string, opts: { skip?: string[] } = {}): string[] {
  return [...walkAudioFiles(root, opts.skip ?? [])].sort();
}

/** Whether any audio file sits under `root` (same rules as `listAudioFiles`), stopping at the first. */
export function hasAudioFiles(root: string, opts: { skip?: string[] } = {}): boolean {
  return !walkAudioFiles(root, opts.skip ?? []).next().done;
}

/**
 * One ingest pass: move every settled file out of the inbox and into the
 * library tree. Safe to call on a schedule; does nothing when the inbox is empty.
 */
export async function runInboxIngest(
  inboxRoot: string,
  libraryRoot: string,
  deps?: IngestDeps,
): Promise<IngestSummary> {
  const summary: IngestSummary = { ingested: 0, waiting: 0, failed: [], alreadyHave: 0, added: [], alreadyHaveNames: [], unzipped: [], cleared: [] };

  // Create the inbox rather than skipping: a folder you are supposed to drop
  // files into has to exist before anyone can drop anything into it.
  mkdirSync(inboxRoot, { recursive: true });
  // Whatever an earlier pass left unpacked (a crash mid-zip) is cleared: the zip it came from is still there.
  rmSync(join(inboxRoot, UNZIP_DIR), { recursive: true, force: true });

  const current = inboxSizes(inboxRoot, [libraryRoot]);
  const zips = inboxZipSizes(inboxRoot, [libraryRoot]);

  const now = settleState.now();
  const ready = new Set(pickStable(settleState.previous, current, now));
  const seenNow = updateSeen(settleState.previous, current, now);
  const readyZips = pickStable(settleState.zips, zips, now).filter((z) => !isStuck(z));
  const stuckCount = [...zips.keys()].filter(isStuck).length;
  settleState.zips = updateSeen(settleState.zips, zips, now);
  const ctx: PassContext = { inboxRoot, libraryRoot, deps, summary, filedThisPass: new Set() };
  summary.waiting = current.size - ready.size + (zips.size - readyZips.length - stuckCount);

  // The dropped folders (top level of the drop folder) a track was dealt with from this pass.
  const touched = new Set<string>();
  for (const path of ready) {
    const out = await importFile(path, ctx, { park: true });
    current.delete(path);
    const top = topFolder(inboxRoot, path);
    if (top && out.kind !== 'failed') touched.add(top);
  }
  for (const zip of readyZips) await importZip(zip, ctx);
  for (const dir of [...touched].sort()) await clearLeftovers(dir, ctx);

  // Filed and failed files drop out of the memory; the rest keep their first-seen times.
  for (const path of [...seenNow.keys()]) if (!current.has(path)) seenNow.delete(path);
  settleState.previous = seenNow;
  if (summary.ingested > 0 || readyZips.length > 0) pruneEmptyDirs(inboxRoot);
  if (summary.ingested > 0) {
    try {
      ingestHooks.filedInto?.(libraryRoot);
    } catch (e) {
      console.warn('[ingest] could not save Booth’s folder:', e);
    }
  }
  return summary;
}

interface PassContext {
  inboxRoot: string;
  libraryRoot: string;
  deps?: IngestDeps;
  summary: IngestSummary;
  /** Fingerprints filed this pass, so the same audio twice in one drop is filed once. */
  filedThisPass: Set<string>;
}

type Outcome = { kind: 'filed' } | { kind: 'already' } | { kind: 'failed'; error: string };

/**
 * File one settled audio file into Booth's folder. `park` says where audio
 * Booth already has goes: the drop folder's "Already in Booth" folder for a
 * loose drop; for a track from a zip it stays put and goes to the Trash with
 * the zip, which is the copy that can be recovered.
 */
async function importFile(path: string, ctx: PassContext, opts: { park: boolean; zip?: string }): Promise<Outcome> {
  const { deps, summary, filedThisPass } = ctx;
  const zip = opts.zip ? { zip: opts.zip } : {};
  try {
    // Audio Booth already has isn't filed again (duplicates are found by
    // audio, not name). It isn't deleted either: it waits in a folder of its
    // own inside the drop folder, so a deliberate drop is never lost.
    const fingerprint = deps ? await deps.fingerprint(path) : undefined;
    if (deps && fingerprint && (deps.known(fingerprint) || filedThisPass.has(fingerprint))) {
      if (opts.park) {
        const parked = dedupePath(join(ctx.inboxRoot, ALREADY_IN_BOOTH, basename(path)), existsSync);
        mkdirSync(dirname(parked), { recursive: true });
        moveFile(path, parked);
      }
      summary.alreadyHave++;
      summary.alreadyHaveNames.push(basename(path));
      return { kind: 'already' };
    }
    const tags = await readTags(path);
    const target = dedupePath(ingestTargetPath(ctx.libraryRoot, tags, path), existsSync);
    mkdirSync(dirname(target), { recursive: true });
    moveFile(path, target);
    if (fingerprint) filedThisPass.add(fingerprint);
    summary.ingested++;
    noteAdded(summary.added, tags, path);
    // Booth's tags on arrival: the file says when it came and where from,
    // from the moment it lands. A file Booth can't tag (WAV) is filed as it is.
    if (deps && WRITABLE.has(extname(target).toLowerCase())) {
      try {
        await deps.writeTags(target, { dateAdded: acquiredAt(target), dateAddedOrigin: 'witnessed', origin: 'download', fingerprint, originalComment: tags.comment });
      } catch (err) {
        summary.failed.push({ path: target, error: `filed, but its tags couldn’t be written: ${err instanceof Error ? err.message : String(err)}`, ...zip });
      }
    }
    return { kind: 'filed' };
  } catch (err) {
    // Leave the file in the inbox: it stays visible and gets retried, which
    // is better than a silent quarantine nobody thinks to look in.
    const error = err instanceof Error ? err.message : String(err);
    summary.failed.push({ path, error, ...zip });
    return { kind: 'failed', error };
  }
}

/**
 * One settled zip (BOO-290): unpack it into the drop folder's hidden unpack
 * folder, folders inside it kept, and import its music like any drop. When
 * every track is in Booth (filed now, or already there), the zip and what's
 * left of it (cover art, PDFs, tracks Booth already had) go to the Trash. Any
 * failure leaves the zip where it is with the reason, and it isn't tried again
 * until it changes (see `rememberStuck`); the unpacked copy is removed, since
 * the zip still holds it.
 */
async function importZip(zip: string, ctx: PassContext): Promise<void> {
  const name = basename(zip);
  const stay = (problem: string, failed: { name: string; error: string }[] = []) => {
    rememberStuck(zip, problem, failed);
    if (!failed.length) ctx.summary.failed.push({ path: zip, error: problem, zip: name });
  };

  let entries;
  try {
    entries = readZipIndex(zip);
  } catch (err) {
    stay(err instanceof ZipProblem ? err.message : `couldn’t be read: ${err instanceof Error ? err.message : String(err)}`);
    return;
  }
  const problem = zipProblem(entries);
  if (problem) return stay(problem);
  const need = unpackedSize(entries);
  const free = freeBytes(ctx.inboxRoot);
  if (free !== null && need + UNPACK_HEADROOM > free) return stay(`needs ${gb(need + UNPACK_HEADROOM)} free to unpack, and the disk has ${gb(free)}`);

  const work = freshDir(join(ctx.inboxRoot, UNZIP_DIR), `${basename(name, extname(name))} (unpacked)`);
  try {
    mkdirSync(work, { recursive: true });
    await unpackZip(zip, work);
    const tracks = listAudioFiles(work);
    if (!tracks.length) return stay('has no music in it');

    const failed: { name: string; error: string }[] = [];
    for (const track of tracks) {
      const out = await importFile(track, ctx, { park: false, zip: name });
      if (out.kind === 'failed') failed.push({ name: basename(track), error: out.error });
    }
    if (failed.length) {
      const n = failed.length;
      return stay(n === 1 ? `has a track Booth couldn’t add: ${failed[0].name} (${failed[0].error})` : `has ${n} of its ${tracks.length} tracks Booth couldn’t add`, failed);
    }

    // Every track is in. The zip goes first: if it can't, it stays with the reason, and its leftovers are only a copy of what it holds.
    try {
      await zipTools.trash(zip);
    } catch (err) {
      return stay(`was added, but couldn’t be moved to the Trash (${err instanceof Error ? err.message : String(err)})`);
    }
    ctx.summary.unzipped.push(name);
    if (holdsFiles(work)) {
      try {
        await zipTools.trash(work);
      } catch (err) {
        console.warn(`[ingest] leftovers of ‘${name}’ couldn’t go to the Trash; the zip there holds them:`, err);
      }
    }
  } catch (err) {
    stay(err instanceof ZipProblem ? err.message : `couldn’t be unpacked: ${err instanceof Error ? err.message : String(err)}`);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/** How long a leftover must have sat unchanged before its folder can go; a verify script sets 0. */
export const leftoverRules = { minAgeMs: SETTLE_MIN_MS };

/** The drop folder's top-level folder `path` sits in, or null for a file at the top. */
function topFolder(inboxRoot: string, path: string): string | null {
  const rel = relative(inboxRoot, path);
  const first = rel.split(sep)[0];
  return rel.includes(sep) && first !== '..' ? join(inboxRoot, first) : null;
}

/**
 * BOO-292: a dropped folder a track came out of this pass, once it holds no
 * music, goes to the Trash with what's left in it (cover art, PDFs, logs), the
 * same way a zip's leftovers do (BOO-290). It stays while anything in it is
 * still on its way in: audio of any kind (waiting, failed, empty), a zip, a
 * download in progress, or a file that changed in the last few seconds (a copy
 * still landing). Never Booth's own folders, nor a folder that holds Booth's
 * folder. Loose files at the top of the drop folder aren't touched: nothing
 * says what they belong to.
 */
async function clearLeftovers(dir: string, ctx: PassContext): Promise<void> {
  const name = basename(dir);
  if (name.startsWith('.') || name === ALREADY_IN_BOOTH || name === 'Booth Backup') return;
  const lib = resolve(ctx.libraryRoot);
  if (lib === resolve(dir) || lib.startsWith(resolve(dir) + sep)) return;
  if (!existsSync(dir) || stillArriving(dir, Date.now())) return;
  try {
    await zipTools.trash(dir);
    ctx.summary.cleared.push(name);
  } catch (err) {
    console.warn(`[ingest] leftovers in ‘${name}’ couldn’t go to the Trash; they stay in the drop folder:`, err);
  }
}

/** Does anything under `dir` say it's still on its way in? See `clearLeftovers`. */
function stillArriving(dir: string, now: number): boolean {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return true;
  }
  for (const e of entries) {
    const path = join(dir, e.name);
    const lower = e.name.toLowerCase();
    if (isPartialDownloadDir(e.name) || lower.endsWith('.part') || lower.endsWith('.crdownload')) return true;
    if (e.isDirectory()) {
      if (e.name === 'Booth Backup' || stillArriving(path, now)) return true;
      continue;
    }
    if (isAudioFile(path) || isZip(path)) return true;
    try {
      const st = lstatSync(path);
      if (now - Math.max(st.ctimeMs, st.birthtimeMs) < leftoverRules.minAgeMs) return true;
    } catch {
      return true;
    }
  }
  return false;
}

/** Count a filed track under its album, or as a loose single of its own. */
function noteAdded(added: AddedItem[], tags: FileTags, path: string): void {
  const artist = (tags.albumArtist ?? tags.artist ?? '').trim() || 'Unknown Artist';
  const album = tags.album?.trim();
  if (album) {
    const same = added.find((a) => a.album === album && a.artist === artist);
    if (same) same.tracks++;
    else added.push({ artist, album, tracks: 1 });
    return;
  }
  const title = tags.title?.trim() || basename(path, extname(path));
  added.push({ artist: `${(tags.artist ?? '').trim() || 'Unknown Artist'} – ${title}`, album: null, tracks: 1 });
}

/**
 * Move, falling back to copy + delete across filesystems. A Downloads folder
 * and the library commonly sit on different volumes, where rename fails with
 * EXDEV. The copy is verified by size before the original goes.
 */
export function moveFile(from: string, to: string): void {
  try {
    renameSync(from, to);
    return;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EXDEV') throw err;
  }
  copyFileSync(from, to);
  if (statSync(to).size !== statSync(from).size) {
    unlinkSync(to);
    throw new Error(`copy of ${from} came out a different size`);
  }
  unlinkSync(from);
}

/** Drop directories the ingest emptied, so an album folder doesn't linger. */
function pruneEmptyDirs(root: string): void {
  const walk = (dir: string): boolean => {
    let empty = true;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (walk(path)) {
          try {
            rmdirSync(path);
          } catch {
            empty = false;
          }
        } else empty = false;
      } else if (entry.name !== '.DS_Store') empty = false;
    }
    return empty;
  };
  if (existsSync(root)) walk(root);
}

/**
 * Tracks for files in Booth's folder that no catalog lists, built from their
 * own tags. The file list (library/fileList.ts) has already read and cached
 * the tags; this only shapes them.
 *
 * Emitted as part of the local source's normal result rather than written
 * directly, which is what keeps them safe: a track present in the sync result
 * is never pruned. Deleting a file from the tree still removes its track.
 */
export function ingestedFromFiles(
  files: FileRow[],
  groupIdFor: (tags: FileTags, path?: string) => string | undefined,
  /** Where the files came from: the drop folder ('download') or a folder source ('folder'). */
  origin: 'download' | 'folder' = 'download',
): { releases: SourceRelease[]; tracks: SourceTrack[] } {
  const tracks: SourceTrack[] = [];
  const releaseOf = new Map<string, SourceRelease>();

  for (const file of files) {
    const tags = file.tags;
    if (!file.present || !tags) continue;
    // A file with no title tag is named by its file name, extension and all dropped.
    const title = tags.title?.trim() || basename(file.path, extname(file.path));
    const releaseExternalId = groupIdFor(tags, file.path);
    const artist = (tags.albumArtist ?? tags.artist ?? '').trim();

    if (releaseExternalId && !releaseOf.has(releaseExternalId)) {
      releaseOf.set(releaseExternalId, {
        externalId: releaseExternalId,
        // A loose track's release is named after the track.
        title: isSingleReleaseKey(releaseExternalId) ? title : tags.album!,
        artist,
        year: tags.year,
        facets: { origin },
      });
    }

    tracks.push({
      externalId: file.id,
      durableId: true,
      title,
      artist: (tags.artist ?? artist).trim(),
      album: tags.album,
      durationMs: tags.durationMs,
      position: tags.trackNumber != null ? String(tags.trackNumber) : undefined,
      filePath: file.path,
      releaseExternalId,
      facets: pickDefined({
        origin,
        // The date written into the file on arrival wins; the file system's is the fallback.
        [DATE_ADDED_KEY]: tags.booth.DATE_ADDED || acquiredAt(file.path),
        [DATE_ADDED_ORIGIN_KEY]: 'witnessed',
        bpm: tags.bpm,
        genre: tags.genre,
        // The arrival comment, kept in a Booth field: a note may since have taken the comment field.
        bandcampHost: bandcampHostFrom(tags.booth.ORIGINAL_COMMENT || tags.comment),
        rating: tags.rating,
      }),
    });
  }

  return { releases: [...releaseOf.values()], tracks };
}

/**
 * When this file arrived — the acquisition date for anything that came through
 * the drop folder.
 *
 * Read from the filesystem rather than stamped at ingest, because the scan
 * re-derives every facet on every sync: a `Date.now()` here would rewrite the
 * date each time and the track would be perpetually "just added". Birth time
 * survives a retag, so it stays put.
 *
 * It is also the more honest number. A move within a volume carries the
 * original's birth time across, so a file keeps the moment it landed on this
 * machine rather than the moment a six-hourly sync happened to notice it.
 * Across volumes the copy gets a fresh one, which is the same thing to within
 * the time it took to copy.
 *
 * `dateAddedReported` is deliberately absent: nothing external reported a date
 * for these, which is what distinguishes a witnessed date from a grafted one.
 * The tag write (see the file-owned library slices) will later put this in the
 * file itself, at which point it stops depending on the filesystem at all.
 */
function acquiredAt(path: string): string | undefined {
  try {
    const st = statSync(path);
    const birth = st.birthtime.getTime();
    // Filesystems that don't record a birth time report 0 or the epoch.
    const when = birth > 0 ? st.birthtime : st.mtime;
    return when.toISOString();
  } catch {
    return undefined;
  }
}

function pickDefined<T extends Record<string, unknown>>(o: T): Partial<T> {
  const out: Partial<T> = {};
  for (const [k, v] of Object.entries(o)) if (v !== undefined) (out as any)[k] = v;
  return out;
}
