/**
 * The weekly usage report's fixed shape (BOO-243), and the check that nothing
 * else is in one. The Mac and Booth Cloud both use this file, so it imports
 * nothing. A new or changed field is a new `v`, and Booth Cloud must accept it
 * before any Mac sends it.
 */
export const SYNCED = ['day', 'week', 'month', 'longer', 'never'] as const;
export const TOOK = ['<1m', '1-5m', '5-15m', '15-60m', '1-4h', '4h+'] as const;
export const MOVED = ['none', '<1GB', '1-10GB', '10-100GB', '100GB+'] as const;
export const TRACKS = ['0', '1-10', '11-50', '51-200', '201-1000', '1000+'] as const;
export const ATTENTION = ['missing', 'duplicate', 'unsupported', 'takeover'] as const;
export const SOURCES_IN_REPORT = ['itunes', 'folders', 'discogs', 'rekordbox', 'bandcamp'] as const;
/** The most backups, and the most stick syncs, one report lists. */
export const MAX_RUNS = 50;

export type Synced = (typeof SYNCED)[number];
export type Took = (typeof TOOK)[number];
export type Moved = (typeof MOVED)[number];
export type Tracks = (typeof TRACKS)[number];
export type AttentionKind = (typeof ATTENTION)[number];

export interface UsageReport {
	v: 1;
	/** Random, made when the person says yes; not derived from anything on the Mac. */
	id: string;
	booth: string;
	macos: string;
	chip: 'apple' | 'intel';
	/** Whole UTC days: `from` is in it, `to` isn't. */
	week: { from: string; to: string };
	library: { tracks: number; releases: number; playlists: number; withFile: number; managed: number; leftInPlace: number };
	/** When each last synced; null: not connected. */
	sources: {
		itunes: Synced | null;
		discogs: Synced | null;
		rekordbox: Synced | null;
		bandcamp: Synced | null;
		folders: { count: number; synced: Synced } | null;
	};
	/** `settled`: in the week, by the person or because the problem went away. */
	attention: Record<AttentionKind, { open: number; raised: number; settled: number }>;
	analysis: {
		scope: 'requested' | 'library';
		speed: 'normal' | 'fast';
		fastOnBattery: boolean;
		files: number;
		typicalSeconds: number | null;
		slowestSeconds: number | null;
	};
	backups: { folders: number; runs: { kind: 'folder' | 'cloud'; took: Took; moved: Moved }[] };
	sticks: { count: number; syncs: { took: Took; tracks: Tracks }[] };
}

/** Two significant figures: 4,180 → 4,200. */
export function round2(n: number): number {
	return Number(n.toPrecision(2));
}

export function tookBucket(ms: number): Took {
	const minutes = ms / 60_000;
	return minutes < 1 ? '<1m' : minutes < 5 ? '1-5m' : minutes < 15 ? '5-15m' : minutes < 60 ? '15-60m' : minutes < 240 ? '1-4h' : '4h+';
}

export function movedBucket(bytes: number): Moved {
	return bytes <= 0 ? 'none' : bytes < 1e9 ? '<1GB' : bytes < 1e10 ? '1-10GB' : bytes < 1e11 ? '10-100GB' : '100GB+';
}

export function tracksBucket(n: number): Tracks {
	return n <= 0 ? '0' : n <= 10 ? '1-10' : n <= 50 ? '11-50' : n <= 200 ? '51-200' : n <= 1000 ? '201-1000' : '1000+';
}

// --- The check -----------------------------------------------------------------

type Check = (x: unknown) => boolean;

/** Exactly these fields, each passing its own check. */
const shape = (fields: Record<string, Check>): Check => (x) => {
	if (typeof x !== 'object' || x === null || Array.isArray(x)) return false;
	const o = x as Record<string, unknown>;
	return Object.keys(o).length === Object.keys(fields).length && Object.entries(fields).every(([k, check]) => Object.hasOwn(o, k) && check(o[k]));
};
const oneOf = (values: readonly unknown[]): Check => (x) => values.includes(x);
const orNull = (check: Check): Check => (x) => x === null || check(x);
const listOf = (check: Check): Check => (x) => Array.isArray(x) && x.length <= MAX_RUNS && x.every(check);
const like = (re: RegExp): Check => (x) => typeof x === 'string' && re.test(x);
const count: Check = (x) => Number.isSafeInteger(x) && (x as number) >= 0;
const seconds: Check = (x) => Number.isFinite(x) && (x as number) >= 0;
const day: Check = (x) => {
	if (typeof x !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(x)) return false;
	const t = Date.parse(`${x}T00:00:00Z`);
	return !Number.isNaN(t) && new Date(t).toISOString().startsWith(x);
};
const uuid = like(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
const synced = orNull(oneOf(SYNCED));
const attention = shape({ open: count, raised: count, settled: count });

const report = shape({
	v: oneOf([1]),
	id: uuid,
	booth: like(/^\d{1,5}\.\d{1,5}\.\d{1,5}$/),
	macos: like(/^\d{1,5}(\.\d{1,5}){0,2}$/),
	chip: oneOf(['apple', 'intel']),
	week: shape({ from: day, to: day }),
	library: shape({ tracks: count, releases: count, playlists: count, withFile: count, managed: count, leftInPlace: count }),
	sources: shape({ itunes: synced, discogs: synced, rekordbox: synced, bandcamp: synced, folders: orNull(shape({ count, synced: oneOf(SYNCED) })) }),
	attention: shape(Object.fromEntries(ATTENTION.map((k) => [k, attention]))),
	analysis: shape({
		scope: oneOf(['requested', 'library']),
		speed: oneOf(['normal', 'fast']),
		fastOnBattery: oneOf([true, false]),
		files: count,
		typicalSeconds: orNull(seconds),
		slowestSeconds: orNull(seconds),
	}),
	backups: shape({ folders: count, runs: listOf(shape({ kind: oneOf(['folder', 'cloud']), took: oneOf(TOOK), moved: oneOf(MOVED) })) }),
	sticks: shape({ count, syncs: listOf(shape({ took: oneOf(TOOK), tracks: oneOf(TRACKS) })) }),
});

export const isReportId = (x: unknown): x is string => uuid(x);

/** The report, if it's exactly the shape above and nothing more; otherwise null. */
export function checkReport(x: unknown): UsageReport | null {
	return report(x) ? (x as UsageReport) : null;
}

/** What "see what's sent" shows and what is sent: the same string. */
export function reportText(r: UsageReport): string {
	return JSON.stringify(r, null, 2);
}
