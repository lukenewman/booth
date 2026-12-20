/**
 * The made-up server behind the first-run gallery and pretend run (BOO-205).
 * Load-bearing claims: it never calls the real fetch, whatever it's asked; each
 * behaviour takes the first run where the real server would; a path it doesn't
 * know answers {} instead of failing.
 *
 * Run: bun run verify scripts/verify-fake-server.ts
 */
import type { FirstRunView } from '../src/lib/firstRun';
import { createFakeServer, type Behaviour, type FakeOptions } from '../src/lib/dev/fakeServer';

globalThis.fetch = (() => { throw new Error('the real fetch was called'); }) as unknown as typeof fetch;
console.info = () => {};

let failed = 0;
function eq(got: unknown, want: unknown, what: string) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok ? '' : `: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`);
}

function fake(o: Partial<FakeOptions>) {
  let time = 1_000_000;
  const f = createFakeServer({ itunes: 'works', rekordbox: 'works', folder: 'works', discogs: 'works', now: () => time, ...o });
  const post = (path: string, body: unknown = {}) => f(path, { method: 'POST', body: JSON.stringify(body) });
  const wait = (seconds: number) => { time += seconds * 1000; };
  const login = async (method = 'GET') => (await (await f('/api/setup/discogs/login', { method })).json()) as { state: string; username?: string };
  return {
    f,
    post,
    wait,
    login,
    view: async () => (await (await f('/api/first-run')).json()) as FirstRunView,
    itunes: async () => { const r = await post('/api/setup/music'); if (r.ok) void post('/api/sources/local/sync'); return r; },
    rekordbox: async () => { const r = await post('/api/setup/rekordbox'); if (r.ok) await post('/api/rekordbox/import', { bring: { kind: 'library' }, playlists: [] }); return r; },
    folder: () => post('/api/folders', { path: '~/Music/Downloads' }),
    discogs: async () => {
      let s = await login('POST');
      for (let i = 0; s.state === 'waiting' && i < 10; i++) { wait(1); s = await login(); }
      const ok = s.state === 'connected';
      if (ok) void post('/api/sources/discogs/sync');
      return { ok };
    },
  };
}
const connects = ['itunes', 'rekordbox', 'folder', 'discogs'] as const;
const looks = (v: FirstRunView) => [v.step, v.sources.map((s) => s.state), v.canContinue];

