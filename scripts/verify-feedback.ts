// Send feedback on the Mac (BOO-353): the text shown is the text posted, the
// second scrub against the library's own names, the state and the log's share.
// Everything is in memory or a scratch folder; the names and ids are made up.
import { Database } from 'bun:sqlite';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCloud } from '../cloud/server';
import { FEEDBACK_TYPE, feedbackText, MAX_CONTACT, MAX_FEEDBACK_BYTES, MAX_LOG_BYTES, MAX_MESSAGE, readFeedback } from '../src/lib/feedback';
import { runMigrations } from '../src/lib/server/db/migrate';
import { applyPragmas } from '../src/lib/server/db/pragmas';
import { attachedText, logText, stateText, type AppNow } from '../src/lib/server/feedback/attach';
import { createNameScrub, libraryNames } from '../src/lib/server/feedback/names';
import { sendFeedback } from '../src/lib/server/feedback/send';

let failures = 0;
const assert = (c: boolean, m: string) => (c ? console.log('ok:', m) : (console.error('FAIL:', m), failures++));
const eq = (got: unknown, want: unknown, m: string) => assert(JSON.stringify(got) === JSON.stringify(want), `${m}${JSON.stringify(got) === JSON.stringify(want) ? '' : ` — got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`);

const root = mkdtempSync(join(tmpdir(), 'booth-feedback-'));
const ID = '7d4c1f52-6a0e-4b3c-9f7e-2a1b3c4d5e6f';
const parts = { id: ID, message: 'It stopped.\nTwice.', contact: '', attached: null };

// --- The text ---
eq(feedbackText(parts), `booth feedback 1\nid: ${ID}\n\nWhat happened:\nIt stopped.\nTwice.\n`, 'a message alone, id included');
eq(feedbackText({ ...parts, contact: ' me@example.test ', attached: 'State:\nfine' }), `booth feedback 1\nid: ${ID}\n\nWhat happened:\nIt stopped.\nTwice.\n\nReply to:\nme@example.test\n\nState:\nfine\n`, 'with a contact and the state');
eq(readFeedback(feedbackText(parts)), { id: ID, firstLine: 'It stopped.' }, 'reads back as a message');
eq(['', '  \n '].map((message) => readFeedback(feedbackText({ ...parts, message, attached: 'State:\nx' }))), [null, null], 'nothing written is not one');
eq(readFeedback(feedbackText({ ...parts, message: 'a\u0000b\u001b[1m\r\nc\ud800' }))?.firstLine, 'ab[1m', 'characters that can’t be sent never get in');
{
	const most = feedbackText({ ...parts, message: '語'.repeat(MAX_MESSAGE), contact: '語'.repeat(MAX_CONTACT), attached: 'x'.repeat(MAX_LOG_BYTES + 4096) });
	assert(new TextEncoder().encode(most).length < MAX_FEEDBACK_BYTES && readFeedback(most) !== null, 'the longest message with the whole log fits');
}

// --- The preview is the payload: what the dialog shows, through sendFeedback and Booth Cloud, to a fake Linear ---
{
	const tickets: { description: string }[] = [];
	const fakeLinear = (async (_url, init) => {
		tickets.push((JSON.parse(String(init?.body)) as { variables: { input: { description: string } } }).variables.input);
		return Response.json({ data: { issueCreate: { success: true } } });
	}) as typeof fetch;
	const cloud = createCloud({ dataDir: join(root, 'cloud'), migrationsDir: join(process.cwd(), 'src/lib/server/db/migrations'), linear: { key: 'made-up', teamId: 'team', labelId: 'label' }, linearFetch: fakeLinear });
	const posted: { url: string; type: string | null; headers: string[]; body: string }[] = [];
	const overTheWire = (async (url, init) => {
		const req = new Request(String(url), init as RequestInit);
		posted.push({ url: req.url, type: req.headers.get('content-type'), headers: [...req.headers.keys()], body: await req.clone().text() });
		return cloud.fetch(req, { requestIP: () => ({ address: '198.51.100.1' }) });
	}) as typeof fetch;
	const shown = feedbackText({ id: ID, message: 'Ünïcode 🎧 “quotes”\n\n  indented', contact: '@someone', attached: 'State:\nfine\n\nLog, newest last:\n2026-12-21T10:00:00.000Z error [x] <mp3 path>' });
	eq(await sendFeedback({ target: 'http://localhost:1', fetch: overTheWire }, shown), null, 'it arrives');
	eq(posted, [{ url: 'http://localhost:1/feedback/v1/message', type: FEEDBACK_TYPE, headers: ['content-type'], body: shown }], 'what is posted is what was shown, with nothing beside it');
	eq(tickets.map((t) => t.description), ['```\n' + shown.trimEnd() + '\n```'], 'and so is what the ticket says');
	cloud.close();
}
{
	const answering = (status: number) => (async () => new Response(null, { status })) as unknown as typeof fetch;
	const warn = console.warn;
	const said: string[] = [];
	console.warn = (...a) => void said.push(a.join(' '));
	const got = [];
	for (const s of [204, 200, 429, 502, 404]) got.push(await sendFeedback({ target: 'http://localhost:1', fetch: answering(s) }, feedbackText(parts)));
	got.push(await sendFeedback({ target: 'http://localhost:1', fetch: (async () => { throw new Error('It stopped.'); }) as unknown as typeof fetch }, feedbackText(parts)));
	got.push(await sendFeedback({ target: null, fetch: (() => { throw new Error('asked'); }) as unknown as typeof fetch }, feedbackText(parts)));
	console.warn = warn;
	eq(got, [null, 'failed', 'limit', 'failed', 'failed', 'failed', 'off'], 'only a 204 counts as sent; a build that never sends asks nobody');
	assert(said.length === 5 && !said.join().includes('stopped'), 'the log says it failed, not what was written');
}

// --- The second scrub ---
{
	const scrub = createNameScrub(['Kerri Night', 'Hold Steady (Original Mix)', 'Moodswing', 'Björk', 'Error', 'The End', 'AC', '1999', '24/7', 'Dept. of Noise', 'Night Shift Dub', '坂本', 'Time', 'Warm-Up Set', 'chunks', 'Running']);
	const cases: [string, string, string][] = [
		['could not match Kerri Night - Hold Steady (Original Mix) to a file', 'could not match <name> - <name>) to a file', 'an artist and a title'],
		['kerri_night, KERRI  NIGHT and Kerri-Night', '<name>, <name> and <name>', 'in any case, however it is joined'],
		['no cover for Hold Steady', 'no cover for <name>', 'a title without its bracket'],
		['Bjork, BJÖRK, Bjo\u0308rk', '<name>, <name>, <name>', 'accents or none'],
		['Moodswings and Moodswing', 'Moodswings and <name>', 'whole words only'],
		['Kerri Night Shift Dub', '<name>', 'names that overlap go whole'],
		['read Dept of Noise', 'read <name>', 'punctuation left out'],
		['no art for 坂本', 'no art for <name>', 'a two-character name'],
		['Error: ran out of time in 1999 ms, 24/7, AC', 'Error: ran out of time in 1999 ms, 24/7, AC', 'an everyday word, a number and a very short name stay'],
		['The End of the file', '<name> of the file', 'two everyday words together are a name'],
		['Kerri\nNight', 'Kerri\nNight', 'a name doesn’t run over lines'],
	];
	for (const [from, want, m] of cases) eq(scrub(from), want, m);
	const hostile = createNameScrub(['server chunks', 'Info Jobs', 'mp3 path', 'Name', 'T10', 'Analysis Error', 'at job']);
	const line = '2026-12-21T10:00:00.000Z info  [jobs] saved <mp3 path>\n    at job (server/chunks/queue.js:12:3)';
	eq(hostile(line), line, 'a line’s head, booth’s own code and earlier removals stay, whatever the library holds');
	eq(scrub(scrub(cases[0][0])), scrub(cases[0][0]), 'twice changes nothing more');
	eq(createNameScrub([])('Kerri Night'), 'Kerri Night', 'an empty library removes nothing');
}

// --- What goes along ---
const open = () => {
	const db = new Database(':memory:');
	applyPragmas(db);
	runMigrations(db);
	return db;
};
const app = (over: Partial<AppNow> = {}): AppNow => ({
	now: new Date('2026-12-21T15:04:05Z'), booth: '0.11.0', macos: '15.2', chip: 'apple', desktop: true, upFor: 3 * 3600 + 25 * 60,
	connected: { itunes: false, discogs: false, rekordbox: false, bandcamp: false },
	analysis: () => 'nothing waiting', jobs: () => [], log: null, ...over,
});
eq(stateText(open(), app()), [
	'Written: 2026-12-21 15:04 UTC', 'booth: 0.11.0, desktop app, running for 3 h 25 min', 'Mac: macOS 15.2, Apple chip',
	'Library: 0 tracks, 0 releases, 0 playlists', 'Sources: none connected', 'Analysis: nothing waiting', 'Jobs running: none',
	'Needs attention: missing 0, duplicate 0, unsupported 0, takeover 0',
].join('\n'), 'the state of an empty library');

const db = open();
const run = (sql: string, ...args: (string | number | null)[]) => db.prepare(sql).run(...args);
const Z = (what: string) => `Zzprivate ${what}`;
run(`INSERT INTO artist (id, name) VALUES ('ar', ?)`, Z('artist'));
run(`INSERT INTO release (id, title, artist_id, label) VALUES ('r1', ?, 'ar', ?)`, Z('release'), Z('label'));
for (let i = 0; i < 1234; i++) run(`INSERT INTO track (id, title, artist_id, album, release_id) VALUES (?, ?, 'ar', ?, 'r1')`, `t${i}`, Z(`track ${i}`), Z('album'));
run(`INSERT INTO playlist (id, name) VALUES ('p1', ?)`, Z('playlist'));
run(`INSERT INTO playlist_folder (id, name) VALUES ('pf', ?)`, Z('folder'));
run(`INSERT INTO playlist_section (id, playlist_id, name, position) VALUES ('s1', 'p1', ?, 1)`, Z('section'));
run(`INSERT INTO playlist_track (id, playlist_id, section_id, track_id, position, snap_artist, snap_title, snap_album) VALUES ('pt', 'p1', 's1', NULL, 0, ?, ?, ?)`, Z('gone artist'), Z('gone title'), Z('gone album'));
run(`INSERT INTO stick (id, name) VALUES ('st', ?)`, Z('stick'));
run(`INSERT INTO folder_source (id, path) VALUES ('fs', ?)`, `/${Z('path')}`);
run(`INSERT INTO source_state (source, last_synced_at) VALUES ('local', '2026-12-21T09:30:00.000Z') ON CONFLICT (source) DO UPDATE SET last_synced_at = excluded.last_synced_at`);
{
	const s = stateText(db, app({ connected: { itunes: true, discogs: true, rekordbox: false, bandcamp: false }, jobs: () => [{ name: 'backup', says: '3 of 9 files done' }] }));
	assert(s.includes('Library: about 1,200 tracks, 1 releases, 1 playlists'), `a big library is rounded (${s.split('\n')[3]})`);
	assert(s.includes('Sources: iTunes (last read 2026-12-21 09:30 UTC), Discogs (not read yet), 1 folder (last read 2026-12-21 09:30 UTC)'), `each source and when (${s.split('\n')[4]})`);
	assert(s.includes('Jobs running: backup: 3 of 9 files done'), 'the jobs');
	assert(!s.includes('Zz'), 'and no names');
	assert(stateText(db, app({ analysis: () => { throw new Error('Zzprivate'); } })).includes('Analysis: couldn’t be read\nJobs running'), 'one part failing leaves the rest');
}
{
	const names = libraryNames(db);
	eq(['artist', 'release', 'label', 'track 7', 'album', 'playlist', 'folder', 'section', 'gone artist', 'gone title', 'gone album', 'stick'].filter((n) => !names.includes(Z(n))), [], 'every kind of name in the library is known');
	const path = join(root, 'booth.log');
	const line = (n: number, text = 'x'.repeat(80)) => `2026-12-21T10:00:00.000Z warn  [test] ${n} ${text}`;
	writeFileSync(join(root, 'booth.old.log'), line(1) + '\n' + line(2) + '\n');
	writeFileSync(path, line(3, names.join(' | ')) + '\n');
	const got = logText(db, path);
	assert(!/zzprivate/i.test(got), 'none of them is left in the log');
	eq(got.split('\n').map((l) => l.split(' ').filter(Boolean)[3]), ['1', '2', '3'], 'a short log goes back into the older file, in order');
	writeFileSync(path, Array.from({ length: 2000 }, (_, i) => line(i)).join('\n') + '\n');
	const long = logText(db, path);
	assert(long.length <= MAX_LOG_BYTES && long.length > MAX_LOG_BYTES - 200 && long.startsWith('2026-') && long.endsWith(line(1999)), 'a long one is its newest 64 KB, from the start of a line');
	writeFileSync(path, Array.from({ length: 3000 }, (_, i) => line(i, 'Zzprivate label')).join('\n') + '\n');
	assert(new TextEncoder().encode(logText(db, path)).length <= MAX_LOG_BYTES, 'and still is after names are taken out');
	const both = attachedText(db, app({ log: path }));
	assert(both.startsWith('State:\nWritten: ') && both.includes('\n\nLog, newest last:\n2026-'), 'the state, then the log');
	const closed = open();
	closed.exec('DROP TABLE stick');
	assert(attachedText(closed, app({ log: path })).endsWith('Log, newest last:\ncouldn’t be read'), 'a log whose names can’t be checked is left out');
	eq(attachedText(db, app()).split('\n').at(-1), 'empty', 'with no log it says so');
}
{
	const many = Array.from({ length: 100_000 }, (_, i) => `The Artist${i} Of Number ${i}`);
	const text = Array.from({ length: 700 }, (_, i) => `2026-12-21T10:00:00.000Z info  [test] the Artist${i} of number ${i} and the rest of the line`).join('\n');
	const at = performance.now();
	const out = createNameScrub(many)(text);
	const took = performance.now() - at;
	assert(!out.includes('Artist') && took < 3000, `a hundred thousand names take ${Math.round(took)} ms`);
}

rmSync(root, { recursive: true, force: true });
if (failures) {
	console.error(`${failures} failed`);
	process.exit(1);
}
console.log('all ok');
