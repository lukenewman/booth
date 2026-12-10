/**
 * verify-drop-watcher.ts — the drop watcher's timing, with fake watch and sync
 * and real temp folders.
 *
 * Run: bun verify scripts/verify-drop-watcher.ts
 */
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync, existsSync, readdirSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { settleState } from '../src/lib/server/sources/local/ingest';
import { checkDrop } from '../src/lib/server/sources/local/drop_check';
import { createDropWatcher } from '../src/lib/server/sources/local/drop_watcher';

let failures = 0;
function check(label: string, actual: unknown, expected: unknown) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failures++;
  console.log(`${ok ? '✓' : '✗'} ${label}${ok ? '' : `\n    expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`}`);
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const timing = { pollMs: 200, debounceMs: 20, settleMs: 50 };
// Run the settle window (3 s) at 100x: it is 30 ms here, under the watcher's settleMs.
settleState.now = () => Date.now() * 100;

function scenario(opts: { syncMs?: number; failIt?: boolean } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'booth-drop-'));
  let fire: () => void = () => {};
  let calls = 0;
  let inFlight = 0;
  let maxInFlight = 0;
  const callTimes: number[] = [];
  const watcher = createDropWatcher(
    {
      inboxRoot: () => root,
      legacyInboxRoot: () => null,
      check: checkDrop,
      watch: (_dir, onEvent) => { fire = onEvent; return () => { fire = () => {}; }; },
      sync: async () => {
        calls++;
        callTimes.push(Date.now());
        inFlight++;
        maxInFlight = Math.max(maxInFlight, inFlight);
        const files = readdirSync(root).map((n) => join(root, n)); // what it took at the start
        await sleep(opts.syncMs ?? 0);
        inFlight--;
        if (opts.failIt) return { summary: { ingest: { failed: files.map((path) => ({ path })) } } };
        for (const f of files) unlinkSync(f);
        return {};
      },
    },
    timing,
  );
  return { root, watcher, fire: () => fire(), stats: () => ({ calls, maxInFlight, callTimes }), done: () => { watcher.stop(); rmSync(root, { recursive: true, force: true }); } };
}

// A growing file with a burst of events: one sync, after it stops growing.
{
  const s = scenario();
  const file = join(s.root, 'a.mp3');
  writeFileSync(file, 'x');
  s.watcher.start();
  let lastGrowth = 0;
  for (let i = 0; i < 20; i++) {
    appendFileSync(file, 'x'.repeat(100));
    lastGrowth = Date.now();
    s.fire();
    await sleep(15);
  }
  await sleep(500);
  const { calls, callTimes } = s.stats();
  check('burst of 20 events while a file grows → one sync', calls, 1);
  check('…made after the growth stopped', callTimes[0]! >= lastGrowth, true);
  s.done();
}

// A slow sync with more files arriving: never two at once, a second after.
{
  const s = scenario({ syncMs: 300 });
  writeFileSync(join(s.root, 'a.mp3'), 'aaaa');
  s.watcher.start();
  await sleep(150);
  check('first sync started', s.stats().calls, 1);
  check('status says syncing', s.watcher.status().syncing, true);
  writeFileSync(join(s.root, 'b.mp3'), 'bbbb');
  for (let i = 0; i < 5; i++) { s.fire(); await sleep(40); }
  await sleep(900);
  const { calls, maxInFlight } = s.stats();
  check('never two syncs in flight', maxInFlight, 1);
  check('a second sync ran after the first ended', calls, 2);
  s.done();
}

// A file whose import failed stays put: no further syncs.
{
  const s = scenario({ failIt: true });
  writeFileSync(join(s.root, 'bad.mp3'), 'bad!');
  s.watcher.start();
  await sleep(timing.pollMs * 3 + 200);
  check('a failed file at the same size → one sync only', s.stats().calls, 1);
  s.done();
}

