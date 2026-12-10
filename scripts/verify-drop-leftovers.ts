/**
 * Leftovers in a dropped folder (BOO-292): once every track from a folder is in
 * Booth, the folder and what's left in it (cover art, PDFs) go to the Trash;
 * anything still on its way in keeps it there.
 *
 * Temp folders only, and a stand-in Trash (a temp folder): it never touches the
 * real drop folder, the real library, the real database or the real Trash.
 * Needs ffmpeg on PATH to build its test tracks.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { ALREADY_IN_BOOTH, leftoverRules, listAudioFiles, runInboxIngest, settleState, type IngestDeps } from '../src/lib/server/sources/local/ingest';
import { forgetStuck, zipTools } from '../src/lib/server/sources/local/zip_drop';

let failures = 0;
function check(label: string, ok: unknown, detail?: unknown) {
  if (ok) console.log(`✓ ${label}`);
  else {
    failures++;
    console.error(`✗ ${label}${detail === undefined ? '' : `: ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`}`);
  }
}

async function tone(path: string, freq: number, album = 'Dropped Album') {
  mkdirSync(join(path, '..'), { recursive: true });
  const proc = Bun.spawn(['ffmpeg', '-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', `sine=frequency=${freq}:duration=1`, '-c:a', 'libmp3lame', '-metadata', `title=Tone ${freq}`, '-metadata', 'artist=Dropper', '-metadata', `album=${album}`, path], { stdout: 'pipe', stderr: 'pipe' });
  if ((await proc.exited) !== 0) throw new Error(`ffmpeg: ${await new Response(proc.stderr).text()}`);
}
const leftover = (path: string, body = 'not music') => {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, body);
};

const root = mkdtempSync(join(tmpdir(), 'booth-leftovers-'));
const trash = join(root, 'Trash');
mkdirSync(trash);
let trashFails = false;
zipTools.trash = async (path) => {
  if (trashFails) throw new Error('the Trash said no');
  let to = join(trash, basename(path));
  for (let i = 2; existsSync(to); i++) to = join(trash, `${basename(path)} ${i}`);
  renameSync(path, to);
};
leftoverRules.minAgeMs = 0;

let t = 1_000_000;
settleState.now = () => (t += 3000);

const have = new Set<string>();
const deps: IngestDeps = {
  async fingerprint(path) {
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
  mkdirSync(inbox, { recursive: true });
  return { inbox, library };
}
/** Two passes: the first sees the files, the second files what settled. */
async function settleAndRun(inbox: string, library: string) {
  await runInboxIngest(inbox, library, deps);
  return runInboxIngest(inbox, library, deps);
}
const inTrash = (name: string) => existsSync(join(trash, name));

