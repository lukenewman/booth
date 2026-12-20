/**
 * The first run (BOO-251): which step a new DJ is on, when Continue opens, and
 * who never sees it. Load-bearing claims:
 *  - anyone with a source or a library before this shipped counts as set up,
 *    and gets no first-visit notes;
 *  - quitting resumes: at the question with nothing connected, else at "coming in";
 *  - a sync that finished empty or failed still opens Continue, so nobody is stuck;
 *  - a folder added after the last sync, and a run Booth quit in the middle of,
 *    both read as working, not as done, empty or failed;
 *  - the question about usage numbers (BOO-243) is asked once, past the source
 *    question, and Continue without an answer is a no that never undoes a yes.
 *  - rekordbox (BOO-341) shows how its import stands, not the last sync, and
 *    connecting its export brings nothing in: until an import, it's still the question.
 * In-memory databases only.
 *
 * Run: bun run verify scripts/verify-first-run.ts
 */
import { Database } from 'bun:sqlite';
import { runMigrations } from '../src/lib/server/db/migrate';
import { arrivalState, broughtIn, noteFor, type ArrivalInput, type FirstRunView } from '../src/lib/firstRun';
import { dismissNote, finishFirstRun, firstRunView, type FirstRunDeps } from '../src/lib/server/library/firstRun';

let failed = 0;
function eq(got: unknown, want: unknown, what: string) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok ? '' : `: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`);
}