// No events at all: the timer still finds it.
{
  const s = scenario();
  s.watcher.start();
  await sleep(30);
  writeFileSync(join(s.root, 'quiet.mp3'), 'quiet');
  await sleep(timing.pollMs * 2 + 100);
  check('no events: synced within two poll periods', s.stats().calls, 1);
  s.done();
}

// stop(): nothing more happens.
{
  const s = scenario();
  s.watcher.start();
  await sleep(30);
  s.watcher.stop();
  writeFileSync(join(s.root, 'late.mp3'), 'late');
  s.fire();
  await sleep(timing.pollMs * 2);
  check('after stop() no sync', s.stats().calls, 0);
  check('the file is untouched', existsSync(join(s.root, 'late.mp3')), true);
  s.done();
}

// Something else syncing counts as busy: no check until it ends.
{
  const root = mkdtempSync(join(tmpdir(), 'booth-drop-'));
  let release!: () => void;
  let other: Promise<void> | undefined = new Promise((r) => { release = () => { other = undefined; r(); }; });
  let checks = 0;
  const w = createDropWatcher(
    {
      inboxRoot: () => root,
      legacyInboxRoot: () => null,
      check: (r, f) => { checks++; return checkDrop(r, f); },
      watch: () => () => {},
      busy: () => other,
      sync: async () => ({}),
    },
    timing,
  );
  w.start();
  await sleep(150);
  check('no checks while another sync runs', checks, 0);
  release();
  await sleep(100);
  check('checks resume when it ends', checks > 0, true);
  w.stop();
  rmSync(root, { recursive: true, force: true });
}

// A sync that always throws: roughly one try per poll period, not one per debounce.
{
  const root = mkdtempSync(join(tmpdir(), 'booth-drop-'));
  writeFileSync(join(root, 'a.mp3'), 'aaaa');
  let calls = 0;
  const w = createDropWatcher(
    { inboxRoot: () => root, legacyInboxRoot: () => null, check: checkDrop, watch: () => () => {}, sync: async () => { calls++; throw new Error('paused'); } },
    timing,
  );
  const warn = console.warn;
  console.warn = () => {};
  w.start();
  await sleep(timing.pollMs * 3);
  console.warn = warn;
  check('a sync that always throws is retried at most once per poll period', calls <= 4 && calls >= 1, true);
  w.stop();
  rmSync(root, { recursive: true, force: true });
}

// A sync that keeps throwing backs off: pollMs, then double, to the cap; a changed ready set or checkNow() tries at once.
{
  const root = mkdtempSync(join(tmpdir(), 'booth-drop-'));
  writeFileSync(join(root, 'a.mp3'), 'aaaa');
  const callTimes: number[] = [];
  let fire: () => void = () => {};
  let okNext = false;
  const w = createDropWatcher(
    {
      inboxRoot: () => root,
      legacyInboxRoot: () => null,
      check: checkDrop,
      watch: (_d, onEvent) => { fire = onEvent; return () => {}; },
      sync: async () => { callTimes.push(Date.now()); if (okNext) return {}; throw new Error('persistent'); },
    },
    { ...timing, maxBackoffMs: 800 },
  );
  const warn = console.warn;
  console.warn = () => {};
  const t0 = Date.now();
  w.start();
  for (let i = 0; i < 40; i++) { fire(); await sleep(50); } // events every 50 ms for 2 s must not defeat it
  check('events do not defeat the back-off: far fewer tries than checks', callTimes.length <= 6, true);
  const gaps = callTimes.slice(1).map((t, i) => t - callTimes[i]!);
  check('gaps grow (first gap ≥ one poll, a later one ≥ twice that)', gaps.length >= 3 && gaps[0]! >= 190 && gaps[1]! >= 380, true);
  check('…and stop at the cap', gaps.every((g) => g <= 800 + 150), true);
  const before = callTimes.length;
  writeFileSync(join(root, 'b.mp3'), 'bbbb'); // the ready set changes
  fire();
  await sleep(timing.settleMs + 150);
  check('a changed set of ready files is tried at once, not after the back-off', callTimes.length > before, true);
  const beforeNow = callTimes.length;
  await w.checkNow();
  await sleep(60);
  check('checkNow() clears the back-off', callTimes.length > beforeNow, true);
  okNext = true;
  await w.checkNow();
  await sleep(100);
  const afterOk = callTimes.length;
  void t0;
  console.warn = warn;
  check('a successful sync resets: tries went through', afterOk > beforeNow, true);
  w.stop();
  rmSync(root, { recursive: true, force: true });
}

