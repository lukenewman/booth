/**
 * Cloud backup's object format, library key and object names. Load-bearing claims:
 *  - object names are stable, keyed by the library key and the kind, valid
 *    against the shared pattern, and never reveal the hash they name;
 *  - the key check differs per key;
 *  - objects of 0, 1, one-piece-minus-one, one piece, one piece plus one and
 *    several pieces round-trip, at exactly the advertised encrypted size;
 *  - a removed last piece, reordered pieces, an altered piece or header, a
 *    trailing byte, a different object name or a different key all fail with
 *    ObjectFormatError, never decrypt to wrong bytes;
 *  - a span of pieces encrypted on its own (a multipart part) is identical to
 *    the same span of the whole object;
 *  - streaming decryption yields only pieces that authenticated before failing.
 * Pure: no database, no network, no files.
 *
 * Run: bun verify scripts/verify-cloud-backup-format.ts
 */
import { ulid } from 'ulid';
import { encryptedSize, HEADER_SIZE, OBJECT_NAME, PIECE_SIZE, TAG_SIZE } from '../src/lib/cloudBackupProtocol';
import { deriveKeys, logName, objectName, snapshotName, type LibraryKeys } from '../src/lib/server/cloudBackup/keys';
import { decryptBytes, decryptPieces, encryptBytes, encryptPieces, newSalt, ObjectFormatError, pieceRange } from '../src/lib/server/cloudBackup/format';

function fail(msg: string): never { console.error(`FAIL: ${msg}`); process.exit(1); }
function assert(cond: unknown, msg: string): asserts cond { if (!cond) fail(msg); }

function random(len: number): Uint8Array {
  const out = new Uint8Array(len);
  for (let i = 0; i < len; i += 65536) crypto.getRandomValues(out.subarray(i, Math.min(len, i + 65536)));
  return out;
}
function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}
function flipByte(b: Uint8Array, i: number): Uint8Array { const c = b.slice(); c[i] ^= 1; return c; }
function swapPieces(enc: Uint8Array, i: number, j: number): Uint8Array {
  const a = pieceRange(i), b = pieceRange(j);
  assert(a.end - a.start === b.end - b.start, 'swapPieces needs two full pieces');
  const c = enc.slice();
  c.set(enc.subarray(b.start, b.end), a.start);
  c.set(enc.subarray(a.start, a.end), b.start);
  return c;
}
async function collect(it: AsyncIterable<Uint8Array>): Promise<Uint8Array> {
  const parts: Uint8Array[] = [];
  for await (const p of it) parts.push(p);
  return concat(...parts);
}
async function refusesWith(k: LibraryKeys, name: string, enc: Uint8Array, what: string) {
  try {
    await decryptBytes(k, name, enc);
  } catch (e) {
    assert(e instanceof ObjectFormatError, `${what}: threw ${e}, not ObjectFormatError`);
    return;
  }
  fail(`${what}: decrypted anyway`);
}

const keys = deriveKeys(new Uint8Array(32).fill(7));
const other = deriveKeys(new Uint8Array(32).fill(8));
const refuses = (enc: Uint8Array, what: string) => refusesWith(keys, n1, enc, what);

// names: stable, keyed, valid
const n1 = objectName(keys, 'a', 'ab'.repeat(32));
assert(n1 === objectName(keys, 'a', 'ab'.repeat(32)), 'names are stable');
assert(n1 !== objectName(other, 'a', 'ab'.repeat(32)), 'names depend on the key');
assert(n1.slice(2) !== objectName(keys, 't', 'ab'.repeat(32)).slice(2), 'names depend on the kind');
assert(OBJECT_NAME.test(n1) && !n1.includes('abab'), 'name is valid and hides the hash');
assert(OBJECT_NAME.test(snapshotName(ulid())) && OBJECT_NAME.test(logName(ulid(), 'p')) && OBJECT_NAME.test(logName(ulid(), 'a')), 'snapshot and log names are valid');
assert(!OBJECT_NAME.test('a/../x') && !OBJECT_NAME.test('db/x') && !OBJECT_NAME.test(`${n1}\n`), 'bad names refused');
assert(/^[0-9a-f]{32}$/.test(keys.check) && keys.check !== other.check, 'key check is 16 bytes hex and per key');
assert(keys.encKey.length === 32 && keys.nameKey.length === 32 && Buffer.compare(keys.encKey, keys.nameKey) !== 0, 'subkeys are 32 bytes and distinct');

