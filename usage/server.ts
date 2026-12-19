/**
 * The receiver for booth's anonymous usage numbers (BOO-243): one small service
 * for every copy that said yes. It keeps only reports of exactly the agreed
 * shape (src/lib/usageReport.ts, shared with the Mac), never an address, and
 * logs nothing a client sends. Apart from that one file it shares no code with
 * booth or Booth Cloud. Deploying: see DEPLOY.md.
 */
import { timingSafeEqual } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { checkReport, isReportId } from '../src/lib/usageReport.ts';
import { adminPage } from './page.ts';
import { openStore } from './store.ts';

const MAX_BODY = 32 * 1024;
const MIN_TOKEN = 32;
const MINUTE = 60_000;
const LIMITS = {
	/** Reports and deletes from one address: a copy sends one a week. */
	writes: { max: 30, within: 60 * MINUTE },
	everyone: { max: 600, within: MINUTE },
	wrongPasswords: { max: 10, within: MINUTE },
};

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

interface Peer { requestIP(req: Request): { address: string } | null }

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

/** The body as text, or null past the cap, by its declared length or as it streams in. */
async function readCapped(req: Request): Promise<string | null> {
	const declared = Number(req.headers.get('content-length') ?? NaN);
	if (declared > MAX_BODY) return null;
	if (!req.body) return '';
	const chunks: Uint8Array[] = [];
	let total = 0;
	const reader = req.body.getReader();
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		total += value.byteLength;
		if (total > MAX_BODY) {
			await reader.cancel().catch(() => {});
			return null;
		}
		chunks.push(value);
	}
	return new TextDecoder().decode(Buffer.concat(chunks));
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

export function createReceiver(o: { dataDir: string; adminToken: string; behindFly?: boolean; now?: () => Date }) {
	if (o.adminToken.length < MIN_TOKEN) throw new Error(`the admin token must be at least ${MIN_TOKEN} characters`);
	mkdirSync(o.dataDir, { recursive: true });
	const store = openStore(join(o.dataDir, 'usage.db'));
	const now = o.now ?? (() => new Date());
	const today = () => now().toISOString().slice(0, 10);
	const writes = limiter(LIMITS.writes);
	const everyone = limiter(LIMITS.everyone);
	const wrongPasswords = limiter(LIMITS.wrongPasswords);

	/** Fly-Client-IP only when Fly's proxy is the one setting it: anyone can send the header. Used to count, never kept. */
	const address = (req: Request, peer?: Peer) =>
		network((o.behindFly && req.headers.get('fly-client-ip')?.trim()) || peer?.requestIP(req)?.address || 'unknown');

	async function write(req: Request, peer: Peer | undefined, take: (body: unknown) => number): Promise<Response> {
		const from = address(req, peer);
		const at = now().getTime();
		if (writes.full(from, at) || everyone.full('', at)) return empty(429);
		writes.note(from, at);
		everyone.note('', at);
		const text = await readCapped(req);
		if (text === null) return empty(413);
		return empty(take(parse(text)));
	}

	const routes: Record<string, { name: string; handle: (req: Request, peer?: Peer) => Response | Promise<Response> }> = {
		'POST /v1/report': {
			name: 'report',
			handle: (req, peer) =>
				write(req, peer, (body) => {
					const report = checkReport(body);
					if (!report) return 400;
					return store.save(report, today()) ? 204 : 429; // The Mac tries again tomorrow.
				}),
		},
		'POST /v1/forget': {
			name: 'forget',
			handle: (req, peer) =>
				write(req, peer, (body) => {
					const id = (body as { id?: unknown } | null)?.id;
					if (!isReportId(id)) return 400;
					store.forget(id);
					return 204;
				}),
		},
		'GET /': {
			name: 'page',
			handle: (req, peer) => {
				const from = address(req, peer);
				const at = now().getTime();
				if (wrongPasswords.full(from, at)) return empty(429);
				const password = basicPassword(req);
				if (password === null || !sameSecret(password, o.adminToken)) {
					if (password !== null) wrongPasswords.note(from, at);
					return empty(401, { 'www-authenticate': 'Basic realm="booth usage", charset="UTF-8"', 'cache-control': 'no-store' });
				}
				return new Response(adminPage(store.latest(), today()), {
					headers: {
						'content-type': 'text/html; charset=utf-8',
						'cache-control': 'no-store',
						'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
					},
				});
			},
		},
		'GET /health': { name: 'health', handle: () => new Response('ok') },
	};

	return {
		/** Bun.serve passes itself as `peer`, for the socket's address. */
		async fetch(req: Request, peer?: Peer): Promise<Response> {
			const key = `${req.method} ${new URL(req.url).pathname}`;
			const route = Object.hasOwn(routes, key) ? routes[key] : null;
			if (!route) return empty(404);
			try {
				return await route.handle(req, peer);
			} catch {
				// The route's name only: an error's message could quote what was sent.
				console.error(`[usage] ${route.name} failed`);
				return empty(500);
			}
		},
		close(): void {
			store.close();
		},
	};
}

if (import.meta.main) {
	const dataDir = process.env.BOOTH_USAGE_DATA;
	const adminToken = process.env.BOOTH_USAGE_ADMIN_TOKEN ?? '';
	if (!dataDir || adminToken.length < MIN_TOKEN) {
		console.error(`[usage] refusing to start: set BOOTH_USAGE_DATA to a folder and BOOTH_USAGE_ADMIN_TOKEN to at least ${MIN_TOKEN} characters (see usage/DEPLOY.md)`);
		process.exit(1);
	}
	const receiver = createReceiver({ dataDir, adminToken, behindFly: process.env.BOOTH_USAGE_BEHIND_FLY === '1' });
	const port = Number(process.env.PORT ?? 8788);
	Bun.serve({ port, development: false, maxRequestBodySize: 2 * MAX_BODY, fetch: (req, server) => receiver.fetch(req, server) });
	console.log(`[usage] listening on :${port}`);
}
