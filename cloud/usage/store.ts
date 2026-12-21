/** Usage reports, in a file of their own (usage.db): nothing here points at an account, an address or a time of day. */
import { Database } from 'bun:sqlite';
import { SOURCES_IN_REPORT, type UsageReport } from '../../src/lib/usageReport';

const MiB = 1024 * 1024;
/**
 * Anyone can post a well-formed report, so the file is bounded. A typical report takes a little over 1 KB:
 * this is about 400,000 of them, or 7,000 copies reporting for a year. To keep more, raise it and the volume.
 */
const LIMITS = { bytes: 512 * MiB, newCopies: 2000 };
/** Reports are a week apart. One sooner is a retry whose first answer was lost, and its week may have moved on a day. */
const RETRY_DAYS = 5;

export interface Range { name: string; lowest: number; average: number; highest: number }
export interface UsageSummary {
	copies: number;
	/** Heard from in the last 14 days. */
	recent: number;
	sources: Record<string, number>;
	versions: { booth: string; copies: number }[];
	/** Across copies, each by its latest report. */
	range: Range[];
}

const RANGES: [name: string, path: string][] = [
	['Tracks', '$.library.tracks'],
	['Releases', '$.library.releases'],
	['Playlists', '$.library.playlists'],
	['Seconds to analyse a file', '$.analysis.typicalSeconds'],
];

const daysBefore = (day: string, n: number) => new Date(Date.parse(day) - n * 24 * 60 * 60_000).toISOString().slice(0, 10);

export function openUsageStore(path: string, limits = LIMITS) {
	const db = new Database(path);
	// What someone asks to have deleted is overwritten in the file, not just unlinked. No WAL, which would keep it a while.
	db.exec('PRAGMA secure_delete = ON; PRAGMA busy_timeout = 5000;');
	db.exec(`
		CREATE TABLE IF NOT EXISTS report (
			n           INTEGER PRIMARY KEY,
			id          TEXT NOT NULL,
			week_to     TEXT NOT NULL,
			received_on TEXT NOT NULL, -- a date
			body        TEXT NOT NULL, -- the whole report, as JSON
			UNIQUE (id, week_to)
		);
		-- One row per copy, so a page or a count needn't read every report.
		CREATE TABLE IF NOT EXISTS copy (
			id        TEXT PRIMARY KEY,
			first_on  TEXT NOT NULL,
			latest_on TEXT NOT NULL,
			latest    INTEGER NOT NULL -- report.n: the last to arrive. Not the latest week, since a Mac's clock can be wrong.
		);
		CREATE INDEX IF NOT EXISTS copy_first ON copy (first_on);
		CREATE INDEX IF NOT EXISTS copy_latest ON copy (latest_on);
	`);
	const num = (sql: string, ...args: string[]) => Number(Object.values(db.prepare(sql).get(...args) as Record<string, number>)[0]);
	const used = () => (num('PRAGMA page_count') - num('PRAGMA freelist_count')) * num('PRAGMA page_size');
	const LATEST = 'copy c JOIN report r ON r.n = c.latest';

	return {
		/** A report sent again (its answer got lost) replaces the first. False: no room for it today. */
		save: db.transaction((r: UsageReport, receivedOn: string): boolean => {
			const replaced = db.prepare(`DELETE FROM report WHERE id = ? AND (week_to = ? OR received_on >= ?)`).run(r.id, r.week.to, daysBefore(receivedOn, RETRY_DAYS)).changes;
			if (!replaced) {
				if (used() >= limits.bytes) return false;
				const known = num(`SELECT COUNT(*) FROM copy WHERE id = ?`, r.id) > 0;
				if (!known && num(`SELECT COUNT(*) FROM copy WHERE first_on = ?`, receivedOn) >= limits.newCopies) return false;
			}
			const n = db.prepare(`INSERT INTO report (id, week_to, received_on, body) VALUES (?, ?, ?, ?)`).run(r.id, r.week.to, receivedOn, JSON.stringify(r)).lastInsertRowid;
			db.prepare(
				`INSERT INTO copy (id, first_on, latest_on, latest) VALUES (?, ?, ?, ?)
				 ON CONFLICT (id) DO UPDATE SET latest_on = excluded.latest_on, latest = excluded.latest`,
			).run(r.id, receivedOn, receivedOn, n);
			return true;
		}),
		/** Reports removed. */
		forget: db.transaction((id: string): number => {
			db.prepare(`DELETE FROM copy WHERE id = ?`).run(id);
			return db.prepare(`DELETE FROM report WHERE id = ?`).run(id).changes;
		}),
		/** The newest copies' latest reports, newest first. */
		latest(max: number): { receivedOn: string; report: UsageReport }[] {
			const rows = db.prepare(`SELECT c.latest_on AS receivedOn, r.body FROM ${LATEST} ORDER BY c.latest_on DESC, c.latest DESC LIMIT ?`).all(max) as { receivedOn: string; body: string }[];
			return rows.map((r) => ({ receivedOn: r.receivedOn, report: JSON.parse(r.body) as UsageReport }));
		},
		summary(today: string): UsageSummary {
			return {
				copies: num(`SELECT COUNT(*) FROM copy`),
				recent: num(`SELECT COUNT(*) FROM copy WHERE latest_on >= ?`, daysBefore(today, 14)),
				sources: Object.fromEntries(SOURCES_IN_REPORT.map((s) => [s, num(`SELECT COUNT(r.body ->> '$.sources.${s}') FROM ${LATEST}`)])),
				versions: db.prepare(`SELECT r.body ->> '$.booth' AS booth, COUNT(*) AS copies FROM ${LATEST} GROUP BY 1`).all() as UsageSummary['versions'],
				range: RANGES.flatMap(([name, p]) => {
					const v = db.prepare(`SELECT MIN(r.body ->> '${p}') AS lowest, AVG(r.body ->> '${p}') AS average, MAX(r.body ->> '${p}') AS highest FROM ${LATEST}`).get() as Omit<Range, 'name'>;
					return v.average === null ? [] : [{ name, ...v }];
				}),
			};
		},
		close(): void {
			db.close();
		},
	};
}
