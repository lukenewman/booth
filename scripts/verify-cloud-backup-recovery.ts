/**
 * Recovery codes made on the Mac, locked copies of the library key, and the key
 * store. Load-bearing claims:
 *  - eight distinct 80-bit codes in the cloud's existing alphabet;
 *  - what goes to the cloud (a proof and a locked key copy per code) never
 *    contains a code;
 *  - a code typed lower-case, with dashes or spaces, gives the same proof and
 *    unlocks its own copy, and no other;
 *  - a damaged copy is refused;
 *  - the derivation is deliberately slow;
 *  - the sandbox app and the real app keep their keys under different accounts;
 *  - the memory store round-trips; with --keychain, so does the macOS Keychain,
 *    under a throwaway service that is deleted afterwards.
 * No database, no network, no real Keychain entries.
 *
 * Run: bun verify scripts/verify-cloud-backup-recovery.ts [--keychain]
 */
import { newLibraryKey } from '../src/lib/server/cloudBackup/keys';
import { codesForKey, deriveFromCode, lockKey, makeRecoveryCodes, normaliseCode, RecoveryError, unlockKey } from '../src/lib/server/cloudBackup/recovery';
import { keyAccount, keychainKeyStore, memoryKeyStore } from '../src/lib/server/cloudBackup/keystore';

function fail(msg: string): never { console.error(`FAIL: ${msg}`); process.exit(1); }
function assert(cond: unknown, msg: string): asserts cond { if (!cond) fail(msg); }
function assertThrows(fn: () => unknown, cls: new (...a: never[]) => Error, msg: string) {
  try { fn(); } catch (e) { assert(e instanceof cls, `${msg}: threw ${e}`); return; }
  fail(`${msg}: did not throw`);
}
function flipChar(s: string): string {
  const i = Math.floor(s.length / 2);
  return s.slice(0, i) + (s[i] === 'A' ? 'B' : 'A') + s.slice(i + 1);
}

const codes = makeRecoveryCodes();
assert(codes.length === 8 && new Set(codes).size === 8 && codes.every((c) => /^[A-Z2-7]{16}$/.test(c)), 'eight distinct 80-bit codes');
assert(normaliseCode(' abcd-efgh ijkl-mnop ') === 'ABCDEFGHIJKLMNOP', 'normalising drops spaces and dashes and uppercases');

const key = newLibraryKey();
const { codes: shown, upload } = await codesForKey(key);
assert(shown.length === 8 && upload.length === 8 && upload.every((u) => /^[0-9a-f]{64}$/.test(u.proof)), 'eight codes, proofs are hex');
assert(new Set(upload.map((u) => u.proof)).size === 8, 'proofs are distinct');
assert(!upload.some((u) => shown.some((c) => u.proof.toUpperCase().includes(c) || u.keyCopy.toUpperCase().includes(c))), 'nothing sent contains a code');
assert(upload.every((u) => /^[A-Za-z0-9_-]+$/.test(u.keyCopy)), 'key copies are base64url');

const typed = shown[3].toLowerCase().replace(/(.{4})/g, '$1-').slice(0, -1); // "abcd-efgh-…"
const d = await deriveFromCode(typed);
assert(d.proof === upload[3].proof, 'typed with dashes and lower case gives the same proof');
assert(Buffer.compare(unlockKey(upload[3].keyCopy, d.wrapKey), key) === 0, 'code unlocks its copy');
const spaced = await deriveFromCode(shown[3].replace(/(.{4})/g, '$1 '));
assert(spaced.proof === upload[3].proof, 'typed with spaces gives the same proof');
assertThrows(() => unlockKey(upload[4].keyCopy, d.wrapKey), RecoveryError, 'a code does not unlock another code’s copy');
assertThrows(() => unlockKey(flipChar(upload[3].keyCopy), d.wrapKey), RecoveryError, 'a damaged copy is refused');
assertThrows(() => unlockKey('', d.wrapKey), RecoveryError, 'an empty copy is refused');
assertThrows(() => unlockKey(lockKey(key, d.wrapKey).slice(0, 20), d.wrapKey), RecoveryError, 'a short copy is refused');
assert(lockKey(key, d.wrapKey) !== lockKey(key, d.wrapKey), 'each lock uses a fresh nonce');

const t0 = performance.now(); await deriveFromCode(shown[0]); const ms = performance.now() - t0;
assert(ms > 50, `derivation is deliberately slow (${ms.toFixed(0)} ms)`);

// memory store
const ks = memoryKeyStore();
await ks.set('acct', key);
assert(Buffer.compare((await ks.get('acct'))!, key) === 0 && (await ks.get('other')) === null, 'memory store');
await ks.delete('acct');
assert((await ks.get('acct')) === null, 'memory delete');
assert(keyAccount('https://x.fly.dev', '/Users/a/.booth') !== keyAccount('https://x.fly.dev', '/Users/a/.booth-sandbox'), 'sandbox and real app use different accounts');
assert(keyAccount('https://x.fly.dev', '/Users/a/.booth') !== keyAccount('https://y.fly.dev', '/Users/a/.booth'), 'different clouds use different accounts');

// Keychain round trip, only with --keychain, under a throwaway service, deleted after
if (process.argv.includes('--keychain')) {
  const kc = keychainKeyStore(`Booth test key ${crypto.randomUUID()}`);
  assert((await kc.get('acct')) === null, 'keychain: absent entry reads as null');
  await kc.set('acct', key);
  try {
    assert(Buffer.compare((await kc.get('acct'))!, key) === 0, 'keychain round trip');
    const key2 = newLibraryKey();
    await kc.set('acct', key2);
    assert(Buffer.compare((await kc.get('acct'))!, key2) === 0, 'keychain overwrite');
  } finally {
    await kc.delete('acct');
  }
  assert((await kc.get('acct')) === null, 'keychain delete');
  let refused = false;
  try { await kc.set('a"b', key); } catch { refused = true; }
  assert(refused, 'keychain refuses a quote in the account');
  console.log('keychain: checked');
}

console.log('OK verify-cloud-backup-recovery');
