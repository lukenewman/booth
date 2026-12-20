/**
 * The sandbox app: a build of Booth with its own name ("booth-sandbox"), its own
 * data folder (~/.booth-sandbox) and updates off, so you can try the real
 * packaged app from a known starting point while booth.app and `bun dev` keep
 * using ~/.booth. It reads your real Music library if you connect it, but never
 * writes to it (hand-over to Music is off).
 *
 *   bun scripts/sandbox.ts build            build the app (once, and after code changes)
 *   bun scripts/sandbox.ts reset fresh      empty data folder and no macOS permissions: a first launch, day one
 *   bun scripts/sandbox.ts reset fixture    a small made-up Apple Music library and a folder of loose files, real audio
 *   bun scripts/sandbox.ts reset folders    day one with only the folder of loose files: no Apple Music export
 *   bun scripts/sandbox.ts reset first-run  the fixture's library and loose files on disk, with nothing connected yet
 *   bun scripts/sandbox.ts open             open the app
 *   bun scripts/sandbox.ts status           what's built, what's in the data folder, whether it's running
 *
 * Connecting Discogs in the sandbox uses whichever account you log in with:
 * searching is harmless, but adding or removing a record changes that real collection.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import * as plist from 'plist';

const ROOT = resolve(import.meta.dir, '..');
const DATA_DIR = join(homedir(), '.booth-sandbox');
const BACKUP_DRIVE = join(DATA_DIR, 'backup-drive');
const BUILD_DIR = join(ROOT, 'desktop', 'build', 'dev-macos-arm64');
// Chromium's storage for the app (remembered UI choices), keyed by the app's identifier.
const BROWSER_DIR = join(homedir(), 'Library', 'Application Support', 'com.lukenewman.booth.sandbox');

function die(message: string): never {
  console.error(message);
  process.exit(1);
}

function appPath(): string | null {
  if (!existsSync(BUILD_DIR)) return null;
  const app = readdirSync(BUILD_DIR).find((n) => n.startsWith('booth-sandbox') && n.endsWith('.app'));
  return app ? join(BUILD_DIR, app) : null;
}

function isRunning(): boolean {
  return Bun.spawnSync(['pgrep', '-f', 'booth-sandbox.*\\.app/Contents/MacOS']).exitCode === 0;
}

function build() {
  const hutch = join(homedir(), '.hutch', 'bin');
  const r = Bun.spawnSync([join(ROOT, 'desktop', 'build.sh'), 'dev'], {
    env: { ...process.env, BOOTH_SANDBOX: '1', BOOTH_TEST_DATA_DIR: DATA_DIR, PATH: `${hutch}:${process.env.PATH}` },
    stdio: ['inherit', 'inherit', 'inherit'],
  });
  if (r.exitCode !== 0) die('build failed');
  console.log(`built ${appPath() ?? '(app not found in ' + BUILD_DIR + ')'}`);
}

function wipe() {
  if (isRunning()) die('booth-sandbox is running. Quit it first.');
  // Belt and braces: only ever delete the sandbox's own two folders.
  for (const dir of [DATA_DIR, BROWSER_DIR]) {
    if (!dir.includes('booth-sandbox') && !dir.endsWith('com.lukenewman.booth.sandbox')) die(`refusing to delete ${dir}`);
    rmSync(dir, { recursive: true, force: true });
  }
}

// --- The fixture library ------------------------------------------------------
// Two releases of short kick-drum loops at known tempos, so the import, playback,
// tempo analysis and playlists all have something real to work on.

const FIXTURE = [
  { artist: 'Sandbox Ensemble', album: 'Test Pressing One', year: 2021, genre: 'House', tracks: [
    { title: 'Warm Up', bpm: 120 }, { title: 'Peak Hour', bpm: 124 }, { title: 'Last Call', bpm: 126 },
  ] },
  { artist: 'Fixture Sound System', album: 'Dubplate Sessions', year: 2019, genre: 'Techno', tracks: [
    { title: 'Low End Theory', bpm: 128 }, { title: 'Steppers', bpm: 130 }, { title: 'Closing Time', bpm: 122 },
  ] },
];
const SECONDS = 45;

/** A short kick loop at `bpm`, tagged with `tags` (ffmpeg metadata keys). */
function makeLoop(file: string, bpm: number, tags: Record<string, string>) {
  const beat = (60 / bpm).toFixed(6);
  const meta = Object.entries(tags).flatMap(([k, v]) => ['-metadata', `${k}=${v}`]);
  const r = Bun.spawnSync(['ffmpeg', '-v', 'error', '-y', '-f', 'lavfi', '-t', String(SECONDS),
    '-i', `aevalsrc=0.8*sin(2*PI*55*t)*exp(-mod(t\\,${beat})*18)+0.15*sin(2*PI*880*t)*exp(-mod(t+${beat}/2\\,${beat})*60):s=44100:c=stereo`,
    '-c:a', 'libmp3lame', '-b:a', '192k', ...meta, file]);
  if (r.exitCode !== 0) die(`ffmpeg failed for ${file}: ${r.stderr.toString()}`);
}

