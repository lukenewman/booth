/**
 * Zips in the drop folder (BOO-290): unpacked, imported, and sent to the Trash
 * once every track is in; anything wrong leaves the zip where it is with a reason.
 *
 * Temp folders only, and a stand-in Trash (a temp folder): it never touches the
 * real drop folder, the real library, the real database or the real Trash.
 * Needs ffmpeg, zip and python3 on PATH to build its test zips.
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { listAudioFiles, runInboxIngest, settleState, type IngestDeps } from '../src/lib/server/sources/local/ingest';
import { checkDrop } from '../src/lib/server/sources/local/drop_check';
import { forgetStuck, readZipIndex, stuckZips, UNZIP_DIR, zipProblem, zipTools } from '../src/lib/server/sources/local/zip_drop';

let failures = 0;
function check(label: string, ok: unknown, detail?: unknown) {
  if (ok) console.log(`✓ ${label}`);
  else {
    failures++;
    console.error(`✗ ${label}${detail === undefined ? '' : `: ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`}`);
  }
}

async function run(cmd: string[], cwd?: string) {
  const proc = Bun.spawn(cmd, { cwd, stdout: 'pipe', stderr: 'pipe' });
  const code = await proc.exited;
  if (code !== 0) throw new Error(`${cmd.join(' ')}: ${await new Response(proc.stderr).text()}`);
}
const tone = (path: string, freq: number, album = 'Zipped Album') => {
  mkdirSync(join(path, '..'), { recursive: true });
  return run(['ffmpeg', '-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', `sine=frequency=${freq}:duration=1`, '-c:a', 'libmp3lame', '-metadata', `title=Tone ${freq}`, '-metadata', 'artist=Zipper', '-metadata', `album=${album}`, path]);
};
/** Zip the contents of `dir` into `zip` (extra args for zip, e.g. -P, -0, -y). */
const zipUp = (dir: string, zip: string, ...args: string[]) => run(['zip', '-q', '-r', ...args, zip, '.'], dir);

const root = mkdtempSync(join(tmpdir(), 'booth-zips-'));
const trash = join(root, 'Trash');
mkdirSync(trash);
let trashFails = false;
zipTools.trash = async (path) => {
  if (trashFails) throw new Error('the Trash said no');
  let to = join(trash, basename(path));
  for (let i = 2; existsSync(to); i++) to = join(trash, `${basename(path)} ${i}`);
  renameSync(path, to);
};

let t = 1_000_000;
settleState.now = () => (t += 3000);

// Stand-in fingerprints: the file's bytes after its tags would differ per name, so hash the audio frames roughly by
// hashing the whole file minus the first 4 KB (ffmpeg writes identical frames for the same tone). A name with
// "broken" in it fails, as an unreadable track would.
const have = new Set<string>();
const fingerprintsAsked: string[] = [];
const deps: IngestDeps = {
  async fingerprint(path) {
    fingerprintsAsked.push(basename(path));
    if (basename(path).includes('broken')) throw new Error('not a readable audio file');
    return createHash('sha1').update(readFileSync(path).subarray(4096)).digest('hex');
  },
  async writeTags(path) {
    return path;
  },
  known: (fp) => have.has(fp),
};

let n = 0;
function fresh() {
  settleState.previous = new Map();
  settleState.zips = new Map();
  forgetStuck();
  const dir = join(root, `case${n++}`);
  const inbox = join(dir, 'inbox');
  const library = join(dir, 'library');
  const src = join(dir, 'src');
  mkdirSync(inbox, { recursive: true });
  mkdirSync(src, { recursive: true });
  return { dir, inbox, library, src };
}
const pass = (inbox: string, library: string) => runInboxIngest(inbox, library, deps);
const trashed = () => readdirSync(trash);
const clearTrash = () => {
  rmSync(trash, { recursive: true, force: true });
  mkdirSync(trash);
};

