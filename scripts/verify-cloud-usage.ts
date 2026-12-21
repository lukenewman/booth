// Booth Cloud taking anonymous usage numbers (BOO-243), over HTTP in-process on
// a scratch folder: what it accepts and refuses, its limits, the operator's
// page, that it keeps and logs nothing it shouldn't, and that reports stay
// apart from accounts. Every token, id and address here is made up.
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCloud } from '../cloud/server';
import { openUsageStore } from '../cloud/usage/store';
import { reportText, type UsageReport } from '../src/lib/usageReport';

let failures = 0;
const assert = (c: boolean, m: string) => (c ? console.info('ok:', m) : (console.error('FAIL:', m), failures++));
const eq = (got: unknown, want: unknown, m: string) => assert(JSON.stringify(got) === JSON.stringify(want), JSON.stringify(got) === JSON.stringify(want) ? m : `${m} — got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);

const root = mkdtempSync(join(tmpdir(), 'booth-usage-'));
const TOKEN = 'made-up-admin-token-for-tests-0123456789';
const migrationsDir = join(process.cwd(), 'src/lib/server/db/migrations');
const A = '7d4c1f52-6a0e-4b3c-9f7e-2a1b3c4d5e6f';
const B = '11111111-2222-4333-8444-555555555555';
const make = (id = A, over: Partial<UsageReport> = {}): UsageReport => ({
	v: 1, id, booth: '0.9.0', macos: '15.2', chip: 'apple', week: { from: '2026-12-12', to: '2026-12-19' },
	library: { tracks: 150, releases: 12, playlists: 2, withFile: 4, managed: 2, leftInPlace: 2 },
	sources: { itunes: 'day', discogs: null, rekordbox: null, bandcamp: null, folders: { count: 2, synced: 'day' } },
	attention: { missing: { open: 3, raised: 0, settled: 0 }, duplicate: { open: 0, raised: 0, settled: 0 }, unsupported: { open: 0, raised: 0, settled: 0 }, takeover: { open: 0, raised: 0, settled: 0 } },
	analysis: { scope: 'requested', speed: 'normal', fastOnBattery: false, files: 0, typicalSeconds: null, slowestSeconds: null },
	backups: { folders: 0, runs: [] },
	sticks: { count: 0, syncs: [] },
	...over,
});
const week = (to: string) => ({ from: '2026-12-01', to });

let dirs = 0;
function start(o: { behindFly?: boolean; usageToken?: string; setupSecret?: string } = {}) {
	const dataDir = join(root, `d${dirs++}`);
	const clock = { now: new Date('2026-12-19T15:00:00Z') };
	const cloud = createCloud({ dataDir, migrationsDir, usageToken: TOKEN, now: () => clock.now, ...o });
	const send = (method: string, path: string, body?: BodyInit | null, opts: { from?: string; headers?: Record<string, string> } = {}) =>
		cloud.fetch(new Request(`http://cloud.example.test${path}`, { method, body, headers: opts.headers, duplex: 'half' } as RequestInit), { requestIP: () => ({ address: opts.from ?? '198.51.100.1' }) });
	const post = (r: unknown, from?: string) => send('POST', '/usage/v1/report', typeof r === 'string' ? r : JSON.stringify(r), { from });
	const page = (password: string | null, from?: string) => send('GET', '/usage', undefined, { from, headers: password === null ? {} : { authorization: `Basic ${btoa(`anyone:${password}`)}` } });
	/** What's stored, read beside the running cloud. */
	const stored = <T>(read: (s: ReturnType<typeof openUsageStore>) => T) => {
		const s = openUsageStore(join(dataDir, 'usage.db'));
		try { return read(s); } finally { s.close(); }
	};
	return { cloud, clock, send, post, page, stored, dataDir };
}

