// The library hub's rules: what the server counts and how the page turns those numbers into rows. Shared by server and page, so no server imports.

export type AttentionKind = 'duplicate' | 'missing' | 'unsupported' | 'takeover';
/** Open findings of one kind: duplicates and takeovers counted per finding, missing and unsupported per distinct file. */
export interface AttentionRow { kind: AttentionKind; count: number }
/** How far moving files to Booth has got, in releases (loose tracks not counted). */
export interface FilesState { releases: number; managed: number; handedOver: number; keptOriginals: number }

/** What a drop brought in: one entry per album, or per loose track. */
export interface DropAdded { artist: string; album: string | null; tracks: number }
/** A zip left in the drop folder, and why; `failed` lists its tracks that couldn't be added, when that's why. */
export interface DropStuckZip { name: string; problem: string; failed: { name: string; error: string }[] }
/** `unzipped`: zips whose tracks all went in, moved to the Trash; `cleared`: dropped folders whose leftovers went there too. Older runs read as none. */
export interface DropRun { at: string; added: DropAdded[]; alreadyHave: string[]; failed: { name: string; error: string }[]; unzipped: string[]; cleared: string[] }
/** The Add to Library drop folder: where it is, what waits in it, and what the last drops brought in. Paths are tilde paths. */
export interface DropSummary {
  path: string;
  lastCheckedAt: string | null;
  waiting: number;
  /** Zips that stay in the drop folder, with why. */
  stuck: DropStuckZip[];
  syncing: boolean;
  lastImport: { at: string; added: DropAdded[] } | null;
  /** The last five local runs with drop activity, newest first. */
  recent: DropRun[];
}
/** Booth's own folder for audio files. `chosen` is false while it is the default. */
export interface StorageSummary { path: string; chosen: boolean; hasFiles: boolean; releases: number; bytes: number }

export interface HubSummary {
  sources: {
    appleMusic: boolean;
    rekordbox: boolean;
    discogs: { connected: boolean; lastSyncedAt: string | null };
    bandcamp: boolean;
    folders: { id: string; path: string; online: boolean | null }[];
    /** The one local sync reads Apple Music, folders and Bandcamp. */
    localLastSyncedAt: string | null;
    /** rekordbox is read only when you import (BOO-146). */
    rekordboxImportedAt: string | null;
    anyConnected: boolean;
  };
  attention: AttentionRow[];
  files: FilesState;
  drop: DropSummary;
  storage: StorageSummary;
  /** A sync has brought something in: any release or track, from any source. */
  hasLibrary: boolean;
}

/** Hand-over opens once Booth manages this share of the library's releases. A starting value (spec). */
export const HANDOVER_SHARE = 0.5;
/** Same as the backup nudge's. */
export const BACKUP_STALE_DAYS = 7;

export const ATTENTION_ORDER: AttentionKind[] = ['duplicate', 'missing', 'unsupported', 'takeover'];

export function attentionSentence({ kind, count }: AttentionRow): string {
  const one = count === 1;
  switch (kind) {
    case 'duplicate': return `${count} ${one ? 'track has duplicate files' : 'tracks have duplicate files'}`;
    case 'missing': return `${count} ${one ? 'track has a missing file' : 'tracks have missing files'}`;
    case 'unsupported': return `${count} ${one ? 'track has a file' : 'tracks have files'} Booth can’t read`;
    case 'takeover': return `${count} ${one ? 'release' : 'releases'} couldn’t be copied`;
  }
}

export const attentionTotal = (rows: AttentionRow[]): number => rows.reduce((n, r) => n + r.count, 0);

export type StepKey = 'backup' | 'manage' | 'handover' | 'clear';
export interface FilesStep { key: StepKey; mark: 'done' | 'current' | 'later'; locked: boolean; note: string }

/** How many managed releases open hand-over; at least one, so an empty library never shows it open. */
export const handoverOpensAt = (f: FilesState): number => Math.max(1, Math.ceil(f.releases * HANDOVER_SHARE));

/** The players connected to Booth, named for a sentence ("iTunes and rekordbox"), or null when neither is (BOO-189). */
export function playersName(s: { appleMusic: boolean; rekordbox: boolean }): string | null {
  const names = [s.appleMusic && 'iTunes', s.rekordbox && 'rekordbox'].filter((x): x is string => !!x);
  return names.length ? names.join(' and ') : null;
}

/**
 * The Storage card's moving-over steps in order; the first unlocked step not done is current.
 * The backup step is there only while no backup exists, and hand-over only
 * while a player is connected to hand over to.
 */
export function filesSteps(f: FilesState, hasBackup: boolean, hasPlayer: boolean): FilesStep[] {
  const opensAt = handoverOpensAt(f);
  const allManaged = f.releases > 0 && f.managed >= f.releases;
  const draft: (Omit<FilesStep, 'mark'> & { done: boolean })[] = [];
  if (!hasBackup) draft.push({ key: 'backup', locked: false, done: false, note: 'Before Booth manages anything' });
  draft.push({
    key: 'manage',
    locked: false,
    done: allManaged,
    note: f.managed === 0 ? 'Start with a few releases, or pick specific ones from their pages' : `${f.managed.toLocaleString()} of ${f.releases.toLocaleString()} ${f.releases === 1 ? 'release' : 'releases'} so far`,
  });
  const handoverLocked = f.managed < opensAt;
  if (hasPlayer) draft.push({
    key: 'handover',
    locked: handoverLocked,
    done: f.releases > 0 && f.handedOver >= f.releases,
    note: handoverLocked ? `Opens once Booth manages half your library (${f.managed} of ${opensAt} so far)` : 'One release at a time from its details',
  });
  draft.push({ key: 'clear', locked: true, done: false, note: 'After a holding period, once your backup is checked. Coming later.' });
  let current = false;
  return draft.map(({ done, ...s }) => {
    if (done) return { ...s, mark: 'done' as const };
    if (!s.locked && !current) {
      current = true;
      return { ...s, mark: 'current' as const };
    }
    return { ...s, mark: 'later' as const };
  });
}