// A dev reload replaces the process-wide watcher: the old one is stopped, plain state carries over, and it starts only if the old one did.
{
  const root = mkdtempSync(join(tmpdir(), 'booth-drop-'));
  process.env.BOOTH_INBOX_PATH = join(root, 'inbox');
  process.env.BOOTH_LIBRARY_PATH = join(root, 'library');
  process.env.BOOTH_DB_PATH = join(root, 'data', 'booth.db');
  const g = globalThis as { __boothDropWatcher?: any };
  const mkOld = (started: boolean) => {
    const o = { stops: 0, stop() { o.stops++; }, snapshot: () => ({ started, failed: new Map([['/x.mp3', 7]]), last: { lastCheckedAt: 'then', waiting: 2, stuck: [] } }) };
    return o;
  };
  const oldStarted = mkOld(true);
  g.__boothDropWatcher = oldStarted;
  await import('../src/lib/server/sources/local/drop_watcher.ts?reload=1');
  const fresh1 = g.__boothDropWatcher;
  check('the old watcher was stopped', oldStarted.stops, 1);
  check('a new watcher replaced it', fresh1 !== oldStarted && typeof fresh1.checkNow === 'function', true);
  const snap1 = fresh1.snapshot();
  check('it carries the failed map and last check', [snap1.failed.get('/x.mp3'), snap1.last.lastCheckedAt, snap1.last.waiting], [7, 'then', 2]);
  check('it is started because the old one was', snap1.started, true);
  fresh1.stop();

  const oldIdle = mkOld(false);
  g.__boothDropWatcher = oldIdle;
  await import('../src/lib/server/sources/local/drop_watcher.ts?reload=2');
  const fresh2 = g.__boothDropWatcher;
  check('an unstarted old watcher gives an unstarted new one', fresh2.snapshot().started, false);
  check('…and was stopped too', oldIdle.stops, 1);

  // An older build's watcher has no snapshot: replaced anyway, and not started.
  const bare = { stops: 0, stop() { bare.stops++; } };
  g.__boothDropWatcher = bare;
  await import('../src/lib/server/sources/local/drop_watcher.ts?reload=3');
  check('a watcher with no snapshot is stopped and replaced', [bare.stops, g.__boothDropWatcher !== bare], [1, true]);
  g.__boothDropWatcher.stop();
  delete g.__boothDropWatcher;
  rmSync(root, { recursive: true, force: true });
}

// The legacy drop folder (a temp one here, never the real one) moves into the inbox at start.
{
  const root = mkdtempSync(join(tmpdir(), 'booth-drop-'));
  const inbox = join(root, 'new');
  const legacy = join(root, 'old');
  mkdirSync(legacy, { recursive: true });
  writeFileSync(join(legacy, 'old.zip'), 'zzzz');
  const w = createDropWatcher(
    { inboxRoot: () => inbox, legacyInboxRoot: () => legacy, check: checkDrop, watch: () => () => {}, sync: async () => ({}) },
    timing,
  );
  w.start();
  w.stop();
  check('a file in the legacy folder ends up in the inbox', existsSync(join(inbox, 'old.zip')), true);
  check('…and is gone from the legacy folder', existsSync(join(legacy, 'old.zip')), false);
  rmSync(root, { recursive: true, force: true });
}

console.log(failures ? `\n${failures} failed` : '\nall passed');
process.exit(failures ? 1 : 0);