// --- Keeping reports ---
{
	const { post, send, stored, cloud, clock } = start();
	eq((await post(reportText(make()))).status, 204, 'a good report is taken');
	eq(stored((s) => s.latest(50)), [{ receivedOn: '2026-12-19', report: make() }], 'and kept, with the day it came');
	clock.now = new Date('2026-12-26T15:00:00Z');
	await post(make(A, { week: week('2026-12-26'), booth: '0.9.1' }));
	eq(stored((s) => s.latest(50)).map((r) => r.report.booth), ['0.9.1'], 'the next week is the latest');
	// The answer was lost and the same week came again (Review Focus 5).
	await post(make(A, { week: week('2026-12-26'), booth: '0.9.2' }));
	eq(stored((s) => s.latest(50)).map((r) => r.report.booth), ['0.9.2'], 'the same week again replaces the first');
	// Or came again the next day, when its week has moved on one.
	clock.now = new Date('2026-12-27T15:00:00Z');
	await post(make(A, { week: week('2026-12-27'), booth: '0.9.3' }));
	eq(stored((s) => s.latest(50)).map((r) => r.report.booth), ['0.9.3'], 'tried again a day later, it is the latest');
	await post(make(B));
	eq(stored((s) => s.forget(A)), 2, 'both weeks were kept, the repeated one once');
	await post(make(A));

	const forget = (id: unknown) => send('POST', '/usage/v1/forget', JSON.stringify({ id }));
	eq([(await forget(A)).status, stored((s) => s.latest(50)).map((r) => r.report.id)], [204, [B]], 'forget removes one copy and no other');
	eq([(await forget(A)).status, (await forget('luke')).status, (await forget(undefined)).status, (await send('POST', '/usage/v1/forget', 'null')).status], [204, 400, 400, 400], 'an unknown id is fine; something that is no id is not');
	cloud.close();
	assert(!readFileSync(join(root, 'd0', 'usage.db')).includes(A), 'a forgotten copy is gone from the file itself');
}
{
	// A copy whose clock was once years ahead: its newest report by arrival is the latest.
	const { post, stored, clock } = start();
	await post(make(A, { week: week('2031-01-01'), booth: '0.9.0' }));
	clock.now = new Date('2026-12-27T15:00:00Z');
	await post(make(A, { week: week('2026-12-27'), booth: '0.9.1' }));
	eq(stored((s) => s.latest(50)).map((r) => r.report.booth), ['0.9.1'], 'a week from a wrong clock does not stay the latest');
}

// --- Refusals ---
{
	const { post, send, stored } = start();
	const big = 'x'.repeat(33 * 1024);
	eq((await post({ ...make(), title: 'hi' })).status, 400, 'anything extra is refused');
	eq([(await post('not json')).status, (await post('')).status], [400, 400], 'so is what is not a report at all');
	eq((await post(big)).status, 413, 'too big');
	eq((await send('POST', '/usage/v1/report', '{}', { headers: { 'content-length': String(33 * 1024) } })).status, 413, 'too big by its own word');
	let pulled = 0;
	const endless = new ReadableStream({ pull(c) { pulled++; c.enqueue(new Uint8Array(1024)); } });
	eq((await send('POST', '/usage/v1/report', endless)).status, 413, 'too big as it streams in, with no length given');
	assert(pulled < 100, 'and the rest is not read');
	eq((await send('POST', '/usage/v1/forget', big)).status, 413, 'the same for forget');
	eq(stored((s) => s.latest(50)).length, 0, 'none of it is kept');
	eq(await Promise.all([['GET', '/usage/v1/report'], ['POST', '/usage'], ['GET', '/usage/usage.db'], ['DELETE', '/usage/v1/report']].map(async ([m, p]) => (await send(m, p)).status)), [404, 404, 404, 404], 'anything else is not found');
}

// --- Rate limits ---
{
	const { post, clock } = start();
	const got: number[] = [];
	for (let i = 0; i < 31; i++) got.push((await post(make(), '198.51.100.7')).status);
	eq([got.slice(0, 30).every((s) => s === 204), got[30]], [true, 429], 'thirty writes an hour from one address');
	eq((await post(make(), '198.51.100.8')).status, 204, 'another address is not held up');
	clock.now = new Date(clock.now.getTime() + 60 * 60_000 + 1);
	eq((await post(make(), '198.51.100.7')).status, 204, 'an hour later the first is let in again');
}
{
	const { post, clock } = start();
	const got: number[] = [];
	for (let i = 0; i < 601; i++) got.push((await post('{}', `198.51.${100 + (i >> 8)}.${i & 255}`)).status);
	eq([got.slice(0, 600).every((s) => s === 400), got[600]], [true, 429], 'six hundred writes a minute from everyone');
	clock.now = new Date(clock.now.getTime() + 60_001);
	eq((await post(make(), '192.0.2.1')).status, 204, 'and again a minute later');
}
{
	const { post } = start();
	const from = async (address: (i: number) => string) => { const got: number[] = []; for (let i = 0; i < 31; i++) got.push((await post('{}', address(i))).status); return got[30]; };
	eq(await from((i) => `2001:db8:1:2:${i.toString(16)}::1`), 429, 'one IPv6 network counts as one address');
	eq(await from((i) => `2001:db8:1:${(i + 16).toString(16)}::1`), 400, 'different networks do not');
	eq(await from((i) => `::ffff:192.0.2.${i}`), 400, 'IPv4 written as IPv6 is told apart as IPv4');
}