export type HubCardKey = 'sources' | 'attention' | 'backups' | 'cloud' | 'analysis' | 'storage';

/**
 * First run (BOO-245): cards that can't show anything useful yet are locked,
 * with the one line that says what opens them; null is open. Sources is always
 * open, and so is Booth Cloud, whose card is where a new Mac restores from.
 * The rest open after the first sync brings anything in. Storage is always open:
 * where Booth keeps its copies can be looked at, and chosen, from day one.
 */
export function hubLocks(s: Pick<HubSummary, 'hasLibrary'>): Record<HubCardKey, string | null> {
  const sync = s.hasLibrary ? null : 'After your first sync';
  return {
    sources: null,
    cloud: null,
    attention: sync,
    analysis: sync,
    backups: sync,
    storage: null,
  };
}

/** Moving over is finished: every release managed and handed over (when there's a player to hand over to) and no originals waiting to be cleared. The Storage card then drops its steps. */
export const filesHidden = (f: FilesState, hasPlayer: boolean): boolean =>
  f.releases > 0 && f.managed === f.releases && (!hasPlayer || f.handedOver === f.managed) && f.keptOriginals === 0;

/** The amber ! on Backups: nowhere to back up to, or Booth manages files and the last backup is overdue or never happened. */
export function backupNeedsYou(b: { destinations: number; daysSince: number | null; lastBackupAt: string | null } | null, managed: number): boolean {
  if (!b || b.destinations === 0) return true;
  if (managed === 0) return false;
  return b.lastBackupAt === null || b.daysSince === null || b.daysSince >= BACKUP_STALE_DAYS;
}

/** Minutes left, rounded up, from the first and latest progress the page has seen; null until 60 s apart or with no progress. */
export function analysisEtaMinutes(first: { at: number; done: number } | null, latest: { at: number; done: number; total: number }): number | null {
  if (!first) return null;
  const elapsed = latest.at - first.at;
  if (elapsed < 60_000) return null;
  const rate = (latest.done - first.done) / elapsed;
  if (rate <= 0) return null;
  return Math.ceil(Math.max(0, latest.total - latest.done) / rate / 60_000);
}

/**
 * Roughly how long analysing `files` takes in normal mode (one worker, about
 * 8 s a track on an M-series Mac): "about 10 hours", "about 25 minutes".
 */
export function analysisDurationLabel(files: number): string {
  const minutes = Math.ceil((files * 8) / 60);
  if (minutes < 90) return `about ${Math.max(1, minutes)} ${minutes === 1 ? 'minute' : 'minutes'}`;
  return `about ${Math.round(minutes / 60)} hours`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const pad = (n: number) => String(n).padStart(2, '0');

/** "last synced 16:05" today, "last synced 28 Nov" before, in the viewer's time zone. */
function whenLabel(verb: string, iso: string, now: Date): string {
  const d = new Date(iso);
  const sameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
  return sameDay ? `${verb} ${pad(d.getHours())}:${pad(d.getMinutes())}` : `${verb} ${d.getDate()} ${MONTHS[d.getMonth()]}`;
}

export function syncedLabel(iso: string | null, now = new Date()): string {
  return iso ? whenLabel('last synced', iso, now) : 'not synced yet';
}

export function importedLabel(iso: string | null, now = new Date()): string {
  return iso ? whenLabel('last imported', iso, now) : 'not imported yet';
}

export function backedUpLabel(daysSince: number | null): string {
  if (daysSince === null) return 'not backed up yet';
  if (daysSince <= 0) return 'backed up today';
  if (daysSince === 1) return 'backed up yesterday';
  return `backed up ${daysSince} days ago`;
}

/** What a drop brought in, as a line: "Artist — Album · 3 tracks". A loose single is already "Artist – Title". */
export function dropAddedLine(a: DropAdded): string {
  const name = a.album === null ? a.artist : `${a.artist} — ${a.album}`;
  return `${name} · ${a.tracks} ${a.tracks === 1 ? 'track' : 'tracks'}`;
}

/** "3 albums added" when every entry is an album, else "3 releases added" (a single counts as a release). */
export function dropAddedCount(added: DropAdded[]): string {
  const n = added.length;
  const noun = added.every((a) => a.album !== null) ? 'album' : 'release';
  return `${n} ${noun}${n === 1 ? '' : 's'} added`;
}

/** The "Add to Library" row's status, most urgent first. */
export function dropStatus(d: DropSummary, ago: (iso: string) => string): string {
  if (d.syncing) return d.waiting > 0 ? `adding ${d.waiting}…` : 'adding…';
  if (d.stuck.length === 1) return `${d.stuck[0].name} ${d.stuck[0].problem}`;
  if (d.stuck.length > 1) return `${d.stuck.length} zips couldn’t be added`;
  if (d.waiting > 0) return `waiting for ${d.waiting} file${d.waiting === 1 ? '' : 's'} to finish copying`;
  const parts: string[] = [];
  if (d.lastCheckedAt) parts.push(`checked ${ago(d.lastCheckedAt)}`);
  if (d.lastImport) parts.push(`${dropAddedCount(d.lastImport.added)} ${ago(d.lastImport.at)}`);
  return parts.join(' · ');
}

/** "14:05" today, "28 Nov" before. */
export function dayLabel(iso: string, now = new Date()): string {
  return whenLabel('', iso, now).trim();
}
