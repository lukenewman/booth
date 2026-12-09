/**
 * Choosing where the drop folder lives (BOO-242): every refusal rule, the
 * sibling/inside-Booth's-folder cases, files waiting, and that Booth's folder
 * still refuses the drop folder. Temp directories and a scratch database only;
 * the settings file is redirected before anything is imported.
 *
 * Run: bun verify scripts/verify-drop-folder-choice.ts
 */
import { Database } from 'bun:sqlite';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) {
    console.error(`FAIL: ${msg}`);
    process.exit(1);
  }
}

const scratch = mkdtempSync(join(tmpdir(), 'booth-dropchoice-'));
const settingsFile = join(scratch, 'settings.env');
// Before anything is imported: writeSetting must never reach the real file.
process.env.BOOTH_SETTINGS_PATH = settingsFile;
process.env.BOOTH_DB_PATH = join(scratch, 'scratch.db');
process.on('exit', () => rmSync(scratch, { recursive: true, force: true }));

const { runMigrations } = await import('../src/lib/server/db/migrate');
const { checkDropFolder, chooseDropFolder, DropFolderError } = await import('../src/lib/server/library/dropFolder');
const { chooseBoothFolder } = await import('../src/lib/server/takeover/runner');
const { setEnv } = await import('../src/lib/server/env');

const db = new Database(join(scratch, 'scratch.db'));
runMigrations(db);

const HOME_MSG = 'That’s your whole home folder. Pick a folder of its own.';
const WAITING_MSG = 'Files are still waiting in the drop folder. Let them finish, or move them out, first.';
const overlap = (why: string) => `That folder overlaps ${why}. Pick a folder of its own.`;

function refusal(fn: () => unknown): string | null {
  try {
    fn();
    return null;
  } catch (e) {
    if (e instanceof DropFolderError) return e.message;
    throw e;
  }
}

const base = join(scratch, 'Music', 'Booth');
const lib = join(base, 'Library');
const idle = { path: join(base, 'Add to Library'), waiting: 0 };
const forbidden = [
  { path: lib, why: 'Booth’s folder', insideOnly: true },
  { path: join(scratch, 'a', 'Crates'), why: 'a folder Booth reads music from' },
  { path: join(scratch, 'b', 'Media.localized'), why: 'Music.app’s media folder' },
  { path: join(scratch, 'c', 'Backups'), why: 'a backup folder' },
];
const check = (path: string, current = idle, f = forbidden) => refusal(() => checkDropFolder(path, { current, forbidden: f }));

// 1. Absolute path required.
assert(check('Add to Library') === 'Give the folder’s full path.', `relative path: ${check('Add to Library')}`);
assert(check('~/Music/Drop') === 'Give the folder’s full path.', 'unexpanded tilde is not absolute');

// 2. The same path as now is fine, even when it would otherwise be refused.
assert(check(idle.path) === null, 'same path ok');
assert(check(idle.path + '/') === null, 'same path with trailing slash ok');
{
  const inside = { path: join(base, 'Add to Library'), waiting: 3 };
  const booth = [{ path: base, why: 'Booth’s folder', insideOnly: true }];
  assert(check(inside.path, inside, booth) === null, 'unchanged path ok even inside Booth’s folder and with files waiting');
}

// 3. Home folder and above.
assert(check(homedir()) === HOME_MSG, 'home refused');
assert(check(homedir() + '/') === HOME_MSG, 'home with slash refused');
assert(check(join(homedir(), '..')) === HOME_MSG, 'above home refused');
assert(check('/') === HOME_MSG, 'root refused');
assert(check(join(homedir(), 'Music', 'Drop')) !== HOME_MSG, 'a folder in home is not the home folder');

// 4. Files waiting: refused with the plain reason; checked before overlap.
{
  const busy = { path: idle.path, waiting: 2 };
  assert(check(join(scratch, 'Elsewhere'), busy) === WAITING_MSG, 'waiting refuses');
  assert(check(join(scratch, 'c', 'Backups', 'x'), busy) === WAITING_MSG, 'waiting reported before overlap');
  assert(check(join(scratch, 'Elsewhere'), idle) === null, 'nothing waiting: elsewhere is fine');
}

// 5. Overlaps.
assert(check(join(base, 'Add to Library 2')) === null, 'sibling of Booth’s folder ok');
assert(check(join(base, 'Add to Library')) === null, 'default drop beside default Booth folder ok');
assert(check(lib) === overlap('Booth’s folder'), 'Booth’s folder itself refused');
assert(check(join(lib, 'Inbox')) === overlap('Booth’s folder'), 'inside Booth’s folder refused');
assert(check(base) === null, 'a folder holding Booth’s folder is allowed (only "inside it" is refused)');
assert(check(join(lib + ' Extra')) === null, 'name prefix is not inside');
for (const f of forbidden.slice(1)) {
  assert(check(f.path) === overlap(f.why), `equal to ${f.why} refused`);
  assert(check(join(f.path, 'Drops')) === overlap(f.why), `inside ${f.why} refused`);
  assert(check(join(f.path, '..')) === overlap(f.why), `around ${f.why} refused`);
}

