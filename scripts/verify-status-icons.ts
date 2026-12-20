// What the title bar's Analysis and Needs attention icons show, what a screen reader hears, and what the Analysis popover says.
import { analysisIcon, attentionIcon, type AnalysisStatus } from '../src/lib/statusIcons';
import { analysisView, etaStart } from '../src/lib/analysisView';

let failures = 0;
function eq(actual: unknown, expected: unknown, m: string) {
	const [a, e] = [JSON.stringify(actual), JSON.stringify(expected)];
	if (a === e) return console.log('ok:', m);
	console.error(`FAIL: ${m}\n  expected ${e}\n  got      ${a}`);
	failures++;
}

const base: AnalysisStatus = { total: 0, done: 0, running: 0, mode: 'normal', fastWorkers: 6, maxWorkers: 6, scope: 'requested', onBattery: false, batteryOverride: false, gridsSupported: true, model: 'ready', analysed: 0, library: 0, failed: 0, ffmpeg: true, stalled: false };
eq(analysisIcon(null), { tone: 'dim', text: null, mark: false, spoken: 'Analysis' }, 'loading');
eq(analysisIcon({ ...base }), { tone: 'dim', text: 'Analyze', mark: false, spoken: 'Analysis: nothing to analyze yet' }, 'empty library');
eq(analysisIcon({ ...base, library: 100 }), { tone: 'dim', text: 'Analyze', mark: false, spoken: 'Analysis: nothing analyzed yet' }, 'carries the word until something is analyzed');
eq(analysisIcon({ ...base, library: 100, analysed: 100 }), { tone: 'dim', text: null, mark: false, spoken: 'Analysis: up to date' }, 'finished');
eq(analysisIcon({ ...base, library: 100, analysed: 40 }), { tone: 'dim', text: null, mark: false, spoken: 'Analysis: idle, 40 of 100 files analyzed' }, 'idle part-way');
eq(analysisIcon({ ...base, library: 100, total: 50, done: 31, running: 1 }), { tone: 'running', text: '62%', mark: false, spoken: 'Analysis: 62% done' }, 'running, before anything counted as analyzed');
eq(analysisIcon({ ...base, library: 1000, analysed: 999, total: 1000, done: 999, running: 1 }).text, '99%', 'never 100% while running');
eq(analysisIcon({ ...base, library: 100, analysed: 98, failed: 2 }), { tone: 'needs', text: null, mark: true, spoken: 'Analysis: 2 files couldn’t be analyzed' }, 'failures mark it');
const both = analysisIcon({ ...base, library: 100, total: 50, done: 31, running: 1, failed: 1 });
eq([both.tone, both.text, both.mark, both.spoken], ['running', '62%', true, 'Analysis: 62% done, 1 file couldn’t be analyzed'], 'percent and mark together');
eq(analysisIcon({ ...base, library: 100, analysed: 10, ffmpeg: false }).spoken, 'Analysis can’t run', 'no ffmpeg');
eq(analysisIcon({ ...base, library: 100, analysed: 10, stalled: true }), { tone: 'needs', text: null, mark: true, spoken: 'Analysis stopped' }, 'stalled (BOO-320)');
eq(analysisIcon({ ...base, library: 100, failed: 100 }).text, null, 'every file failed: the mark, not the word');
eq(analysisIcon({ ...base, library: 100, analysed: 10, gridsSupported: false, model: 'unavailable' }).mark, false, 'no beat grids is not a mark');
eq(attentionIcon(null), { tone: 'dim', text: null, mark: false, spoken: 'Needs attention' }, 'attention loading');
eq(attentionIcon([]), { tone: 'dim', text: null, mark: false, spoken: 'Needs attention: nothing right now' }, 'nothing');
eq(attentionIcon([{ kind: 'duplicate', count: 3 }, { kind: 'missing', count: 1 }]), { tone: 'needs', text: '4', mark: false, spoken: 'Needs attention: 4 to look at' }, 'count');