try {
  {
    const { inbox, library } = fresh();
    const album = join(inbox, 'Dropper - Album One');
    await tone(join(album, '01 a.mp3'), 440, 'Album One');
    await tone(join(album, '02 b.mp3'), 550, 'Album One');
    leftover(join(album, 'cover.jpg'));
    leftover(join(album, 'booklet.pdf'));
    const s = await settleAndRun(inbox, library);
    check('every track from the folder is filed', s.ingested === 2 && listAudioFiles(library).length === 2, s);
    check('the folder is gone from the drop folder', !existsSync(album));
    check('…and in the Trash with its cover and booklet', inTrash('Dropper - Album One') && existsSync(join(trash, 'Dropper - Album One', 'cover.jpg')) && existsSync(join(trash, 'Dropper - Album One', 'booklet.pdf')));
    check('the pass reports it', s.cleared.length === 1 && s.cleared[0] === 'Dropper - Album One', s.cleared);
  }

  {
    const { inbox, library } = fresh();
    const outer = join(inbox, 'Dropper');
    await tone(join(outer, 'Album Two', '01 a.mp3'), 660, 'Album Two');
    leftover(join(outer, 'Album Two', 'cover.jpg'));
    const s = await settleAndRun(inbox, library);
    check('a nested drop (artist/album) goes as one folder', !existsSync(outer) && inTrash('Dropper') && s.cleared[0] === 'Dropper', s.cleared);
  }

  {
    const { inbox, library } = fresh();
    const album = join(inbox, 'Has A Broken Track');
    await tone(join(album, '01 fine.mp3'), 770, 'Broken');
    await tone(join(album, '02 broken.mp3'), 880, 'Broken');
    leftover(join(album, 'cover.jpg'));
    const s = await settleAndRun(inbox, library);
    check('a folder with a track that failed stays', existsSync(join(album, '02 broken.mp3')) && existsSync(join(album, 'cover.jpg')) && !s.cleared.length, s);
  }

  {
    const { inbox, library } = fresh();
    const album = join(inbox, 'Still Copying');
    await tone(join(album, '01 a.mp3'), 990, 'Copying');
    leftover(join(album, 'cover.jpg'));
    await runInboxIngest(inbox, library, deps);
    await tone(join(album, '02 b.mp3'), 1100, 'Copying'); // lands after the first look: not settled on the second pass
    const s = await runInboxIngest(inbox, library, deps);
    check('a folder with a track still settling stays', s.ingested === 1 && existsSync(join(album, '02 b.mp3')) && existsSync(join(album, 'cover.jpg')) && !s.cleared.length, s);
    const s2 = await runInboxIngest(inbox, library, deps);
    check('…and goes once that track is filed too', s2.ingested === 1 && !existsSync(album) && s2.cleared[0] === 'Still Copying', s2);
  }

  {
    const { inbox, library } = fresh();
    const album = join(inbox, 'Already Had It');
    await tone(join(album, '01 a.mp3'), 1200, 'Had');
    leftover(join(album, 'cover.jpg'));
    have.add(createHash('sha1').update(readFileSync(join(album, '01 a.mp3')).subarray(4096)).digest('hex'));
    const s = await settleAndRun(inbox, library);
    check('a folder whose tracks Booth already had goes too', !existsSync(album) && s.cleared[0] === 'Already Had It', s);
    check('…but the track itself waits in "Already in Booth"', existsSync(join(inbox, ALREADY_IN_BOOTH, '01 a.mp3')));
  }

  {
    const { inbox, library } = fresh();
    const album = join(inbox, 'Downloading');
    await tone(join(album, '01 a.mp3'), 1300, 'Downloading');
    leftover(join(album, '02 b.mp3.part'));
    leftover(join(album, 'cover.jpg'));
    const s = await settleAndRun(inbox, library);
    check('a folder with a download in progress stays', s.ingested === 1 && existsSync(join(album, '02 b.mp3.part')) && !s.cleared.length, s);
  }

  {
    const { inbox, library } = fresh();
    const album = join(inbox, 'Zip Inside');
    await tone(join(album, '01 a.mp3'), 1400, 'Zip Inside');
    leftover(join(album, 'extras.zip'), 'still coming');
    const s = await settleAndRun(inbox, library);
    check('a folder with a zip in it stays', s.ingested === 1 && existsSync(join(album, 'extras.zip')) && !s.cleared.length, s);
  }

  {
    const { inbox, library } = fresh();
    await tone(join(inbox, 'loose.mp3'), 1500, 'Loose');
    leftover(join(inbox, 'cover.jpg'));
    leftover(join(inbox, 'Notes', 'readme.txt'));
    const s = await settleAndRun(inbox, library);
    check('loose files at the top, and folders no track came from, are left alone', s.ingested === 1 && existsSync(join(inbox, 'cover.jpg')) && existsSync(join(inbox, 'Notes', 'readme.txt')) && !s.cleared.length, s);
  }

  {
    const { inbox, library } = fresh();
    const album = join(inbox, 'Fresh Cover');
    await tone(join(album, '01 a.mp3'), 1600, 'Fresh');
    await runInboxIngest(inbox, library, deps);
    leftover(join(album, 'cover.jpg')); // written just now, as a copy still landing would be
    leftoverRules.minAgeMs = 60_000;
    const s = await runInboxIngest(inbox, library, deps);
    leftoverRules.minAgeMs = 0;
    check('a folder with a file that just changed stays', s.ingested === 1 && existsSync(join(album, 'cover.jpg')) && !s.cleared.length, s);
  }

  {
    const { inbox, library } = fresh();
    const album = join(inbox, 'Trash Refuses');
    await tone(join(album, '01 a.mp3'), 1700, 'Refuses');
    leftover(join(album, 'cover.jpg'));
    trashFails = true;
    const s = await settleAndRun(inbox, library);
    trashFails = false;
    check('when the Trash refuses, the track is still filed and the leftovers stay', s.ingested === 1 && existsSync(join(album, 'cover.jpg')) && !s.cleared.length, s);
  }

  {
    const { inbox } = fresh();
    const library = join(inbox, 'Library'); // an old layout: Booth's folder inside the drop folder
    await tone(join(library, 'Old', 'Album', '01 old.mp3'), 1800, 'Old');
    const album = join(inbox, 'New Drop');
    await tone(join(album, '01 a.mp3'), 1900, 'New');
    leftover(join(album, 'cover.jpg'));
    const s = await settleAndRun(inbox, library);
    check('Booth’s folder inside the drop folder is never touched', existsSync(join(library, 'Old', 'Album', '01 old.mp3')) && !inTrash('Library'));
    check('…while the drop beside it is cleared', !existsSync(album) && s.cleared[0] === 'New Drop', s.cleared);
  }
} finally {
  rmSync(root, { recursive: true, force: true });
}

if (failures) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log('\nall leftover checks passed');
