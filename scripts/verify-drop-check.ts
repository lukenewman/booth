/** The drop check: settle rule shared with ingest, failed files, zips. Temp directories only. */
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInboxIngest, settleState } from '../src/lib/server/sources/local/ingest';
import { checkDrop, failedFromReport } from '../src/lib/server/sources/local/drop_check';

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) {
    console.error(`FAIL: ${msg}`);
    process.exit(1);
  }
}

const root = mkdtempSync(join(tmpdir(), 'booth-dropcheck-'));
let n = 0;
function fresh(): { inbox: string; library: string } {
  settleState.previous = new Map();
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
  const c1 = checkDrop(inbox, none);
  assert(c1.ready === 0 && c1.waiting === 1, 'first check: waiting 1');
  const c2 = checkDrop(inbox, none);
  assert(c2.ready === 1 && c2.waiting === 0, 'second check: ready 1');
  assert(typeof c2.checkedAt === 'string', 'checkedAt set');
  const s = await runInboxIngest(inbox, library);
  assert(s.ingested === 1, `ingest takes it first pass, got ${s.ingested}`);
}

// Growing file stays waiting.
{
  const { inbox } = fresh();
  const f = join(inbox, 'a.mp3');
  writeFileSync(f, Buffer.alloc(100));
  checkDrop(inbox, none);
  appendFileSync(f, 'x');
  const c = checkDrop(inbox, none);
  assert(c.ready === 0 && c.waiting === 1, 'growing file waits');
}

// Failed file at the same size is not ready; a changed size is.
{
  const { inbox } = fresh();
  const f = join(inbox, 'bad.mp3');
  writeFileSync(f, Buffer.alloc(100));
  checkDrop(inbox, none);
  const failed = failedFromReport([{ path: f }, { path: join(inbox, 'gone.mp3') }]);
  assert(failed.size === 1 && failed.get(f) === 100, 'failedFromReport stats present paths only');
  assert(checkDrop(inbox, failed).ready === 0, 'failed file at same size is not ready');
  assert(checkDrop(inbox, failed).ready === 0, 'still not ready on a later check');
  appendFileSync(f, 'x');
  checkDrop(inbox, failed);
  assert(checkDrop(inbox, failed).ready === 1, 'changed size becomes ready again');
}

// Only non-audio: nothing ready, one zip.
{
  const { inbox } = fresh();
  writeFileSync(join(inbox, 'song.mp3.part'), 'x');
  writeFileSync(join(inbox, 'notes.txt'), 'x');
  writeFileSync(join(inbox, 'album.zip'), 'x');
  mkdirSync(join(inbox, 'Already in Booth'));
  writeFileSync(join(inbox, 'Already in Booth', 'old.zip'), 'x');
  checkDrop(inbox, none);
  const c = checkDrop(inbox, none);
  assert(c.ready === 0 && c.waiting === 0 && c.zips === 1, `non-audio: ${JSON.stringify(c)}`);
}

// Zero-byte audio never ready.
{
  const { inbox } = fresh();
  writeFileSync(join(inbox, 'empty.mp3'), '');
  checkDrop(inbox, none);
  assert(checkDrop(inbox, none).ready === 0, 'zero-byte never ready');
}

// Missing inbox reads as empty.
{
  const { inbox } = fresh();
  rmSync(inbox, { recursive: true });
  const c = checkDrop(inbox, none);
  assert(c.ready === 0 && c.waiting === 0 && c.zips === 0 && !existsSync(inbox), 'missing inbox is empty, not created');
}

// A drop folder around Booth's folder: library files are never drops, in the check or the ingest.
{
  const { inbox } = fresh();
  const lib = join(inbox, 'Library');
  mkdirSync(join(lib, 'Artist', 'Album'), { recursive: true });
  writeFileSync(join(lib, 'Artist', 'Album', '01 Track.flac'), Buffer.alloc(100));
  writeFileSync(join(inbox, 'dropped.wav'), Buffer.alloc(100));
  checkDrop(inbox, none, lib);
  const c = checkDrop(inbox, none, lib);
  assert(c.ready === 1 && c.waiting === 0, `library files are not drops in the check: ready ${c.ready}, waiting ${c.waiting}`);
  const s = await runInboxIngest(inbox, lib);
  assert(s.ingested === 1, `ingest takes only the drop, got ${s.ingested}`);
  assert(existsSync(join(lib, 'Artist', 'Album', '01 Track.flac')), 'library file stays where it was');
}

rmSync(root, { recursive: true, force: true });
console.log('verify-drop-check: ok');
