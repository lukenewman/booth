/**
 * move-booth-folder.ts: one-off. Moves Booth's folder contents from
 * ~/Music/Booth into ~/Music/Booth/Library together with every path Booth
 * stores, so stars and notes stay attached to the moved files.
 *
 *   bun run scripts/move-booth-folder.ts --from ~/Music/Booth --to ~/Music/Booth/Library \
 *     [--db ~/.booth/booth.db] [--settings .booth-settings.env] [--port 5173] [--apply]
 *
 * Testing only: --fail-at=rewrite,settings,moveback,resurvey injects failures so the
 * recovery messages can be exercised on scratch copies. Never use it on real data.
 *
 * Dry run by default. Stop `bun dev` before --apply.
 *
 * Order of --apply: backup (sqlite3 .backup, never cp) -> move folders ->
 * rewrite the database in one transaction -> write the setting -> re-survey.
 * If the database rewrite fails after the move, the folders are moved back.
 */
import { Database } from 'bun:sqlite';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, resolve, sep } from 'node:path';
import { upsertEnvLine } from '../src/lib/server/settings_file';

// backup_place is where things lived as of the last cloud backup; the next cloud run rewrites it from the settings anyway.
const KNOWN = ['audio_file.path', 'match_key.key_value', 'catalog_entry.location', 'source_facets.value', 'backup_place.path'];
const AUDIO = new Set(['.mp3', '.flac', '.wav', '.aif', '.aiff', '.m4a', '.aac', '.ogg', '.opus', '.alac', '.wma']);
const DROP = 'Add to Library';

function fail(msg: string): never {
  console.error(`\nRefusing: ${msg}`);
  process.exit(1);
}

function arg(name: string, fallback?: string): string | undefined {
  const eq = process.argv.find((x) => x.startsWith(`--${name}=`));
  if (eq) return eq.slice(name.length + 3);
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : fallback;
}
const expand = (p: string) => resolve(p.startsWith('~') ? join(homedir(), p.slice(1)) : p);

const from = expand(arg('from') ?? '~/Music/Booth');
const to = expand(arg('to') ?? '~/Music/Booth/Library');
const dbPath = expand(arg('db') ?? '~/.booth/booth.db');
const settingsPath = expand(arg('settings') ?? '.booth-settings.env');
const port = Number(arg('port', '5173'));
const apply = process.argv.includes('--apply');

const failAt = (arg('fail-at') ?? '').split(',').filter(Boolean);
const inject = (where: string) => {
  if (failAt.includes(where)) throw new Error(`injected failure (${where})`);
};

if (!to.startsWith(from + sep) || to === from || to.slice(from.length + 1).includes(sep)) {
  fail('--to must be a direct child folder of --from (for example <from>/Library).');
}

// One entry per way Booth may store a path. Longest-form checks come first.
type Variant = { name: string; f: string; t: string };
function variants(): Variant[] {
  const f = from + '/';
  const t = to + '/';
  const out: Variant[] = [
    { name: 'file:// URL', f: 'file://' + encodeURI(f), t: 'file://' + encodeURI(t) },
    { name: 'JSON string', f: '"' + f, t: '"' + t },
  ];
  const home = homedir() + '/';
  if (f.startsWith(home) && t.startsWith(home)) {
    out.push({ name: 'tilde path', f: '~/' + f.slice(home.length), t: '~/' + t.slice(home.length) });
  }
  out.push({ name: 'plain path', f, t });
  return out;
}
const VARIANTS = variants();
/** The old folder itself, with no trailing slash (backup_place holds it that way): becomes --to. */
const BARE = VARIANTS.filter((x) => x.name === 'plain path' || x.name === 'tilde path').map((x) => ({ name: x.name, f: x.f.slice(0, -1), t: x.t.slice(0, -1) }));

