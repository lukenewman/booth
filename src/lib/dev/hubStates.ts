// Made-up library states for the Your library gallery (dev only, BOO-214). Each one is what the
// hub's three endpoints would answer, so the real cards draw it without a real library behind them.
import type { HubSummary } from '$lib/hub';
import type { BackupStatus, DestinationStatus } from '$lib/stores/backup.svelte';

export interface AnalysisStatus {
  total: number;
  done: number;
  running: number;
  mode: 'normal' | 'fast';
  fastWorkers: number;
  scope: 'requested' | 'library';
  gridsSupported: boolean;
  model: 'ready' | 'downloading' | 'unavailable';
  modelError?: string | null;
  analysed: number;
  library: number;
}

export interface HubState {
  id: string;
  title: string;
  /** What this state is for: which wording it brings out. */
  shows: string;
  /** null leaves the endpoint hanging, so the card shows its loading text. */
  summary: HubSummary | null;
  backup: BackupStatus | null;
  analysis: AnalysisStatus | null;
  discogsProblem?: boolean;
  syncing?: 'local' | 'discogs';
}

const now = Date.now();
const today = new Date(now - 2 * 3600_000).toISOString();
const daysAgo = (d: number) => new Date(now - d * 86400_000).toISOString();

type Sources = HubSummary['sources'];
function sources(s: Partial<Omit<Sources, 'anyConnected'>> = {}): Sources {
  const full = {
    appleMusic: false,
    rekordbox: false,
    discogs: { connected: false, lastSyncedAt: null },
    bandcamp: false,
    folders: [],
    localLastSyncedAt: null,
    rekordboxImportedAt: null,
    ...s,
  };
  return { ...full, anyConnected: full.appleMusic || full.rekordbox || full.bandcamp || full.discogs.connected || full.folders.length > 0 };
}

function dest(path: string, o: { days?: number | null; online?: boolean; running?: boolean; cloud?: boolean } = {}): DestinationStatus {
  const days = o.days === undefined ? 0 : o.days;
  return {
    destination: { id: path, kind: o.cloud ? 'cloud' : 'folder', path, sameDisk: false, online: o.online ?? true },
    lastBackupAt: days === null ? null : daysAgo(days),
    daysSince: days,
    releasesNotBackedUp: 0,
    filesToCopy: 0,
    bytesToCopy: 0,
    filesHeld: 0,
    running: o.running ? { startedAt: today, filesTotal: 400, filesDone: 120, bytesTotal: 4e9, bytesDone: 1.2e9 } : null,
    lastRun: null,
  };
}

function backup(dests: DestinationStatus[]): BackupStatus {
  const days = dests.map((d) => d.daysSince).filter((d): d is number => d !== null);
  const newest = days.length ? Math.min(...days) : null;
  return {
    destinations: dests,
    lastBackupAt: newest === null ? null : daysAgo(newest),
    daysSince: newest,
    releasesNotBackedUp: 0,
    running: dests.some((d) => d.running),
  };
}

function analysis(a: Partial<AnalysisStatus>): AnalysisStatus {
  return { total: 0, done: 0, running: 0, mode: 'normal', fastWorkers: 6, scope: 'requested', gridsSupported: true, model: 'ready', modelError: null, analysed: 0, library: 0, ...a };
}

const dropPath = '~/Music/Booth/Add to Library';
const emptyDrop: HubSummary['drop'] = { path: dropPath, lastCheckedAt: today, waiting: 0, stuck: [], syncing: false, lastImport: null, recent: [] };
const waitingDrop: HubSummary['drop'] = { ...emptyDrop, waiting: 4 };
const zipDrop: HubSummary['drop'] = { ...emptyDrop, stuck: [{ name: 'Example Album.zip', problem: 'has 2 of its 10 tracks Booth couldn’t add', failed: [{ name: '03 Track.flac', error: 'unreadable' }, { name: '07 Track.flac', error: 'unreadable' }] }] };
const importedDrop: HubSummary['drop'] = {
  ...emptyDrop,
  lastImport: { at: today, added: [{ artist: 'Example Artist', album: 'Example Album', tracks: 8 }, { artist: 'Another Artist – A Single', album: null, tracks: 1 }] },
  recent: [{ at: today, added: [{ artist: 'Example Artist', album: 'Example Album', tracks: 8 }], alreadyHave: ['already-have.mp3'], failed: [{ name: 'broken.mp3', error: 'unreadable' }], unzipped: ['Example Album.zip'], cleared: ['Example Artist - Example Album'] }],
};
const emptyStorage: HubSummary['storage'] = { path: '~/Music/Booth/Library', chosen: false, hasFiles: false, releases: 0, bytes: 0 };
const fullStorage: HubSummary['storage'] = { path: '~/Music/Booth/Library', chosen: true, hasFiles: true, releases: 900, bytes: 48e9 };

