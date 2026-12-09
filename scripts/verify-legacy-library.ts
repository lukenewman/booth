/**
 * An install that never chose a Booth folder keeps its dropped tracks (BOO-241):
 * the old data-folder library is adopted at boot, and the first ingest into an
 * unsaved default saves it. Temp directories and a temp settings file only; the
 * settings file is redirected before anything is imported.
 *
 * Run: bun verify scripts/verify-legacy-library.ts
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) {
    console.error(`FAIL: ${msg}`);
    process.exit(1);
  }
}

const scratch = mkdtempSync(join(tmpdir(), 'booth-legacylib-'));
const settingsFile = join(scratch, 'settings.env');
process.env.BOOTH_SETTINGS_PATH = settingsFile;
process.env.BOOTH_DB_PATH = join(scratch, 'data', 'booth.db');
// The default library root is under BOOTH_DEFAULT_HOME: point it at the temp folder before anything is imported.
process.env.BOOTH_DEFAULT_HOME = scratch;
delete process.env.BOOTH_LIBRARY_PATH;
delete process.env.BOOTH_SUGGESTED_LIBRARY_PATH;
process.on('exit', () => rmSync(scratch, { recursive: true, force: true }));

const { adoptLegacyLibrary, legacyLibraryRoot } = await import('../src/lib/server/sources/local/legacy_library');
const { runInboxIngest, settleState } = await import('../src/lib/server/sources/local/ingest');
const { rememberLibraryRoot } = await import('../src/lib/server/sources/local/ingest_env');
const { env, setEnv } = await import('../src/lib/server/env');

// --- Boot: adopt the old data-folder library ----------------------
const mk = (name: string) => {
  const dataDir = join(scratch, name, 'data');
  return { dataDir, defaultRoot: join(scratch, name, 'Music', 'Booth', 'Library') };
};
const run = (c: { dataDir: string; defaultRoot: string }, saved: string | undefined) => {
  const saves: string[] = [];
  const logs: string[] = [];
  const got = adoptLegacyLibrary({ ...c, saved, save: (p) => saves.push(p), log: (l) => logs.push(l) });
  return { got, saves, logs };
};

{
  const c = mk('a');
  mkdirSync(join(legacyLibraryRoot(c.dataDir), 'Artist', 'Album'), { recursive: true });
  writeFileSync(join(legacyLibraryRoot(c.dataDir), 'Artist', 'Album', '01 Track.mp3'), 'x');
  const r = run(c, undefined);
  assert(r.got === legacyLibraryRoot(c.dataDir) && r.saves.length === 1 && r.saves[0] === r.got, 'audio in the old place, nothing saved: adopted');
  assert(r.logs.length === 1, 'and logged');
  assert(run(c, '/chosen/place').saves.length === 0, 'a saved folder is never replaced');
  assert(run(c, '  ').saves.length === 1, 'a blank setting counts as none');
}
{
  const c = mk('b');
  mkdirSync(legacyLibraryRoot(c.dataDir), { recursive: true });
  writeFileSync(join(legacyLibraryRoot(c.dataDir), 'notes.txt'), 'x');
  assert(run(c, undefined).saves.length === 0, 'an old folder with no audio is left alone');
  assert(run(mk('nothing'), undefined).saves.length === 0, 'no old folder: nothing');
}
{
  const c = mk('c');
  mkdirSync(legacyLibraryRoot(c.dataDir), { recursive: true });
  writeFileSync(join(legacyLibraryRoot(c.dataDir), 'a.mp3'), 'x');
  mkdirSync(c.defaultRoot, { recursive: true });
  writeFileSync(join(c.defaultRoot, 'b.mp3'), 'x');
  const r = run(c, undefined);
  assert(r.saves.length === 0 && r.logs.length === 1, 'files in both places: no guess, a log line');
}

// --- First ingest into an unsaved default saves it ----------------
{
  let t = 1_000_000;
  settleState.now = () => (t += 3000);
  const inbox = join(scratch, 'inbox');
  const library = join(scratch, 'Music', 'Booth', 'Library');
  mkdirSync(inbox, { recursive: true });
  // A WAV with no tags: readable by the tag reader, filed under Unknown Artist.
  const wav = Buffer.alloc(44 + 200);
  wav.write('RIFF', 0); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVE', 8); wav.write('fmt ', 12);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(8000, 24);
  wav.writeUInt32LE(16000, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(200, 40);
  writeFileSync(join(inbox, 'a.wav'), wav);

  // A root that is not the default is never saved, even when files are filed into it.
  const other = join(scratch, 'elsewhere', 'library');
  await runInboxIngest(inbox, other);
  const s0 = await runInboxIngest(inbox, other);
  assert(s0.ingested === 1, `filed into the other root, got ${s0.ingested}`);
  assert(!existsSync(settingsFile), 'a non-default root is not saved');
  assert(rememberLibraryRoot(other) === false, 'rememberLibraryRoot refuses a non-default root');
  writeFileSync(join(inbox, 'b.wav'), Buffer.concat([wav, Buffer.alloc(2)]));
  await runInboxIngest(inbox, library);
  assert(!existsSync(settingsFile), 'a pass that files nothing saves nothing');
  const s = await runInboxIngest(inbox, library);
  assert(s.ingested === 1, `the file is filed, got ${s.ingested}`);
  assert(readFileSync(settingsFile, 'utf8').includes(`BOOTH_LIBRARY_PATH=${library}`), 'the Booth folder is saved after the first filing');
  assert(env.BOOTH_LIBRARY_PATH === library, 'and live in the process');

  // Already saved: not touched.
  const before = readFileSync(settingsFile, 'utf8');
  assert(rememberLibraryRoot('/somewhere/else') === false && readFileSync(settingsFile, 'utf8') === before, 'a saved folder is not overwritten');
  // A suggestion (test build) is not saved as a choice.
  setEnv('BOOTH_LIBRARY_PATH', '');
  setEnv('BOOTH_SUGGESTED_LIBRARY_PATH', '/suggested');
  assert(rememberLibraryRoot('/suggested') === false, 'a suggested folder is not saved');
}

rmSync(scratch, { recursive: true, force: true });
console.log('verify-legacy-library: ok');
