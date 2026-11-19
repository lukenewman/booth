/**
 * The cloud's copy of the library. Load-bearing (spec section 3, review focus 1–2):
 *  - before any snapshot there is no library; edits are still logged;
 *  - a whole, current snapshot is swapped in; edits logged after its marker are re-applied;
 *  - a snapshot from another database version, or a truncated/corrupt one, is refused and the old copy kept;
 *  - incoming edits are validated; a malformed one is refused and never logged;
 *  - origin comes from the device, not the body.
 *
 * Run: bun verify scripts/verify-cloud-library.ts
 */
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStore } from '../cloud/store';
import { expectedMigration, openLibrary } from '../cloud/library';
import { makeFixture } from './edits-fixture';

function fail(msg: string): never { console.error(`FAIL: ${msg}`); process.exit(1); }
function assert(cond: unknown, msg: string): asserts cond { if (!cond) fail(msg); }

const migrationsDir = join(process.cwd(), 'src/lib/server/db/migrations');
const dir = mkdtempSync(join(tmpdir(), 'booth-cloud-lib-'));
const store = openStore(join(dir, 'cloud.db'));
const setup = store.setup('s', 's', 'Mac');
if (!setup.ok) throw new Error('setup');
const pair = store.createPairingCode();
const phone = store.claimPairingCode(pair.code, 'Phone')!.device;
const lib = openLibrary({ dir, migrationsDir, store });

// A desktop library to snapshot.
const desk = makeFixture();
const snap = () => {
  const path = join(dir, `snap-${Date.now()}-${Math.random()}.db`);
  desk.db.exec(`VACUUM INTO '${path}'`);
  return Bun.gzipSync(readFileSync(path));
};
const migration = expectedMigration(migrationsDir);
assert(migration === readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort().at(-1), 'expected migration is the last file');

// Before a snapshot: no library, edits still logged.
assert(lib.db() === null, 'no library before the first snapshot');
const early = lib.applyIncoming([{ at: desk.at(10), body: { type: 'track.star', trackId: desk.tracks[0], starred: true } }], phone);
assert(early[0].id !== null, 'early edit logged');
assert(early[0].status === 'logged', `an edit with no library yet comes back 'logged': ${early[0].status}`);
assert(store.latestEditId() === early[0].id, 'logged before any library exists');

// A snapshot taken before that edit, marker 0: the edit is re-applied on top.
const first = lib.acceptSnapshot(snap(), migration, 0);
assert(first.ok && first.reapplied === 1, `snapshot accepted and the early edit re-applied: ${JSON.stringify(first)}`);
const starred = (lib.db()!.prepare(`SELECT starred_at FROM track WHERE id = ?`).get(desk.tracks[0]) as { starred_at: string | null }).starred_at;
assert(starred !== null, 'the phone star survived the swap');

// Wrong version and corrupt uploads are refused; the old copy stays.
const handle = lib.db();
const wrong = lib.acceptSnapshot(snap(), '000_old.sql', 0);
assert(!wrong.ok && wrong.status === 409 && wrong.cloud === migration, 'other database version refused');
const corrupt = lib.acceptSnapshot(Bun.gzipSync(new Uint8Array([1, 2, 3, 4])), migration, 0);
assert(!corrupt.ok && corrupt.status === 400, 'corrupt snapshot refused');
const truncated = lib.acceptSnapshot(snap().slice(0, 100), migration, 0);
assert(!truncated.ok && truncated.status === 400, 'truncated snapshot refused');
assert(lib.db() === handle && lib.snapshotInfo()?.editsThrough === 0, 'previous copy kept, same open handle');
assert(lib.db()!.prepare(`SELECT 1 FROM track WHERE id = ?`).get(desk.tracks[0]) !== null, 'previous copy still readable');
assert(readdirSync(dir).every((f) => !f.includes('incoming')), 'no half-written snapshot files left behind');

// Validation and origin.
const bad = lib.applyIncoming([{ at: desk.at(20), body: { type: 'track.star', trackId: desk.tracks[1], starred: 'yes' } }], phone);
assert(bad[0].status === 'invalid' && bad[0].id === null, 'malformed edit refused and not logged');
const spoof = lib.applyIncoming([{ at: desk.at(21), body: { type: 'track.note', trackId: desk.tracks[1], note: 'hi' } }], phone);
assert(store.editsAfter(spoof[0].id! - 1)[0].origin === 'phone', 'origin is the device kind');

// A snapshot whose marker covers the logged edits re-applies none of them.
const covered = lib.acceptSnapshot(snap(), migration, store.latestEditId());
assert(covered.ok && covered.reapplied === 0, 'marker covers everything: nothing re-applied');
assert(lib.db() !== handle, 'a new handle after the swap');

// A reopened library finds the swapped-in copy and its marker.
lib.close();
const again = openLibrary({ dir, migrationsDir, store });
assert(again.db() !== null && again.snapshotInfo()?.editsThrough === store.latestEditId(), 'reopened library keeps the copy and marker');
again.close();
store.close();
console.log('OK: the cloud swaps whole, current snapshots and keeps every edit that arrived meanwhile');
