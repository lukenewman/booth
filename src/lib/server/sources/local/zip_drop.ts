import { closeSync, existsSync, fstatSync, openSync, readdirSync, readSync, renameSync, statfsSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, extname, join, resolve } from 'node:path';
import { isAudioFile } from './ingest_paths';

/**
 * Zips in the drop folder (BOO-290). Bandcamp and most shops deliver music as
 * a zip; Booth unpacks it into a hidden folder inside the drop folder, sends
 * the music through the normal import, and moves the zip and what's left of it
 * to the Trash once every track is in Booth.
 *
 * Unpacking is done by macOS's own `unzip`, not `ditto`: `ditto` doesn't check
 * a stored file's checksum, so a damaged track would come out without a word
 * (tried 2026-12-10). Before anything is unpacked Booth reads the zip's own
 * index, which answers the questions `unzip` would answer badly or not at all:
 * is it password-protected, would any file land outside its folder, does it
 * hold links, is there any music in it, is there room to unpack it.
 */

/** The hidden folder inside the drop folder that zips are unpacked into. Ours alone: cleared at the start of each pass. */
export const UNZIP_DIR = '.booth-unzip';

export const isZip = (path: string) => extname(path).toLowerCase() === '.zip';

export interface ZipEntry {
  name: string;
  encrypted: boolean;
  symlink: boolean;
  dir: boolean;
  size: number;
}

/** A plain reason a zip can't be unpacked, worded to follow its name on the Add to Library row. */
export class ZipProblem extends Error {}

const EOCD = 0x06054b50;
const EOCD64_LOCATOR = 0x07064b50;
const EOCD64 = 0x06064b50;
const CENTRAL = 0x02014b50;
const NOT_FINISHED = 'couldn’t be opened: it looks damaged or not fully downloaded';

/**
 * The zip's index (its central directory), read from the end of the file
 * without unpacking anything. Throws a `ZipProblem` when there is no readable
 * index, which is what a truncated download or a file that isn't a zip looks like.
 */
export function readZipIndex(path: string): ZipEntry[] {
  const fd = openSync(path, 'r');
  try {
    const size = fstatSync(fd).size;
    const read = (pos: number, len: number): Buffer => {
      if (pos < 0 || len < 0 || pos + len > size) throw new ZipProblem(NOT_FINISHED);
      const buf = Buffer.alloc(len);
      let got = 0;
      while (got < len) {
        const n = readSync(fd, buf, got, len - got, pos + got);
        if (n <= 0) throw new ZipProblem(NOT_FINISHED);
        got += n;
      }
      return buf;
    };

    // The end record sits in the last 22 bytes plus up to 64 KB of comment.
    const tailLen = Math.min(size, 22 + 0xffff);
    const tail = read(size - tailLen, tailLen);
    let at = -1;
    for (let i = tailLen - 22; i >= 0; i--) {
      if (tail.readUInt32LE(i) === EOCD) {
        at = i;
        break;
      }
    }
    if (at < 0) throw new ZipProblem(NOT_FINISHED);
    let count = tail.readUInt16LE(at + 10);
    let cdSize = tail.readUInt32LE(at + 12);
    let cdOffset = tail.readUInt32LE(at + 16);
    if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
      // Zip64: past 65,535 files or 4 GB, the real numbers live in a second end record.
      const locPos = size - tailLen + at - 20;
      const loc = read(locPos, 20);
      if (loc.readUInt32LE(0) !== EOCD64_LOCATOR) throw new ZipProblem(NOT_FINISHED);
      const rec = read(Number(loc.readBigUInt64LE(8)), 56);
      if (rec.readUInt32LE(0) !== EOCD64) throw new ZipProblem(NOT_FINISHED);
      count = Number(rec.readBigUInt64LE(32));
      cdSize = Number(rec.readBigUInt64LE(40));
      cdOffset = Number(rec.readBigUInt64LE(48));
    }

    const cd = read(cdOffset, cdSize);
    const entries: ZipEntry[] = [];
    let p = 0;
    for (let i = 0; i < count; i++) {
      if (p + 46 > cd.length || cd.readUInt32LE(p) !== CENTRAL) throw new ZipProblem(NOT_FINISHED);
      const madeBy = cd.readUInt16LE(p + 4) >> 8;
      const flags = cd.readUInt16LE(p + 8);
      let uncompressed = cd.readUInt32LE(p + 24);
      const nameLen = cd.readUInt16LE(p + 28);
      const extraLen = cd.readUInt16LE(p + 30);
      const commentLen = cd.readUInt16LE(p + 32);
      const external = cd.readUInt32LE(p + 38);
      if (p + 46 + nameLen + extraLen + commentLen > cd.length) throw new ZipProblem(NOT_FINISHED);
      const rawName = cd.subarray(p + 46, p + 46 + nameLen);
      // Bit 11 says UTF-8, but zips made on a Mac often hold UTF-8 without saying so; anything else is old DOS text, read as latin1 (names are only used for checks and messages).
      const name = flags & 0x800 ? rawName.toString('utf8') : utf8OrLatin1(rawName);
      if (uncompressed === 0xffffffff) {
        const extra = cd.subarray(p + 46 + nameLen, p + 46 + nameLen + extraLen);
        for (let e = 0; e + 4 <= extra.length; ) {
          const id = extra.readUInt16LE(e);
          const len = extra.readUInt16LE(e + 2);
          if (id === 0x0001 && len >= 8) {
            uncompressed = Number(extra.readBigUInt64LE(e + 4));
            break;
          }
          e += 4 + len;
        }
      }
      const mode = external >>> 16;
      entries.push({
        name,
        encrypted: (flags & 0x1) !== 0,
        // Only zips made on Unix-like systems (macOS included) carry a file type.
        symlink: madeBy === 3 && (mode & 0o170000) === 0o120000,
        dir: name.endsWith('/') || name.endsWith('\\'),
        size: uncompressed,
      });
      p += 46 + nameLen + extraLen + commentLen;
    }
    return entries;
  } finally {
    closeSync(fd);
  }
}

