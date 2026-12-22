// Booth Cloud taking feedback (BOO-353), over HTTP in-process on a scratch
// folder with a fake Linear: what it accepts, that a yes means a ticket exists,
// that a retry never makes a second, its limits, and that it keeps and logs
// nothing. The real Linear is never called; every key, id and address is made up.
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { linearConfigFromEnv } from '../cloud/feedback/linear';
import { asDescription, asTitle } from '../cloud/feedback/routes';
import { createCloud } from '../cloud/server';
import { FEEDBACK_TYPE, feedbackText, MAX_FEEDBACK_BYTES } from '../src/lib/feedback';

globalThis.fetch = (() => { throw new Error('the real network was called'); }) as unknown as typeof fetch;

let failures = 0;
const assert = (c: boolean, m: string) => (c ? console.info('ok:', m) : (console.error('FAIL:', m), failures++));
const eq = (got: unknown, want: unknown, m: string) => assert(JSON.stringify(got) === JSON.stringify(want), JSON.stringify(got) === JSON.stringify(want) ? m : `${m} — got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);

const root = mkdtempSync(join(tmpdir(), 'booth-cloud-feedback-'));
const migrationsDir = join(process.cwd(), 'src/lib/server/db/migrations');
const LINEAR = { key: 'made-up-linear-key', teamId: 'made-up-team', labelId: 'made-up-label' };
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const text = (n = 0, message = 'Analysis stopped') => feedbackText({ id: id(n), message, contact: '', attached: null });

/** Linear as far as this goes: refuses an id it has. `then` decides what each create does. */
function fakeLinear() {
	const tickets = new Map<string, Record<string, unknown>>();
	const calls: { what: 'create' | 'find'; key: string | null }[] = [];
	const f = {
		tickets, calls,
		create: 'works' as 'works' | 'refuses' | 'down' | 'answer lost' | 'odd',
		canRead: true,
		wait: null as Promise<void> | null,
		fetch: (async (url: string, init: RequestInit) => {
			if (url !== 'https://api.linear.app/graphql') throw new Error('not Linear');
			const { query, variables } = JSON.parse(String(init.body)) as { query: string; variables: { id?: string; input?: { id: string } } };
			const creating = query.includes('issueCreate');
			calls.push({ what: creating ? 'create' : 'find', key: new Headers(init.headers).get('authorization') });
			const no = (code: string, status = 200) => Response.json({ errors: [{ message: 'ZZPRIVATE quoted back', extensions: { code } }] }, { status });
			if (!creating) return f.create === 'down' || !f.canRead ? no('FORBIDDEN') : tickets.has(variables.id!) ? Response.json({ data: { issue: { id: variables.id } } }) : no('INPUT_ERROR');
			if (f.wait) await f.wait;
			if (f.create === 'down') throw new Error('ZZPRIVATE no network');
			if (f.create === 'refuses') return no('RATELIMITED', 400);
			if (f.create === 'odd') return Response.json({ data: { issueCreate: { success: false } } });
			if (tickets.has(variables.input!.id)) return no('INVALID_INPUT');
			tickets.set(variables.input!.id, variables.input!);
			if (f.create === 'answer lost') throw new Error('ZZPRIVATE timed out');
			return Response.json({ data: { issueCreate: { success: true } } });
		}) as unknown as typeof fetch,
	};
	return f;
}

let dirs = 0;
function start(o: { linear?: typeof LINEAR | undefined; dataDir?: string; fake?: ReturnType<typeof fakeLinear>; behindFly?: boolean; setupSecret?: string; at?: string } = {}) {
	const fake = o.fake ?? fakeLinear();
	const dataDir = o.dataDir ?? join(root, `d${dirs++}`);
	const clock = { now: new Date(o.at ?? '2026-12-21T12:00:00Z') };
	const cloud = createCloud({ dataDir, migrationsDir, linear: 'linear' in o ? o.linear : LINEAR, linearFetch: fake.fetch, now: () => clock.now, behindFly: o.behindFly, setupSecret: o.setupSecret });
	const send = (method: string, path: string, body?: BodyInit | null, opts: { from?: string; headers?: Record<string, string> } = {}) =>
		cloud.fetch(new Request(`http://cloud.example.test${path}`, { method, body, headers: { 'content-type': FEEDBACK_TYPE, ...opts.headers }, duplex: 'half' } as RequestInit), { requestIP: () => ({ address: opts.from ?? '198.51.100.1' }) });
	const post = async (body: BodyInit, from?: string, headers?: Record<string, string>) => (await send('POST', '/feedback/v1/message', body, { from, headers })).status;
	return { cloud, clock, fake, send, post, dataDir };
}
const quiet = async <T>(run: () => Promise<T>): Promise<{ got: T; said: string[] }> => {
	const said: string[] = [];
	const real = { log: console.log, warn: console.warn, error: console.error, info: console.info, debug: console.debug };
	for (const k of Object.keys(real) as (keyof typeof real)[]) console[k] = (...a: unknown[]) => void said.push(a.map(String).join(' '));
	try { return { got: await run(), said }; } finally { Object.assign(console, real); }
};

