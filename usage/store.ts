/** The receiver's one table: every report, one row per copy and week. No address, no time of day. */
import { Database } from 'bun:sqlite';
import { reportText, type UsageReport } from '../src/lib/usageReport.ts';

/** Anyone can post a well-formed report, so the table is bounded: a few hundred MB at the very most. */
const LIMITS = { rows: 20_000, newCopies: 500 };
/** Reports are a week apart. One sooner is a retry whose first answer was lost, and its week may have moved on a day. */
const RETRY_DAYS = 5;

export function openStore(path: string, limits = LIMITS) {
	const db = new Database(path);
	// What someone asks to have deleted is overwritten in the file, not just unlinked. No WAL, which would keep it a while.
	db.exec('PRAGMA secure_delete = ON; PRAGMA busy_timeout = 5000;');
	db.exec(`CREATE TABLE IF NOT EXISTS report (
		id          TEXT NOT NULL,
		week_to     TEXT NOT NULL,
		received_on TEXT NOT NULL, -- a date
		body        TEXT NOT NULL, -- the report as it came
		PRIMARY KEY (id, week_to)
	)`);
	return {
		/** A report sent again (its answer got lost) replaces the first. False: no room for it today. */
		save: db.transaction((r: UsageReport, receivedOn: string): boolean => {
			const since = new Date(Date.parse(receivedOn) - RETRY_DAYS * 24 * 60 * 60_000).toISOString().slice(0, 10);
			const replaced = db.prepare(`DELETE FROM report WHERE id = ? AND (week_to = ? OR received_on >= ?)`).run(r.id, r.week.to, since).changes;
			if (!replaced) {
				const n = (sql: string, ...args: string[]) => (db.prepare(sql).get(...args) as { n: number }).n;
				if (n(`SELECT COUNT(*) AS n FROM report`) >= limits.rows) return false;
				const known = n(`SELECT COUNT(*) AS n FROM report WHERE id = ?`, r.id) > 0;
				if (!known && n(`SELECT COUNT(*) AS n FROM (SELECT id FROM report GROUP BY id HAVING MIN(received_on) = ?)`, receivedOn) >= limits.newCopies) return false;
			}
			db.prepare(`INSERT INTO report (id, week_to, received_on, body) VALUES (?, ?, ?, ?)`).run(r.id, r.week.to, receivedOn, reportText(r));
			return true;
		}),
		/** Rows removed. */
		forget(id: string): number {
			return db.prepare(`DELETE FROM report WHERE id = ?`).run(id).changes;
		},
		/** Each copy's newest report, newest first. By the day it came before the week it names: a Mac's clock can be wrong. */
		latest(): { receivedOn: string; report: UsageReport }[] {
			const rows = db
				.prepare(
					`SELECT received_on AS receivedOn, body FROM (
					   SELECT *, ROW_NUMBER() OVER (PARTITION BY id ORDER BY received_on DESC, week_to DESC) AS n FROM report
					 ) WHERE n = 1 ORDER BY received_on DESC, week_to DESC, id`,
				)
				.all() as { receivedOn: string; body: string }[];
			return rows.map((r) => ({ receivedOn: r.receivedOn, report: JSON.parse(r.body) as UsageReport }));
		},
		close(): void {
			db.close();
		},
	};
}
