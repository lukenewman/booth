/**
 * History-log entries record where an edit came from. Load-bearing claims:
 *  - an entry written with an origin reads back with it;
 *  - entries written before origins existed still read and replay;
 *  - replay ignores origin (it is provenance, not state).
 * Temp files only; never the real backups folder.
 *
 * Run: bun verify scripts/verify-journal-origin.ts
 */
import { mkdtempSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appendEvent, readEvents, replayEvents, type AnnotationEvent } from '../src/lib/server/backup/journal';
import { appendPlaylistEvent, readPlaylistEvents, replayPlaylistEvents } from '../src/lib/server/backup/playlistJournal';

function fail(msg: string): never { console.error(`FAIL: ${msg}`); process.exit(1); }
function assert(cond: unknown, msg: string): asserts cond { if (!cond) fail(msg); }

const dir = mkdtempSync(join(tmpdir(), 'booth-journal-origin-'));

const annotations = join(dir, 'annotations.log');
const old = { at: '2026-01-01T00:00:00.000Z', kind: 'track', id: 'T1', action: 'star', value: '2026-01-01T00:00:00.000Z', artist: 'A', title: 'One', album: null };
appendFileSync(annotations, JSON.stringify(old) + '\n');
const fromPhone: AnnotationEvent = { at: '2026-02-01T00:00:00.000Z', kind: 'track', id: 'T2', action: 'star', value: '2026-02-01T00:00:00.000Z', artist: 'A', title: 'Two', album: null, origin: 'phone' };
appendEvent(annotations, fromPhone);

const events = readEvents(annotations);
assert(events.length === 2, `both entries read back: ${events.length}`);
assert(events[0].origin === undefined, 'an entry from before origins has none');
assert(events[1].origin === 'phone', `origin reads back: ${events[1].origin}`);
const state = replayEvents(events);
assert(state.stars.has('T1') && state.stars.has('T2'), 'replay applies entries with and without an origin');

const playlists = join(dir, 'playlists.log');
appendPlaylistEvent(playlists, { at: '2026-02-01T00:00:00.000Z', playlistId: 'P1', playlistName: 'Sat', unsortedId: 'U1', action: 'create', targetMinutes: null, origin: 'phone' });
const pEvents = readPlaylistEvents(playlists);
assert(pEvents[0].origin === 'phone', `playlist entry keeps its origin: ${pEvents[0].origin}`);
assert(replayPlaylistEvents(pEvents).has('P1'), 'playlist replay ignores origin');

console.log('OK: history-log entries carry an origin; old entries still replay');