const strictUtf8 = new TextDecoder('utf-8', { fatal: true });
function utf8OrLatin1(raw: Buffer): string {
  try {
    return strictUtf8.decode(raw);
  } catch {
    return raw.toString('latin1');
  }
}

/** Would this name land outside the folder it is unpacked into? */
function escapes(name: string): boolean {
  const n = name.replace(/\\/g, '/');
  return n.startsWith('/') || /^[A-Za-z]:/.test(n) || n.split('/').includes('..');
}

/** Resource-fork copies macOS adds to zips it makes; never music. */
const isMacJunk = (name: string) => name.replace(/\\/g, '/').split('/').some((s) => s === '__MACOSX' || s.startsWith('._'));

/** Why this zip won't be unpacked, from its index alone; null when it can be. */
export function zipProblem(entries: ZipEntry[]): string | null {
  const files = entries.filter((e) => !e.dir);
  if (files.length === 0) return 'is empty';
  if (files.some((e) => e.encrypted)) return 'is password-protected; unzip it yourself and drop the files in';
  if (entries.some((e) => escapes(e.name))) return 'has files that would land outside its own folder, so Booth won’t unpack it';
  if (entries.some((e) => e.symlink)) return 'holds links to other places, so Booth won’t unpack it';
  if (!files.some((e) => !isMacJunk(e.name) && isAudioFile(e.name))) return 'has no music in it';
  return null;
}

/** Bytes the unpacked files need. */
export const unpackedSize = (entries: ZipEntry[]) => entries.reduce((n, e) => n + (e.dir ? 0 : e.size), 0);

/** Free bytes on the volume holding `dir`, or null when it can't be told. */
export function freeBytes(dir: string): number | null {
  try {
    const s = statfsSync(dir);
    return Number(s.bavail) * Number(s.bsize);
  } catch {
    return null;
  }
}

export const gb = (bytes: number) => `${(bytes / 1e9).toFixed(bytes < 10e9 ? 1 : 0)} GB`;

/**
 * Unpack `zip` into `dest` with `/usr/bin/unzip`: folders inside the zip kept,
 * nothing overwritten, macOS's resource-fork folder left out, standard input
 * closed so a password prompt can never wait. `unzip` checks every file's
 * checksum as it goes; any complaint at all counts as damaged.
 */
