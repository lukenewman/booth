/**
 * Watches background jobs for the log (BOO-353). A stall raises no error (BOO-352),
 * so once a minute this looks at whether each job's `mark` has changed.
 */
export interface JobView {
	/** Where it stands, for the log: counts, never names. */
	says: string;
	/** Changes whenever the job gets anywhere. */
	mark: string;
	/** Paused until the person does something, which isn't a stall. */
	waitsForPerson?: boolean;
}

const MINUTE = 60_000;
const REPORT_MS = 5 * MINUTE;
const STALL_MS = 10 * MINUTE;
const AGAIN_MS = 60 * MINUTE;
/** A gap this long between looks means the Mac slept. */
const SLEPT_MS = 3 * MINUTE;

function span(ms: number): string {
	const minutes = Math.round(ms / MINUTE);
	return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h${minutes % 60 ? ` ${minutes % 60} min` : ''}`;
}

export function createWatch(o: { jobs: Record<string, () => JobView | null>; log: (level: 'info' | 'warn', line: string) => void; now?: () => number }) {
	const now = o.now ?? Date.now;
	interface Seen { mark: string; moved: number; reported: number; reportedMark: string; stalledAt: number | null }
	const seen = new Map<string, Seen>();
	const broken = new Map<string, string>();
	let last: number | null = null;

	return {
		tick(): void {
			const t = now();
			const gap = last === null ? 0 : t - last;
			last = t;
			if (gap > SLEPT_MS) {
				o.log('info', `the Mac was asleep, or booth was held up, for about ${span(gap)}`);
				for (const s of seen.values()) {
					s.moved += gap;
					s.reported += gap;
					if (s.stalledAt !== null) s.stalledAt += gap;
				}
			}
			for (const [name, look] of Object.entries(o.jobs)) {
				let job: JobView | null;
				try {
					job = look();
					broken.delete(name);
				} catch (e) {
					const why = (e as Error).message;
					if (broken.get(name) !== why) o.log('warn', `${name}: can’t tell how it’s doing: ${why}`);
					broken.set(name, why);
					continue;
				}
				const s = seen.get(name);
				if (!job) {
					if (s) o.log('info', `${name}: finished or stopped`);
					seen.delete(name);
				} else if (!s) {
					seen.set(name, { mark: job.mark, moved: t, reported: t, reportedMark: job.mark, stalledAt: null });
					o.log('info', `${name}: ${job.says}`);
				} else if (job.mark !== s.mark) {
					if (s.stalledAt !== null || (t - s.reported >= REPORT_MS && job.mark !== s.reportedMark)) {
						o.log('info', s.stalledAt !== null ? `${name}: moving again after ${span(t - s.moved)}: ${job.says}` : `${name}: ${job.says}`);
						s.reported = t;
						s.reportedMark = job.mark;
					}
					s.mark = job.mark;
					s.moved = t;
					s.stalledAt = null;
				} else if (job.waitsForPerson) {
					s.moved = t;
				} else if (t - s.moved >= STALL_MS && (s.stalledAt === null || t - s.stalledAt >= AGAIN_MS)) {
					o.log('warn', `${name}: nothing has moved for ${span(t - s.moved)}: ${job.says}`);
					s.stalledAt = t;
				}
			}
		},
	};
}
