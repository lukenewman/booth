// What the title bar's Analysis and Needs attention icons show, and what a screen reader hears.
import { analysisIcon, attentionIcon } from '../src/lib/statusIcons';

let failures = 0;
function eq(actual: unknown, expected: unknown, m: string) {
	const [a, e] = [JSON.stringify(actual), JSON.stringify(expected)];
	if (a === e) return console.log('ok:', m);
	console.error(`FAIL: ${m}\n  expected ${e}\n  got      ${a}`);
	failures++;
}

const base = { total: 0, done: 0, running: 0, mode: 'normal', fastWorkers: 6, scope: 'requested', gridsSupported: true, model: 'ready', analysed: 0, library: 0, failed: 0, ffmpeg: true } as const;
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
eq(analysisIcon({ ...base, library: 100, failed: 100 }).text, null, 'every file failed: the mark, not the word');
eq(analysisIcon({ ...base, library: 100, analysed: 10, gridsSupported: false, model: 'unavailable' }).mark, false, 'no beat grids is not a mark');
eq(attentionIcon(null), { tone: 'dim', text: null, mark: false, spoken: 'Needs attention' }, 'attention loading');
eq(attentionIcon([]), { tone: 'dim', text: null, mark: false, spoken: 'Needs attention: nothing right now' }, 'nothing');
eq(attentionIcon([{ kind: 'duplicate', count: 3 }, { kind: 'missing', count: 1 }]), { tone: 'needs', text: '4', mark: false, spoken: 'Needs attention: 4 to look at' }, 'count');

if (failures) {
	console.error(`${failures} failed`);
	process.exit(1);
}
console.log('all ok');