// Loose files Apple Music doesn't know about, like an old USB stick copied to
// disk: folder-per-set, uneven names and tags, one file with no tags at all.
const USB_DUMP: { dir: string; file: string; bpm: number; tags: Record<string, string> }[] = [
  { dir: 'USB 2019/House', file: 'Kerri Night - Hold Steady (Original Mix).mp3', bpm: 123, tags: { title: 'Hold Steady (Original Mix)', artist: 'Kerri Night' } },
  { dir: 'USB 2019/House', file: 'Moodswing Collective - Back Room.mp3', bpm: 125, tags: { title: 'Back Room', artist: 'Moodswing Collective', album: 'Back Room EP' } },
  { dir: 'USB 2019/Techno', file: '03 - Iron Lung.mp3', bpm: 132, tags: { title: 'Iron Lung', artist: 'Dept. of Noise', album: 'Static Rooms', track: '3' } },
  { dir: 'USB 2019/Techno', file: 'track07.mp3', bpm: 129, tags: {} },
  { dir: 'Promos', file: 'Unknown Artist - Edit 4 (Promo).mp3', bpm: 121, tags: { title: 'Edit 4 (Promo)' } },
];

function seedUsbDump() {
  const root = join(DATA_DIR, 'usb-dump');
  for (const f of USB_DUMP) {
    mkdirSync(join(root, f.dir), { recursive: true });
    makeLoop(join(root, f.dir, f.file), f.bpm, f.tags);
  }
  console.log(`loose files: ${USB_DUMP.length} in ${root.replace(homedir(), '~')} (add it as a folder in Your library)`);
}

/** `connected`: save the export's path, as if iTunes had been set up; otherwise it's there to be chosen in the first run. */
function seedFixture(connected: boolean) {
  const musicDir = join(DATA_DIR, 'fixture-music');
  const tracks: Record<string, Record<string, unknown>> = {};
  const playlistItems: { 'Track ID': number }[] = [];
  let id = 1000;
  const added = new Date();

  for (const rel of FIXTURE) {
    const albumDir = join(musicDir, rel.artist, rel.album);
    mkdirSync(albumDir, { recursive: true });
    rel.tracks.forEach((t, i) => {
      const n = i + 1;
      const file = join(albumDir, `${String(n).padStart(2, '0')} ${t.title}.mp3`);
      makeLoop(file, t.bpm, { title: t.title, artist: rel.artist, album_artist: rel.artist, album: rel.album,
        date: String(rel.year), track: `${n}/${rel.tracks.length}`, genre: rel.genre });
      id++;
      tracks[String(id)] = {
        'Track ID': id, 'Persistent ID': `5A9DB0C5${String(id).padStart(8, '0')}`,
        Name: t.title, Artist: rel.artist, 'Album Artist': rel.artist, Album: rel.album, Genre: rel.genre,
        Kind: 'MPEG audio file', Year: rel.year, 'Track Number': n, 'Track Count': rel.tracks.length,
        'Total Time': SECONDS * 1000, 'Bit Rate': 192, 'Sample Rate': 44100, 'Date Added': added,
        Location: pathToFileURL(file).href,
      };
      if (i < 2) playlistItems.push({ 'Track ID': id });
    });
  }

  const library = {
    'Major Version': 1, 'Minor Version': 1, Date: new Date(), 'Application Version': '1.5',
    'Library Persistent ID': '5A9DB0C5FFFF0000', 'Music Folder': pathToFileURL(musicDir).href + '/',
    Tracks: tracks,
    Playlists: [
      { Name: 'Library', Master: true, 'Playlist ID': 1, 'Playlist Persistent ID': '5A9DB0C5AAAA0001', 'All Items': true,
        'Playlist Items': Object.keys(tracks).map((k) => ({ 'Track ID': Number(k) })) },
      { Name: 'Sandbox Set', 'Playlist ID': 2, 'Playlist Persistent ID': '5A9DB0C5AAAA0002', 'All Items': true, 'Playlist Items': playlistItems },
    ],
  };
  const xmlPath = join(musicDir, 'Library.xml');
  writeFileSync(xmlPath, plist.build(library as plist.PlistValue));

  console.log(`fixture: ${Object.keys(tracks).length} tracks on 2 releases, playlist "Sandbox Set", Apple Music export at ${xmlPath}`);
  if (!connected) {
    console.log('nothing is connected: in the first run, pick iTunes, then Choose file…, press ⌘⇧G and paste that path');
    return;
  }
  const template = readFileSync(join(ROOT, 'desktop', 'settings.env.example'), 'utf8');
  writeFileSync(join(DATA_DIR, 'settings.env'), template.replace(/^ITUNES_XML_PATH=.*$/m, `ITUNES_XML_PATH=${xmlPath}`));
}