for (const kind of connects) {
  const s = fake({});
  eq(looks(await s.view()), ['question', [], false], `${kind} works: starts at the question`);
  await s[kind]();
  eq(looks(await s.view()), ['coming-in', ['working'], false], `${kind} works: then coming in`);
  eq((await s.post('/api/first-run', { action: 'finish' })).status, 409, `${kind} works: can't finish yet`);
  s.wait(3);
  const v = await s.view();
  eq([looks(v), v.tracks + v.releases > 0], [['coming-in', ['done'], true], true], `${kind} works: lands in 2 s`);
  eq(((await (await s.post('/api/first-run', { action: 'finish' })).json()) as FirstRunView).step, 'done', `${kind} works: Continue finishes`);
}
for (const kind of connects) {
  const s = fake({ [kind]: 'slow' as Behaviour });
  await s[kind]();
  s.wait(20);
  eq(looks(await s.view()), ['coming-in', ['working'], false], `${kind} slow: still working at 20 s`);
  s.wait(6);
  eq(looks(await s.view()), ['coming-in', ['done'], true], `${kind} slow: in at 26 s`);
}
for (const kind of connects) for (const [how, state] of [['empty', 'empty'], ['fails', 'failed']] as const) {
  const s = fake({ [kind]: how });
  await s[kind]();
  s.wait(3);
  const v = await s.view();
  eq([looks(v), v.tracks], [['coming-in', [state], true], 0], `${kind} ${how}: Continue opens with 0 tracks`);
  eq(!!v.sources[0].problem, how === 'fails', `${kind} ${how}: ${how === 'fails' ? 'says why' : 'no error'}`);
}
for (const kind of connects) {
  const s = fake({ [kind]: 'blocked' as Behaviour });
  const r = await s[kind]();
  eq([r.ok, looks(await s.view())], [false, ['question', [], false]], `${kind} blocked: stays at the question`);
}
{
  const s = fake({});
  eq((await s.login()).state, 'idle', 'no Discogs login to begin with');
  eq((await s.login('POST')).state, 'waiting', 'logging in waits for the approval');
  s.wait(1);
  eq([(await s.login()).state, looks(await s.view())], ['waiting', ['question', [], false]], 'still waiting after a second, with nothing connected');
  s.wait(1);
  const done = await s.login();
  eq([done.state, done.username, (await s.login()).state], ['connected', 'example_dj', 'connected'], 'approved by itself after 2 s');
  eq((await s.view()).sources.length, 1, 'and is one source');
  await s.f('/api/setup/discogs', { method: 'DELETE' });
  eq([(await s.login()).state, (await s.view()).sources.length], ['idle', 0], 'Disconnect takes it away');
  await s.login('POST');
  await s.login('DELETE');
  s.wait(5);
  eq([(await s.login()).state, (await s.view()).sources.length], ['idle', 0], 'a cancelled login never connects');
}
{
  const s = fake({ discogs: 'blocked' });
  eq((await s.login('POST')).state, 'unreachable', 'blocked Discogs says so at once');
}
{
  const s = fake({ itunes: 'fails' });
  await s.itunes();
  s.wait(3);
  await s.view();
  void s.post('/api/sources/local/sync');
  eq(looks(await s.view()), ['coming-in', ['working'], false], 'trying again works on it once more');
}
{
  const s = fake({});
  const r = await s.f('/api/never-heard-of-it');
  eq([r.status, await r.json()], [200, {}], 'an unknown path answers {}');
  eq(await (await s.f(new Request('http://localhost/api/also-unknown'))).json(), {}, 'so does a Request object');
}
{
  const s = fake({});
  await s.itunes();
  const { items } = await (await s.f('/api/playlists/import/music')).json() as { items: { sourceId: string; kind: string }[] };
  const pick = items.filter((i) => i.kind !== 'folder').map((i) => i.sourceId);
  const bring = async () => await (await s.post('/api/playlists/import/music', { pick })).json() as { playlists: number; tracks: number; missing: number };
  const early = await bring();
  eq([early.tracks, early.missing > 0], [0, true], 'playlists brought in before the tracks are full of missing ones');
  s.wait(3);
  const made = await bring();
  eq([pick.length > 0, made.playlists, made.missing], [true, pick.length, 0], 'iTunes playlists can be picked and brought in');
}
{
  const s = fake({ discogs: 'slow' });
  const list = async (what: string) => (await (await s.f(`/api/library/${what}`)).json()) as { items: unknown[]; total: number };
  eq((await list('releases')).total, 0, 'Browse is empty before anything lands');
  await s.itunes(); await s.discogs();
  s.wait(3);
  const before = await list('releases?limit=50');
  eq([before.items.length > 0, before.total], [true, (await s.view()).releases], 'Browse has what landed, and says the same total');
  s.wait(25);
  eq((await list('releases?limit=50')).items.length > before.items.length, true, 'and more once the next source lands');
  eq((await list('tracks?starred=1')).total, 0, 'nothing is starred yet');
}
{
  const s = fake({});
  const made = await (await s.post('/api/playlists', { name: 'Friday', targetMinutes: 90 })).json() as { id: string };
  const listed = await (await s.f('/api/playlists')).json() as { items: { id: string }[] };
  const open = await (await s.f(`/api/playlists/${made.id}`)).json() as { name: string; isGig: boolean };
  eq([listed.items.map((p) => p.id), open.name, open.isGig], [[made.id], 'Friday', true], 'a new gig can be made and opened');
}
{
  const pinned: FirstRunView = { step: 'coming-in', releases: 1, tracks: 2, sources: [], canContinue: true, notes: ['gig'], askUsage: true };
  eq(await fake({ view: pinned }).view(), pinned, 'a given view is the answer');
}
{
  const s = fake({});
  await s.post('/api/first-run', { dismiss: 'gig' });
  eq((await s.view()).notes, ['stick', 'settings', 'intake'], 'a dismissed note stays gone');
}
{
  const s = fake({});
  await s.folder();
  s.wait(5);
  const share = async (share: unknown) => { const r = await s.post('/api/usage', { share }); return [r.status, ((await r.json()) as { choice?: string }).choice ?? null]; };
  eq([(await s.view()).askUsage, await share('yes'), await share(true), (await s.view()).askUsage], [true, [400, null], [200, 'yes'], false], 'the usage question is asked until answered');
  await s.post('/api/first-run', { action: 'finish' });
  eq(((await (await s.f('/api/usage')).json()) as { choice: string }).choice, 'yes', 'and Continue leaves a yes alone');
}

if (failed) { console.error(`\n${failed} failed`); process.exit(1); }
console.log('\nall ok');
process.exit(0); // a slow sync's answer is still on its timer
