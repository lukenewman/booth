/**
 * Booth Cloud's own store. Load-bearing:
 *  - setup needs the server's secret, works once, and returns a desktop token and recovery codes;
 *  - tokens are stored hashed; a revoked or unknown token authenticates nothing;
 *  - a pairing code works once, within five minutes, and makes a phone device;
 *  - phone tokens unused for 90 days stop working; desktop tokens don't expire;
 *  - a recovery code works once;
 *  - edit ids increase; editsAfter returns entries in order; pruning keeps anything the desktop hasn't acknowledged.
 *
 * Run: bun verify scripts/verify-cloud-store.ts
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Database } from 'bun:sqlite';
import { openStore } from '../cloud/store';

function fail(msg: string): never { console.error(`FAIL: ${msg}`); process.exit(1); }
function assert(cond: unknown, msg: string): asserts cond { if (!cond) fail(msg); }

const path = join(mkdtempSync(join(tmpdir(), 'booth-cloud-store-')), 'cloud.db');
const store = openStore(path);

assert(store.setup('x', undefined, 'Mac').ok === false, 'setup refused when the server has no secret');
const wrong = store.setup('wrong', 'right', 'Mac');
assert(!wrong.ok && wrong.status === 403, 'setup refused with the wrong secret');
const s = store.setup('right', 'right', 'Mac');
assert(s.ok && s.token.length >= 40 && s.recoveryCodes.length === 8, 'setup gives a token and 8 recovery codes');
const again = store.setup('right', 'right', 'Mac');
assert(!again.ok && again.status === 409, 'setup works once');
if (!s.ok) throw new Error('unreachable');

const raw = new Database(path);
const stored = JSON.stringify(raw.prepare(`SELECT * FROM device_token`).all());
assert(!stored.includes(s.token), 'token not stored in the clear');
const storedRecovery = JSON.stringify(raw.prepare(`SELECT * FROM recovery_code`).all());
assert(s.recoveryCodes.every((c) => !storedRecovery.includes(c)), 'recovery codes not stored in the clear');
assert(s.recoveryCodes.every((c) => /^[A-Z2-7]{16}$/.test(c)), 'recovery codes are 16 base32 characters');
raw.close();

const desktop = store.authenticate(s.token);
assert(desktop?.kind === 'desktop' && desktop.name === 'Mac', 'desktop token authenticates');
assert(store.authenticate('nope') === null, 'unknown token fails');

const t0 = new Date('2026-11-18T10:00:00Z');
const code = store.createPairingCode(t0);
assert(/^[A-Z2-7]{8}$/.test(code.code), `pairing code shape: ${code.code}`);
assert(store.claimPairingCode(code.code, 'Phone', new Date(t0.getTime() + 6 * 60_000)) === null, 'expired code refused');
const code2 = store.createPairingCode(t0);
const rawPairing = new Database(path);
assert(!JSON.stringify(rawPairing.prepare(`SELECT * FROM pairing_code`).all()).includes(code2.code), 'pairing code not stored in the clear');
assert((rawPairing.prepare(`SELECT COUNT(*) AS n FROM pairing_code`).get() as { n: number }).n === 1, 'creating a code drops older unused ones');
rawPairing.close();
const claimed = store.claimPairingCode(code2.code, 'Phone', new Date(t0.getTime() + 60_000));
assert(claimed?.device.kind === 'phone', 'claimed code makes a phone');
assert(store.claimPairingCode(code2.code, 'Other', new Date(t0.getTime() + 61_000)) === null, 'a code works once');
if (!claimed) throw new Error('unreachable');

assert(store.authenticate(claimed.token, new Date(t0.getTime() + 89 * 86_400_000)) !== null, 'phone token works within 90 days of last use');
assert(store.authenticate(claimed.token, new Date(t0.getTime() + 89 * 86_400_000 + 89 * 86_400_000)) !== null, 'the 90-day window slides with use');
assert(store.authenticate(claimed.token, new Date(t0.getTime() + 89 * 86_400_000 + 89 * 86_400_000 + 91 * 86_400_000)) === null, 'phone token unused for 90 days expires');
assert(store.authenticate(s.token, new Date('2030-01-01T00:00:00Z')) !== null, 'desktop token does not expire');

assert(store.revokeDevice(desktop!.id), 'revoke');
assert(store.authenticate(s.token) === null, 'revoked token fails');
const grouped = s.recoveryCodes[0].toLowerCase().replace(/(.{4})/g, '$1-').slice(0, -1);
const rec = store.recover({ code: grouped }, 'New Mac');
assert(rec && store.authenticate(rec.token)?.kind === 'desktop', 'recovery code makes a new desktop');
assert(store.recover({ code: s.recoveryCodes[0] }, 'Again') === null, 'recovery code works once');

const a = store.appendEdit({ at: '2026-11-18T10:00:00.000Z', origin: 'phone', body: { type: 'track.star', trackId: 'T', starred: true }, deviceId: claimed.device.id });
const b = store.appendEdit({ at: '2026-11-18T10:00:01.000Z', origin: 'phone', body: { type: 'track.note', trackId: 'T', note: 'x' }, deviceId: claimed.device.id });
assert(b > a && store.latestEditId() === b, 'ids increase');
const after = store.editsAfter(a);
assert(after.length === 1 && after[0].id === b && after[0].body.type === 'track.note', 'editsAfter in order');
assert(store.pruneEdits(new Date('2100-01-01')) === 0, 'nothing pruned before the desktop acknowledges');
assert(store.editsAfter(0, -1).length === 1, 'a negative limit is clamped, not unlimited');
store.setDesktopAck(a);
assert(store.desktopAck().id === a, 'ack advances');
assert(store.pruneEdits(new Date('2100-01-01')) === 1 && store.editsAfter(0).length === 1, 'only acknowledged entries pruned');
store.setDesktopAck(0);
assert(store.desktopAck().id === a, 'ack never goes backwards');
store.setDesktopAck(b + 100);
assert(store.desktopAck().id === b, 'ack is capped at the end of the log');

store.close();
console.log('OK: cloud store keeps the account, devices and edit log safely');