// The popover's words.
const view = (s: Partial<AnalysisStatus>, eta: number | null = null) => analysisView({ ...base, library: 12400, ...s }, eta);
const CPU = 'Uses much more CPU: fans spin up, the battery drains faster, and your Mac may slow down.';
const ON_REQUEST = 'Analyze playlists, releases and tracks from their pages. Tracks synced to a stick are always analyzed.';
const AFTER_SYNC = 'New files are analyzed after each sync.';

const never = view({});
eq([never.intro, never.status, never.switches], ['full', null, true], 'never analyzed: the introduction, no status line');
eq(never.auto, '12,400 files. Estimated 28 hours. Runs on limited CPU.', 'automatic, off: how much and how long');
eq(never.faster, { small: `Estimated 5 hours. ${CPU}`, disabled: false }, 'faster, off: how long with it on');
eq(never.battery, false, 'no battery switch until faster is on');
const empty = view({ library: 0 });
eq([empty.intro, empty.status, empty.switches], ['short', { text: 'Nothing to analyze yet', small: null }, false], 'empty library: no switches');
eq(view({ analysed: 340 }).status, { text: '340 of 12,400 files analyzed', small: ON_REQUEST }, 'part-way on request');
eq(view({ analysed: 340 }).intro, null, 'the introduction goes once something is analyzed');
eq(view({ analysed: 12400 }).status, { text: 'All 12,400 files analyzed', small: null }, 'finished');
eq([view({ analysed: 12400 }).auto, view({ analysed: 12400, scope: 'library' }).auto], ['Analyzes new files after each sync.', AFTER_SYNC], 'finished: what automatic does from here');
eq(view({ analysed: 12213, failed: 187 }).status, { text: '12,213 of 12,400 files analyzed', small: null }, 'finished with failures');
eq(view({ library: 1, analysed: 1 }).status?.text, 'The 1 file in your library is analyzed', 'one file');
eq(view({ library: 2, analysed: 1 }).auto, '1 file. Estimated 1 minute. Runs on limited CPU.', 'one file left');

const run = { scope: 'library', analysed: 4210, total: 8190, done: 120, running: 1 } as const;
eq(view(run).status, { text: 'Analyzing 120 of 8,190 files', small: 'Keep Booth open.', progress: { value: 120, max: 8190 } }, 'running, time not known yet');
eq(view(run, 40).status?.small, 'About 40 minutes left. Keep Booth open.', 'running, minutes left');
eq(view(run, 1).status?.small, 'About 1 minute left. Keep Booth open.', 'running, one minute left');
eq(view(run, 1080).status?.small, 'About 18 hours left. Keep Booth open.', 'running, hours left');
eq([view(run).auto, view(run).faster.small], [AFTER_SYNC, `Estimated 3 hours. ${CPU}`], 'running: faster is worked out from this run');
eq(view({ ...run, analysed: 0 }).intro, 'short', 'running before the first file is done still says what analysis is');
eq(view({ ...run, mode: 'fast' }).faster.small, CPU, 'faster, on: the time left says how long');
eq(view({ mode: 'fast' }).auto, '12,400 files. Estimated 5 hours with “Analyze faster” on.', 'automatic, off, with faster on');