const noFiles = { releases: 0, managed: 0, handedOver: 0, keptOriginals: 0 };

export const HUB_STATES: HubState[] = [
  {
    id: 'first-run',
    title: 'First run',
    shows: 'A new DJ opens Booth with nothing connected. This is where they land.',
    summary: { sources: sources(), attention: [], files: noFiles, drop: emptyDrop, storage: emptyStorage, hasLibrary: false },
    backup: backup([]),
    analysis: analysis({}),
  },
  {
    id: 'apple-music-connected',
    title: 'iTunes just connected',
    shows: 'First sync done: findings appear, no backup yet, nothing managed, nothing analysed.',
    summary: {
      sources: sources({ appleMusic: true, localLastSyncedAt: today }),
      attention: [{ kind: 'duplicate', count: 203 }, { kind: 'missing', count: 9 }, { kind: 'unsupported', count: 2 }],
      files: { releases: 1515, managed: 0, handedOver: 0, keptOriginals: 0 },
      drop: emptyDrop,
      storage: emptyStorage,
      hasLibrary: true,
    },
    backup: backup([]),
    analysis: analysis({ library: 12400 }),
  },
  {
    id: 'rekordbox-only',
    title: 'rekordbox only',
    shows: 'A DJ who only uses rekordbox. Hand-over names rekordbox alone.',
    summary: {
      sources: sources({ rekordbox: true, localLastSyncedAt: daysAgo(3), rekordboxImportedAt: daysAgo(3) }),
      attention: [],
      files: { releases: 820, managed: 0, handedOver: 0, keptOriginals: 0 },
      drop: waitingDrop,
      storage: emptyStorage,
      hasLibrary: true,
    },
    backup: backup([dest('/Volumes/Backup Drive', { days: null })]),
    analysis: analysis({ library: 6100, analysed: 340 }),
  },
  {
    id: 'no-player',
    title: 'No player connected',
    shows: 'Discogs and a folder, no iTunes or rekordbox: no hand-over step. The folder’s drive is unplugged.',
    summary: {
      sources: sources({
        discogs: { connected: true, lastSyncedAt: daysAgo(12) },
        folders: [{ id: 'f1', path: '~/Downloads/Promos', online: true }, { id: 'f2', path: '/Volumes/Old USB/Music', online: false }],
        localLastSyncedAt: daysAgo(1),
      }),
      attention: [],
      files: { releases: 140, managed: 0, handedOver: 0, keptOriginals: 0 },
      drop: emptyDrop,
      storage: emptyStorage,
      hasLibrary: true,
    },
    backup: backup([dest('/Volumes/Backup Drive', { days: null })]),
    analysis: analysis({ library: 900 }),
  },
  {
    id: 'discogs-key-refused',
    title: 'Discogs stopped accepting the key',
    shows: 'The Discogs row asks to reconnect.',
    summary: {
      sources: sources({ appleMusic: true, discogs: { connected: true, lastSyncedAt: daysAgo(40) }, localLastSyncedAt: today }),
      attention: [],
      files: { releases: 1515, managed: 0, handedOver: 0, keptOriginals: 0 },
      drop: zipDrop,
      storage: emptyStorage,
      hasLibrary: true,
    },
    backup: backup([dest('/Volumes/Backup Drive', { days: 1 })]),
    analysis: analysis({ library: 12400, analysed: 12400 }),
    discogsProblem: true,
  },
  {
    id: 'syncing',
    title: 'Syncing',
    shows: 'A sync is running: rows say syncing and the buttons are greyed.',
    summary: {
      sources: sources({ appleMusic: true, rekordbox: true, bandcamp: true, localLastSyncedAt: daysAgo(2) }),
      attention: [],
      files: { releases: 1515, managed: 0, handedOver: 0, keptOriginals: 0 },
      drop: emptyDrop,
      storage: fullStorage,
      hasLibrary: true,
    },
    backup: backup([dest('/Volumes/Backup Drive', { days: 2 })]),
    analysis: analysis({ library: 12400, analysed: 3000 }),
    syncing: 'local',
  },
  {
    id: 'managing-handover-locked',
    title: 'Booth managing files, hand-over still locked',
    shows: 'Both players, a few releases managed, hand-over greyed until half. The whole library is being analysed.',
    summary: {
      sources: sources({ appleMusic: true, rekordbox: true, discogs: { connected: true, lastSyncedAt: today }, localLastSyncedAt: today }),
      attention: [{ kind: 'duplicate', count: 12 }],
      files: { releases: 1515, managed: 17, handedOver: 0, keptOriginals: 0 },
      drop: importedDrop,
      storage: fullStorage,
      hasLibrary: true,
    },
    backup: backup([dest('/Volumes/Backup Drive', { days: 3 })]),
    analysis: analysis({ library: 12400, analysed: 4210, total: 12400, done: 4210, running: 1, scope: 'library' }),
  },
  {
    id: 'handover-open-backup-late',
    title: 'Hand-over open, backup overdue',
    shows: 'Past half managed, some handed over, originals waiting to clear. Last backup 9 days ago and the drive is unplugged.',
    summary: {
      sources: sources({ appleMusic: true, rekordbox: true, localLastSyncedAt: daysAgo(1) }),
      attention: [{ kind: 'missing', count: 3 }, { kind: 'takeover', count: 4 }],
      files: { releases: 1515, managed: 900, handedOver: 40, keptOriginals: 120 },
      drop: emptyDrop,
      storage: fullStorage,
      hasLibrary: true,
    },
    backup: backup([dest('/Volumes/Backup Drive', { days: 9, online: false })]),
    analysis: analysis({ library: 12400, analysed: 8000, total: 12400, done: 8000, running: 1, scope: 'library', mode: 'fast' }),
  },
  {
    id: 'all-done',
    title: 'Everything done',
    shows: 'All managed and handed over: Storage stays, its steps go. Two backup drives, one backing up now. Nothing needs attention.',
    summary: {
      sources: sources({ appleMusic: true, rekordbox: true, discogs: { connected: true, lastSyncedAt: today }, localLastSyncedAt: today }),
      attention: [],
      files: { releases: 1515, managed: 1515, handedOver: 1515, keptOriginals: 0 },
      drop: emptyDrop,
      storage: fullStorage,
      hasLibrary: true,
    },
    backup: backup([dest('/Volumes/Backup Drive', { days: 0 }), dest('/Volumes/Travel SSD', { days: 4, running: true })]),
    analysis: analysis({ library: 12400, analysed: 12400 }),
  },
  {
    id: 'cloud-backing-up',
    title: 'Booth Cloud backing up',
    shows: 'Booth Cloud is part-way through a backup: under its bar, a line saying it’s fine to quit or close the lid.',
    summary: {
      sources: sources({ appleMusic: true, localLastSyncedAt: today }),
      attention: [],
      files: { releases: 1515, managed: 1515, handedOver: 1515, keptOriginals: 0 },
      drop: emptyDrop,
      storage: emptyStorage,
      hasLibrary: true,
    },
    backup: backup([dest('/Volumes/Backup Drive', { days: 1 }), dest('https://cloud.example', { days: null, running: true, cloud: true })]),
    analysis: analysis({ library: 12400, analysed: 12400 }),
  },
  {
    id: 'mac-without-grids',
    title: 'A Mac that can’t do beat grids',
    shows: 'An Intel Mac: waveforms and BPM only. Whole-library analysis paused between syncs.',
    summary: {
      sources: sources({ appleMusic: true, localLastSyncedAt: today }),
      attention: [],
      files: { releases: 1515, managed: 0, handedOver: 0, keptOriginals: 0 },
      drop: emptyDrop,
      storage: emptyStorage,
      hasLibrary: true,
    },
    backup: backup([dest('/Volumes/Backup Drive', { days: 0 })]),
    analysis: analysis({ library: 12400, analysed: 5000, scope: 'library', gridsSupported: false, model: 'unavailable' }),
  },
  {
    id: 'grid-model-failed',
    title: 'Beat grids couldn’t be set up',
    shows: 'An Apple silicon Mac where the beat-grid model didn’t download: analysis runs without grids for now.',
    summary: {
      sources: sources({ appleMusic: true, localLastSyncedAt: today }),
      attention: [],
      files: { releases: 1515, managed: 0, handedOver: 0, keptOriginals: 0 },
      drop: emptyDrop,
      storage: emptyStorage,
      hasLibrary: true,
    },
    backup: backup([dest('/Volumes/Backup Drive', { days: 0 })]),
    analysis: analysis({ library: 12400, analysed: 5000, total: 7400, done: 0, running: 1, scope: 'library', model: 'unavailable', modelError: 'download failed' }),
  },
  {
    id: 'all-singular',
    title: 'Everything is one',
    shows: 'Every count is 1, to check singular wording.',
    summary: {
      sources: sources({ appleMusic: true, folders: [{ id: 'f1', path: '~/Music/Inbox', online: true }], localLastSyncedAt: daysAgo(1) }),
      attention: [{ kind: 'duplicate', count: 1 }, { kind: 'missing', count: 1 }, { kind: 'unsupported', count: 1 }, { kind: 'takeover', count: 1 }],
      files: { releases: 2, managed: 1, handedOver: 0, keptOriginals: 1 },
      drop: importedDrop,
      storage: fullStorage,
      hasLibrary: true,
    },
    backup: backup([dest('/Volumes/Backup Drive', { days: 1 })]),
    analysis: analysis({ library: 2, analysed: 1 }),
  },
  {
    id: 'loading',
    title: 'Loading',
    shows: 'What each card says before its data arrives.',
    summary: null,
    backup: null,
    analysis: null,
  },
];
