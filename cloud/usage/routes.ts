/**
 * Anonymous usage numbers (BOO-243), from every copy that said yes. A part of
 * the service, not of anyone's account: reports arrive without signing in, are
 * never matched to who else is calling, and sit in a database of their own. It
 * keeps only reports of exactly the agreed shape (src/lib/usageReport.ts,
 * shared with the Mac), never an address, and logs nothing a client sends.
 */
import { timingSafeEqual } from 'node:crypto';
import { join } from 'node:path';
import { checkReport, isReportId } from '../../src/lib/usageReport';
import { readCapped, TOO_LARGE } from '../body';
import { usagePage } from './page';
import { openUsageStore } from './store';

const MAX_BODY = 32 * 1024;
const MIN_TOKEN = 32;
const MINUTE = 60_000;
const LIMITS = {
	/** Reports and deletes from one address: a copy sends one a week. */
	writes: { max: 30, within: 60 * MINUTE },
	everyone: { max: 600, within: MINUTE },
	wrongPasswords: { max: 10, within: MINUTE },
};
/** The copies the page lists one by one; its totals count them all. */
const LISTED = 200;

/** What counts as one sender: an IPv4 address, or an IPv6 network (/64), since one home has all of its addresses. */
function network(address: string): string {
	const v4 = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address)?.[1];
	if (v4 || !address.includes(':')) return v4 ?? address;
	const [head, tail] = address.toLowerCase().split('::');
	const start = head ? head.split(':') : [];
	const end = tail ? tail.split(':') : [];
	const gap = tail === undefined ? 0 : Math.max(0, 8 - start.length - end.length);
	return [...start, ...Array<string>(gap).fill('0'), ...end].slice(0, 4).map((h) => h.replace(/^0+(?=.)/, '')).join(':');
}

/** Counts recent events per key, in memory only; keys with nothing recent are dropped. */
function limiter({ max, within }: { max: number; within: number }) {
	const seen = new Map<string, number[]>();
	let swept = 0;
	const recent = (key: string, now: number) => (seen.get(key) ?? []).filter((t) => t > now - within);
	return {
		full: (key: string, now: number) => recent(key, now).length >= max,
		note(key: string, now: number): void {
			if (now - swept > MINUTE) {
				swept = now;
				for (const k of seen.keys()) if (!recent(k, now).length) seen.delete(k);
			}
			seen.set(key, [...recent(key, now), now]);
		},
	};
}

function parse(text: string): unknown {
	try {
		return JSON.parse(text);
	} catch {
		return null;
	}
}

const sha256 = (s: string) => new Bun.CryptoHasher('sha256').update(s).digest();
/** In constant time, whatever the lengths. */
const sameSecret = (a: string, b: string) => timingSafeEqual(sha256(a), sha256(b));

/** The password of a Basic authorization header; null without one. */
function basicPassword(req: Request): string | null {
	const encoded = /^Basic\s+(\S+)$/i.exec(req.headers.get('authorization') ?? '')?.[1];
	if (!encoded) return null;
	const pair = Buffer.from(encoded, 'base64').toString();
	return pair.slice(pair.indexOf(':') + 1);
}

const empty = (status: number, headers?: Record<string, string>) => new Response(null, { status, headers });

export function usageRoutes(o: { dataDir: string; adminToken: string; now: () => Date }) {
	if (o.adminToken.length < MIN_TOKEN) throw new Error(`the usage token must be at least ${MIN_TOKEN} characters`);
	const store = openUsageStore(join(o.dataDir, 'usage.db'));
	const today = () => o.now().toISOString().slice(0, 10);
	const writes = limiter(LIMITS.writes);
	const everyone = limiter(LIMITS.everyone);
	const wrongPasswords = limiter(LIMITS.wrongPasswords);

	async function write(req: Request, from: string, take: (body: unknown) => number): Promise<Response> {
		const at = o.now().getTime();
		if (writes.full(from, at) || everyone.full('', at)) return empty(429);
		writes.note(from, at);
		everyone.note('', at);
		const body = await readCapped(req, MAX_BODY);
		if (body === TOO_LARGE) return empty(413);
		return empty(take(parse(new TextDecoder().decode(body))));
	}

	const routes: Record<string, { name: string; handle: (req: Request, from: string) => Response | Promise<Response> }> = {
		'POST /usage/v1/report': {
			name: 'report',
			handle: (req, from) =>
				write(req, from, (body) => {
					const report = checkReport(body);
					if (!report) return 400;
					return store.save(report, today()) ? 204 : 429; // The Mac tries again tomorrow.
				}),
		},
		'POST /usage/v1/forget': {
			name: 'forget',
			handle: (req, from) =>
				write(req, from, (body) => {
					const id = (body as { id?: unknown } | null)?.id;
					if (!isReportId(id)) return 400;
					store.forget(id);
					return 204;
				}),
		},
		'GET /usage': {
			name: 'page',
			handle: (req, from) => {
				const at = o.now().getTime();
				if (wrongPasswords.full(from, at)) return empty(429);
				const password = basicPassword(req);
				if (password === null || !sameSecret(password, o.adminToken)) {
					if (password !== null) wrongPasswords.note(from, at);
					return empty(401, { 'www-authenticate': 'Basic realm="booth usage", charset="UTF-8"', 'cache-control': 'no-store' });
				}
				return new Response(usagePage(store.summary(today()), store.latest(LISTED)), {
					headers: {
						'content-type': 'text/html; charset=utf-8',
						'cache-control': 'no-store',
						'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
					},
				});
			},
		},
	};

	return {
		/** `address` is only counted, in memory, and never kept. */
		async handle(req: Request, path: string, address: string): Promise<Response> {
			const key = `${req.method} ${path}`;
			const route = Object.hasOwn(routes, key) ? routes[key] : null;
			if (!route) return empty(404);
			try {
				return await route.handle(req, network(address));
			} catch {
				// The route's name only: an error's message could quote what was sent.
				console.error(`[cloud] usage ${route.name} failed`);
				return empty(500);
			}
		},
		close: () => store.close(),
	};
}