const battery = { ...run, mode: 'fast', onBattery: true, fastWorkers: 1 } as const;
eq([view(battery).faster, view(battery).battery], [{ small: 'On battery now, so Booth is going at normal speed. Estimated 3 hours when plugged in.', disabled: false }, true], 'held back by the battery');
eq(view({ mode: 'fast', onBattery: true, fastWorkers: 1 }).faster.small, 'On battery now, so Booth will go at normal speed. Estimated 5 hours when plugged in.', 'held back by the battery, idle');
eq(view({ mode: 'fast', onBattery: true, fastWorkers: 1 }).auto, '12,400 files. Estimated 28 hours. Runs on limited CPU.', 'held back by the battery: the slow estimate');
eq(view({ ...run, onBattery: true, fastWorkers: 1 }).faster, { small: `Estimated 3 hours when plugged in. ${CPU}`, disabled: false }, 'on battery, faster off: how long it would take plugged in');
eq(view({ ...battery, batteryOverride: true, fastWorkers: 6 }).faster.small, CPU, 'allowed on battery');
const small = view({ ...run, fastWorkers: 1, maxWorkers: 1 });
eq([small.faster, small.battery], [{ small: 'This Mac can only analyze one file at a time.', disabled: true }, false], 'a Mac that can’t go faster');
const smallOnBattery = view({ ...run, fastWorkers: 1, maxWorkers: 1, onBattery: true });
eq([smallOnBattery.faster, smallOnBattery.battery], [small.faster, false], 'a Mac that can’t go faster isn’t told it’s the battery');
eq(view({ ...run, mode: 'fast', fastWorkers: 1, maxWorkers: 1 }).faster.disabled, false, 'left on from before, it can still be turned off');

eq(view({ scope: 'library', analysed: 5000 }).status, { text: '5,000 of 12,400 files analyzed', small: 'Booth can’t get to the rest right now. If they’re on a drive, plug it in and sync.' }, 'automatic, stopped with files left');
const STALLED = 'Booth couldn’t start analyzing. Your Mac may be low on memory: try closing other apps. Booth tries again after the next sync.';
eq(view({ scope: 'library', analysed: 5000, stalled: true }).status, { text: '5,000 of 12,400 files analyzed', small: STALLED }, 'stalled: not blamed on files out of reach (BOO-320)');
eq(view({ stalled: true }).status, { text: '0 of 12,400 files analyzed', small: STALLED }, 'stalled on request, before anything is analyzed');
const PREPARING = 'Booth downloads what it needs for beat grids once. Analysis starts when that’s done.';
eq(view({ model: 'downloading', modelProgress: { bytes: 32e6, total: 79e6 } }).status, { text: 'Getting ready: 32 of 79 MB', small: PREPARING }, 'downloading');
eq(view({ scope: 'library', analysed: 5000, model: 'downloading' }).status, { text: '5,000 of 12,400 files analyzed', small: 'Getting ready…' }, 'opening: checking what it downloaded before');
eq([view({ ffmpeg: false }).status, view({ ffmpeg: false }).switches], [null, false], 'no ffmpeg: its own row says so, and the switches would do nothing');

// When the time left starts being measured again.
const at = (done: number, s: Partial<AnalysisStatus> = {}) => ({ ...base, total: 1000, running: 1, done, ...s });
const first = etaStart(null, at(10), 0)!;
eq([first.at, first.done], [0, 10], 'measuring starts with the first look');
eq(etaStart(first, at(20), 5000)?.at, 0, 'and carries on while the speed is the same');
eq(etaStart(first, at(20, { running: 0 }), 5000), null, 'stopped: nothing to measure');
eq(etaStart(first, at(3), 5000)?.at, 5000, 'a new run starts afresh');
eq(etaStart(first, at(20, { mode: 'fast' }), 5000)?.at, 5000, 'turning faster on starts afresh');
const quick = etaStart(null, at(10, { mode: 'fast' }), 0)!;
eq(etaStart(quick, at(20, { mode: 'fast', fastWorkers: 1, onBattery: true }), 5000)?.at, 5000, 'so does unplugging while going faster');
eq(etaStart(first, at(20, { fastWorkers: 1, onBattery: true }), 5000)?.at, 0, 'unplugging at normal speed changes nothing');
eq(etaStart(first, at(20), 10 * 60_000)?.at, 10 * 60_000, 'a long gap (the Mac slept) starts afresh');

if (failures) {
	console.error(`${failures} failed`);
	process.exit(1);
}
console.log('all ok');
