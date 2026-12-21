/**
 * Turns what booth prints into log lines (BOO-353): scrubbed, cut to a length, and
 * slowed when something loops, so a loop can't push out the history that explains it.
 */
export type Level = 'info' | 'warn' | 'error';

const MAX_LINE = 4096;
const MAX_FRAMES = 12;
const WINDOW_MS = 10 * 60_000;
/** Lines alike but for their numbers and ids, and all lines together, per window. */
const MAX_ALIKE = 10;
const MAX_LINES = 300;
const MAX_SHAPES = 500;

/** Text in an object is only kept under these keys, scrubbed: anything else could be a title. */
const TEXT_KEYS = new Set(['error', 'message', 'state', 'status', 'kind', 'code', 'phase', 'step', 'outcome', 'reason']);
const DATE = /^\d{4}-\d{2}-\d{2}(T[\d:.]+Z?)?$/;

type Scrub = (text: string) => string;

export function describe(value: unknown, scrub: Scrub, depth = 0, key = ''): string {
	if (typeof value === 'string') {
		if (depth === 0) return value;
		return DATE.test(value) ? value : TEXT_KEYS.has(key) ? scrub(value.slice(0, 500)) : '<text>';
	}
	if (value instanceof Error) return error(value, depth);
	if (typeof value !== 'object' || value === null) return typeof value === 'function' ? '<function>' : String(value);
	if (value instanceof Date) return Number.isNaN(value.getTime()) ? '<date>' : value.toISOString();
	if (depth >= 4) return '…';
	if (value instanceof Map || value instanceof Set) return `<${value.size} items>`;
	if (ArrayBuffer.isView(value)) return `<${value.byteLength} bytes>`;
	if (Array.isArray(value)) {
		const items = value.slice(0, 10).map((v) => describe(v, scrub, depth + 1, key));
		return `[${items.join(', ')}${value.length > 10 ? `, … ${value.length} in all` : ''}]`;
	}
	const entries = Object.entries(value).slice(0, 40);
	return `{${entries.map(([k, v]) => `${/^[A-Za-z_$][\w$]{0,40}$/.test(k) ? k : '<text>'}: ${describe(v, scrub, depth + 1, k)}`).join(', ')}}`;
}

function error(e: Error, depth: number): string {
	const head = `${e.name}: ${e.message}`;
	if (depth > 2) return head;
	const frames = (e.stack ?? '').split('\n').filter((l) => /^\s+at /.test(l)).slice(0, MAX_FRAMES).map((l) => l.trim());
	const cause = e.cause instanceof Error ? [`because of ${error(e.cause, depth + 1)}`] : [];
	const several = e instanceof AggregateError ? e.errors.slice(0, 3).map((x) => `one was ${x instanceof Error ? error(x, depth + 1) : typeof x}`) : [];
	return [head, ...frames, ...cause, ...several].join('\n');
}

/** At most MAX_LINE bytes, ending in … when something went. */
function cut(text: string): string {
	if (text.length <= MAX_LINE / 4) return text;
	const bytes = Buffer.from(text.slice(0, MAX_LINE + 1));
	return bytes.length <= MAX_LINE ? text : bytes.subarray(0, MAX_LINE - 3).toString().replace(/\uFFFD+$/, '') + '…';
}

const shapeOf = (level: Level, text: string) =>
	level + text.slice(0, 300).split('\n')[0].replace(/\b[0-9A-HJKMNP-TV-Z]{26}\b|\b[0-9a-f]{8,}(-[0-9a-f]+)*\b|\d+/gi, '#');

export function createLog(o: { write: (line: string) => void; scrub: Scrub; now?: () => number }) {
	const now = o.now ?? Date.now;
	const shapes = new Map<string, { from: number; seen: number; level: Level; says: string }>();
	let all = { from: -Infinity, seen: 0 };

	const say = (arg: unknown): string => {
		try {
			return describe(arg, o.scrub);
		} catch {
			return '<unreadable>';
		}
	};
	const put = (level: Level, text: string) => o.write(`${new Date(now()).toISOString()} ${level.padEnd(5)} ${text.replaceAll('\n', '\n    ')}`);

	/** Says how much a finished window left out, and forgets it. */
	function settle(everything: boolean): void {
		const over = (from: number) => everything || now() - from >= WINDOW_MS || now() < from;
		for (const [key, s] of shapes) {
			if (!over(s.from)) continue;
			shapes.delete(key);
			const more = s.seen - MAX_ALIKE;
			if (s.says && more > 0) put(s.level, `[log] ${more} more like this in ten minutes: ${s.says}`);
		}
		if (all.seen && over(all.from)) {
			const more = all.seen - MAX_LINES;
			if (more > 0) put('warn', `[log] ${more} more ${more === 1 ? 'line was' : 'lines were'} left out in ten minutes`);
			all = { from: -Infinity, seen: 0 };
		}
	}

	return {
		write(level: Level, args: unknown[]): void {
			try {
				settle(false);
				const text = cut(args.map(say).join(' ').trim());
				if (!text) return;
				const key = shapeOf(level, text);
				let shape = shapes.get(key);
				if (!shape && shapes.size < MAX_SHAPES) shapes.set(key, (shape = { from: now(), seen: 0, level, says: '' }));
				if (shape && ++shape.seen > MAX_ALIKE) return;
				if (!all.seen) all.from = now();
				if (++all.seen > MAX_LINES) return;
				const clean = cut(o.scrub(text));
				if (shape) shape.says = clean.split('\n')[0].slice(0, 200);
				put(level, clean);
			} catch {
				// The log is never what breaks booth.
			}
		},
		/** Notes what was left out, for the windows that are over, or all of them on the way out. */
		flush(everything = false): void {
			try {
				settle(everything);
			} catch {}
		},
	};
}
