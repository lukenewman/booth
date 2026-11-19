/**
 * Music.app through osascript, with the runner faked: never launches Music.app.
 * Run: bun verify scripts/verify-handover-music.ts
 */
import { MusicError, osascriptMusic } from '../src/lib/server/handover/music';

function fail(msg: string): never { console.error(`FAIL: ${msg}`); process.exit(1); }
function assert(cond: unknown, msg: string): asserts cond { if (!cond) fail(msg); }

const calls: string[][] = [];
let reply = { code: 0, stdout: '', stderr: '' };
const music = osascriptMusic(async (args) => { calls.push(args); return reply; });

// The id and path go in as arguments, never spliced into the script: a quote in a path can't break it.
await music.setLocation('ABCDEF0123456789', '/M/Booth/It\'s "odd"/01 a.m4a');
const args = calls[0];
assert(args[0] === 'osascript' && args.at(-2) === 'ABCDEF0123456789' && args.at(-1) === '/M/Booth/It\'s "odd"/01 a.m4a', `argv carries both, got ${JSON.stringify(args)}`);
assert(!args.slice(0, -2).join(' ').includes('ABCDEF0123456789'), 'the id is not in the script text');

reply = { code: 0, stdout: '/M/Booth/x/01 a.m4a\n', stderr: '' };
assert((await music.location('ABCDEF0123456789')) === '/M/Booth/x/01 a.m4a', 'reads the location back, trimmed');
reply = { code: 0, stdout: '\n', stderr: '' };
assert((await music.location('ABCDEF0123456789')) === null, 'a missing file reads as null');

// Errors people can act on.
const cases: [string, RegExp][] = [
  ['execution error: Not authorized to send Apple events to Music. (-1743)', /Privacy & Security/],
  ['execution error: Can’t get track 1 of library playlist 1 whose persistent ID = "X". (-1728)', /doesn’t have this track/],
  ['execution error: Application isn’t running. (-600)', /Music app/],
];
for (const [stderr, msg] of cases) {
  reply = { code: 1, stdout: '', stderr };
  let err: unknown;
  try { await music.setLocation('X', '/p'); } catch (e) { err = e; }
  assert(err instanceof MusicError && msg.test(err.message), `${stderr} → ${msg}, got ${err}`);
}

// A script that never answers (an unanswered permission prompt) is cut off, not waited on forever while
// the library lock is held (review I4).
reply = { code: 1, stdout: '', stderr: '', timedOut: true } as typeof reply;
let late: unknown;
try { await music.setLocation('X', '/p'); } catch (e) { late = e; }
assert(late instanceof MusicError && /didn’t hear back/.test(late.message), `timed out with a reason, got ${late}`);

console.log('PASS verify-handover-music');
