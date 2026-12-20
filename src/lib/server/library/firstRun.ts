import type { Database } from 'bun:sqlite';
import { arrivalState, canContinue, NOTE_KEYS, type ArrivingSource, type FirstRunView, type NoteKey } from '$lib/firstRun';
import { importFailed, importRunning, type ImportState } from '$lib/rekordboxImport';
import { tildePath } from '../sources/local/music_library';
import { folderStatus } from './folders';

type SettingKey = 'BOOTH_FIRST_RUN' | 'BOOTH_NOTES_SEEN' | 'BOOTH_USAGE_SHARE';

export interface FirstRunDeps {
  /** `other`: Bandcamp, which the first run doesn't offer, or a rekordbox export, which brings nothing in until it's imported. Either means Booth was already set up, if the first run never started. */
  connected: { itunes: boolean; discogs: boolean; other: boolean };
  /** How the import from rekordbox stands; null when there never was one. */
  rekordbox: ImportState | null;
  syncing: (sourceId: 'local' | 'discogs') => boolean;
  read: (key: SettingKey) => string | undefined;
  write: (key: SettingKey, value: string) => void;
}

/** 'existing': had a source or a library before the first run shipped, so never sees it or the notes. */
type Progress = 'started' | 'done' | 'existing';

const count = (db: Database, sql: string): number => (db.prepare(sql).get() as { n: number }).n;

/** The newest run that finished: one Booth quit in the middle of says nothing. */
const lastRun = (db: Database, source: string) =>
  db.prepare(`SELECT error FROM sync_run WHERE source = ? AND finished_at IS NOT NULL ORDER BY started_at DESC LIMIT 1`).get(source) as { error: string | null } | null;

function arriving(db: Database, deps: FirstRunDeps): ArrivingSource[] {
  const source = (from: 'local' | 'discogs', s: Pick<ArrivingSource, 'id' | 'kind' | 'name' | 'items'>, at: { read: boolean; online: boolean | null } = { read: true, online: null }): ArrivingSource => {
    const run = lastRun(db, from);
    const state = arrivalState({ syncing: deps.syncing(from), lastRun: run, items: s.items, ...at });
    return { ...s, state, problem: state === 'failed' ? (run?.error ?? null) : null };
  };
  const out: ArrivingSource[] = [];
  if (deps.connected.itunes) out.push(source('local', { id: 'itunes', kind: 'itunes', name: 'iTunes', items: count(db, `SELECT COUNT(*) AS n FROM catalog_entry WHERE catalog = 'music'`) }));
  if (deps.rekordbox) out.push(fromRekordbox(db, deps.rekordbox));
  for (const f of folderStatus(db)) {
    out.push(source('local', { id: f.id, kind: 'folder', name: tildePath(f.path), items: f.files ?? 0 }, { read: f.online !== null, online: f.online }));
  }
  if (deps.connected.discogs) out.push(source('discogs', { id: 'discogs', kind: 'discogs', name: 'Discogs', items: count(db, `SELECT COUNT(*) AS n FROM source_link WHERE source = 'discogs' AND entity_kind = 'release'`) }));
  return out;
}

/** Its state is the import's own: a later sync reads Booth's copy, and says nothing about it. */
function fromRekordbox(db: Database, s: ImportState): ArrivingSource {
  const items = count(db, `SELECT COUNT(*) AS n FROM catalog_entry WHERE catalog = 'rekordbox'`);
  const state = importRunning(s) ? 'working' : s.phase === 'failed' ? 'failed' : items ? 'done' : 'empty';
  return { id: 'rekordbox', kind: 'rekordbox', name: 'rekordbox', state, items, problem: s.phase === 'failed' ? importFailed(s) : null };
}

/** Where someone is in the first run. The first look ever decides whether they're new, and saves it. */
export function firstRunView(db: Database, deps: FirstRunDeps): FirstRunView {
  const sources = arriving(db, deps);
  const releases = count(db, `SELECT COUNT(*) AS n FROM release`);
  const tracks = count(db, `SELECT COUNT(*) AS n FROM track`);
  const untouched = !sources.length && !releases && !tracks;

  let progress = deps.read('BOOTH_FIRST_RUN') as Progress | undefined;
  if (!progress) {
    progress = untouched && !deps.connected.other ? 'started' : 'existing';
    deps.write('BOOTH_FIRST_RUN', progress);
  }
  const seen = notesSeen(deps);
  const step = progress !== 'started' ? 'done' : untouched ? 'question' : 'coming-in';
  return {
    step,
    releases,
    tracks,
    sources,
    canContinue: canContinue({ releases, tracks, sources }),
    notes: progress === 'existing' ? [] : NOTE_KEYS.filter((k) => !seen.includes(k)),
    askUsage: step !== 'question' && !deps.read('BOOTH_USAGE_SHARE'),
  };
}

/**
 * Continue was pressed. False, writing nothing, while it isn't open; already finished counts as done.
 * Leaving the question about usage numbers unanswered is a no.
 */
export function finishFirstRun(db: Database, deps: FirstRunDeps): boolean {
  const view = firstRunView(db, deps);
  if (view.step === 'done') return true;
  if (!view.canContinue) return false;
  deps.write('BOOTH_FIRST_RUN', 'done');
  if (!deps.read('BOOTH_USAGE_SHARE')) deps.write('BOOTH_USAGE_SHARE', 'no');
  return true;
}

const notesSeen = (deps: FirstRunDeps): string[] => (deps.read('BOOTH_NOTES_SEEN') ?? '').split(',').filter(Boolean);

export function dismissNote(key: NoteKey, deps: FirstRunDeps): void {
  const seen = notesSeen(deps);
  if (!seen.includes(key)) deps.write('BOOTH_NOTES_SEEN', [...seen, key].join(','));
}