// --- A flood can't fill the disk ---
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
{
	const { post, clock, stored } = start();
	const from = (n: number) => `10.${n >> 16}.${(n >> 8) & 255}.${n & 255}`;
	const got: number[] = [];
	for (let i = 0; i < 2001; i++) {
		if (i && i % 500 === 0) clock.now = new Date(clock.now.getTime() + 60_001); // the limit for everyone is by the minute
		got.push((await post(make(id(i)), from(i))).status);
	}
	eq([got.slice(0, 2000).every((s) => s === 204), got[2000]], [true, 429], 'two thousand new copies a day');
	clock.now = new Date(clock.now.getTime() + 60_001);
	eq((await post(make(id(0)), from(3000))).status, 204, 'a copy already known is still heard');
	for (let i = 0; i < 20; i++) await post(make(A, { week: week(`2027-01-${i + 10}`) }), from(3002));
	clock.now = new Date('2026-12-20T15:00:00Z');
	eq((await post(make(id(2000)), from(3001))).status, 204, 'and new ones again the next day');
	for (let i = 0; i < 20; i++) await post(make(id(1), { week: week(`2027-01-${i + 10}`) }), from(3003));
	eq(stored((s) => s.forget(id(1))), 1, 'one copy naming many weeks keeps one');
}
{
	const s = openUsageStore(join(root, 'full.db'), { bytes: 64 * 1024, newCopies: 10_000 });
	let n = 0;
	while (n < 1000 && s.save(make(id(n)), '2026-12-01')) n++;
	assert(n > 5 && n < 200, `a full file takes no new reports (${n} fitted)`);
	eq([s.save(make(id(0), { booth: '0.9.9' }), '2026-12-02'), s.summary('2026-12-02').copies], [true, n], 'but still a repeat, and keeps what it had');
	for (let i = 0; i < n / 2; i++) s.forget(id(i));
	eq(s.save(make(id(n)), '2026-12-02'), true, 'and forgetting some makes room again');
	s.close();
}
for (const behindFly of [false, true]) {
	const { send } = start({ behindFly });
	let last = 0;
	for (let i = 0; i < 31; i++) last = (await send('POST', '/usage/v1/report', '{}', { headers: { 'fly-client-ip': `192.0.2.${i}` } })).status;
	eq(last, behindFly ? 400 : 429, behindFly ? 'behind Fly, its header names the client' : 'elsewhere that header is ignored');
}

