/** The drop check: settle rule shared with ingest, failed files, zips. Temp directories only. */
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { listAudioFiles, runInboxIngest, settleState } from '../src/lib/server/sources/local/ingest';
import { checkDrop, failedFromReport } from '../src/lib/server/sources/local/drop_check';

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) {
    console.error(`FAIL: ${msg}`);
    process.exit(1);
  }
}

// A fake clock: each `chk` is a full settle window after the last; `checkDrop` itself runs on whatever `t` says.
let t = 1_000_000;
settleState.now = () => t;
const chk = (...a: Parameters<typeof checkDrop>) => {
  t += 3000;
  return checkDrop(...a);
};

const root = mkdtempSync(join(tmpdir(), 'booth-dropcheck-'));
let n = 0;
function fresh(): { inbox: string; library: string } {
  settleState.previous = new Map();
  settleState.zips = new Map();
  const dir = join(root, `case${n++}`);
  const inbox = join(dir, 'inbox');
  mkdirSync(inbox, { recursive: true });
  return { inbox, library: join(dir, 'library') };
}
const none = new Map<string, number>();

// New file: waiting, then ready, then ingest takes it on its first pass.
{
  const { inbox, library } = fresh();
  writeFileSync(join(inbox, 'a.wav'), Buffer.alloc(100));
  const c1 = chk(inbox, none);
  assert(c1.ready === 0 && c1.waiting === 1, 'first check: waiting 1');
  const c2 = chk(inbox, none);
  assert(c2.ready === 1 && c2.waiting === 0, 'second check: ready 1');
  assert(typeof c2.checkedAt === 'string', 'checkedAt set');
  t += 3000;
  const s = await runInboxIngest(inbox, library);
  assert(s.ingested === 1, `ingest takes it first pass, got ${s.ingested}`);
}

// Growing file stays waiting.
{
  const { inbox } = fresh();
  const f = join(inbox, 'a.mp3');
  writeFileSync(f, Buffer.alloc(100));
  chk(inbox, none);
  appendFileSync(f, 'x');
  const c = chk(inbox, none);
  assert(c.ready === 0 && c.waiting === 1, 'growing file waits');
}

// Failed file at the same size is not ready; a changed size is.
{
  const { inbox } = fresh();
  const f = join(inbox, 'bad.mp3');
  writeFileSync(f, Buffer.alloc(100));
  chk(inbox, none);
  const failed = failedFromReport([{ path: f }, { path: join(inbox, 'gone.mp3') }]);
  assert(failed.size === 1 && failed.get(f) === 100, 'failedFromReport stats present paths only');
  assert(chk(inbox, failed).ready === 0, 'failed file at same size is not ready');
  assert(chk(inbox, failed).ready === 0, 'still not ready on a later check');
  appendFileSync(f, 'x');
  chk(inbox, failed);
  assert(chk(inbox, failed).ready === 1, 'changed size becomes ready again');
}

// Only non-audio: nothing ready, one zip.
{
  const { inbox } = fresh();
  writeFileSync(join(inbox, 'song.mp3.part'), 'x');
  writeFileSync(join(inbox, 'notes.txt'), 'x');
  writeFileSync(join(inbox, 'album.zip'), 'x');
  mkdirSync(join(inbox, 'Already in Booth'));
  writeFileSync(join(inbox, 'Already in Booth', 'old.zip'), 'x');
  chk(inbox, none);
  const c = chk(inbox, none);
  // The settled zip is ready (it gets unpacked, BOO-290); the one in "Already in Booth", the .part and the text file are not.
  assert(c.ready === 1 && c.waiting === 0 && c.stuck.length === 0, `non-audio: ${JSON.stringify(c)}`);
}

// Zero-byte audio never ready.
{
  const { inbox } = fresh();
  writeFileSync(join(inbox, 'empty.mp3'), '');
  chk(inbox, none);
  assert(chk(inbox, none).ready === 0, 'zero-byte never ready');
}

// Missing inbox reads as empty.
{
  const { inbox } = fresh();
  rmSync(inbox, { recursive: true });
  const c = chk(inbox, none);
  assert(c.ready === 0 && c.waiting === 0 && c.stuck.length === 0 && !existsSync(inbox), 'missing inbox is empty, not created');
}

// A drop folder around Booth's folder: library files are never drops, in the check or the ingest.
{
  const { inbox } = fresh();
  const lib = join(inbox, 'Library');
  mkdirSync(join(lib, 'Artist', 'Album'), { recursive: true });
  writeFileSync(join(lib, 'Artist', 'Album', '01 Track.flac'), Buffer.alloc(100));
  writeFileSync(join(inbox, 'dropped.wav'), Buffer.alloc(100));
  chk(inbox, none, lib);
  const c = chk(inbox, none, lib);
  assert(c.ready === 1 && c.waiting === 0, `library files are not drops in the check: ready ${c.ready}, waiting ${c.waiting}`);
  t += 3000;
  const s = await runInboxIngest(inbox, lib);
  assert(s.ingested === 1, `ingest takes only the drop, got ${s.ingested}`);
  assert(existsSync(join(lib, 'Artist', 'Album', '01 Track.flac')), 'library file stays where it was');
}

// A check, then an ingest milliseconds later (a button or scheduled sync): the file was seen once, so it is not taken.
{
  const { inbox, library } = fresh();
  writeFileSync(join(inbox, 'a.wav'), Buffer.alloc(100));
  checkDrop(inbox, none); // first sighting
  t += 5;
  const quick = await runInboxIngest(inbox, library);
  assert(quick.ingested === 0 && quick.waiting === 1, `ingest 5 ms after a check takes nothing, got ${quick.ingested} (waiting ${quick.waiting})`);
  assert(existsSync(join(inbox, 'a.wav')), 'the file stays in the drop folder');
  t += 3000;
  const later = await runInboxIngest(inbox, library);
  assert(later.ingested === 1, `a full window after the first sighting it is taken, got ${later.ingested}`);
}

// A check twice within a few ms does not make it ready either.
{
  const { inbox } = fresh();
  writeFileSync(join(inbox, 'a.wav'), Buffer.alloc(100));
  checkDrop(inbox, none);
  t += 5;
  const c = checkDrop(inbox, none);
  assert(c.ready === 0 && c.waiting === 1, 'two checks 5 ms apart: still waiting');
}

// Safari's download package holds the partial file under its real name: never a drop, and counted as waiting.
{
  const { inbox, library } = fresh();
  const pkg = join(inbox, 'Song.mp3.Download');
  mkdirSync(pkg, { recursive: true });
  writeFileSync(join(pkg, 'Song.mp3'), Buffer.alloc(100));
  writeFileSync(join(inbox, 'done.wav'), Buffer.alloc(100));
  chk(inbox, none);
  const c = chk(inbox, none);
  assert(c.ready === 1 && c.waiting === 1, `one ready file, one download folder waiting: ${JSON.stringify(c)}`);
  t += 3000;
  const s = await runInboxIngest(inbox, library);
  assert(s.ingested === 1 && existsSync(join(pkg, 'Song.mp3')), 'the partial file in the download folder is left alone');
  assert(listAudioFiles(inbox).length === 0, 'the walker does not list files inside a .download folder');
}

rmSync(root, { recursive: true, force: true });
console.log('verify-drop-check: ok');
