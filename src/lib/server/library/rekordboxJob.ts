import type { ImportSummary } from '$lib/playlistImport';
import type { Database } from 'bun:sqlite';
import { copyFileSync, existsSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { readRekordboxCollection, type RekordboxTrack } from '../cdj/rekordbox-xml';
import { liveDeps } from '../edits/live';
import { readImportChoices, saveImportChoices, type ImportChoices } from '../grid/rekordboxChoice';
import { resolvedLibraryRoot } from '../sources/local/ingest_env';
import type { SourcePlaylist } from '../sources/local/musicPlaylists';
import { rekordboxCopyPath } from '../sources/local/rekordboxCatalog';
import { importPlaylists } from './playlistImport';
import { scopeKeys } from './playlistScope';
import { lastRekordboxImport, trackIdsByPath } from './rekordbox';
import { runRekordboxImport } from './rekordboxImport';
import { readRekordboxPlaylists } from './rekordboxPlaylists';
import { readBring, saveBring, selectTracks, whatLeaves, type Bring, type Leaving, type PickedPlaylist } from './rekordboxTracks';
import { runFreshSync, syncInFlight, syncSettled } from './sync_run';

/**
 * An import from rekordbox, start to finish (BOO-341): replace Booth's copy of
 * the export, sync, bring cues and grids over, copy playlists. Tracks first,
 * so cues and playlists have something to attach to.
 *
 * Until the tracks are in, a failure puts everything back as it was. After
 * that the tracks stay, and the import is left unfinished in the database, so
 * trying again, also after Booth was quit partway, picks up with the same choices.
 */
export interface ImportRequest {
  bring: Bring;
  choices: ImportChoices;
  /** Playlists to copy, with the whole collection. */
  playlists: string[];
  /** The export the dialog previewed (its file time), and how many tracks it said would leave. */
  previewed: { modifiedAt: string; leaving: number };
  /** Ticked "This is the right library". */
  rightLibrary: boolean;
}

export type ImportState =
  | { phase: 'idle' }
  | { phase: 'tracks' | 'cues' | 'playlists'; newTracks: number }
  | { phase: 'done'; newTracks: number; missingFiles: number; left: number; playlists: ImportSummary | null }
  | { phase: 'failed'; step: 'export' | 'tracks' | 'cues' | 'playlists' | 'interrupted'; message: string | null };

/** The export isn't what the dialog previewed, or is another library's. Nothing was changed. */
export class ImportRefused extends Error {
  constructor(readonly problem: 'changed' | 'another_library') { super(problem); }
}

interface Counts { newTracks: number; missingFiles: number; left: number }
interface Unfinished { request: ImportRequest; path: string; startedAt: string; counts: Counts }
interface Job {
  state: ImportState;
  /** Resolves once the export was read and the import is under way (or failed to read); rejects when refused. */
  started: Promise<ImportState> | null;
  /** Set while it runs. */
  running: Promise<void> | null;
  /** The request, when a failure put everything back: trying again starts over. */
  startOver: ImportRequest | null;
}

// On globalThis, like the syncs in sync_run.ts, so a dev reload still sees the job.
const g = globalThis as typeof globalThis & { __boothRekordboxImports?: WeakMap<Database, Job> };
const jobs = () => (g.__boothRekordboxImports ??= new WeakMap<Database, Job>());
const isBusy = (job: Job | undefined): boolean => !!job?.running || !!job?.started;

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

const incomingPath = () => `${rekordboxCopyPath()}.new`;
const lastPath = () => `${rekordboxCopyPath()}.last`;

function readUnfinished(db: Database): Unfinished | null {
  const r = db.prepare(`SELECT unfinished FROM rekordbox_choice WHERE id = 1`).get() as { unfinished: string | null } | null;
  return r?.unfinished ? (JSON.parse(r.unfinished) as Unfinished) : null;
}
const saveUnfinished = (db: Database, u: Unfinished | null) =>
  db.prepare(`UPDATE rekordbox_choice SET unfinished = ? WHERE id = 1`).run(u ? JSON.stringify(u) : null);

export function importStateNow(db: Database): ImportState {
  const job = jobs().get(db);
  if (job && isBusy(job)) return job.state;
  if (readUnfinished(db) && job?.state.phase !== 'failed') return { phase: 'failed', step: 'interrupted', message: null };
  return job?.state ?? { phase: 'idle' };
}

/** How importing stands for someone setting up, also after a restart: null until an import has been started that could be read. */
export function importEver(db: Database): ImportState | null {
  const state = importStateNow(db);
  const imported = readBring(db) !== null;
  if (state.phase === 'idle') return imported ? { phase: 'done', newTracks: 0, missingFiles: 0, left: 0, playlists: null } : null;
  return state.phase === 'failed' && state.step === 'export' && !imported ? null : state;
}

/** The state once nothing is running. */
export async function importFinished(db: Database): Promise<ImportState> {
  for (let job = jobs().get(db); job && isBusy(job); job = jobs().get(db)) await (job.started ?? job.running)?.catch(() => {});
  return importStateNow(db);
}

/** Disconnected: an import left unfinished isn't offered again. Its tracks stay. */
export async function forgetImport(db: Database): Promise<void> {
  await importFinished(db);
  saveUnfinished(db, null);
  jobs().delete(db);
}

export interface TracksPreview extends Pick<Counts, 'newTracks' | 'missingFiles'> {
  gone: string[];
  leaving: Leaving;
  /** The export is older than the last one imported. */
  olderThanLast: boolean;
  modifiedAt: string;
}

const mtimeOf = (path: string) => statSync(path).mtime;

/** What importing this export with this choice would do. Reads only. */
export function previewTracks(db: Database, path: string, bring: Bring): TracksPreview {
  const modified = mtimeOf(path);
  const { tracks, playlists } = readBoth(path);
  const { newTracks, missingFiles, gone } = selectTracks(db, tracks, playlists, bring, { boothRoot: resolvedLibraryRoot() });
  // The copy keeps its export's file time.
  const copy = rekordboxCopyPath();
  return { newTracks, missingFiles, gone, leaving: whatLeaves(db, tracks), olderThanLast: existsSync(copy) && modified < mtimeOf(copy), modifiedAt: modified.toISOString() };
}

function readBoth(path: string): { tracks: RekordboxTrack[]; playlists: SourcePlaylist[] } {
  return { tracks: readRekordboxCollection(path), playlists: readRekordboxPlaylists(readFileSync(path, 'utf8')) };
}

/** Wait until no local sync is running. What follows, up to its first await, has the library to itself. */
async function quiet(): Promise<void> {
  while (syncInFlight('local')) await syncSettled('local');
}

/** Joins a running import rather than starting a second. Throws ImportRefused when the export isn't what was previewed. */
export function startImport(db: Database, path: string, req: ImportRequest): Promise<ImportState> {
  return begin(db, async (job) => {
    await quiet();
    const rollback = replaceCopy(db, path, req);
    if ('step' in rollback) {
      job.startOver = req;
      job.state = rollback;
      return null;
    }
    return () => finish(db, job, rollback.undo, req);
  });
}

/** Runs an unfinished import again with the choices it had; one that failed and put everything back starts over. */
export function retryImport(db: Database, path: string): Promise<ImportState> {
  const last = jobs().get(db);
  if (!isBusy(last) && last?.startOver) return startImport(db, path, last.startOver);
  return begin(db, async (job) => {
    await quiet();
    const left = readUnfinished(db);
    if (!left) {
      job.state = last?.state ?? { phase: 'idle' };
      return null;
    }
    // Quit before the new copy was swapped in: do it now. Its checks passed the first time.
    if (existsSync(incomingPath())) renameSync(incomingPath(), rekordboxCopyPath());
    return () => finish(db, job, null, null);
  });
}

/** Registers the job before anything is awaited, so two starts can't both run. `prepare` gives the work to do, or null when there's none. */
function begin(db: Database, prepare: (job: Job) => Promise<(() => Promise<void>) | null>): Promise<ImportState> {
  const current = jobs().get(db);
  if (current && isBusy(current)) return current.started ?? Promise.resolve(current.state);
  const job: Job = { state: { phase: 'tracks', newTracks: 0 }, started: null, running: null, startOver: null };
  jobs().set(db, job);
  job.started = (async () => {
    try {
      const work = await prepare(job);
      if (work) job.running = work().finally(() => { job.running = null; });
      return job.state;
    } catch (e) {
      // Refused, with nothing changed: the last import is still the last one.
      if (current) jobs().set(db, current);
      else jobs().delete(db);
      throw e;
    } finally {
      job.started = null;
    }
  })();
  return job.started;
}

/**
 * Checks the export and makes it Booth's copy, with the choices saved beside
 * it. All in one go, no awaits. Gives back how to undo it, or why the export
 * couldn't be read.
 */
function replaceCopy(db: Database, path: string, req: ImportRequest): { undo: () => void } | (ImportState & { step: 'export' }) {
  const copy = rekordboxCopyPath();
  const reading = `${copy}.reading`;
  let counts: Counts;
  try {
    let tracks: RekordboxTrack[];
    let playlists: SourcePlaylist[];
    try {
      // What's checked is what's kept: rekordbox may write the export again meanwhile.
      const modified = mtimeOf(path);
      writeFileSync(reading, readFileSync(path));
      utimesSync(reading, modified, modified);
      ({ tracks, playlists } = readBoth(reading));
    } catch (e) {
      return { phase: 'failed', step: 'export', message: message(e) };
    }
    const leaving = whatLeaves(db, tracks);
    if (mtimeOf(reading).toISOString() !== req.previewed.modifiedAt || leaving.tracks !== req.previewed.leaving) throw new ImportRefused('changed');
    if (leaving.anotherLibrary && !req.rightLibrary) throw new ImportRefused('another_library');
    const { newTracks, missingFiles } = selectTracks(db, tracks, playlists, req.bring, { boothRoot: resolvedLibraryRoot() });
    counts = { newTracks, missingFiles, left: leaving.tracks };
    const undo = remember(db);
    // Forgotten first, so an older unfinished import can't take this copy for its own.
    if (readUnfinished(db)) saveUnfinished(db, null);
    renameSync(reading, incomingPath());
    db.transaction(() => {
      saveImportChoices(db, req.choices);
      saveBring(db, req.bring);
      saveUnfinished(db, { request: req, path, startedAt: new Date().toISOString(), counts });
    })();
    renameSync(incomingPath(), copy);
    return { undo };
  } finally {
    rmSync(reading, { force: true });
  }
}

/** The copy, the choices and the entries as they are now, and how to put them back. */
function remember(db: Database): () => void {
  const copy = rekordboxCopyPath();
  const had = existsSync(copy);
  if (had) {
    const modified = mtimeOf(copy);
    copyFileSync(copy, lastPath());
    utimesSync(lastPath(), modified, modified);
  }
  type Row = Record<string, string | number | null>;
  const choice = db.prepare(`SELECT * FROM rekordbox_choice`).all() as Row[];
  const listed = db.prepare(`SELECT * FROM catalog_entry WHERE catalog = 'rekordbox'`).all() as Row[];
  const put = (table: string, rows: Row[]) => {
    if (!rows.length) return;
    const cols = Object.keys(rows[0]);
    const add = db.prepare(`INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`);
    for (const r of rows) add.run(...cols.map((c) => r[c]));
  };
  return () => {
    db.transaction(() => {
      db.prepare(`DELETE FROM rekordbox_choice`).run();
      put('rekordbox_choice', choice);
      // A sync can fail after it recorded entries. Left with no copy, they'd stop every sync after it.
      db.prepare(`DELETE FROM catalog_entry WHERE catalog = 'rekordbox'`).run();
      const there = db.prepare(`SELECT 1 FROM audio_file WHERE id = ?`);
      put('catalog_entry', listed.filter((r) => there.get(r.file_id)));
    })();
    if (had) renameSync(lastPath(), copy);
    else rmSync(copy, { force: true });
  };
}

/** From Booth's copy on: sync, cues, playlists. `undo` puts the last copy back when the sync fails; a retry has none. */
async function finish(db: Database, job: Job, undo: (() => void) | null, startOver: ImportRequest | null): Promise<void> {
  const { request, path, startedAt, counts } = readUnfinished(db)!;
  const { newTracks } = counts;
  let step: 'tracks' | 'cues' | 'playlists' = 'tracks';
  const enter = (s: typeof step) => { step = s; job.state = { phase: s, newTracks }; };
  try {
    enter('tracks');
    await runFreshSync(db, 'local');
    rmSync(lastPath(), { force: true });

    enter('cues');
    await runRekordboxImport(db, path, request.choices, { readFrom: rekordboxCopyPath() });

    enter('playlists');
    await quiet();
    const { playlists } = readBoth(rekordboxCopyPath());
    const pick = playlistsToCopy(db, playlists, request, startedAt);
    const copied = pick.length ? copyPlaylists(db, playlists, pick) : null;
    saveUnfinished(db, null);
    job.state = { phase: 'done', ...counts, playlists: copied };
  } catch (e) {
    console.warn(`[rekordbox] the import stopped at ${step}:`, e);
    if (step === 'tracks' && undo) {
      undo();
      job.startOver = startOver;
    }
    job.state = { phase: 'failed', step, message: message(e) };
  }
}

export function copyPlaylists(db: Database, playlists: SourcePlaylist[], pick: string[]): ImportSummary {
  const byPath = trackIdsByPath(db);
  return importPlaylists(db, liveDeps, 'rekordbox', playlists, pick, (key) => (key ? (byPath.get(key) ?? null) : null));
}

/** With some playlists: those picked, a folder's included, that were never copied. Otherwise what was ticked, less what this import copied before it was cut short. */
function playlistsToCopy(db: Database, playlists: SourcePlaylist[], req: ImportRequest, startedAt: string): string[] {
  const copiedAt = new Map(
    (db.prepare(`SELECT source_id, imported_at FROM playlist_import WHERE source = 'rekordbox'`).all() as { source_id: string; imported_at: string }[]).map((r) => [r.source_id, r.imported_at]),
  );
  if (req.bring.kind === 'library') return req.playlists.filter((id) => !((copiedAt.get(id) ?? '') >= startedAt));
  if (req.bring.kind === 'none') return [];
  const byId = new Map(playlists.map((p) => [p.sourceId, p]));
  const picked = new Set(req.bring.picked.map((p) => p.id));
  const isPicked = (p: SourcePlaylist | undefined): boolean => !!p && (picked.has(p.sourceId) || (p.parentId !== null && isPicked(byId.get(p.parentId))));
  return playlists.filter((p) => p.kind !== 'folder' && isPicked(p) && !copiedAt.has(p.sourceId)).map((p) => p.sourceId);
}

/** Booth's copy of the playlists, or null before the first import. */
export function copiedPlaylists(): SourcePlaylist[] | null {
  const copy = rekordboxCopyPath();
  return existsSync(copy) ? readRekordboxPlaylists(readFileSync(copy, 'utf8')) : null;
}

/**
 * Before more playlists are copied from Settings: the tracks on them that
 * aren't in Booth come in, and the playlists join the picked ones, as iTunes'
 * do. Read from Booth's copy, so nothing can leave. Throws with nothing changed.
 */
export async function bringPlaylistTracks(db: Database, path: string, pick: string[]): Promise<void> {
  const copy = rekordboxCopyPath();
  const { tracks, playlists } = readBoth(copy);
  const asked: PickedPlaylist[] = playlists.filter((p) => pick.includes(p.sourceId)).map((p) => ({ id: p.sourceId, name: p.name }));
  const { newTracks } = selectTracks(db, tracks, playlists, { kind: 'playlists', picked: asked }, { boothRoot: resolvedLibraryRoot() });
  const bring = readBring(db) ?? { kind: 'none' };
  // With no new tracks asked for and none needed, the choice stays as it is.
  if (bring.kind === 'playlists' || (bring.kind === 'none' && newTracks)) {
    const before = bring.kind === 'playlists' ? bring.picked : [];
    const covered = scopeKeys(playlists, before.map((p) => p.id));
    const add = asked.filter((p) => [...scopeKeys(playlists, [p.id])].some((k) => !covered.has(k)));
    if (add.length) saveBring(db, { kind: 'playlists', picked: [...before, ...add] });
  }
  if (!newTracks) return;
  try {
    await runFreshSync(db, 'local');
  } catch (e) {
    saveBring(db, bring);
    throw e;
  }
  // The new tracks get their cues. Not after a disconnect, which took rekordbox's cues off every track.
  const choices = lastRekordboxImport(db) ? readImportChoices(db) : null;
  if (choices) await runRekordboxImport(db, path, choices, { readFrom: copy, keepDate: true });
}
