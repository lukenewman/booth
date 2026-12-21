// Sharing usage numbers (BOO-243): the answer, the id, the weekly clock, the
// one delete request on a no, and which builds send at all. Settings are a map
// and the network is a recording fake: nothing here can send anything.
import { createSharing, usageTarget, type SharingDeps, type UsageKey } from '../src/lib/server/usage/sharing';
import type { UsageReport } from '../src/lib/usageReport';

let failures = 0;
const assert = (c: boolean, m: string) => (c ? console.log('ok:', m) : (console.error('FAIL:', m), failures++));
const eq = (got: unknown, want: unknown, m: string) => assert(JSON.stringify(got) === JSON.stringify(want), JSON.stringify(got) === JSON.stringify(want) ? m : `${m} — got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);

const TARGET = 'https://usage.example.test';
const report = (id: string): UsageReport => ({
	v: 1, id, booth: '0.9.0', macos: '15.2', chip: 'apple', week: { from: '2026-12-12', to: '2026-12-19' },
	library: { tracks: 150, releases: 12, playlists: 2, withFile: 4, managed: 2, leftInPlace: 2 },
	sources: { itunes: 'day', discogs: null, rekordbox: null, bandcamp: null, folders: null },
	attention: { missing: { open: 0, raised: 0, settled: 0 }, duplicate: { open: 0, raised: 0, settled: 0 }, unsupported: { open: 0, raised: 0, settled: 0 }, takeover: { open: 0, raised: 0, settled: 0 } },
	analysis: { scope: 'requested', speed: 'normal', fastOnBattery: false, files: 0, typicalSeconds: null, slowestSeconds: null },
	backups: { folders: 0, runs: [] },
	sticks: { count: 0, syncs: [] },
});

interface Call { path: string; body: string; init: RequestInit; settingsThen: Record<string, string> }
function setup(o: { target?: string | null; settings?: Partial<Record<UsageKey, string>>; answer?: (path: string, init: RequestInit) => Response | Promise<Response>; report?: (id: string) => UsageReport } = {}) {
	const settings = new Map<string, string>(Object.entries(o.settings ?? {}));
	const calls: Call[] = [];
	const world = { now: new Date('2026-12-19T15:00:00Z'), answer: o.answer ?? (() => new Response(null, { status: 204 })) };
	const deps: SharingDeps = {
		read: (k) => settings.get(k) || undefined,
		write: (k, v) => void settings.set(k, v),
		now: () => world.now,
		report: o.report ?? report,
		target: o.target === undefined ? TARGET : o.target,
		fetch: (async (url: string, init: RequestInit) => {
			calls.push({ path: url.replace(TARGET, ''), body: String(init.body), init, settingsThen: Object.fromEntries(settings) });
			return world.answer(url.replace(TARGET, ''), init);
		}) as unknown as typeof fetch,
	};
	return { sharing: createSharing(deps), settings, calls, world };
}
const idIn = (text: string | null) => (JSON.parse(text!) as { id: string }).id;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

// --- A report that can't be built (the database is locked, say) ---
{
	const { sharing } = setup({ report: () => { throw new Error('database is locked'); } });
	sharing.answer(true);
	let view: unknown = 'threw';
	try { view = sharing.view(); } catch { /* stays 'threw' */ }
	eq(view, { choice: 'yes', sends: true, text: null }, 'the answer still shows as saved when the report cannot be built');
}

// --- Before any answer ---
{
	const { sharing, calls, settings } = setup();
	eq([sharing.view().choice, sharing.view().sends, await sharing.tick()], [null, true, 'off'], 'no answer: nothing is sent');
	assert(calls.length === 0 && settings.size === 0, 'and looking saves nothing');

	// --- Yes ---
	const before = idIn(sharing.view().text);
	assert(UUID.test(before), 'the preview has an id before a yes');
	sharing.answer(true);
	eq([settings.get('BOOTH_USAGE_ID'), idIn(sharing.view().text), sharing.view().choice], [before, before, 'yes'], 'a yes keeps the id the preview showed');
	assert(calls.length === 0, 'a yes sends nothing by itself');
}
{
	const { sharing, calls, settings, world } = setup();
	sharing.answer(true);
	eq([await sharing.tick(), calls.length], ['not-due', 0], 'nothing goes out on the day of the yes');
	world.now = new Date('2026-12-20T00:30:00Z');
	const shown = sharing.view().text;
	eq([await sharing.tick(), calls.length, calls[0]?.path], ['sent', 1, '/usage/v1/report'], 'the first report goes the day after');
	assert(calls[0].body === shown, 'and is exactly what was shown');
	assert(calls[0].init.redirect === 'error' && calls[0].init.method === 'POST' && !!calls[0].init.signal, 'posted, following no redirect, with a way to stop it');
	eq([settings.get('BOOTH_USAGE_NEXT'), await sharing.tick()], ['2026-12-27', 'not-due'], 'the next is a week later');
	const id = settings.get('BOOTH_USAGE_ID');
	sharing.answer(true);
	eq([settings.get('BOOTH_USAGE_ID'), settings.get('BOOTH_USAGE_NEXT')], [id, '2026-12-27'], 'a second yes changes nothing');

	// --- No ---
	sharing.answer(false);
	assert(!idIn(sharing.view().text).includes(id!), 'after a no the old id is gone from the preview too');
	await sharing.settled();
	eq([calls.length, calls[1]?.path, calls[1]?.body], [2, '/usage/v1/forget', JSON.stringify({ id })], 'a no asks once for everything from that id to be deleted');
	eq([calls[1].settingsThen.BOOTH_USAGE_SHARE, calls[1].settingsThen.BOOTH_USAGE_ID], ['no', ''], 'and was saved before it asked');
	sharing.answer(false);
	await sharing.settled();
	world.now = new Date('2027-01-20T00:30:00Z');
	eq([calls.length, await sharing.tick()], [2, 'off'], 'a second no asks nothing, and nothing is sent');
	sharing.answer(true);
	assert(UUID.test(settings.get('BOOTH_USAGE_ID')!) && settings.get('BOOTH_USAGE_ID') !== id, 'yes again: a new id');
	eq([settings.get('BOOTH_USAGE_SHARE'), settings.get('BOOTH_USAGE_NEXT')], ['yes', '2027-01-21'], 'and a fresh start');
}
{
	const { sharing, calls, settings } = setup();
	sharing.answer(false);
	await sharing.settled();
	eq([settings.get('BOOTH_USAGE_SHARE'), calls.length], ['no', 0], 'a no with no yes before it asks nothing');
}
{
	// Continue landed first and saved a no; the yes pressed just before it still wins (Review Focus 2).
	const { sharing, settings } = setup({ settings: { BOOTH_USAGE_SHARE: 'no' } });
	sharing.answer(true);
	assert(settings.get('BOOTH_USAGE_SHARE') === 'yes' && UUID.test(settings.get('BOOTH_USAGE_ID') ?? ''), 'a yes after a saved no: yes, with an id');
}
{
	const { sharing, calls, world } = setup();
	sharing.answer(true);
	world.answer = () => { throw new Error('offline'); };
	sharing.answer(false);
	await sharing.settled();
	await sharing.tick();
	assert(calls.length === 1, 'a delete that fails is not tried again');
}

// --- Failures: quiet, and tried again tomorrow ---
const due = { BOOTH_USAGE_SHARE: 'yes', BOOTH_USAGE_ID: '7d4c1f52-6a0e-4b3c-9f7e-2a1b3c4d5e6f', BOOTH_USAGE_NEXT: '2026-12-19' } as const;
for (const [what, answer] of [
	['a 500', () => new Response('no', { status: 500 })],
	['no network', () => { throw new Error('offline'); }],
	['a redirect', () => new Response(null, { status: 302, headers: { location: 'https://elsewhere.example.test' } })],
] as [string, () => Response][]) {
	const { sharing, calls, settings } = setup({ settings: due, answer });
	eq([await sharing.tick(), settings.get('BOOTH_USAGE_NEXT'), await sharing.tick(), calls.length], ['failed', '2026-12-20', 'not-due', 1], `${what}: tried again tomorrow, not before`);
}
{
	const { sharing, calls, settings } = setup({ settings: due, report: (id) => ({ ...report(id), note: 'Kind of Blue' }) as UsageReport });
	eq([await sharing.tick(), calls.length, settings.get('BOOTH_USAGE_NEXT')], ['failed', 0, '2026-12-20'], 'a report with anything extra never leaves');
}
{
	const { sharing, calls } = setup({ settings: due, report: () => { throw new Error('database is locked'); } });
	eq([await sharing.tick(), calls.length], ['failed', 0], 'a report that cannot be built is a quiet failure');
}

// --- Turned off while a report is on its way (Review Focus 1) ---
for (const lands of [false, true]) {
	let end: (r: Response) => void = () => {};
	let fail: (e: Error) => void = () => {};
	const { sharing, calls, settings } = setup({
		settings: due,
		answer: (path) => (path === '/usage/v1/report' ? new Promise<Response>((res, rej) => { end = res; fail = rej; }) : new Response(null, { status: 204 })),
	});
	const sending = sharing.tick();
	eq([await sharing.tick(), calls.length], ['not-due', 1], 'one send at a time');
	sharing.answer(false);
	await Bun.sleep(5);
	assert(calls[0].init.signal!.aborted, 'a no stops the send');
	assert(calls.length === 1, 'the delete waits for the send to end');
	if (lands) end(new Response(null, { status: 204 }));
	else fail(new Error('aborted'));
	await sending;
	await sharing.settled();
	eq(calls.map((c) => c.path), ['/usage/v1/report', '/usage/v1/forget'], `then goes out (the report ${lands ? 'got there anyway' : 'was cut off'})`);
	assert(!/2026-12-2\d/.test(settings.get('BOOTH_USAGE_NEXT') ?? ''), 'the dead send sets no next date');
	assert(settings.get('BOOTH_USAGE_SHARE') === 'no', 'and the answer is still no');
}
{
	// Off and straight back on while the old send is still ending: the new id's dates are its own.
	let fail: (e: Error) => void = () => {};
	const { sharing, calls, settings } = setup({ settings: due, answer: (path) => (path === '/usage/v1/report' ? new Promise<Response>((_, rej) => (fail = rej)) : new Response(null, { status: 204 })) });
	const sending = sharing.tick();
	sharing.answer(false);
	sharing.answer(true);
	fail(new Error('aborted'));
	await sending;
	await sharing.settled();
	eq([settings.get('BOOTH_USAGE_NEXT'), settings.get('BOOTH_USAGE_ID') !== due.BOOTH_USAGE_ID, calls[1]?.body], ['2026-12-20', true, JSON.stringify({ id: due.BOOTH_USAGE_ID })], 'off and on again: the old id is deleted, the new one starts tomorrow');
}

// --- The clock was wrong and is put right (Review Focus 4) ---
eq(await setup({ settings: { ...due, BOOTH_USAGE_NEXT: '2031-01-01' } }).sharing.tick(), 'sent', 'a next date years away does not stop reports for good');
eq(await setup({ settings: { ...due, BOOTH_USAGE_NEXT: '2026-12-26' } }).sharing.tick(), 'not-due', 'a week away is an ordinary wait');
eq(await setup({ settings: { ...due, BOOTH_USAGE_NEXT: 'soon' } }).sharing.tick(), 'sent', 'nor does a date that is not one');

// --- A build that never sends ---
{
	const { sharing, calls, settings, world } = setup({ target: null });
	sharing.answer(true);
	world.now = new Date('2027-01-20T00:30:00Z');
	eq([await sharing.tick(), sharing.view().sends, settings.get('BOOTH_USAGE_SHARE')], ['off', false, 'yes'], 'no address: the answer is saved, nothing is sent');
	assert(sharing.view().text!.includes('"library"'), 'and the report can still be read');
	sharing.answer(false);
	await sharing.settled();
	eq([calls.length, settings.get('BOOTH_USAGE_SHARE')], [0, 'no'], 'a no asks nothing either');
}

// --- Which address ---
const target = (o: Partial<Parameters<typeof usageTarget>[0]>) => usageTarget({ baked: '', test: undefined, sandbox: false, ...o });
eq(target({ baked: TARGET }), TARGET, 'a release sends to its baked-in address');
eq(target({ baked: `${TARGET}/\n` }), TARGET, 'tidied');
eq([target({}), target({ baked: 'http://usage.example.test' }), target({ baked: TARGET, sandbox: true })], [null, null, null], 'no address, an unencrypted one, or the sandbox: never');
eq([target({ test: 'http://localhost:8788' }), target({ baked: TARGET, sandbox: true, test: 'http://127.0.0.1:8788' })], ['http://localhost:8788', 'http://127.0.0.1:8788'], 'a local test receiver wins');
eq(['http://localhost.example.com', 'http://localhost.example.com:80', 'http://localhost:8788@example.com', 'http://localhost', 'https://example.com', 'http://localhost:8788/x'].map((test) => target({ test })), [null, null, null, null, null, null], 'any other test address is refused');
eq(target({ baked: TARGET, test: 'http://localhost.example.com' }), null, 'and does not fall back to the real one');

if (failures) {
	console.error(`${failures} failed`);
	process.exit(1);
}
console.log('all ok');