// 1. A good zip: folders inside kept, music filed, zip and leftovers to the Trash.
{
  const { inbox, library, src } = fresh();
  await tone(join(src, 'Zipped Album', 'CD 1', '01 Tone.mp3'), 440);
  await tone(join(src, 'Zipped Album', 'CD 2', '01 Tone.mp3'), 550);
  writeFileSync(join(src, 'Zipped Album', 'cover.jpg'), 'art');
  writeFileSync(join(src, 'Zipped Album', 'booklet.pdf'), 'pdf');
  mkdirSync(join(src, '__MACOSX'));
  writeFileSync(join(src, '__MACOSX', '._01 Tone.mp3'), 'fork');
  const zip = join(inbox, 'Zipped Album.zip');
  await zipUp(src, zip);

  const c1 = checkDrop(inbox, new Map(), library);
  check('a new zip is waiting, not ready', c1.waiting === 1 && c1.ready === 0, c1);
  t += 3000;
  const c2 = checkDrop(inbox, new Map(), library);
  check('a settled zip is ready (it starts a sync)', c2.ready === 1 && c2.waiting === 0 && c2.stuck.length === 0, c2);

  const s = await pass(inbox, library);
  check('both tracks filed', s.ingested === 2 && s.failed.length === 0, s);
  check('the zip is named as unpacked and trashed', JSON.stringify(s.unzipped) === JSON.stringify(['Zipped Album.zip']), s.unzipped);
  check('the zip is gone from the drop folder', !existsSync(zip));
  check('the unpack folder is gone', !existsSync(join(inbox, UNZIP_DIR)));
  check('the zip is in the Trash', trashed().includes('Zipped Album.zip'), trashed());
  const left = join(trash, 'Zipped Album (unpacked)');
  check('the leftovers (cover, booklet) are in the Trash, folders kept', existsSync(join(left, 'Zipped Album', 'cover.jpg')) && existsSync(join(left, 'Zipped Album', 'booklet.pdf')), existsSync(left) ? readdirSync(left) : 'none');
  check('macOS resource forks were never unpacked', !existsSync(join(left, '__MACOSX')));
  const filed = listAudioFiles(library);
  check('two files in Booth’s folder', filed.length === 2, filed);
  check('the drop folder is empty', readdirSync(inbox).filter((f) => f !== '.DS_Store').length === 0, readdirSync(inbox));
  check('nothing is waiting or stuck afterwards', (() => { const c = checkDrop(inbox, new Map(), library); return c.ready === 0 && c.waiting === 0 && c.stuck.length === 0; })());
  for (const f of filed) have.add(createHash('sha1').update(readFileSync(f).subarray(4096)).digest('hex'));
}

// 2. A zip of music Booth already has: nothing filed twice, still trashed (with the duplicates in its leftovers).
{
  clearTrash();
  const { inbox, library, src } = fresh();
  await tone(join(src, 'a.mp3'), 440);
  await tone(join(src, 'b.mp3'), 550);
  const zip = join(inbox, 'Again.zip');
  await zipUp(src, zip);
  await pass(inbox, library);
  const s = await pass(inbox, library);
  check('already-had tracks are not filed', s.ingested === 0 && s.alreadyHave === 2, s);
  check('already-had tracks are named', s.alreadyHaveNames.sort().join() === 'a.mp3,b.mp3', s.alreadyHaveNames);
  check('no "Already in Booth" folder for zip tracks', !existsSync(join(inbox, 'Already in Booth')));
  check('the zip and its duplicates are in the Trash', trashed().includes('Again.zip') && existsSync(join(trash, 'Again (unpacked)', 'a.mp3')), trashed());
}

// 3. One track fails: the zip stays with which track and why; the good track is in; not retried until the zip changes.
{
  clearTrash();
  const { inbox, library, src } = fresh();
  await tone(join(src, '01 good.mp3'), 660);
  await tone(join(src, '02 broken.mp3'), 770);
  const zip = join(inbox, 'Partial.zip');
  await zipUp(src, zip);
  await pass(inbox, library);
  const s = await pass(inbox, library);
  check('the good track is filed', s.ingested === 1, s);
  check('the failure names the zip and the track', s.failed.length === 1 && s.failed[0].zip === 'Partial.zip' && basename(s.failed[0].path) === '02 broken.mp3' && /readable/.test(s.failed[0].error), s.failed);
  check('the zip stays', existsSync(zip));
  check('nothing went to the Trash', trashed().length === 0, trashed());
  for (const f of listAudioFiles(library)) have.add(createHash('sha1').update(readFileSync(f).subarray(4096)).digest('hex'));
  check('the unpack folder is gone', !existsSync(join(inbox, UNZIP_DIR)));
  const stuck = stuckZips(inbox);
  check('the row knows which track and why', stuck.length === 1 && /02 broken\.mp3/.test(stuck[0].problem) && stuck[0].failed[0]?.name === '02 broken.mp3', stuck);
  const c = checkDrop(inbox, new Map(), library);
  check('a stuck zip doesn’t start a sync, and isn’t counted as waiting', c.ready === 0 && c.waiting === 0 && c.stuck.length === 1, c);
  fingerprintsAsked.length = 0;
  const again = await pass(inbox, library);
  check('a stuck zip isn’t unpacked again', fingerprintsAsked.length === 0 && again.failed.length === 0 && again.ingested === 0, { fingerprintsAsked, again });

  // Replaced by a fixed download: tried again, the track already in counts, the zip goes.
  rmSync(join(src, '02 broken.mp3'));
  rmSync(zip);
  await zipUp(src, zip);
  utimesSync(zip, new Date(), new Date(Date.now() + 5000));
  await pass(inbox, library);
  const fixed = await pass(inbox, library);
  check('the fixed zip goes in: its track was already there', fixed.alreadyHave === 1 && fixed.unzipped.length === 1 && !existsSync(zip), fixed);
  check('nothing stuck now', stuckZips(inbox).length === 0);
}

