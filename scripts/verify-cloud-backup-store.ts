/**
 * Booth Cloud's records for cloud backup. Load-bearing:
 *  - a recorded object is held; a used-list that leaves it out starts its 90-day clock, one that lists it clears it;
 *  - a used-list that is started but never finished moves no clock and is dropped later;
 *  - snapshots and logs never get a clock from the used-list; retention lists the oldest snapshots past the newest N;
 *  - turning backup off starts every clock; turning it on clears the clocks of snapshots and logs only;
 *  - recovery codes from the Mac replace the cloud's, recover once by proof with their key copy, and make a detached desktop;
 *  - claiming the desktop signs out the other desktops, not phones, and clears the flag;
 *  - spending a code for its key copy works once;
 *  - a cloud.db from before this change opens and gains the new columns.
 *
 * Run: bun verify scripts/verify-cloud-backup-store.ts
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Database } from 'bun:sqlite';
import { openStore } from '../cloud/store';

function fail(msg: string): never { console.error(`FAIL: ${msg}`); process.exit(1); }
function assert(cond: unknown, msg: string): asserts cond { if (!cond) fail(msg); }
const eq = (a: unknown[], b: unknown[]) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());
const DAY0 = Date.parse('2026-12-01T00:00:00Z');
const day = (n: number) => new Date(DAY0 + n * 86_400_000);
const hex = (c: string) => c.repeat(64);
const h1 = hex('1'), h2 = hex('2'), h3 = hex('3');
const SECRET = 'a-setup-secret-that-is-long-enough-1234';

const dir = mkdtempSync(join(tmpdir(), 'booth-cloud-backup-store-'));
const store = openStore(join(dir, 'cloud.db'));

// Held and the used-list clock.
store.recordObject('a/' + h1, 100, day(0));
assert(eq(store.heldObjects(['a/' + h1, 'a/' + h2]), ['a/' + h1]), 'held');
assert(eq(store.heldObjects([]), []), 'held of nothing');
const list = store.startUsedList(day(1));
assert(store.addUsed(list, ['a/' + h2]), 'add to a known list');
assert(!store.addUsed('nope', ['a/' + h2]), 'add to an unknown list is refused');
const fin = store.finishUsedList(list, day(1));
assert(fin?.nowUnused === 1 && fin.backInUse === 0, `unlisted object gets a clock: ${JSON.stringify(fin)}`);
assert(store.finishUsedList(list, day(1)) === null, 'a finished list is gone');
assert(eq(store.objectsUnusedBefore(day(1 - 90 + 1)), []), 'not before 90 days');
assert(eq(store.objectsUnusedBefore(new Date(day(1).getTime() + 60_000)), ['a/' + h1]), 'clock started at the finish time');
const l2 = store.startUsedList(day(89));
store.addUsed(l2, ['a/' + h1]);
const fin2 = store.finishUsedList(l2, day(89));
assert(fin2?.backInUse === 1 && fin2.nowUnused === 0, `relisting clears the clock: ${JSON.stringify(fin2)}`);
assert(eq(store.objectsUnusedBefore(day(91 - 90)), []), 'back in use keeps it');
assert(eq(store.objectsUnusedBefore(day(1000)), []), 'no clock at all once back in use');
// An unfinished list changes nothing and is dropped later.
const l3 = store.startUsedList(day(100));
store.addUsed(l3, []);
assert(store.objectsUnusedBefore(day(200)).length === 0, 'unfinished list moved no clock');
assert(store.dropUsedListsBefore(day(101)) === 1, 'abandoned list dropped');
assert(!store.addUsed(l3, ['a/' + h1]), 'a dropped list is unknown');
// Recording again clears a clock.
store.recordObject('t/' + h2, 5, day(0));
const l4 = store.startUsedList(day(2));
store.addUsed(l4, ['a/' + h1]);
store.finishUsedList(l4, day(2));
assert(eq(store.objectsUnusedBefore(day(3)), ['t/' + h2]), 'tag object unlisted gets a clock');
store.recordObject('t/' + h2, 5, day(4));
assert(eq(store.objectsUnusedBefore(day(1000)), []), 'recording an object again clears its clock');

// Snapshots and logs: never in the used-list, kept by retention.
const ulid = (i: number) => '01JE' + i.toString().padStart(22, '0');
for (let i = 0; i < 12; i++) {
  store.recordObject('db/' + ulid(i), 1000, day(i));
  store.recordObject(`log/${ulid(i)}-a`, 10, day(i));
  store.recordObject(`log/${ulid(i)}-p`, 10, day(i));
}
const l5 = store.startUsedList(day(20));
store.addUsed(l5, ['a/' + h1, 't/' + h2]);
store.finishUsedList(l5, day(20));
assert(eq(store.objectsUnusedBefore(day(1000)), []), 'snapshots and logs get no clock from the used-list');
assert(eq(store.snapshotsBeyond(10), ['db/' + ulid(0), 'db/' + ulid(1)]), `retention gives the oldest 2: ${store.snapshotsBeyond(10)}`);
assert(store.snapshotsBeyond(10)[0] === 'db/' + ulid(0), 'oldest first');
assert(store.allObjects().length === 2 + 36, 'all objects');
store.dropObject('db/' + ulid(0));
assert(eq(store.snapshotsBeyond(10), ['db/' + ulid(1)]), 'dropped object is gone');

// Upload sessions.
store.startUpload('up1', 'a/' + h3, 20_000_000, day(0));
store.startUpload('up2', 'a/' + h3, 20_000_000, day(1));
assert(store.upload('up1')?.name === 'a/' + h3 && store.upload('up1')?.size === 20_000_000, 'upload session');
assert(store.upload('nope') === null, 'unknown upload');
assert(eq(store.uploadsStartedBefore(day(0.5)), ['up1']), 'old uploads');
store.endUpload('up1');
assert(store.upload('up1') === null, 'ended upload is gone');

// Backup state.
assert(JSON.stringify(store.backupState()) === JSON.stringify({ on: false, keyCheck: null, offSince: null }), 'backup starts off');
store.setBackupOn('ab'.repeat(16));
assert(store.backupState().on && store.backupState().keyCheck === 'ab'.repeat(16) && store.backupState().offSince === null, 'on');
store.setBackupOff(day(30));
assert(!store.backupState().on && store.backupState().offSince === day(30).toISOString() && store.backupState().keyCheck === 'ab'.repeat(16), 'off keeps the key check');
assert(store.objectsUnusedBefore(new Date(day(30).getTime() + 1)).length === store.allObjects().length, 'off starts every clock');
store.setBackupOn('ab'.repeat(16));
const stillUnused = store.objectsUnusedBefore(day(1000));
assert(eq(stillUnused, []), `on clears every clock (the next used-list restarts the right ones): ${stillUnused}`);
store.clearKeyCheck();
assert(store.backupState().keyCheck === null, 'key check cleared');
const { clearKeyCheck, setBackupOff } = store;
setBackupOff(day(40));
clearKeyCheck(); // works when taken off the store
assert(store.lastHousekeeping() === null, 'no housekeeping yet');
store.setLastHousekeeping(day(41));
assert(store.lastHousekeeping() === day(41).toISOString(), 'housekeeping time kept');
store.touchUpload('up2', day(5));
assert(eq(store.uploadsStartedBefore(day(4)), []), 'touching an upload moves its clock');

// Recovery: setup's codes, then codes from the Mac.
const s = store.setup(SECRET, SECRET, 'Mac');
if (!s.ok) fail('setup');
const mac = store.authenticate(s.token)!;
const phone = store.claimPairingCode(store.createPairingCode().code, 'Phone')!;
assert(!store.isDetached(mac.id), 'the set-up Mac is attached');
assert(JSON.stringify(store.recoveryLeft()) === JSON.stringify({ left: 8, withKey: 0 }), 'eight codes, no key copies');
const byCode = store.recover({ code: s.recoveryCodes[0] }, 'Spare Mac');
assert(byCode && byCode.keyCopy === null, 'setup code recovers with no key copy');
const spare = store.authenticate(byCode!.token)!;
assert(store.isDetached(spare.id), 'a recovered desktop is detached');

const proofs = Array.from({ length: 8 }, (_, i) => ({ proof: (i + 10).toString(16).repeat(64).slice(0, 64), keyCopy: `copy-${i}` }));
store.replaceRecoveryCodes(proofs);
assert(JSON.stringify(store.recoveryLeft()) === JSON.stringify({ left: 8, withKey: 8 }), 'eight codes with key copies');
assert(store.recover({ code: s.recoveryCodes[1] }, 'Old') === null, 'old codes stop working');
const raw = new Database(join(dir, 'cloud.db'));
const rows = JSON.stringify(raw.prepare(`SELECT code_hash FROM recovery_code`).all());
assert(proofs.every((p) => !rows.includes(p.proof)), 'proofs stored hashed');
raw.close();
const byProof = store.recover({ proof: proofs[0].proof }, 'New Mac');
assert(byProof?.keyCopy === 'copy-0', 'a proof recovers with its key copy');
assert(store.recover({ proof: proofs[0].proof }, 'Again') === null, 'a proof works once');
assert(store.recover({ proof: proofs[1].proof.toUpperCase() }, 'Case') === null, 'proofs are not normalised');
assert(store.recover({}, 'Nothing') === null, 'nothing recovers nothing');
const newMac = store.authenticate(byProof!.token)!;
assert(store.isDetached(newMac.id), 'recovered by proof is detached');
assert(store.recoveryLeft().left === 7, 'one spent');

// Claiming the desktop.
const signedOut = store.claimDesktop(newMac.id);
assert(eq(signedOut, [mac.id, spare.id]), `other desktops signed out: ${signedOut}`);
assert(!store.isDetached(newMac.id), 'claim clears the flag');
assert(store.authenticate(s.token) === null && store.authenticate(byCode!.token) === null, 'old desktop tokens stop working');
assert(store.authenticate(phone.token)?.kind === 'phone', 'the phone is untouched');
assert(store.authenticate(byProof!.token)?.kind === 'desktop', 'the claimed desktop still works');

// Spending a code for its key copy.
assert(store.spendForKey(proofs[2].proof) === 'copy-2', 'key copy for a proof');
assert(store.spendForKey(proofs[2].proof) === null, 'only once');
assert(store.spendForKey('9'.repeat(64)) === null, 'unknown proof');
assert(store.recoveryLeft().left === 6 && store.recoveryLeft().withKey === 6, 'counts down');
store.close();

// An old cloud.db opens and gains the columns.
const oldPath = join(dir, 'old.db');
const old = new Database(oldPath);
old.exec(`CREATE TABLE device (id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('desktop','phone')), name TEXT NOT NULL,
  created_at TEXT NOT NULL, last_seen_at TEXT, revoked_at TEXT);
CREATE TABLE recovery_code (code_hash TEXT PRIMARY KEY, used_at TEXT);
INSERT INTO device VALUES ('D1', 'desktop', 'Mac', '2026-11-01T00:00:00Z', NULL, NULL);`);
old.close();
const reopened = openStore(oldPath);
assert(!reopened.isDetached('D1'), 'an existing desktop is attached');
assert(reopened.recoveryLeft().withKey === 0, 'key copies column exists');
reopened.close();
const again = openStore(oldPath); // opening twice doesn't re-add columns
again.close();

console.log('OK: cloud keeps backup records, used-list clocks, key copies and detached Macs');
