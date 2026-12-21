/**
 * Whether this copy shares its usage numbers (BOO-243): the answer, the random
 * id, the weekly clock, sending, and the one request to delete on a no. Takes
 * everything it touches as arguments, so it can be tested without a network or
 * a settings file; live.ts wires in the real ones.
 */
import { checkReport, reportText, type UsageReport } from '../../usageReport';

/** In the settings file: 'yes' | 'no', a UUID, and the next day to send (YYYY-MM-DD). */
export type UsageKey = 'BOOTH_USAGE_SHARE' | 'BOOTH_USAGE_ID' | 'BOOTH_USAGE_NEXT';

export interface SharingDeps {
	read(key: UsageKey): string | undefined;
	write(key: UsageKey, value: string): void;
	now(): Date;
	report(id: string): UsageReport;
	/** Where reports go; null: this build never sends. */
	target: string | null;
	fetch: typeof fetch;
}

export interface UsageView {
	choice: 'yes' | 'no' | null;
	/** False in builds that never send, whatever the answer. */
	sends: boolean;
	/** The next report, exactly as it would go out; null if it couldn't be put together just now. */
	text: string | null;
}

const DAY_MS = 24 * 60 * 60_000;
const TIMEOUT_MS = 20_000;

export function createSharing(deps: SharingDeps) {
	/** What the preview uses before a yes, which adopts it, so the preview is exact. */
	let spareId = crypto.randomUUID() as string;
	let sending: { abort: AbortController; ended: Promise<void> } | null = null;
	let forgetting: Promise<void> = Promise.resolve();

	const choice = (): UsageView['choice'] => {
		const c = deps.read('BOOTH_USAGE_SHARE');
		return c === 'yes' || c === 'no' ? c : null;
	};
	/** Today, or so many days from it, in UTC. */
	const day = (ahead = 0) => new Date(deps.now().getTime() + ahead * DAY_MS).toISOString().slice(0, 10);

	function isDue(): boolean {
		const next = deps.read('BOOTH_USAGE_NEXT');
		if (!next || !/^\d{4}-\d{2}-\d{2}$/.test(next)) return true;
		// More than a week ahead can only come from a clock that has since been put right.
		return next <= day() || next > day(7);
	}

	const post = (path: string, body: string, signals: AbortSignal[] = []) =>
		deps.fetch(deps.target + path, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body,
			redirect: 'error',
			signal: AbortSignal.any([AbortSignal.timeout(TIMEOUT_MS), ...signals]),
		});

	async function send(id: string, abort: AbortSignal): Promise<boolean> {
		try {
			const report = deps.report(id);
			if (!checkReport(report)) return false;
			return (await post('/usage/v1/report', reportText(report), [abort])).ok;
		} catch {
			return false;
		}
	}

	return {
		view(): UsageView {
			let text: string | null = null;
			try {
				text = reportText(deps.report(deps.read('BOOTH_USAGE_ID') || spareId));
			} catch {
				// The answer must still show: a yes that saved can't look like one that didn't.
			}
			return { choice: choice(), sends: deps.target !== null, text };
		},

		answer(yes: boolean): void {
			const was = choice();
			const id = deps.read('BOOTH_USAGE_ID');
			if (yes) {
				if (was === 'yes' && id) return;
				// The answer last: a yes is never saved without its id.
				deps.write('BOOTH_USAGE_ID', spareId);
				deps.write('BOOTH_USAGE_NEXT', day(1)); // The first import has had time to land.
				deps.write('BOOTH_USAGE_SHARE', 'yes');
				return;
			}
			deps.write('BOOTH_USAGE_SHARE', 'no');
			const stopped = sending;
			stopped?.abort.abort();
			deps.write('BOOTH_USAGE_ID', '');
			spareId = crypto.randomUUID();
			if (was !== 'yes' || !id || !deps.target) return;
			// Asked once and never retried. After any send has ended, so a report can't land behind its own delete.
			forgetting = Promise.all([forgetting, stopped?.ended]).then(async () => {
				try {
					await post('/usage/v1/forget', JSON.stringify({ id }));
				} catch {
					// Offline, say. They can still ask for it to be removed by hand.
				}
			});
		},

		/** Sends the week's report if it's due. A failure says nothing and waits for tomorrow. */
		async tick(): Promise<'sent' | 'failed' | 'not-due' | 'off'> {
			const id = deps.read('BOOTH_USAGE_ID');
			if (!deps.target || choice() !== 'yes' || !id) return 'off';
			if (sending || !isDue()) return 'not-due';
			const abort = new AbortController();
			let end = () => {};
			sending = { abort, ended: new Promise((resolve) => (end = resolve)) };
			try {
				const sent = await send(id, abort.signal);
				if (abort.signal.aborted) return 'off'; // Turned off meanwhile: the dates are no longer this send's to set.
				deps.write('BOOTH_USAGE_NEXT', day(sent ? 7 : 1));
				return sent ? 'sent' : 'failed';
			} finally {
				sending = null;
				end();
			}
		},

		/** Any send or delete on its way has ended. */
		async settled(): Promise<void> {
			await sending?.ended;
			await forgetting;
		},
	};
}

/**
 * Where this build sends: the address baked into published releases, unless
 * it's the sandbox app. A test address wins over both but only on this Mac, and
 * a bad one means nowhere rather than the real receiver.
 */
export function usageTarget(o: { baked: string; test: string | undefined; sandbox: boolean }): string | null {
	const test = o.test?.trim();
	if (test) return /^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(test) ? test : null;
	const baked = o.baked.trim().replace(/\/+$/, '');
	return !o.sandbox && baked.startsWith('https://') ? baked : null;
}
