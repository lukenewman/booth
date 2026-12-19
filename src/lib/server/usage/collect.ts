/**
 * Builds the weekly usage report from the library (BOO-243). It only counts and
 * times: no name, path, message or other text from the database goes in.
 */
import type { Database } from 'bun:sqlite';
import { ATTENTION, MAX_RUNS, movedBucket, round2, tookBucket, tracksBucket, type AttentionKind, type Synced, type UsageReport } from '$lib/usageReport';
import { openAttention, rekordboxImportedAt } from '../library/hub';
import { BOOTHS } from '../takeover/status';

export interface CollectInput {
	id: string;
	now: Date;
	booth: string;
	macos: string;
	chip: 'apple' | 'intel';
	connected: { itunes: boolean; discogs: boolean; rekordbox: boolean; bandcamp: boolean };
	analysis: { scope: 'requested' | 'library'; mode: 'normal' | 'fast'; batteryOverride: boolean };
}

const DAY_MS = 24 * 60 * 60_000;
const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

function syncedAge(at: string | null, now: Date): Synced {
	const ms = at ? now.getTime() - Date.parse(at) : NaN;
	if (Number.isNaN(ms)) return 'never';
	return ms <= DAY_MS ? 'day' : ms <= 7 * DAY_MS ? 'week' : ms <= 30 * DAY_MS ? 'month' : 'longer';
}

function median(sorted: number[]): number {
	const mid = sorted.length >> 1;
	return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export function collectReport(db: Database, input: CollectInput): UsageReport {
	const { now, connected } = input;
	const from = isoDay(now.getTime() - 7 * DAY_MS);
	const to = isoDay(now.getTime());
	const all = <T>(sql: string, ...args: (string | number)[]) => db.prepare(sql).all(...args) as T[];
	const count = (sql: string) => (db.prepare(sql).get() as { n: number }).n;
	// Times are ISO text, so a bare day sorts just before its midnight.
	const inWeek = (column: string) => `${column} >= '${from}' AND ${column} < '${to}'`;

	const lastSync = (source: string) => syncedAge(all<{ at: string | null }>(`SELECT last_synced_at AS at FROM source_state WHERE source = ?`, source)[0]?.at ?? null, now);
	// One sync reads iTunes, folders and Bandcamp.
	const local = lastSync('local');
	const folders = count(`SELECT COUNT(*) AS n FROM folder_source`);

	const withFile = `SELECT COUNT(DISTINCT sl.entity_id) AS n FROM source_link sl JOIN audio_file c ON c.id = sl.external_id
	                   WHERE sl.source = 'local' AND sl.entity_kind = 'track' AND c.present = 1`;
	const backed = count(withFile);
	const managed = count(`${withFile} AND ${BOOTHS}`);

	const open = openAttention(db);
	const tally = (sql: string) => new Map(all<{ kind: AttentionKind; n: number }>(sql).map((r) => [r.kind, r.n]));
	const raised = tally(`SELECT kind, COUNT(*) AS n FROM finding WHERE ${inWeek('raised_at')} GROUP BY kind`);
	// Dealt with by the person, or gone by itself: a file found again is 'cleared'.
	const settled = tally(
		`SELECT kind, COUNT(*) AS n FROM finding WHERE (state = 'settled' AND ${inWeek('settled_at')}) OR (state = 'cleared' AND ${inWeek('cleared_at')}) GROUP BY kind`,
	);

	const analysed = all<{ ms: number | null }>(`SELECT took_ms AS ms FROM file_analysis WHERE status <> 'failed' AND ${inWeek('analysed_at')} ORDER BY took_ms`);
	const times = analysed.flatMap((r) => (r.ms === null ? [] : [r.ms / 1000]));

	const runs = all<{ kind: 'folder' | 'cloud'; started: string; finished: string; bytes: number }>(
		`SELECT d.kind, r.started_at AS started, r.finished_at AS finished, r.bytes_done AS bytes
		   FROM backup_run r JOIN backup_destination d ON d.id = r.destination_id
		  WHERE r.state = 'done' AND r.verify = 0 AND ${inWeek('r.finished_at')}
		  ORDER BY r.finished_at DESC LIMIT ?`,
		MAX_RUNS,
	);
	const syncs = all<{ ms: number; tracks: number }>(
		`SELECT took_ms AS ms, tracks FROM stick_sync WHERE outcome = 'done' AND ${inWeek('finished_at')} ORDER BY finished_at DESC LIMIT ?`,
		MAX_RUNS,
	);

	return {
		v: 1,
		id: input.id,
		booth: input.booth,
		macos: input.macos,
		chip: input.chip,
		week: { from, to },
		library: {
			tracks: round2(count(`SELECT COUNT(*) AS n FROM track`)),
			releases: round2(count(`SELECT COUNT(*) AS n FROM release`)),
			playlists: round2(count(`SELECT COUNT(*) AS n FROM playlist`)),
			withFile: round2(backed),
			managed: round2(managed),
			leftInPlace: round2(backed - managed),
		},
		sources: {
			itunes: connected.itunes ? local : null,
			discogs: connected.discogs ? lastSync('discogs') : null,
			rekordbox: connected.rekordbox ? syncedAge(rekordboxImportedAt(db), now) : null,
			bandcamp: connected.bandcamp ? local : null,
			folders: folders ? { count: folders, synced: local } : null,
		},
		attention: Object.fromEntries(
			ATTENTION.map((k) => [k, { open: round2(open.get(k) ?? 0), raised: round2(raised.get(k) ?? 0), settled: round2(settled.get(k) ?? 0) }]),
		) as UsageReport['attention'],
		analysis: {
			scope: input.analysis.scope,
			speed: input.analysis.mode,
			fastOnBattery: input.analysis.batteryOverride,
			files: round2(analysed.length),
			typicalSeconds: times.length ? round2(median(times)) : null,
			slowestSeconds: times.length ? round2(times[times.length - 1]) : null,
		},
		backups: {
			folders: count(`SELECT COUNT(*) AS n FROM backup_destination WHERE kind = 'folder' AND active = 1`),
			runs: runs.map((r) => ({ kind: r.kind, took: tookBucket(Date.parse(r.finished) - Date.parse(r.started)), moved: movedBucket(r.bytes) })),
		},
		sticks: {
			count: count(`SELECT COUNT(*) AS n FROM stick`),
			syncs: syncs.map((s) => ({ took: tookBucket(s.ms), tracks: tracksBucket(s.tracks) })),
		},
	};
}
