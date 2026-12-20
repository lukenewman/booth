// Made-up library states for the Settings gallery (dev only, BOO-214). Each one is what the
// endpoints behind Settings and the title bar's icons would answer, so the real cards and icons
// draw it without a real library behind them.
import type { HubSummary } from '$lib/hub';
import type { ImportState } from '$lib/rekordboxImport';
import type { AnalysisStatus } from '$lib/statusIcons';
import type { FailureGroup, FailureReason } from '$lib/analysisFailures';
import type { StatusPopover } from '$lib/stores/statusBar.svelte';
import type { BackupStatus, DestinationStatus } from '$lib/stores/backup.svelte';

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
  /** How the rekordbox import stands, when the page asks. */
  rekordboxImport?: ImportState;
  /** The status icon whose popover is open. */
  open?: StatusPopover;
  /** Why files failed, for a state whose analysis has failures. */
  failures?: FailureGroup[];
  /** The reason whose tracks are showing. */
  openFailure?: FailureReason;
  /** An earlier look at this run's progress, so the page can work out the time left. */
  earlier?: { done: number; minutesAgo: number };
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
    rekordboxExportedAt: null,
    rekordboxImport: null,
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
  return { total: 0, done: 0, running: 0, mode: 'normal', fastWorkers: 6, maxWorkers: 6, scope: 'requested', onBattery: false, batteryOverride: false, gridsSupported: true, model: 'ready', modelError: null, analysed: 0, library: 0, failed: 0, ffmpeg: true, stalled: false, ...a };
}

