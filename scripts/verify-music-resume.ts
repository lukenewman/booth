/**
 * Booth closed partway through the first import from the Music app (BOO-205). Load-bearing claims:
 *  - the next start carries on from the copy already read, without another read (it can take minutes);
 *  - only the first import does: otherwise a start reads afresh, and so does a copy over a day old;
 *  - a copy that isn't a whole library is never carried on from.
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

let failed = false;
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
} finally {
  rmSync(dir, { recursive: true, force: true });
}
console.log(failed ? '\nFAILED' : '\nall ok');
process.exit(failed ? 1 : 0);