function newDb(): Database {
  const db = new Database(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  runMigrations(db);
  db.exec(`INSERT INTO artist (id, name) VALUES ('a1', 'Example Artist')`);
  return db;
}
const addRelease = (db: Database, id = 'r1') => db.prepare(`INSERT INTO release (id, title, artist_id) VALUES (?, 'Example Album', 'a1')`).run(id);
const addTrack = (db: Database, id = 't1') => db.prepare(`INSERT INTO track (id, title, artist_id) VALUES (?, 'Example Track', 'a1')`).run(id);
const addFolder = (db: Database, path: string) => db.prepare(`INSERT INTO folder_source (id, path) VALUES (?, ?)`).run(path, path);
let runs = 0;
function addRun(db: Database, source: string, r: { finished?: boolean; error?: string; summary?: unknown } = {}) {
  const at = `2026-01-01T00:00:${String(++runs).padStart(2, '0')}.000Z`;
  db.prepare(`INSERT INTO sync_run (id, source, started_at, finished_at, summary, error) VALUES (?, ?, ?, ?, ?, ?)`)
    .run(`run${runs}`, source, at, r.finished === false ? null : at, r.summary ? JSON.stringify(r.summary) : null, r.error ?? null);
}

let settings = new Map<string, string>();
const saved = (key: string) => settings.get(key);
let rekordbox: FirstRunDeps['rekordbox'] = null;
function deps(connected: Partial<FirstRunDeps['connected']> = {}, syncing: ('local' | 'discogs')[] = []): FirstRunDeps {
  return {
    connected: { itunes: false, discogs: false, other: false, ...connected },
    rekordbox,
    syncing: (s) => syncing.includes(s),
    read: (k) => settings.get(k),
    write: (k, v) => void settings.set(k, v),
  };
}
/** A view from a clean settings file, with the first run's own progress as given. */
function view(db: Database, connected: Partial<FirstRunDeps['connected']>, progress?: string, syncing: ('local' | 'discogs')[] = []): FirstRunView {
  settings = new Map(progress ? [['BOOTH_FIRST_RUN', progress]] : []);
  return firstRunView(db, deps(connected, syncing));
}

// What a source is doing.
const v = (over: Partial<ArrivalInput>) => arrivalState({ syncing: false, lastRun: { error: null }, read: true, online: null, items: 5, ...over });
eq(v({}), 'done', 'done');
eq(v({ items: 0 }), 'empty', 'empty');
eq(v({ syncing: true, lastRun: { error: 'x' } }), 'working', 'a retry reads as working');
eq(v({ syncing: true }), 'done', 'already in, while the sync it shares reads a new folder');
eq(v({ syncing: true, items: 0 }), 'working', 'nothing in yet, so this sync is its first');
eq(v({ syncing: true, read: false, items: 0 }), 'working', 'the folder just added');
eq(v({ syncing: true, lastRun: null }), 'working', 'the first import');
eq(v({ lastRun: null }), 'working', 'never finished a sync');
eq(v({ read: false, items: 0 }), 'working', 'a folder added after the last sync is still to be read');
eq(v({ lastRun: { error: 'offline' } }), 'failed', 'failed');
eq(v({ online: false, items: 0 }), 'offline', 'drive unplugged');

// When Browse has something new to ask for.
{
  const at = (tracks: number, ...states: FirstRunView['sources'][number]['state'][]): FirstRunView => ({
    step: 'done', releases: 0, tracks, canContinue: true, notes: [], askUsage: false,
    sources: states.map((state, i) => ({ id: `s${i}`, kind: 'folder', name: 'x', state, items: 0, problem: null })),
  });
  eq(broughtIn(at(1, 'working'), at(1, 'working')), false, 'nothing new while it still reads');
  eq(broughtIn(at(1, 'working'), at(2, 'working')), false, 'more tracks alone: Discogs adds tracklists one record at a time, for minutes');
  eq(broughtIn(at(1, 'working'), { ...at(1, 'working'), releases: at(1, 'working').releases + 1 }), true, 'more releases');
  eq(broughtIn(at(1, 'working'), at(1, 'done')), true, 'a source that stopped, though the totals look the same');
  eq(broughtIn(at(1, 'done'), at(1, 'working')), false, 'a source that started');
  eq(broughtIn(null, at(1, 'done')), false, 'the first look has nothing to compare with');
}

// Which first-visit note goes where.
eq(noteFor({ section: 'library', item: 'all' }, false), null, 'Browse has none');
eq(noteFor({ section: 'library', item: 'unvetted' }, false), 'intake', 'unvetted');
eq(noteFor({ section: 'library', item: 'untagged' }, false), null, 'nor does Untagged');
eq(noteFor({ section: 'hub', item: 'library' }, false), 'settings', 'settings');
eq(noteFor({ section: 'stick', item: 's1' }, false), 'stick', 'stick');
eq(noteFor({ section: 'playlist', item: 'p1' }, true), 'gig', 'gig');
eq(noteFor({ section: 'playlist', item: 'p1' }, false), null, 'a plain playlist has none');
eq(noteFor({ section: 'library', item: 'attention' }, false), null, 'nor does needs attention');

// Who sees it, and where they resume.
const emptyDb = newDb();
const libraryDb = newDb();
addRelease(libraryDb);
const trackDb = newDb();
addTrack(trackDb);
eq(view(emptyDb, {}).step, 'question', 'fresh install');
eq(saved('BOOTH_FIRST_RUN'), 'started', 'and remembers it started');
eq(view(emptyDb, { discogs: true }, 'started').step, 'coming-in', 'quit after connecting resumes');
eq(view(emptyDb, {}, 'started').step, 'question', 'quit before connecting asks again');
eq(view(emptyDb, { discogs: true }).step, 'done', 'a source but no library before this shipped');
eq(saved('BOOTH_FIRST_RUN'), 'existing', 'and remembers they were here already');
eq(view(emptyDb, { other: true }).step, 'done', 'rekordbox or Bandcamp counts too');
eq(view(emptyDb, { other: true }, 'started').step, 'question', 'an export connected but not imported yet: still the question');
eq(view(libraryDb, {}).step, 'done', 'a library but no source');
eq(view(trackDb, {}).step, 'done', 'a lone track is a library too');
eq(view(libraryDb, {}).notes, [], 'no notes for an existing user');
eq(view(emptyDb, {}, 'done').step, 'done', 'disconnecting everything later does not bring it back');
eq(view(emptyDb, {}, 'existing').step, 'done', 'nor for someone who was here already');
eq(view(emptyDb, {}, 'done').notes, ['gig', 'stick', 'settings', 'intake'], 'a new user gets every note');
{
  const db = newDb();
  addFolder(db, '/Music/Old');
  eq(view(db, {}).step, 'done', 'a folder counts as a source from before');
}

// Sources and Continue.
const states = (x: FirstRunView) => x.sources.map((s) => [s.kind, s.state]);
{
  const db = newDb();
  const working = view(db, { itunes: true }, 'started', ['local']);
  eq(states(working), [['itunes', 'working']], 'iTunes while its sync runs');
  eq(working.canContinue, false, 'Continue is closed with nothing in');
  eq(finishFirstRun(db, deps({ itunes: true }, ['local'])), false, 'and finishing is refused');
  eq(saved('BOOTH_FIRST_RUN'), 'started', 'and writes nothing');
  addTrack(db);
  const one = view(db, { itunes: true }, 'started', ['local']);
  eq([one.tracks, one.canContinue], [1, true], 'one track in opens Continue');
  eq(finishFirstRun(db, deps({ itunes: true }, ['local'])), true, 'and finishing works');
  eq(saved('BOOTH_FIRST_RUN'), 'done', 'and is remembered');
}
{
  const db = newDb();
  addRun(db, 'discogs');
  const x = view(db, { discogs: true }, 'started');
  eq([states(x), x.canContinue], [[['discogs', 'empty']], true], 'an empty Discogs collection still opens Continue');
}
{
  const db = newDb();
  addRun(db, 'discogs', { error: 'offline' });
  const x = view(db, { discogs: true }, 'started');
  eq([states(x), x.sources[0].problem, x.canContinue], [[['discogs', 'failed']], 'offline', true], 'a failed sync opens Continue and says why');
  eq(view(db, { discogs: true }, 'started', ['discogs']).sources[0].problem, null, 'a retry drops the old error');
}
{
  const db = newDb();
  addRun(db, 'local', { finished: false });
  const x = view(db, { itunes: true }, 'started');
  eq([states(x), x.canContinue], [[['itunes', 'working']], false], 'a run Booth quit in the middle of is working, not failed');
}
{
  const db = newDb();
  addRun(db, 'local', { error: 'first try failed' });
  addRun(db, 'local', { finished: false });
  eq(states(view(db, { itunes: true }, 'started')), [['itunes', 'failed']], 'the newest finished run is the one that counts');
}
{
  const db = newDb();
  addRun(db, 'local', { summary: { folders: [{ root: '/Music/Read', files: 3, online: true }, { root: '/Volumes/Gone', files: 0, online: false }, { root: '/Music/Empty', files: 0, online: true }] } });
  db.exec(`INSERT INTO audio_file (id, path) VALUES ('f1', '/a.mp3'), ('f2', '/b.mp3');
    INSERT INTO catalog_entry (catalog, catalog_id, file_id, location, seen_at) VALUES ('music', 'P1', 'f1', '/a.mp3', 'x'), ('rekordbox', 'R1', 'f2', '/b.mp3', 'x');`);
  for (const p of ['/Music/Read', '/Volumes/Gone', '/Music/Empty', '/Music/Just added']) addFolder(db, p);
  addRun(db, 'discogs');
  addRelease(db);
  db.exec(`INSERT INTO source_link (entity_kind, entity_id, source, external_id, match_method) VALUES ('release', 'r1', 'discogs', '1', 'x'), ('release', 'r1', 'local', '2', 'x')`);
  const x = view(db, { itunes: true, discogs: true }, 'started');
  eq(x.sources.map((s) => [s.kind, s.name, s.state, s.items]), [
    ['itunes', 'iTunes', 'done', 1],
    ['folder', '/Music/Empty', 'empty', 0],
    ['folder', '/Music/Just added', 'working', 0],
    ['folder', '/Music/Read', 'done', 3],
    ['folder', '/Volumes/Gone', 'offline', 0],
    ['discogs', 'Discogs', 'done', 1],
  ], 'each source with its own state and count');
}

// rekordbox: its state is the import's.
{
  const db = newDb();
  db.exec(`INSERT INTO audio_file (id, path) VALUES ('f0', '/0.mp3')`);
  db.exec(`INSERT INTO catalog_entry (catalog, catalog_id, file_id, location, seen_at) VALUES ('music', 'P1', 'f0', '/0.mp3', 'x')`);
  for (let i = 1; i <= 4; i++) {
    db.prepare(`INSERT INTO audio_file (id, path) VALUES (?, ?)`).run(`f${i}`, `/${i}.mp3`);
    db.prepare(`INSERT INTO catalog_entry (catalog, catalog_id, file_id, location, seen_at) VALUES ('rekordbox', ?, ?, ?, 'x')`).run(`R${i}`, `f${i}`, `/${i}.mp3`);
  }
  const rb = (state: FirstRunDeps['rekordbox'], on = db, connected: Partial<FirstRunDeps['connected']> = {}) => {
    rekordbox = state;
    const v = view(on, { other: true, ...connected }, 'started');
    rekordbox = null;
    return v;
  };
  const done = { phase: 'done', newTracks: 4, missingFiles: 0, left: 0, playlists: null } as const;
  eq([rb({ phase: 'tracks', newTracks: 4 }).step, rb({ phase: 'tracks', newTracks: 4 }).sources[0].state], ['coming-in', 'working'], 'importing');
  eq([rb({ phase: 'cues', newTracks: 4 }).sources[0].state, rb({ phase: 'playlists', newTracks: 4 }).sources[0].state], ['working', 'working'], 'still importing while cues and playlists come over');
  eq(rb({ phase: 'tracks', newTracks: 4 }, newDb()).canContinue, false, 'Continue is closed until something is in');
  eq(rb({ phase: 'failed', step: 'interrupted', message: null }).sources[0].problem, 'The import didn’t finish.', 'quit partway');
  eq(rb({ phase: 'failed', step: 'tracks', message: 'x' }, newDb()).canContinue, true, 'a failed import still opens Continue');
  eq(rb(done).sources[0], { id: 'rekordbox', kind: 'rekordbox', name: 'rekordbox', state: 'done', items: 4, problem: null }, 'in, with its count');
  eq(rb(done, newDb()).sources[0].state, 'empty', 'nothing came in');
  addRun(db, 'local', { error: 'a later sync failed' });
  eq(rb(done).sources[0].state, 'done', 'a later failed sync says nothing about the import');
  eq(rb(done, db, { itunes: true, discogs: true }).sources.map((s) => s.kind), ['itunes', 'rekordbox', 'discogs'], 'listed after iTunes');
}

// Finishing and notes.
settings = new Map([['BOOTH_FIRST_RUN', 'existing']]);
eq([finishFirstRun(emptyDb, deps()), saved('BOOTH_FIRST_RUN')], [true, 'existing'], 'finishing again changes nothing, so an existing user gets no notes');
settings = new Map([['BOOTH_FIRST_RUN', 'done']]);
dismissNote('gig', deps());
dismissNote('gig', deps());
eq(saved('BOOTH_NOTES_SEEN'), 'gig', 'dismissing twice stores it once');
eq(firstRunView(emptyDb, deps()).notes, ['stick', 'settings', 'intake'], 'and leaves the other three');
dismissNote('stick', deps());
eq(saved('BOOTH_NOTES_SEEN'), 'gig,stick', 'a second note joins the list');

// The question about usage numbers (BOO-243).
{
  const asks = (db: Database, connected: Partial<FirstRunDeps['connected']>, progress: string, answer?: string) => {
    settings = new Map([['BOOTH_FIRST_RUN', progress], ...(answer ? [['BOOTH_USAGE_SHARE', answer] as [string, string]] : [])]);
    return firstRunView(db, deps(connected)).askUsage;
  };
  eq(asks(emptyDb, {}, 'started'), false, 'not asked at the question');
  eq([asks(emptyDb, { discogs: true }, 'started'), asks(libraryDb, {}, 'done'), asks(libraryDb, {}, 'existing')], [true, true, true], 'asked while music comes in, after the first run, and of someone already here');
  eq(['yes', 'no'].flatMap((a) => [asks(emptyDb, { discogs: true }, 'started', a), asks(libraryDb, {}, 'done', a), asks(libraryDb, {}, 'existing', a)]), [false, false, false, false, false, false], 'never once answered, either way');

  settings = new Map([['BOOTH_FIRST_RUN', 'started']]);
  eq([finishFirstRun(emptyDb, deps({ discogs: true })), saved('BOOTH_USAGE_SHARE')], [false, undefined], 'Continue while closed answers nothing');
  eq([finishFirstRun(libraryDb, deps({ discogs: true })), saved('BOOTH_USAGE_SHARE')], [true, 'no'], 'Continue without answering is a no');
  eq(firstRunView(libraryDb, deps({ discogs: true })).askUsage, false, 'so Browse does not ask again');
  settings = new Map([['BOOTH_FIRST_RUN', 'started'], ['BOOTH_USAGE_SHARE', 'yes']]);
  eq([finishFirstRun(libraryDb, deps({ discogs: true })), saved('BOOTH_USAGE_SHARE')], [true, 'yes'], 'and Continue leaves a yes alone');
}

if (failed) { console.error(`\n${failed} failed`); process.exit(1); }
console.log('\nall ok');
