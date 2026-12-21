/**
 * Starts the log for this process (BOO-353): everything printed to the console from
 * here on is also written to it. The desktop app's main process calls this before it
 * loads the server, which then finds the log already running, so both share one file.
 * Relative imports only: the desktop app bundles this without SvelteKit.
 */
import { userInfo } from 'node:os';
import { createLogFile, tail } from './file';
import { createLog, type Level } from './log';
import { createScrubber } from './scrub';

export interface BoothLog {
	path: string;
	flush(): void;
	/** Marks a normal quit, so the next start doesn't call this run a crash. */
	quit(): void;
}

const g = globalThis as typeof globalThis & { __boothLog?: BoothLog };

const STARTED = '[app] started';
const QUIT = '[app] quit';

/** Whether the run before this one ended without saying so. */
function endedBadly(path: string): boolean {
	try {
		const text = tail(path, 256 * 1024).toString();
		return text.lastIndexOf(STARTED) > text.lastIndexOf(QUIT);
	} catch {
		return false;
	}
}

function accountName(): string {
	try {
		return userInfo().username;
	} catch {
		return '';
	}
}

export function installLog(o: {
	path: string;
	/** The folder booth's own code runs from, whose paths stay readable in stack traces. */
	app: string;
	/** What's starting, in a few words. */
	says: string;
	/** Off under `bun dev`, which is stopped without a goodbye all day long. */
	noteCrashes: boolean;
}): BoothLog {
	if (g.__boothLog) return g.__boothLog;
	const crashed = o.noteCrashes && endedBadly(o.path);
	const file = createLogFile({ path: o.path });
	const log = createLog({ write: file.write, scrub: createScrubber({ user: accountName(), app: o.app }) });

	const levels: [method: 'debug' | 'log' | 'info' | 'warn' | 'error', level: Level][] = [['debug', 'info'], ['log', 'info'], ['info', 'info'], ['warn', 'warn'], ['error', 'error']];
	for (const [method, level] of levels) {
		const print = console[method].bind(console);
		console[method] = (...args: unknown[]) => {
			print(...args);
			log.write(level, args);
		};
	}

	let over = false;
	const quit = () => {
		if (over) return;
		over = true;
		log.flush(true);
		log.write('info', [QUIT]);
	};
	// Only looks: the process still ends as it would have.
	process.on('uncaughtExceptionMonitor', (e) => log.write('error', ['[app] uncaught:', e]));
	process.on('unhandledRejection', (e) => {
		// Another listener (the desktop shell's) says so on the console and carries on. Alone, having
		// listened must not keep a process alive that would have ended.
		if (process.listenerCount('unhandledRejection') > 1) return;
		throw e;
	});
	process.on('exit', (code) => (code ? log.write('error', [`[app] ended with code ${code}`]) : quit()));

	if (crashed) log.write('warn', ['[app] the last run didn’t quit normally: a crash, a force quit, or the Mac going off']);
	log.write('info', [`${STARTED}: ${o.says}`]);
	return (g.__boothLog = { path: o.path, flush: () => log.flush(), quit });
}

export function runningLog(): BoothLog | null {
	return g.__boothLog ?? null;
}
