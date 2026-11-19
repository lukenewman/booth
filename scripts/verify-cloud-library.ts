/**
 * The cloud's copy of the library. Load-bearing (spec section 3, review focus 1–2):
 *  - before any snapshot there is no library; edits are still logged;
 *  - a whole, current snapshot is swapped in; edits logged after its marker are re-applied;
 *  - a snapshot from another database version, or a truncated/corrupt one, is refused and the old copy kept;
 *  - incoming edits are validated; a malformed one is refused and never logged;
 *  - origin comes from the device, not the body.
 * Also: an unparseable library.json is no snapshot (the cloud still starts); the marker is written beside
 * and renamed into place; stale incoming files from a swap cut short are swept on opening.
 *
 * Run: bun verify scripts/verify-cloud-library.ts
 */
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStore } from '../cloud/store';
import { expectedMigration, openLibrary } from '../cloud/library';
import { Database } from 'bun:sqlite';
import { applyEdit } from '../src/lib/server/edits/apply';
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

// Valid gzip of a damaged database: the integrity path.
const raw = Bun.gunzipSync(snap());
const damaged = raw.slice(0, 4096 * 3);
const damagedRes = lib.acceptSnapshot(Bun.gzipSync(damaged), migration, 0);
assert(!damagedRes.ok && damagedRes.status === 400, 'valid gzip of a truncated database refused');
const garbage = raw.slice();
for (let i = 4096 * 2; i < Math.min(garbage.length, 4096 * 4); i++) garbage[i] = 0xff;
const garbageRes = lib.acceptSnapshot(Bun.gzipSync(garbage), migration, 0);
assert(!garbageRes.ok && garbageRes.status === 400, 'valid gzip of a corrupted database refused');

// A file whose own migration record differs from the claim.
const odd = join(dir, 'odd.db');
desk.db.exec(`VACUUM INTO '${odd}'`);
const oddDb = new Database(odd);
oddDb.exec(`INSERT INTO _migrations (id) VALUES ('999_future.sql')`);
oddDb.close();
const oddRes = lib.acceptSnapshot(Bun.gzipSync(readFileSync(odd)), migration, 0);
assert(!oddRes.ok && oddRes.status === 409, 'file whose own migration differs from the claim refused');

// Triggers and views in an upload are refused.
const trig = join(dir, 'trig.db');
desk.db.exec(`VACUUM INTO '${trig}'`);
const trigDb = new Database(trig);
trigDb.exec(`CREATE TRIGGER t AFTER UPDATE ON track BEGIN SELECT 1; END`);
trigDb.close();
const trigRes = lib.acceptSnapshot(Bun.gzipSync(readFileSync(trig)), migration, 0);
assert(!trigRes.ok && trigRes.status === 400, 'snapshot with a trigger refused');

// Marker must be a non-negative integer no higher than the log.
for (const m of [-1, 1.5, store.latestEditId() + 1, Number.NaN]) {
  const r = lib.acceptSnapshot(snap(), migration, m);
  assert(!r.ok && r.status === 400, `marker ${m} refused`);
}
assert(lib.db() === handle, 'refusals kept the same handle');

// Time sanity.
const future = lib.applyIncoming([{ at: new Date(Date.now() + 3 * 86_400_000).toISOString(), body: { type: 'track.star', trackId: desk.tracks[1], starred: true } }], phone);
assert(future[0].status === 'invalid' && future[0].id === null, 'a time days ahead is refused and not logged');
const ancient = lib.applyIncoming([{ at: '1970-01-01T00:00:00.000Z', body: { type: 'track.star', trackId: desk.tracks[1], starred: true } }], phone);
assert(ancient[0].status === 'invalid' && ancient[0].id === null, 'a time before 2000 is refused');

// A throwing edit does not break the batch, and later snapshots still go through.
const pc = (id: string) => ({ type: 'playlist.create' as const, playlistId: id, unsortedId: 'DUPU', name: 'P', targetMinutes: null, rule: null });
const batch = lib.applyIncoming([
  { at: desk.at(30), body: pc('PA') },
  { at: desk.at(31), body: pc('PB') },
  { at: desk.at(32), body: { type: 'track.note', trackId: desk.tracks[2], note: 'after' } },
], phone);
assert(batch[0].status === 'applied', `first playlist applied: ${batch[0].status}`);
assert(batch[1].status === 'failed' && batch[1].id !== null && !!batch[1].reason, `throwing edit reported failed: ${JSON.stringify(batch[1])}`);
assert(batch[2].status === 'applied', 'the edit after the throwing one still applied');
const afterThrow = lib.acceptSnapshot(snap(), migration, 0);
assert(afterThrow.ok, `a snapshot still accepted with a throwing edit in the log: ${JSON.stringify(afterThrow)}`);