type Kind = 'rewrite' | 'left' | 'done' | 'other';
/** What a stored value is, relative to the move. `left` = Add to Library or dotted entries, never moved. */
function classify(v: string): { kind: Kind; variant?: string } | null {
  for (const x of BARE) {
    if (v === x.f) return { kind: 'rewrite', variant: `${x.name}, the folder itself` };
    if (v === x.t) return { kind: 'done', variant: `${x.name}, the folder itself` };
  }
  for (const x of VARIANTS) {
    if (!v.startsWith(x.f)) continue;
    if (v.startsWith(x.t)) return { kind: 'done', variant: x.name };
    const rest = v.slice(x.f.length);
    const r = x.name === 'JSON string' ? rest.replace(/"$/, '') : rest;
    if (r === DROP || r.startsWith(DROP + '/') || r.startsWith('.')) return { kind: 'left', variant: x.name };
    return { kind: 'rewrite', variant: x.name };
  }
  // Holds the old prefix somewhere other than the start (ignoring places that are already under --to).
  let stripped = v;
  for (const x of VARIANTS) stripped = stripped.split(x.t).join('');
  if (VARIANTS.some((x) => stripped.includes(x.f))) return { kind: 'other' };
  return null;
}

type Cell = { col: string; known: boolean; rewrite: number; left: number; done: number; other: number; formats: Map<string, number> };

function textColumns(db: Database): { table: string; column: string }[] {
  const out: { table: string; column: string }[] = [];
  const tables = db.query<{ name: string }, []>("select name from sqlite_master where type='table' and name not like 'sqlite_%'").all();
  for (const { name } of tables) {
    for (const c of db.query<{ name: string; type: string }, []>(`pragma table_info("${name}")`).all()) {
      if (/TEXT|CHAR|CLOB|^$/i.test(c.type)) out.push({ table: name, column: c.name });
    }
  }
  return out;
}

function survey(db: Database): Cell[] {
  const cells: Cell[] = [];
  const needles = [...new Set([...VARIANTS.map((x) => x.f.replace(/^"/, '')), ...BARE.map((x) => x.f)])];
  for (const { table, column } of textColumns(db)) {
    const col = `${table}.${column}`;
    const cell: Cell = { col, known: KNOWN.includes(col), rewrite: 0, left: 0, done: 0, other: 0, formats: new Map() };
    const where = needles.map(() => `instr("${column}", ?) > 0`).join(' or ');
    const rows = db.query<{ v: string }, string[]>(`select "${column}" as v from "${table}" where typeof("${column}")='text' and (${where})`).all(...needles);
    for (const { v } of rows) {
      const c = classify(v);
      if (!c) continue;
      cell[c.kind]++;
      if (c.variant) cell.formats.set(c.variant, (cell.formats.get(c.variant) ?? 0) + 1);
    }
    if (cell.rewrite + cell.left + cell.done + cell.other > 0 || cell.known) cells.push(cell);
  }
  return cells;
}

function printSurvey(cells: Cell[]) {
  console.log('Stored paths under the old folder, per column:');
  for (const c of cells) {
    const fmt = [...c.formats].map(([k, n]) => `${k} ${n}`).join(', ') || 'none';
    console.log(`  ${c.col.padEnd(26)} to rewrite ${c.rewrite}, left alone ${c.left}, already under --to ${c.done}, other ${c.other}   (format: ${fmt})`);
  }
}

/** Problems that make the run unsafe, from a survey. */
function surveyProblems(cells: Cell[]): string[] {
  const p: string[] = [];
  for (const c of cells) {
    if (!c.known && c.rewrite + c.left + c.other > 0) p.push(`${c.col} holds the old folder (${c.rewrite + c.left + c.other} rows) and this script does not know how to rewrite it.`);
    if (c.known && c.other > 0) p.push(`${c.col} has ${c.other} rows holding the old folder in a shape this script does not rewrite.`);
  }
  return p;
}

function hasAudio(dir: string): boolean {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory() ? hasAudio(p) : AUDIO.has(e.name.slice(e.name.lastIndexOf('.')).toLowerCase())) return true;
  }
  return false;
}

/** Top-level entries of --from that move: not --to's branch, not Add to Library, not dotted. */
function entriesToMove(): string[] {
  const toTop = to.slice(from.length + 1).split(sep)[0];
  return readdirSync(from).filter((n) => n !== toTop && n !== DROP && !n.startsWith('.')).sort();
}

/** Where a server answers: anything but a clean connection refusal (a timeout, a reply, an odd error) counts as running. */
async function serverAnswers(): Promise<string | null> {
  for (const host of ['127.0.0.1', '[::1]', 'localhost']) {
    try {
      await fetch(`http://${host}:${port}/`, { signal: AbortSignal.timeout(2000) });
      return host;
    } catch (e) {
      const code = String((e as { code?: string }).code ?? '');
      const msg = String((e as Error).message ?? '');
      if (code === 'ConnectionRefused' || code === 'ECONNREFUSED' || /refused|Unable to connect/i.test(msg)) continue;
      return `${host} (no clear refusal: ${code || msg})`;
    }
  }
  return null;
}

/** Other processes holding the database (or its WAL) open. */
function dbHolders(): string[] {
  try {
    const r = Bun.spawnSync(['lsof', '-t', dbPath, dbPath + '-wal']);
    return r.stdout.toString().split('\n').map((x) => x.trim()).filter((x) => x && x !== String(process.pid));
  } catch {
    return []; // lsof missing: nothing to say
  }
}

const q = (p: string) => `'${p.replace(/'/g, `'\\''`)}'`;
function undoSteps(movedNames: string[], backupPath: string | null, dbChanged: boolean): string {
  const lines: string[] = [];
  for (const n of movedNames) lines.push(`  mv ${q(join(to, n))} ${q(join(from, n))}`);
  if (dbChanged && backupPath) lines.push(`  sqlite3 ${q(dbPath)} ".restore ${q(backupPath)}"`);
  return lines.length ? lines.join('\n') : '  (nothing to undo)';
}

/** Move folders back one at a time; each failure is reported, not fatal. Returns what is still in --to. */
function moveBack(list: string[]): string[] {
  const stuck: string[] = [];
  for (const n of [...list].reverse()) {
    try {
      inject('moveback');
      renameSync(join(to, n), join(from, n));
    } catch {
      stuck.push(n);
    }
  }
  return stuck;
}

function counts(db: Database) {
  const one = (q: string) => db.query<{ n: number }, []>(q).get()!.n;
  return { tracks: one('select count(*) n from track'), files: one('select count(*) n from audio_file') };
}

// ---- preflight ----
console.log(apply ? 'APPLY' : 'Dry run (nothing is changed)');
console.log(`  from     ${from}\n  to       ${to}\n  database ${dbPath}\n  settings ${settingsPath}`);

if (!existsSync(from) || !statSync(from).isDirectory()) fail(`${from} is not a folder.`);
if (!existsSync(dbPath)) fail(`no database at ${dbPath}.`);
const answering = await serverAnswers();
if (answering) fail(`something answers on port ${port} (${answering}). Stop bun dev first (or pass --port for a port nothing uses).`);
const holders = dbHolders();
if (holders.length) fail(`another process has the database open (pid ${holders.join(', ')}). Stop it first.`);

const db = new Database(dbPath, apply ? undefined : { readonly: true });
const running = db.query<{ n: number }, []>("select count(*) n from takeover_run where state = 'running'").get()!.n;
if (running > 0) fail('a takeover is running.');
const handovers = db.query<{ name: string }, []>("select name from sqlite_master where type='table' and name='handover_file'").get()
  ? db.query<{ n: number }, []>('select count(*) n from handover_file').get()!.n
  : 0;
if (handovers > 0) {
  const msg = `${handovers} hand-over record${handovers === 1 ? " exists" : "s exist"} (originals Booth moved aside, with the paths they came from). This script does not rewrite those paths, so moving the folder could leave them pointing at the old place. Check where the kept originals live and whether any sit under ${from}, then ask for a script update before moving.`;
  if (apply) fail(msg);
  console.log(`\nNote: ${msg}\n  --apply will refuse until this is dealt with.`);
}
if (existsSync(to) && hasAudio(to)) fail(`${to} already holds audio files.`);

const names = entriesToMove();
const collide = existsSync(to) ? names.filter((n) => existsSync(join(to, n))) : [];
if (collide.length) fail(`${collide.length} entr${collide.length === 1 ? 'y' : 'ies'} already exist in ${to}, so nothing would be moved.`);

const before = counts(db);
const cells = survey(db);
printSurvey(cells);
const problems = surveyProblems(cells);
if (problems.length) fail('\n  ' + problems.join('\n  '));

console.log(`\nFolders to move into ${to} (${names.length}):`);
for (const n of names) console.log(`  ${n}`);
console.log(`Left in place: ${[DROP, 'dotted entries', basename(to)].join(', ')}`);
console.log(`Database now: ${before.tracks} tracks, ${before.files} files`);

if (!apply) {
  const rel = (p: string) => (p.startsWith(homedir()) ? '~' + p.slice(homedir().length) : p);
  const extra = (arg('port') ? ` --port ${port}` : '');
  console.log(`\nTo run it for real, in this order:
  1. Stop bun dev and quit booth.app.
  2. bun run scripts/move-booth-folder.ts --from ${rel(from)} --to ${rel(to)} --db ${rel(dbPath)} --settings ${rel(settingsPath)}${extra} --apply
  3. Re-export Library.xml from Music.app (File > Library > Export Library…) to the usual place, BEFORE starting bun dev again. The old export still lists the old paths, and a sync on it would treat the moved files as missing.
  4. Start bun dev and sync.`);
  process.exit(0);
}

// ---- apply ----
// 1. Backup beside the database.
const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..*/, '');
const backup = `${dbPath}.before-move-${stamp}`;
db.run('pragma wal_checkpoint(TRUNCATE)');
const bk = Bun.spawnSync(['sqlite3', dbPath, `.backup '${backup.replace(/'/g, "''")}'`]);
if (bk.exitCode !== 0 || !existsSync(backup)) fail(`backup failed: ${bk.stderr.toString().trim()}`);
console.log(`\n1. Backup written: ${backup}`);

// 2. Move.
mkdirSync(to, { recursive: true });
const moved: string[] = [];
try {
  for (const n of names) {
    renameSync(join(from, n), join(to, n));
    moved.push(n);
  }
} catch (e) {
  const stuck = moveBack(moved);
  console.error(`\nA move failed (${(e as Error).message}). The database was not touched.`);
  if (stuck.length) console.error(`Could not move ${stuck.length} folders back. Put them back by hand:\n${undoSteps(stuck, null, false)}`);
  else console.error(`Moved everything back to ${from}.`);
  console.error(`Backup: ${backup}`);
  process.exit(1);
}
console.log(`2. Moved ${moved.length} folders.`);

// 3. Rewrite in one transaction.
try {
  const tx = db.transaction(() => {
    for (const k of KNOWN) {
      const [table, column] = k.split('.');
      for (const x of VARIANTS) {
        db.run(
          `update "${table}" set "${column}" = ?2 || substr("${column}", length(?1) + 1)
           where typeof("${column}")='text' and substr("${column}", 1, length(?1)) = ?1
             and substr("${column}", 1, length(?2)) <> ?2
             and "${column}" <> substr(?2, 1, length(?2) - 1)
             and substr("${column}", length(?1) + 1, ${DROP.length + 1}) <> ?3
             and substr("${column}", length(?1) + 1) not in (?4, ?5)
             and substr("${column}", length(?1) + 1, 1) <> '.'`,
          [x.f, x.t, DROP + '/', DROP, DROP + '"'],
        );
      }
      for (const x of BARE) db.run(`update "${table}" set "${column}" = ?2 where "${column}" = ?1`, [x.f, x.t]);
    }
    inject('rewrite');
  });
  tx();
} catch (e) {
  console.error(`\nThe database rewrite failed (${(e as Error).message}). The database is unchanged (rolled back).`);
  const stuck = moveBack(moved);
  if (stuck.length) {
    console.error(`Moved ${moved.length - stuck.length} folders back to ${from}, but ${stuck.length} are still in ${to}. Put them back by hand:\n${undoSteps(stuck, null, false)}`);
  } else {
    console.error(`I moved all folders back to ${from}. Nothing else changed.`);
  }
  console.error(`Backup: ${backup}`);
  process.exit(1);
}
console.log('3. Rewrote stored paths in one transaction.');

// 4. Setting.
const text = existsSync(settingsPath) ? readFileSync(settingsPath, 'utf8') : '';
try {
  inject('settings');
  writeFileSync(settingsPath, upsertEnvLine(text, 'BOOTH_LIBRARY_PATH', to));
  console.log(`4. Wrote BOOTH_LIBRARY_PATH to ${settingsPath}.`);
} catch (e) {
  console.error(`\n4. Could not write the setting (${(e as Error).message}). The folders and database ARE moved and consistent.`);
  console.error(`Add this line to ${settingsPath} by hand, then start bun dev:\n  BOOTH_LIBRARY_PATH=${to}`);
  console.error(`(To undo everything instead:\n${undoSteps(moved, backup, true)})`);
  process.exit(3);
}

// 5. Re-survey.
const after = survey(db);
const after2 = counts(db);
const stillOld = after.reduce((n, c) => n + c.rewrite + c.other, 0);
printSurvey(after);
console.log(`Database after: ${after2.tracks} tracks, ${after2.files} files`);
if (failAt.includes('resurvey') || stillOld > 0 || after2.tracks !== before.tracks || after2.files !== before.files) {
  console.error(`\nCheck failed: ${stillOld} rows still hold the old folder, or the counts changed. Do not start bun dev. To undo everything:\n${undoSteps(moved, backup, true)}`);
  process.exit(2);
}
console.log('5. Re-survey clean: no stored path left under the old folder outside --to, counts unchanged.');