export async function unpackZip(zip: string, dest: string): Promise<void> {
  const proc = Bun.spawn([zipTools.unzip, '-qq', '-n', zip, '-x', '__MACOSX/*', '-d', dest], { stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' });
  const [code, out, err] = await Promise.all([proc.exited, new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
  if (code !== 0) {
    // unzip also cautions when there was no __MACOSX folder to leave out; that's never the reason.
    const said = (err || out).split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('caution: excluded')).slice(-1)[0]?.replace(/^.*\/(?=[^/]+\s{2})/, '');
    console.warn(`[ingest] unzip ${basename(zip)} exited ${code}: ${(err || out).trim().slice(0, 500)}`);
    throw new ZipProblem(`couldn’t be unpacked: it looks damaged${said ? ` (${said.trim()})` : ''}`);
  }
}

/**
 * Move one file or folder to the Trash, so a bad import can still be recovered.
 * `/usr/bin/trash` (macOS 15 and later) uses the Finder's own Trash, the one on
 * the right disk. Without it, a move into the home Trash on the same disk; a
 * file on another disk then stays put (the caller reports it).
 */
export async function moveToTrash(path: string): Promise<void> {
  if (existsSync('/usr/bin/trash')) {
    const proc = Bun.spawn(['/usr/bin/trash', path], { stdin: 'ignore', stdout: 'ignore', stderr: 'pipe' });
    const [code, err] = await Promise.all([proc.exited, new Response(proc.stderr).text()]);
    if (code !== 0) throw new Error(err.trim().split('\n').pop()?.replace(/^.*?Error /, '') || `trash exited ${code}`);
    return;
  }
  const bin = join(homedir(), '.Trash');
  if (statSync(bin).dev !== statSync(path).dev) throw new Error('it is on another disk');
  const name = basename(path);
  let target = join(bin, name);
  for (let i = 2; existsSync(target); i++) target = join(bin, `${name} ${i}`);
  renameSync(path, target);
}

/** What the zip handling calls out to; a verify script swaps `trash` for a scratch folder. */
export const zipTools: { unzip: string; trash: (path: string) => Promise<void> } = { unzip: '/usr/bin/unzip', trash: moveToTrash };

/** A zip that stays in the drop folder, and why. */
export interface StuckZip {
  /** The zip's file name. */
  name: string;
  problem: string;
  /** Tracks from it that couldn't be added, when that's why. */
  failed: { name: string; error: string }[];
}

interface Stuck extends StuckZip { size: number; mtimeMs: number }

/**
 * Zips left in the drop folder with a reason, by path. Not tried again until
 * the zip changes (a fresh download over it) or Booth restarts: a restart
 * costs one more try, which simply finds the same reason again.
 */
const stuck = new Map<string, Stuck>();

function fileStamp(path: string): { size: number; mtimeMs: number } | null {
  try {
    const st = statSync(path);
    return { size: st.size, mtimeMs: st.mtimeMs };
  } catch {
    return null;
  }
}

export function rememberStuck(path: string, problem: string, failed: StuckZip['failed'] = []): void {
  const stamp = fileStamp(path);
  if (stamp) stuck.set(path, { name: basename(path), problem, failed, ...stamp });
}

/** Is this zip stuck as it is now? A zip that changed or went is forgotten. */
export function isStuck(path: string): boolean {
  const s = stuck.get(path);
  if (!s) return false;
  const now = fileStamp(path);
  if (now && now.size === s.size && now.mtimeMs === s.mtimeMs) return true;
  stuck.delete(path);
  return false;
}

/** The stuck zips under `root` that are still there unchanged, for the Add to Library row. */
export function stuckZips(root: string): StuckZip[] {
  const r = resolve(root);
  const out: StuckZip[] = [];
  for (const path of [...stuck.keys()].sort()) {
    if (!(resolve(path) + '/').startsWith(r + '/')) continue;
    if (isStuck(path)) {
      const { name, problem, failed } = stuck.get(path)!;
      out.push({ name, problem, failed });
    }
  }
  return out;
}

/** Forget every stuck zip (verify scripts). */
export const forgetStuck = () => stuck.clear();

/** Unpacked-folder names already in `parent`, so two zips of the same name don't share one. */
export function freshDir(parent: string, name: string): string {
  let dir = join(parent, name);
  for (let i = 2; existsSync(dir); i++) dir = join(parent, `${name} ${i}`);
  return dir;
}

/** Does `dir` still hold any file at all (leftovers worth sending to the Trash)? Dotted files count: they're the zip's too. */
export function holdsFiles(dir: string): boolean {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return false;
  }
  return entries.some((e) => (e.isDirectory() ? holdsFiles(join(dir, e.name)) : e.name !== '.DS_Store'));
}