// A re-applied older edit loses to a newer fact already in the snapshot.
const deskApply = applyEdit(desk.db, desk.entry({ type: 'track.note', trackId: desk.tracks[2], note: 'desktop newer' }, desk.at(500), 'desktop'), desk.deps);
assert(deskApply.status === 'applied', 'desktop newer note applied');
const old = lib.applyIncoming([{ at: desk.at(40), body: { type: 'track.note', trackId: desk.tracks[2], note: 'phone older' } }], phone);
const through = store.latestEditId() - 1;
const lost = lib.acceptSnapshot(snap(), migration, through);
assert(lost.ok && lost.reapplied === 1, 'the older edit was re-applied');
const note = (lib.db()!.prepare(`SELECT note FROM track WHERE id = ?`).get(desk.tracks[2]) as { note: string }).note;
assert(note === 'desktop newer' && old[0].id === store.latestEditId(), `newer fact in the snapshot wins, got ${note}`);

// Validation and origin.
const bad = lib.applyIncoming([{ at: desk.at(20), body: { type: 'track.star', trackId: desk.tracks[1], starred: 'yes' } }], phone);
assert(bad[0].status === 'invalid' && bad[0].id === null, 'malformed edit refused and not logged');
const spoof = lib.applyIncoming([{ at: desk.at(21), body: { type: 'track.note', trackId: desk.tracks[1], note: 'hi' } }], phone);
assert(store.editsAfter(spoof[0].id! - 1)[0].origin === 'phone', 'origin is the device kind');

// A snapshot whose marker covers the logged edits re-applies none of them.
const covered = lib.acceptSnapshot(snap(), migration, store.latestEditId());
assert(covered.ok && covered.reapplied === 0, 'marker covers everything: nothing re-applied');
assert(lib.db() !== handle, 'a new handle after the swap');
assert(readdirSync(dir).every((f) => !f.startsWith('library.db-')), 'no WAL sidecars beside the library');

// A reopened library finds the swapped-in copy and its marker.
lib.close();
const again = openLibrary({ dir, migrationsDir, store });
assert(again.db() !== null && again.snapshotInfo()?.editsThrough === store.latestEditId(), 'reopened library keeps the copy and marker');
again.close();

// A library file with no marker is no library.
const dir2 = mkdtempSync(join(tmpdir(), 'booth-cloud-lib-'));
writeFileSync(join(dir2, 'library.db'), readFileSync(join(dir, 'library.db')));
const orphan = openLibrary({ dir: dir2, migrationsDir, store });
assert(orphan.db() === null && orphan.snapshotInfo() === null, 'library file without marker is treated as no snapshot');
orphan.close();

// An unparseable marker file is no snapshot either, and doesn't stop the cloud starting.
const dir3 = mkdtempSync(join(tmpdir(), 'booth-cloud-lib-'));
writeFileSync(join(dir3, 'library.db'), readFileSync(join(dir, 'library.db')));
writeFileSync(join(dir3, 'library.json'), '{"at":"2026-11-19T12:00');
// Leftovers from a crash mid-swap: an incoming snapshot, its journal, and a half-written marker.
for (const f of ['library.incoming-1700000000000.db', 'library.incoming-1700000000000.db-journal', 'library.json.incoming-abc']) writeFileSync(join(dir3, f), 'stale');
const torn = openLibrary({ dir: dir3, migrationsDir, store });
assert(torn.db() === null && torn.snapshotInfo() === null, 'an unparseable library.json is treated as no snapshot');
assert(readdirSync(dir3).every((f) => !f.includes('incoming')), `stale incoming files are swept on opening: ${readdirSync(dir3).join(', ')}`);
// The marker is written beside and renamed into place: whole, and nothing left over.
const healed = torn.acceptSnapshot(snap(), migration, store.latestEditId());
assert(healed.ok && torn.db() !== null, 'a snapshot replaces the torn copy');
const marker = JSON.parse(readFileSync(join(dir3, 'library.json'), 'utf8'));
assert(marker.migration === migration && marker.editsThrough === store.latestEditId(), `the marker is whole: ${JSON.stringify(marker)}`);
assert(readdirSync(dir3).every((f) => !f.includes('incoming')), 'no temporary marker left behind');
torn.close();
store.close();
console.log('OK: the cloud swaps whole, current snapshots and keeps every edit that arrived meanwhile');
