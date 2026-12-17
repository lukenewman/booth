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
  const f = createFakeServer({ itunes: 'works', folder: 'works', discogs: 'works', now: () => time, ...o });
  const post = (path: string, body: unknown = {}) => f(path, { method: 'POST', body: JSON.stringify(body) });
  return {
    f,
    post,
    wait: (seconds: number) => { time += seconds * 1000; },
    view: async () => (await (await f('/api/first-run')).json()) as FirstRunView,
    itunes: async () => { const r = await post('/api/setup/music'); if (r.ok) void post('/api/sources/local/sync'); return r; },
    folder: () => post('/api/folders', { path: '~/Music/Downloads' }),
    discogs: async () => { const r = await post('/api/setup/discogs', { token: 'x' }); if (r.ok) void post('/api/sources/discogs/sync'); return r; },
  };
}
const connects = ['itunes', 'folder', 'discogs'] as const;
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
  const { items } = await (await s.f('/api/playlists/import/music')).json() as { items: { sourceId: string; kind: string }[] };
  const pick = items.filter((i) => i.kind !== 'folder').map((i) => i.sourceId);
  const made = await (await s.post('/api/playlists/import/music', { pick })).json() as { playlists: number };
  eq([pick.length > 0, made.playlists], [true, pick.length], 'iTunes playlists can be picked and brought in');
}
{
  const pinned: FirstRunView = { step: 'coming-in', releases: 1, tracks: 2, sources: [], canContinue: true, notes: ['gig'] };
  eq(await fake({ view: pinned }).view(), pinned, 'a given view is the answer');
}
{
  const s = fake({});
  await s.post('/api/first-run', { dismiss: 'gig' });
  eq((await s.view()).notes, ['browse', 'stick', 'settings', 'intake'], 'a dismissed note stays gone');
}

if (failed) { console.error(`\n${failed} failed`); process.exit(1); }
console.log('\nall ok');
process.exit(0); // a slow sync's answer is still on its timer