// round trips at the edges
for (const len of [0, 1, PIECE_SIZE - 1, PIECE_SIZE, PIECE_SIZE + 1, 3 * PIECE_SIZE + 5]) {
  const plain = random(len);
  const enc = await encryptBytes(keys, n1, plain);
  assert(enc.length === encryptedSize(len), `size for ${len}: ${enc.length} vs ${encryptedSize(len)}`);
  assert(Buffer.compare(await decryptBytes(keys, n1, enc), plain) === 0, `round trip ${len}`);
}
// streamed input in awkward chunk sizes encrypts the same as one buffer
{
  const plain = random(PIECE_SIZE + 777);
  const salt = newSalt();
  async function* chunks() { for (let i = 0; i < plain.length; i += 100_003) yield plain.subarray(i, Math.min(plain.length, i + 100_003)); }
  const a = await collect(encryptPieces(keys, n1, salt, plain, { totalLength: plain.length }));
  const b = await collect(encryptPieces(keys, n1, salt, chunks(), { totalLength: plain.length }));
  assert(Buffer.compare(a, b) === 0, 'chunked input encrypts identically');
}
// one-piece object without its only piece
{
  const enc = await encryptBytes(keys, n1, random(10));
  await refuses(enc.subarray(0, HEADER_SIZE), 'only piece removed');
  const empty = await encryptBytes(keys, n1, new Uint8Array(0));
  await refuses(empty.subarray(0, HEADER_SIZE), 'empty object without its piece');
  await refuses(enc.subarray(0, 10), 'short header');
}

// failures
const plain = random(2 * PIECE_SIZE + 10);
const enc = await encryptBytes(keys, n1, plain);
await refuses(enc.slice(0, enc.length - (10 + TAG_SIZE)), 'last piece removed');
await refuses(enc.slice(0, enc.length - 1), 'last piece truncated');
await refuses(swapPieces(enc, 0, 1), 'pieces reordered');
await refuses(flipByte(enc, HEADER_SIZE + 100), 'piece altered');
await refuses(flipByte(enc, 12), 'header altered');
await refuses(flipByte(enc, 0), 'magic altered');
await refuses(flipByte(enc, 8), 'version altered');
await refuses(concat(enc, new Uint8Array([0])), 'trailing byte');
await refusesWith(keys, objectName(keys, 'a', 'cd'.repeat(32)), enc, 'swapped object (other name)');
await refusesWith(other, n1, enc, 'other key');

// a part encrypted on its own equals the same span of the whole
{
  const salt = newSalt();
  const whole = await collect(encryptPieces(keys, n1, salt, plain, { totalLength: plain.length }));
  const part1 = await collect(encryptPieces(keys, n1, salt, plain.subarray(PIECE_SIZE), { fromPiece: 1, toPiece: 3, totalLength: plain.length }));
  assert(Buffer.compare(whole.subarray(pieceRange(1).start), part1) === 0, 'parts encrypt independently and identically');
  const part0 = await collect(encryptPieces(keys, n1, salt, plain.subarray(0, PIECE_SIZE), { fromPiece: 0, toPiece: 1, totalLength: plain.length }));
  assert(Buffer.compare(whole.subarray(0, pieceRange(0).end), part0) === 0, 'first part carries the header');
  assert(Buffer.compare(concat(part0, part1), whole) === 0, 'parts concatenate to the whole');
}

// streaming decrypt yields only authenticated pieces before failing
{
  const bad = flipByte(enc, pieceRange(1).start + 5);
  const got: Uint8Array[] = [];
  let threw: unknown = null;
  async function* feed() { for (let i = 0; i < bad.length; i += 70_000) yield bad.subarray(i, Math.min(bad.length, i + 70_000)); }
  try {
    for await (const p of decryptPieces(keys, n1, feed())) got.push(p);
  } catch (e) { threw = e; }
  assert(threw instanceof ObjectFormatError, 'streamed damage throws ObjectFormatError');
  const out = concat(...got);
  assert(out.length === PIECE_SIZE && Buffer.compare(out, plain.subarray(0, PIECE_SIZE)) === 0, 'only the good first piece was yielded');
}

console.log('OK verify-cloud-backup-format');
