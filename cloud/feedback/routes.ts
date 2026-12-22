/**
 * Feedback from the app (BOO-353). A part of the service, like the usage numbers: a message arrives
 * without signing in, is never matched to who else is calling, and becomes a ticket in Linear. The
 * answer is a yes only once that ticket exists. No copy is kept and nothing in a message is logged;
 * what's written down is how many came today, since Fly stops the machine whenever it's idle.
 */
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { FEEDBACK_TYPE, MAX_FEEDBACK_BYTES, readFeedback } from '../../src/lib/feedback';
import { readCapped, TOO_LARGE } from '../body';
import { limiter, network } from '../limits';
import type { linear } from './linear';

const HOUR = 60 * 60_000;
const LIMITS = {
	/** Different messages from one network. */
	messages: { max: 5, within: HOUR },
	/** Requests from one network, retries of the same message included. */
	requests: { max: 20, within: HOUR },
	/** Different messages from everyone, per UTC day. */
	perDay: 50,
};
const MAX_TITLE = 80;

const empty = (status: number) => new Response(null, { status });

/** The message in a code block, where nothing in it is a mention, a link or formatting, and which it can't close. */
export function asDescription(text: string): string {
	return '```\n' + text.trimEnd().replace(/``(?=`)/g, '``\u200b') + '\n```';
}

export function asTitle(firstLine: string): string {
	const letters = [...firstLine.replace(/\s+/g, ' ').trim()];
	return `Feedback: ${letters.length > MAX_TITLE ? letters.slice(0, MAX_TITLE - 1).join('') + '…' : letters.join('')}`;
}

/** Counts the day's messages in a file: a date and a number. */
function dayCount(path: string) {
	let day = '';
	let count = 0;
	try {
		const saved = JSON.parse(readFileSync(path, 'utf8')) as { day?: unknown; count?: unknown };
		if (typeof saved.day === 'string' && Number.isSafeInteger(saved.count)) [day, count] = [saved.day, saved.count as number];
	} catch {
		// None yet.
	}
	return {
		on: (today: string) => (day === today ? count : 0),
		add(today: string): void {
			count = day === today ? count + 1 : 1;
			day = today;
			writeFileSync(`${path}.tmp`, JSON.stringify({ day, count }));
			renameSync(`${path}.tmp`, path);
		},
	};
}

export function feedbackRoutes(o: { dataDir: string; tickets: ReturnType<typeof linear>; now: () => Date }) {
	const messages = limiter(LIMITS.messages);
	const requests = limiter(LIMITS.requests);
	const counted = dayCount(join(o.dataDir, 'feedback-count.json'));
	/** Today's messages by their random ids: each one's outcome, so a retry waits for or repeats it instead of asking Linear again. */
	let today = { day: '', ids: new Map<string, Promise<string | null> | null>() };

	async function take(req: Request, from: string): Promise<Response> {
		// Only the app sends these. A browser names the page it's on, so no website can send from its visitors' networks.
		if (req.headers.has('origin') || req.headers.get('content-type') !== FEEDBACK_TYPE) return empty(403);
		const at = o.now();
		if (requests.full(from, at.getTime())) return empty(429);
		requests.note(from, at.getTime());

		const body = await readCapped(req, MAX_FEEDBACK_BYTES);
		if (body === TOO_LARGE) return empty(413);
		let text: string;
		try {
			text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(body);
		} catch {
			return empty(400);
		}
		const message = readFeedback(text);
		if (!message) return empty(400);

		const day = at.toISOString().slice(0, 10);
		if (today.day !== day) today = { day, ids: new Map() };
		const { ids } = today;
		if (!ids.has(message.id)) {
			if (messages.full(from, at.getTime()) || counted.on(day) >= LIMITS.perDay) return empty(429);
			counted.add(day);
			messages.note(from, at.getTime());
		}
		let opening = ids.get(message.id);
		if (!opening) {
			opening = o.tickets.open({ id: message.id, title: asTitle(message.firstLine), description: asDescription(text) });
			ids.set(message.id, opening);
		}
		const problem = await opening;
		if (problem === null) return empty(204);
		if (ids.get(message.id) === opening) ids.set(message.id, null); // Counted, and free to be tried again.
		console.error(`[cloud] feedback: Linear made no ticket (${problem})`);
		return empty(502);
	}

	return {
		/** `address` is only counted, in memory, and never kept. */
		async handle(req: Request, path: string, address: string): Promise<Response> {
			if (req.method !== 'POST' || path !== '/feedback/v1/message') return empty(404);
			try {
				return await take(req, network(address));
			} catch {
				console.error('[cloud] feedback failed'); // An error's message could quote what was sent.
				return empty(500);
			}
		},
	};
}