/** A reason's failed files, with up to a screenful of made-up tracks. */
function failure(reason: FailureReason, count: number, error = ''): FailureGroup {
  const artists = ['Example Artist', 'Another Artist', 'Third Example'];
  const tracks = Array.from({ length: Math.min(count, 24) }, (_, i) => ({ trackId: `${reason}-${i}`, title: `Example Track ${i + 1}`, artist: artists[i % 3], path: `/Music/Example ${i + 1}.mp3`, error }));
  return { reason, count, tracks };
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

/** A settled library, for states that are about a status icon and its popover. */
const settled: Pick<HubState, 'summary' | 'backup' | 'analysis'> = {
  summary: {
    sources: sources({ appleMusic: true, localLastSyncedAt: today }),
    attention: [],
    files: { releases: 1515, managed: 0, handedOver: 0, keptOriginals: 0 },
    drop: emptyDrop,
    storage: emptyStorage,
    hasLibrary: true,
  },
  backup: backup([dest('/Volumes/Backup Drive', { days: 0 })]),
  analysis: analysis({ library: 12400, analysed: 12400 }),
};
const FAILED = [failure('protected', 120), failure('no-access', 18), failure('unsupported', 6), failure('damaged', 41), failure('too-big', 2)];
const analysisState = (id: string, title: string, shows: string, a: Partial<AnalysisStatus> | null, more: Partial<HubState> = {}): HubState =>
  ({ id, title: `Analysis: ${title}`, shows, ...settled, analysis: a && analysis({ library: 12400, ...a }), open: 'analysis', ...more });
const attentionState = (id: string, title: string, shows: string, attention: HubSummary['attention'] | null): HubState =>
  ({ id, title: `Needs attention: ${title}`, shows, ...settled, summary: attention && settled.summary && { ...settled.summary, attention }, open: 'attention' });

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
    shows: 'First sync done: no backup yet, nothing managed. In the title bar, a count of things to look at and the word “Analyze”.',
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
      sources: sources({ rekordbox: true, localLastSyncedAt: daysAgo(3), rekordboxImportedAt: daysAgo(3), rekordboxExportedAt: daysAgo(4) }),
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
    id: 'rekordbox-importing',
    title: 'Importing from rekordbox',
    shows: 'The import carries on with its window closed; the row says which step it’s on.',
    ...settled,
    summary: { ...settled.summary!, sources: sources({ rekordbox: true, rekordboxExportedAt: daysAgo(1), rekordboxImport: 'importing' }) },
    rekordboxImport: { phase: 'tracks', newTracks: 1240 },
  },
  {
    id: 'rekordbox-failed',
    title: 'The rekordbox import didn’t finish',
    shows: 'Booth was quit partway, or a step failed. The row is marked; its window has “Try again”.',
    ...settled,
    summary: { ...settled.summary!, sources: sources({ rekordbox: true, rekordboxImportedAt: daysAgo(30), rekordboxExportedAt: daysAgo(1), rekordboxImport: 'failed' }) },
    rekordboxImport: { phase: 'failed', step: 'interrupted', message: null },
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
    id: 'discogs-login-refused',
    title: 'Discogs stopped accepting the login',
    shows: 'The Discogs row asks to log in again.',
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
    shows: 'Both players, a few releases managed, hand-over greyed until half. In the title bar, analysis shows its percent.',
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
    shows: 'All managed and handed over: Storage stays, its steps go. Two backup drives, one backing up now. Both title bar icons are dim.',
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
    shows: 'What each card says before its data arrives, under dim icons.',
    summary: null,
    backup: null,
    analysis: null,
  },
  analysisState('analysis-loading', 'loading', 'The popover opened before its data arrives.', null),
  analysisState('analysis-empty', 'nothing to analyze', 'No files in the library yet. The icon carries the word “Analyze”.', { library: 0 }),
  analysisState('analysis-never', 'never analyzed', 'Files, but none analyzed. The icon carries the word “Analyze”.', {}),
  analysisState('analysis-running', 'running', 'Just started: no time left yet, and “Analyze faster” says how long it would take.', { analysed: 4210, total: 12400, done: 4210, running: 1, scope: 'library' }),
  analysisState('analysis-battery', 'running, on battery', '“Analyze faster” is on but the battery holds it back, with the switch that allows it.', { analysed: 4330, total: 8190, done: 120, running: 1, scope: 'library', mode: 'fast', fastWorkers: 1, onBattery: true }, { earlier: { done: 45, minutesAgo: 10 } }),
  analysisState('analysis-small-mac', 'a Mac that can’t go faster', 'Too little memory for more than one file at a time, so “Analyze faster” can’t be turned on.', { analysed: 340, fastWorkers: 1, maxWorkers: 1 }),
  analysisState('analysis-running-eta', 'running, with time left', 'Going long enough to say how long is left, with “Analyze faster” on.', { analysed: 8000, total: 12400, done: 8000, running: 6, scope: 'library', mode: 'fast' }, { earlier: { done: 7500, minutesAgo: 10 } }),
  analysisState('analysis-running-one-minute', 'running, a minute left', 'The last few of a small run, to check singular wording.', { analysed: 4250, total: 50, done: 48, running: 1 }, { earlier: { done: 28, minutesAgo: 5 } }),
  analysisState('analysis-part-way', 'idle part-way', 'Some files analyzed because they were asked for or headed to a stick.', { analysed: 340 }),
  analysisState('analysis-between-syncs', 'automatic, stopped with files left', 'Automatic is on but nothing is running with files left: Booth can’t open the rest.', { analysed: 5000, scope: 'library' }),
  analysisState('analysis-stalled', 'couldn’t start', 'Files are waiting, but analysis failed to start several times in a row. The icon carries a mark.', { analysed: 5000, scope: 'library', stalled: true }),
  analysisState('analysis-setting-up', 'getting ready', 'Automatic is on while what beat grids need is still downloading.', { scope: 'library', model: 'downloading', modelProgress: { bytes: 32e6, total: 79e6 } }),
  analysisState('analysis-finished', 'finished', 'Every file analyzed. The icon is dim.', { analysed: 12400 }),
  analysisState('analysis-failed', 'some files failed', 'Finished, with failures for more than three reasons. The icon carries a mark.', { analysed: 12213, failed: 187 }, {
    failures: FAILED,
  }),
  analysisState('analysis-failed-open', 'some files failed, one reason open', 'What opening a reason shows: why, “Try again” and its tracks. Hovering a track shows its path.', { analysed: 12213, failed: 187, scope: 'library' }, { failures: FAILED, openFailure: 'no-access' }),
  analysisState('analysis-running-failed', 'running, one file failed', 'The percent and the mark together, and singular wording.', { analysed: 6200, total: 10000, done: 6201, running: 1, failed: 1, scope: 'library' }, { failures: [failure('other', 1, 'ffmpeg exited with code 1')], openFailure: 'other' }),
  analysisState('analysis-no-ffmpeg', 'ffmpeg missing', 'Analysis can’t run at all. The icon carries a mark.', { analysed: 340, ffmpeg: false }),
  analysisState('analysis-no-grids', 'a Mac that can’t do beat grids', 'An Intel Mac: waveforms and BPM only. No mark on the icon, since analysis still runs.', { analysed: 5000, gridsSupported: false, model: 'unavailable' }),
  analysisState('analysis-grid-model-failed', 'beat grids couldn’t be set up', 'An Apple silicon Mac where the beat-grid model didn’t download: analysis runs without grids for now.', { analysed: 5000, total: 7400, done: 0, running: 1, scope: 'library', model: 'unavailable', modelError: 'download failed' }),
  attentionState('attention-loading', 'loading', 'The popover opened before its data arrives.', null),
  attentionState('attention-empty', 'nothing', 'Nothing to look at: the icon is dim and the popover links to History.', []),
  attentionState('attention-one-kind', 'one kind', 'One kind of problem, one row.', [{ kind: 'duplicate', count: 203 }]),
  attentionState('attention-all-kinds', 'every kind', 'A row for each kind of problem. The icon shows the total.', [{ kind: 'duplicate', count: 203 }, { kind: 'missing', count: 9 }, { kind: 'unsupported', count: 2 }, { kind: 'takeover', count: 4 }]),
  attentionState('attention-singular', 'one of each', 'Every count is 1, to check singular wording.', [{ kind: 'duplicate', count: 1 }, { kind: 'missing', count: 1 }, { kind: 'unsupported', count: 1 }, { kind: 'takeover', count: 1 }]),
];