/** Drop a zip, run two passes, and return the reason it stayed for. */
async function stuckReason(label: string, makeZip: (src: string, zip: string) => Promise<void>): Promise<string> {
  const { inbox, library, src } = fresh();
  const zip = join(inbox, `${label}.zip`);
  await makeZip(src, zip);
  await pass(inbox, library);
  const s = await pass(inbox, library);
  const stuck = stuckZips(inbox);
  check(`${label}: the zip stays, nothing filed, nothing trashed`, existsSync(zip) && s.ingested === 0 && trashed().length === 0, { s, trashed: trashed() });
  check(`${label}: the run names the zip`, s.failed.some((f) => f.zip === `${label}.zip`), s.failed);
  check(`${label}: no unpack folder left`, !existsSync(join(inbox, UNZIP_DIR)));
  return stuck[0]?.problem ?? '(not stuck)';
}

// 4. Broken and refused zips.
{
  clearTrash();
  const pw = await stuckReason('Locked', async (src, zip) => {
    await tone(join(src, 'a.mp3'), 880);
    await zipUp(src, zip, '-P', 'secret');
  });
  check('password-protected', /password-protected/.test(pw), pw);

  const cut = await stuckReason('Cut', async (src, zip) => {
    await tone(join(src, 'a.mp3'), 880);
    await zipUp(src, zip);
    const whole = readFileSync(zip);
    writeFileSync(zip, whole.subarray(0, Math.floor(whole.length / 2)));
  });
  check('a half-downloaded zip', /damaged or not fully downloaded/.test(cut), cut);

  const bad = await stuckReason('Damaged', async (src, zip) => {
    await tone(join(src, 'a.mp3'), 990);
    await zipUp(src, zip, '-0'); // stored, so flipped bytes are caught only by the checksum
    const whole = readFileSync(zip);
    whole.fill(0x58, 2000, 2040);
    writeFileSync(zip, whole);
  });
  check('a damaged track inside is caught by its checksum', /damaged \(a\.mp3 +bad CRC/.test(bad), bad);

  const none = await stuckReason('Booklet', async (src, zip) => {
    writeFileSync(join(src, 'booklet.pdf'), 'pdf');
    await zipUp(src, zip);
  });
  check('no music in it', /no music/.test(none), none);

  const slip = await stuckReason('Escape', async (_src, zip) => {
    await run(['python3', '-I', '-c', 'import sys,zipfile; z=zipfile.ZipFile(sys.argv[1],"w"); z.writestr("../evil.mp3", b"x"*100); z.close()', zip]);
  });
  check('a file that would land outside its folder', /outside/.test(slip), slip);

  const link = await stuckReason('Linked', async (src, zip) => {
    await tone(join(src, 'a.mp3'), 1100);
    symlinkSync('/etc', join(src, 'elsewhere'));
    await zipUp(src, zip, '-y');
  });
  check('a zip holding links', /links/.test(link), link);
}

// 5. The Trash refuses: tracks are in, the zip stays with the reason.
{
  clearTrash();
  trashFails = true;
  const { inbox, library, src } = fresh();
  await tone(join(src, 'a.mp3'), 1200);
  const zip = join(inbox, 'NoTrash.zip');
  await zipUp(src, zip);
  await pass(inbox, library);
  const s = await pass(inbox, library);
  trashFails = false;
  const stuck = stuckZips(inbox);
  check('the track is filed', s.ingested === 1 && listAudioFiles(library).length === 1, s);
  check('the zip stays, saying it couldn’t go to the Trash', existsSync(zip) && /couldn’t be moved to the Trash/.test(stuck[0]?.problem ?? ''), stuck);
  check('no unpack folder left', !existsSync(join(inbox, UNZIP_DIR)));
}

// 6. The index reader on its own: names, and what zipProblem makes of an empty zip.
{
  const { src, dir } = fresh();
  await tone(join(src, 'Ünïcödé', '01 Söng.mp3'), 1300);
  const zip = join(dir, 'names.zip');
  await zipUp(src, zip);
  const entries = readZipIndex(zip);
  check('UTF-8 names read back', entries.some((e) => e.name === 'Ünïcödé/01 Söng.mp3'), entries.map((e) => e.name));
  check('an empty zip is refused', zipProblem([]) === 'is empty');
}

// 7. Leftovers of a crash mid-unpack are cleared at the next pass.
{
  const { inbox, library } = fresh();
  mkdirSync(join(inbox, UNZIP_DIR, 'Old (unpacked)'), { recursive: true });
  await tone(join(inbox, UNZIP_DIR, 'Old (unpacked)', 'half.mp3'), 1400);
  const s = await pass(inbox, library);
  check('a crash’s unpack folder is cleared, its music never filed from there', !existsSync(join(inbox, UNZIP_DIR)) && s.ingested === 0, s);
}

rmSync(root, { recursive: true, force: true });
if (failures) {
  console.error(`\n${failures} failed`);
  process.exit(1);
}
console.log('\nall passed');