// 5b. Luke's layout before migration: Booth's folder is still ~/Music/Booth.
{
  const old = [{ path: base, why: 'Booth’s folder', insideOnly: true }];
  const fresh = check(join(base, 'Add to Library'), { path: join(scratch, 'Other'), waiting: 0 }, old);
  assert(fresh === overlap('Booth’s folder'), `new choice inside old-layout Booth folder refused: ${fresh}`);
}

// 6. chooseDropFolder: scratch DB, temp settings, stubbed re-arm.
const savedInbox = join(scratch, 'saved-inbox');
setEnv('BOOTH_INBOX_PATH', join(scratch, 'inbox-now'));
setEnv('BOOTH_LIBRARY_PATH', join(scratch, 'lib-now'));
mkdirSync(join(scratch, 'inbox-now'), { recursive: true });
let rearmed = 0;
const rearm = () => { rearmed++; return Promise.resolve(); };
{
  const got = chooseDropFolder(db, savedInbox, { rearm });
  assert(got === savedInbox, 'returns the chosen path');
  assert(existsSync(savedInbox), 'creates the folder');
  assert(process.env.BOOTH_INBOX_PATH === savedInbox, 'env updated');
  assert(readFileSync(settingsFile, 'utf8').includes(`BOOTH_INBOX_PATH=${savedInbox}`), 'setting written to the temp settings file');
  assert(rearmed === 1, 're-arms the watcher once');
}

// Same path again: ok, nothing changes.
{
  const before = readFileSync(settingsFile, 'utf8');
  assert(chooseDropFolder(db, savedInbox, { rearm }) === savedInbox, 'same path ok');
  assert(readFileSync(settingsFile, 'utf8') === before, 'settings unchanged');
}

// Files waiting: refused, nothing moved, nothing saved. Sidecar files and Already in Booth don't count.
{
  const waiting = join(savedInbox, 'Album');
  mkdirSync(waiting, { recursive: true });
  writeFileSync(join(waiting, 'a.flac'), Buffer.alloc(50));
  const before = readFileSync(settingsFile, 'utf8');
  const next = join(scratch, 'next-inbox');
  rearmed = 0;
  const msg = refusal(() => chooseDropFolder(db, next, { rearm }));
  assert(msg === WAITING_MSG, `waiting refused: ${msg}`);
  assert(existsSync(join(waiting, 'a.flac')), 'file not moved');
  assert(!existsSync(next), 'new folder not created');
  assert(readFileSync(settingsFile, 'utf8') === before && process.env.BOOTH_INBOX_PATH === savedInbox, 'nothing saved');
  assert(rearmed === 0, 'no re-arm on refusal');
  rmSync(join(waiting, 'a.flac'));
  mkdirSync(join(savedInbox, 'Already in Booth'), { recursive: true });
  writeFileSync(join(savedInbox, 'Already in Booth', 'done.flac'), Buffer.alloc(50));
  writeFileSync(join(savedInbox, 'cover.jpg'), Buffer.alloc(5));
  assert(refusal(() => chooseDropFolder(db, next, { rearm })) === null, 'only finished files and sidecars: allowed');
  assert(existsSync(next), 'created the new folder');
}

// Inside Booth's folder: refused, nothing created.
{
  setEnv('BOOTH_LIBRARY_PATH', join(scratch, 'lib-now'));
  const inside = join(scratch, 'lib-now', 'Drops');
  assert(refusal(() => chooseDropFolder(db, inside, { rearm })) === overlap('Booth’s folder'), 'inside Booth’s folder refused');
  assert(!existsSync(inside), 'nothing created');
}

// A folder source and a backup folder are refused.
{
  const src = join(scratch, 'Crates');
  db.prepare(`INSERT INTO folder_source (id, path) VALUES ('f1', ?)`).run(src);
  assert(refusal(() => chooseDropFolder(db, join(src, 'x'), { rearm })) === overlap('a folder Booth reads music from'), 'folder source refused');
}

// Not a path it can use (a file in the way).
{
  const file = join(scratch, 'a-file');
  writeFileSync(file, 'x');
  assert(refusal(() => chooseDropFolder(db, join(file, 'sub'), { rearm })) === 'Booth can’t write to that folder.', 'unwritable refused plainly');
}

// 7. Booth's folder still refuses the drop folder.
{
  setEnv('BOOTH_INBOX_PATH', join(scratch, 'drop-now'));
  let msg = '';
  try {
    chooseBoothFolder(db, join(scratch, 'drop-now', 'Library'));
  } catch (e) {
    msg = (e as Error).message;
  }
  assert(msg === overlap('Booth’s drop folder'), `Booth's folder refuses the drop folder: ${msg}`);
}

assert(!readFileSync(settingsFile, 'utf8').includes('BOOTH_LIBRARY_PATH'), 'Booth’s folder was never saved');
console.log('verify-drop-folder-choice: OK');