// --- A ticket ---
{
	const { post, fake } = start();
	eq(await post(text(1, 'Analysis stopped\nafter lunch')), 204, 'a message is taken');
	eq([...fake.tickets.values()], [{ id: id(1), teamId: LINEAR.teamId, labelIds: [LINEAR.labelId], title: 'Feedback: Analysis stopped', description: '```\n' + text(1, 'Analysis stopped\nafter lunch').trimEnd() + '\n```' }], 'one ticket: the message’s id, the team, the label, and no status, so Triage gets it');
	eq(fake.calls, [{ what: 'create', key: LINEAR.key }], 'in one call');
}
eq(asTitle('  a\t b '), 'Feedback: a b', 'a title is one tidy line');
assert([...asTitle('🎧'.repeat(200))].length === 90 && asTitle('🎧'.repeat(200)).endsWith('🎧…'), 'and a short one');
{
	const sneaky = '```\n@everyone\n`````` ~~~\n>>> x\nhttps://linear.app/x/profiles/y';
	const d = asDescription(sneaky);
	eq([d.match(/```/g)?.length, d.startsWith('```\n'), d.endsWith('\n```')], [2, true, true], 'a message can’t close the block it’s in');
	eq(d.slice(4, -4).replaceAll('\u200b', ''), sneaky, 'and reads the same');
	assert(asDescription('`'.repeat(MAX_FEEDBACK_BYTES)).length < 250_000, 'the longest still fits a ticket');
}

// --- Refusals ---
{
	const { post, send, fake } = start();
	const bad: BodyInit[] = ['', 'hello', '{}', text(1).replace('booth feedback 1', 'booth feedback 2'), text(1).replace(id(1), 'not-an-id'), feedbackText({ id: id(1), message: '', contact: '', attached: 'State:\nx' }), text(1) + '\0', new Uint8Array([...new TextEncoder().encode(text(1)), 0xff])];
	const got: number[] = [];
	for (const [i, b] of bad.entries()) got.push(await post(b, `192.0.2.${i}`));
	eq(got, bad.map(() => 400), 'what isn’t a message is refused');
	eq(await post(text(1) + 'x'.repeat(MAX_FEEDBACK_BYTES)), 413, 'too big');
	let pulled = 0;
	const endless = new ReadableStream({ pull(c) { pulled++; c.enqueue(new Uint8Array(1024)); } });
	eq([await post(endless), pulled < 300], [413, true], 'too big as it streams in, and the rest isn’t read');
	eq([await post(text(1), undefined, { origin: 'https://evil.example' }), await post(text(1), undefined, { 'content-type': 'text/plain' })], [403, 403], 'a website can’t send one from a visitor’s browser');
	eq(await Promise.all([['GET', '/feedback/v1/message'], ['GET', '/feedback'], ['POST', '/feedback/x'], ['OPTIONS', '/feedback/v1/message']].map(async ([m, p]) => (await send(m, p)).status)), [404, 404, 404, 404], 'anything else is not found');
	eq(fake.calls.length, 0, 'and Linear hears of none of it');
}

// --- A yes means a ticket, and a retry never makes a second ---
{
	const { post, fake } = start();
	const { got, said } = await quiet(async () => {
		const seen: number[] = [];
		for (const create of ['refuses', 'down', 'odd'] as const) { fake.create = create; seen.push(await post(text(1))); }
		return seen;
	});
	eq([got, fake.tickets.size], [[502, 502, 502], 0], 'no ticket, no yes');
	eq(said, ['400 RATELIMITED', 'no answer', 'not created'].map((w) => `[cloud] feedback: Linear made no ticket (${w})`), 'the log says why, without quoting Linear');
	fake.create = 'works';
	eq([await post(text(1)), fake.tickets.size], [204, 1], 'trying again works');
	const calls = fake.calls.length;
	eq([await post(text(1)), fake.tickets.size, fake.calls.length], [204, 1, calls], 'and once more is a yes without asking Linear');
}
{
	const { post, fake, dataDir, cloud } = start();
	fake.create = 'answer lost';
	eq([await post(text(1)), fake.tickets.size], [204, 1], 'Linear’s answer lost: the ticket is looked for, and found');
	cloud.close();
	fake.create = 'works';
	const again = start({ dataDir, fake });
	eq([await again.post(text(1)), fake.tickets.size], [204, 1], 'after a restart a retry is still the same ticket');
	again.cloud.close();
	fake.canRead = false;
	const blind = start({ dataDir, fake });
	eq([(await quiet(() => blind.post(text(1)))).got, fake.tickets.size], [502, 1], 'a key that can’t look says it isn’t sure, and still makes no second');
}
{
	const { post, fake } = start();
	let go = () => {};
	fake.wait = new Promise((r) => (go = r));
	const both = [post(text(1)), post(text(1))];
	await Bun.sleep(5);
	go();
	eq([await Promise.all(both), fake.tickets.size, fake.calls.length], [[204, 204], 1, 1], 'two at once are one');
}

// --- Limits ---
{
	const { post, clock, fake } = start();
	const got: number[] = [];
	for (let i = 0; i < 6; i++) got.push(await post(text(i), '198.51.100.7'));
	eq(got, [204, 204, 204, 204, 204, 429], 'five messages an hour from one network');
	eq([await post(text(4), '198.51.100.7'), await post(text(10), '198.51.100.8')], [204, 204], 'a retry isn’t a new one, and another network isn’t held up');
	eq(fake.tickets.size, 6, 'the one past the limit made no ticket');
	clock.now = new Date(clock.now.getTime() + 60 * 60_000 + 1);
	eq(await post(text(5), '198.51.100.7'), 204, 'an hour later it goes through');
}
{
	const { post } = start();
	const got: number[] = [];
	for (let i = 0; i < 21; i++) got.push(await post(text(1), '198.51.100.7'));
	eq([got.slice(0, 20).every((s) => s === 204), got[20]], [true, 429], 'twenty requests an hour, retries and all');
	const v6: number[] = [];
	for (let i = 0; i < 6; i++) v6.push(await post(text(20 + i), `2001:db8:1:2:${i + 1}::1`));
	eq(v6[5], 429, 'one IPv6 network counts as one');
}
{
	const { post, dataDir, fake, cloud } = start();
	const from = (i: number) => `10.0.${i >> 8}.${i & 255}`;
	const got: number[] = [];
	for (let i = 0; i < 30; i++) got.push(await post(text(i), from(i)));
	cloud.close(); // Fly stops the machine whenever it's idle.
	const next = start({ dataDir, fake });
	for (let i = 30; i < 51; i++) got.push(await next.post(text(i), from(i)));
	eq([got.slice(0, 50).every((s) => s === 204), got[50], fake.tickets.size], [true, 429, 50], 'fifty a day from everyone, restarts included');
	next.clock.now = new Date('2026-12-22T00:00:01Z');
	eq(await next.post(text(50), from(50)), 204, 'and again the next day');
	next.cloud.close();
}
{
	const { post } = start({ behindFly: true });
	const got: number[] = [];
	for (let i = 0; i < 6; i++) got.push(await post(text(i), undefined, { 'fly-client-ip': `192.0.2.${i}` }));
	eq(got[5], 204, 'behind Fly, its header names the network');
}

// --- Keeps and logs nothing, and knows nobody ---
{
	const secret = 'made-up-setup-secret-for-tests-0123456789';
	const { got, said } = await quiet(async () => {
		const c = start({ setupSecret: secret });
		const setup = await c.send('POST', '/api/cloud/v1/setup', JSON.stringify({ secret, deviceName: 'Mac' }), { headers: { 'content-type': 'application/json' } });
		const { token } = (await setup.json()) as { token: string };
		const headers = { authorization: `Bearer ${token}`, cookie: `booth_token=${token}`, 'user-agent': 'ZZPRIVATE' };
		const statuses = [await c.post(text(1, 'ZZPRIVATE'), '203.0.113.9', headers)];
		c.fake.create = 'down';
		statuses.push(await c.post(text(2, 'ZZPRIVATE'), '203.0.113.9', headers), await c.post('ZZPRIVATE', '203.0.113.9', headers));
		const sent = JSON.stringify([...c.fake.tickets.values()]);
		const account = (await c.send('GET', '/api/cloud/v1/devices', undefined, { headers: { authorization: `Bearer ${LINEAR.key}` } })).status;
		c.cloud.close();
		const files = readdirSync(c.dataDir, { recursive: true }).map((f) => join(c.dataDir, String(f))).filter((f) => statSync(f).isFile()).map((f) => readFileSync(f).toString('latin1')).join('');
		return { statuses, files, sent, token, account, count: readFileSync(join(c.dataDir, 'feedback-count.json'), 'utf8') };
	});
	eq(got.statuses, [204, 502, 400], 'signed in or not makes no difference');
	eq(got.count, '{"day":"2026-12-21","count":2}', 'what’s written down is a date and a number');
	assert(!['ZZPRIVATE', '203.0.113.9', id(1), id(2), LINEAR.key].some((s) => got.files.includes(s)), 'no message, id, address or key is on disk');
	eq(said.filter((l) => l.includes('feedback')), ['[cloud] feedback: Linear made no ticket (no answer)'], 'the log has one plain line');
	assert(!said.join().includes('ZZPRIVATE') && !said.join().includes(LINEAR.key), 'with nothing of the message or the key');
	assert(!got.sent.includes(got.token) && !got.sent.includes('Mac') && !got.sent.includes('203.0.113.9'), 'the ticket says nothing of the account or the address');
	eq(got.account, 401, 'Linear’s key opens no account');
}

// --- Off ---
{
	const { post, fake } = start({ linear: undefined });
	eq([await post(text(1)), fake.calls.length], [404, 0], 'without a key a cloud takes no feedback');
	const all = { BOOTH_CLOUD_LINEAR_KEY: 'k', BOOTH_CLOUD_LINEAR_TEAM: 't', BOOTH_CLOUD_LINEAR_LABEL: 'l' };
	eq([linearConfigFromEnv(all), ...Object.keys(all).map((k) => linearConfigFromEnv({ ...all, [k]: ' ' }))], [{ key: 'k', teamId: 't', labelId: 'l' }, null, null, null], 'it needs all three settings');
}

rmSync(root, { recursive: true, force: true });
if (failures) {
	console.error(`${failures} failed`);
	process.exit(1);
}
console.info('all ok');