// --- The page ---
{
	const { post, page, clock } = start();
	await post(make(A));
	await post(make(B, { booth: '0.8.0', chip: 'intel' }), '198.51.100.2');
	const none = await page(null);
	eq([none.status, none.headers.get('www-authenticate')?.startsWith('Basic ')], [401, true], 'the page asks for the token');
	eq((await page('wrong')).status, 401, 'a wrong one is refused');
	const ok = await page(TOKEN);
	const html = await ok.text();
	eq([ok.status, ok.headers.get('cache-control'), ok.headers.get('content-security-policy')], [200, 'no-store', "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'"], 'the right one opens it, uncached and locked down');
	const text = html.replace(/<style>[\s\S]*<\/style>/, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
	assert(/\b2 copies\b/.test(text), `two copies (${text.slice(0, 300)})`);
	assert(/0\.8\.0 1\b/.test(text) && /Tracks 150 150 150\b/.test(text) && /iTunes 2\b/.test(text) && /Folders 2\b/.test(text) && /Discogs 0\b/.test(text), 'copies per version and per source, and the lowest, average and highest');
	assert(html.includes(A.slice(0, 8)) && !html.includes(A.slice(0, 9)), 'a copy is shown by the first 8 characters of its id');

	for (let i = 0; i < 10; i++) await page('guess', '203.0.113.50');
	eq([(await page(TOKEN, '203.0.113.50')).status, (await page(TOKEN)).status], [429, 200], 'ten wrong passwords hold up that address, even with the right one');
	clock.now = new Date(clock.now.getTime() + 60_001);
	eq((await page(TOKEN, '203.0.113.50')).status, 200, 'for a minute');
}
{
	const { page } = start();
	assert((await (await page(TOKEN)).text()).includes('No reports yet'), 'one with no reports has a page too');
}

// --- Keeps nothing extra ---
{
	const said: string[] = [];
	const real = { log: console.log, warn: console.warn, error: console.error, info: console.info, debug: console.debug };
	for (const k of Object.keys(real) as (keyof typeof real)[]) console[k] = (...a: unknown[]) => void said.push(a.map(String).join(' '));
	const { send, dataDir, cloud } = start();
	const opts = { from: '203.0.113.9', headers: { 'user-agent': 'ZZPRIVATE', cookie: 'ZZPRIVATE=1' } };
	await send('POST', '/usage/v1/report?x=ZZPRIVATE', JSON.stringify(make()), opts);
	await send('POST', '/usage/v1/report', JSON.stringify({ ...make(), note: 'ZZPRIVATE' }), opts);
	await send('POST', '/usage/v1/report', 'ZZPRIVATE'.repeat(5000), opts);
	await send('POST', '/usage/v1/forget', '{"id":"ZZPRIVATE"}', opts);
	await send('GET', '/ZZPRIVATE', undefined, opts);
	await send('GET', '/usage', undefined, { ...opts, headers: { authorization: `Basic ${btoa('ZZPRIVATE:ZZPRIVATE')}` } });
	const files = readdirSync(dataDir).filter((f) => f.includes('.db')).map((f) => readFileSync(join(dataDir, f)).toString('latin1')).join('');
	cloud.close();
	// With its database closed every write fails inside: the log names the route and nothing else.
	const broke = await send('POST', '/usage/v1/report?x=ZZPRIVATE', JSON.stringify(make()), opts);
	Object.assign(console, real);
	eq(broke.status, 500, 'a failure inside is a plain 500');
	eq(said, ['[cloud] usage report failed'], 'and logs the route only; nothing else is logged at all');
	assert(files.includes(A) && !files.includes('ZZPRIVATE') && !files.includes('203.0.113.9'), 'the database holds the report, no address and nothing that was refused');
}

// --- Many copies ---
{
	const s = openUsageStore(join(root, 'many.db'), { bytes: 64 * 1024 * 1024, newCopies: 10_000 });
	for (let i = 0; i < 300; i++) s.save(make(id(i), { library: { tracks: i, releases: 1, playlists: 0, withFile: 0, managed: 0, leftInPlace: 0 } }), i < 100 ? '2026-11-01' : '2026-12-18');
	const all = s.summary('2026-12-19');
	eq([all.copies, all.recent, all.range[0]], [300, 200, { name: 'Tracks', lowest: 0, average: 149.5, highest: 299 }], 'totals count every copy');
	eq(s.latest(50).length, 50, 'while the list stops at the newest few');
	s.close();
}

// --- Reports and accounts stay apart ---
{
	const { send, post, dataDir, cloud, stored } = start({ setupSecret: 'made-up-setup-secret-for-tests-0123456789' });
	const setup = await send('POST', '/api/cloud/v1/setup', JSON.stringify({ secret: 'made-up-setup-secret-for-tests-0123456789', deviceName: 'Mac' }));
	const { token } = (await setup.json()) as { token: string };
	const signedIn = { headers: { authorization: `Bearer ${token}`, cookie: `booth_token=${token}` } };
	eq((await send('GET', '/usage', undefined, signedIn)).status, 401, 'an account does not open the page');
	eq((await send('GET', '/api/cloud/v1/devices', undefined, { headers: { authorization: `Basic ${btoa(`x:${TOKEN}`)}` } })).status, 401, 'and its token opens no account');
	await post(make());
	eq(stored((s) => s.latest(5)).length, 1, 'a report needs no account');
	for (let i = 0; i < 31; i++) await post('{}', '198.51.100.77');
	eq((await send('POST', '/api/cloud/v1/pair/claim', '{"code":"nope"}', { from: '198.51.100.77' })).status, 403, 'using up the limit for reports leaves signing in alone');
	cloud.close();
	assert(!readFileSync(join(dataDir, 'cloud.db')).includes(A) && !readFileSync(join(dataDir, 'usage.db')).includes(token), 'reports have a file of their own, with nothing of an account in it');
}

// --- The token ---
for (const usageToken of ['short', 'x'.repeat(31)]) {
	let threw = false;
	try { createCloud({ dataDir: join(root, 'never'), migrationsDir, usageToken }); } catch { threw = true; }
	assert(threw, `a ${usageToken.length}-character token is refused`);
}
{
	const { post, page, dataDir } = start({ usageToken: undefined });
	eq([(await post(make())).status, (await page(TOKEN)).status, existsSync(join(dataDir, 'usage.db'))], [404, 404, false], 'without a token a cloud takes no reports at all');
}

rmSync(root, { recursive: true, force: true });
if (failures) {
	console.error(`${failures} failed`);
	process.exit(1);
}
console.info('all ok');