// --- Commands -----------------------------------------------------------------

const [cmd, arg] = process.argv.slice(2);
switch (cmd) {
  case 'build':
    build();
    break;
  case 'reset':
    if (arg !== 'fresh' && arg !== 'fixture' && arg !== 'folders' && arg !== 'first-run') die('usage: bun scripts/sandbox.ts reset fresh|fixture|folders|first-run');
    wipe();
    mkdirSync(DATA_DIR, { recursive: true });
    // A stand-in backup drive, wiped with everything else. The folder chooser
    // hides dot-folders, so it's typed into the backup path field instead.
    mkdirSync(BACKUP_DRIVE, { recursive: true });
    if (arg === 'fixture' || arg === 'first-run') seedFixture(arg === 'fixture');
    if (arg !== 'fresh') seedUsbDump();
    else {
      // macOS remembers past answers by the app's identifier, so without this a fresh start never sees the prompts.
      const r = Bun.spawnSync(['tccutil', 'reset', 'All', 'com.lukenewman.booth.sandbox']);
      console.log(r.exitCode === 0 ? 'macOS permissions: forgotten for the sandbox app only, so it asks again' : 'macOS permissions: could not be reset, so it may not ask again');
    }
    console.log(`reset ${DATA_DIR} to "${arg}". Open with: bun scripts/sandbox.ts open`);
    console.log(`backup drive: type ${BACKUP_DRIVE.replace(homedir(), '~')} into the backup path field`);
    break;
  case 'open': {
    const app = appPath() ?? die('not built yet: bun scripts/sandbox.ts build');
    // A clean environment: bun has loaded the repo's .env into ours, and `open`
    // hands it to the app, where any setting the sandbox's settings.env doesn't
    // name (Bandcamp, rekordbox) would come from the real setup.
    const keep = ['HOME', 'USER', 'LOGNAME', 'PATH', 'SHELL', 'TMPDIR', 'LANG'];
    const env = Object.fromEntries(keep.flatMap((k) => (process.env[k] ? [[k, process.env[k]!]] : [])));
    Bun.spawnSync(['open', app], { env });
    break;
  }
  case 'status': {
    const app = appPath();
    console.log(`app:     ${app ?? 'not built'}`);
    console.log(`data:    ${DATA_DIR} ${existsSync(DATA_DIR) ? '(' + readdirSync(DATA_DIR).join(', ') + ')' : '(empty — next launch is a first run)'}`);
    console.log(`running: ${isRunning() ? 'yes' : 'no'}`);
    break;
  }
  default:
    die('usage: bun scripts/sandbox.ts build | reset fresh|fixture|folders|first-run | open | status');
}
