/**
 * Booth closed partway through the first import from the Music app (BOO-205). Load-bearing claims:
 *  - the next start carries on from the copy already read, without another read (it can take minutes);
 *  - only the first import does: otherwise a start reads afresh, and so does a copy over a day old;
 *  - a copy that isn't a whole library is never carried on from.
 *  - a read says how far it has got, and its failures come out in Booth's words, not the system's.
 * A stand-in reader counts its runs; the real Music library is never touched.
 * Run: bun verify scripts/verify-music-resume.ts
 */
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'booth-music-resume-'));
const runs = join(dir, 'runs');
const copy = join(dir, 'music-library.xml');
const helper = join(dir, 'reader.sh');
const LIBRARY = '<plist><key>Tracks</key><key>Track ID</key></plist>';
writeFileSync(helper, `#!/bin/sh\necho run >> '${runs}'\necho '${LIBRARY}' > "$1"\necho '{"tracks":1,"playlists":0}'\n`);
chmodSync(helper, 0o755);

// One start of Booth per process: what was read is remembered only while it runs.
if (process.argv[2] === 'start') {
  const { prepareLiveRead, currentMusicXml } = await import('../src/lib/server/sources/local/music_live');
  await prepareLiveRead({ firstImport: process.argv[3] === 'first' });
  await currentMusicXml();
  process.exit(0);
}

if (process.argv[2] === 'progress') {
  const { readLiveLibrary, liveReadProgress } = await import('../src/lib/server/sources/local/music_live');
  const read = readLiveLibrary();
  const seen: string[] = [];
  const timer = setInterval(() => seen.push(JSON.stringify(liveReadProgress())), 50);
  const r = await read;
  clearInterval(timer);
  console.log(JSON.stringify({ seen: [...new Set(seen)], after: liveReadProgress(), r }));
  process.exit(0);
}

let failed = false;
function check(what: string, ok: boolean, why: string) {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok ? '' : `: ${why}`}`);
  if (!ok) failed = true;
}
function run(reader: string) {
  writeFileSync(helper, `#!/bin/sh\n${reader}\n`);
  const p = Bun.spawnSync([process.execPath, ...process.execArgv, import.meta.path, 'progress'], {
    cwd: process.cwd(), env: { ...process.env, BOOTH_DB_PATH: join(dir, 'booth.db'), BOOTH_MUSIC_HELPER: helper },
  });
  return p.stdout.toString().trim().split('\n').pop()!;
}
function start(what: string, o: { first: boolean; ageHours: number; text?: string }, reads: number) {
  rmSync(runs, { force: true });
  writeFileSync(copy, o.text ?? LIBRARY);
  const at = Date.now() / 1000 - o.ageHours * 3600;
  utimesSync(copy, at, at);
  const p = Bun.spawnSync([process.execPath, ...process.execArgv, import.meta.path, 'start', o.first ? 'first' : 'later'], {
    cwd: process.cwd(),
    env: { ...process.env, BOOTH_DB_PATH: join(dir, 'booth.db'), ITUNES_XML_PATH: copy, BOOTH_MUSIC_HELPER: helper },
  });
  const n = existsSync(runs) ? readFileSync(runs, 'utf8').trim().split('\n').length : 0;
  const ok = p.exitCode === 0 && n === reads;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok ? '' : `: read ${n} times, expected ${reads}. ${p.stderr.toString().slice(-400)}`}`);
  if (!ok) failed = true;
}

try {
  start('an interrupted first import carries on from its copy', { first: true, ageHours: 1 }, 0);
  start('any other start reads afresh', { first: false, ageHours: 1 }, 1);
  start('a copy from days ago is read again', { first: true, ageHours: 48 }, 1);
  start('half a file is read again', { first: true, ageHours: 1, text: '<plist>' }, 1);

  // Half a line at a time, as a pipe can hand them over.
  let said = run(`echo '{"progress":1,"total":4}'; sleep 0.3; printf '{"progress":3,'; sleep 0.2; echo '"total":4}'; sleep 0.3; echo '{"tracks":4,"playlists":2}'`);
  let got = JSON.parse(said);
  check('how far it has got, track by track', got.seen.includes('{"done":1,"total":4}') && got.seen.includes('{"done":3,"total":4}') && got.after === null, said);
  check('and the counts at the end', got.r.ok && got.r.trackCount === 4 && got.r.playlists === 2, said);
  said = run(`echo "can't read the Music library: helper application" >&2; exit 2`);
  got = JSON.parse(said);
  check('a refusal is in Booth’s words', !got.r.ok && /keeping Booth out/.test(got.r.message) && !/helper/.test(got.r.message), said);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
console.log(failed ? '\nFAILED' : '\nall ok');
process.exit(failed ? 1 : 0);
