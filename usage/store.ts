/** The receiver's one table: every report, one row per copy and week. No address, no time of day. */
import { Database } from 'bun:sqlite';
import { reportText, type UsageReport } from '../src/lib/usageReport.ts';

export function openStore(path: string) {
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
		/** A week sent again (its answer got lost) replaces the first. */
		save(r: UsageReport, receivedOn: string): void {
			db.prepare(
				`INSERT INTO report (id, week_to, received_on, body) VALUES (?, ?, ?, ?)
				 ON CONFLICT (id, week_to) DO UPDATE SET received_on = excluded.received_on, body = excluded.body`,
			).run(r.id, r.week.to, receivedOn, reportText(r));
		},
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
