/**
 * The encrypted object format.
 *
 * An object is a 32-byte header followed by pieces of at most 512 KiB of
 * plaintext, each sealed with AES-256-GCM. Fixed-size pieces let a later
 * player fetch and unlock just the part it needs with a ranged download.
 *
 * Header: "BOOTHOBJ", version 1, three zero bytes, the piece size (u32 BE) and
 * a random 16-byte salt. Every piece authenticates the whole header, so
 * changing the version, piece size or salt fails every piece.
 *
 * What makes damage fail rather than decrypt to wrong bytes:
 *  - the per-object key is derived from the salt *and the object's name*, so an
 *    object served under another name (a swap) fails;
 *  - each piece's nonce is its index, so reordered pieces fail;
 *  - the last piece's nonce carries a "last" flag, so a removed tail fails (the
 *    new final piece was sealed as not-last) and so do trailing bytes.
 *
 * The salt is random per upload, never derived from content: a file that
 * changed mid-read must not reuse a nonce under the same key. A resumed
 * multipart upload reuses its recorded salt, which is safe only if the bytes
 * are the same: the caller must re-read the file's layout and re-hash the span
 * before encrypting any part with a recorded salt, and start over with a fresh
 * salt if anything moved. Same salt + different bytes = reused nonces.
 */
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { HEADER_SIZE, PIECE_SIZE, pieceCount, TAG_SIZE } from '../../cloudBackupProtocol';
import type { LibraryKeys } from './keys';

const MAGIC = new TextEncoder().encode('BOOTHOBJ');
const VERSION = 1;
const SALT_SIZE = 16;
/** Largest piece size a header may claim; keeps a damaged header from asking for gigabytes. */
const MAX_PIECE_SIZE = 64 * 1024 * 1024;

export class ObjectFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ObjectFormatError';
  }
}

export function newSalt(): Uint8Array {
  return new Uint8Array(randomBytes(SALT_SIZE));
}

function header(salt: Uint8Array): Uint8Array {
  if (salt.length !== SALT_SIZE) throw new Error('salt must be 16 bytes');
  const h = new Uint8Array(HEADER_SIZE);
  h.set(MAGIC, 0);
  h[8] = VERSION;
  new DataView(h.buffer).setUint32(12, PIECE_SIZE);
  h.set(salt, 16);
  return h;
}

function objectKey(keys: LibraryKeys, name: string, salt: Uint8Array): Uint8Array {
  return new Uint8Array(hkdfSync('sha256', keys.encKey, salt, `booth/object/v1|${name}`, 32));
}

function nonce(index: number, last: boolean): Uint8Array {
  const n = new Uint8Array(12);
  const v = new DataView(n.buffer);
  v.setBigUint64(0, BigInt(index));
  v.setUint32(8, last ? 1 : 0);
  return n;
}

function seal(key: Uint8Array, h: Uint8Array, index: number, last: boolean, plain: Uint8Array): Uint8Array {
  const c = createCipheriv('aes-256-gcm', key, nonce(index, last), { authTagLength: TAG_SIZE });
  c.setAAD(h);
  const body = Buffer.concat([c.update(plain), c.final(), c.getAuthTag()]);
  return new Uint8Array(body.buffer, body.byteOffset, body.length);
}

function open(key: Uint8Array, h: Uint8Array, index: number, last: boolean, sealed: Uint8Array): Uint8Array {
  if (sealed.length < TAG_SIZE) throw new ObjectFormatError(`piece ${index} is too short`);
  try {
    const d = createDecipheriv('aes-256-gcm', key, nonce(index, last), { authTagLength: TAG_SIZE });
    d.setAAD(h);
    d.setAuthTag(sealed.subarray(sealed.length - TAG_SIZE));
    const out = Buffer.concat([d.update(sealed.subarray(0, sealed.length - TAG_SIZE)), d.final()]);
    return new Uint8Array(out.buffer, out.byteOffset, out.length);
  } catch {
    throw new ObjectFormatError(`piece ${index} failed to authenticate`);
  }
}

/** Gathers incoming chunks and hands out exact-length slices. */
class Reader {
  private chunks: Uint8Array[] = [];
  private buffered = 0;
  private done = false;
  private readonly it: AsyncIterator<Uint8Array>;

  constructor(source: AsyncIterable<Uint8Array> | Uint8Array) {
    const iterable: AsyncIterable<Uint8Array> =
      source instanceof Uint8Array ? (async function* () { yield source; })() : source;
    this.it = iterable[Symbol.asyncIterator]();
  }

  get available() { return this.buffered; }

  /** Buffer until at least `n` bytes are held or the source ends. Returns whether `n` are held. */
  async fill(n: number): Promise<boolean> {
    while (this.buffered < n && !this.done) {
      const r = await this.it.next();
      if (r.done) { this.done = true; break; }
      if (r.value.length) { this.chunks.push(r.value); this.buffered += r.value.length; }
    }
    return this.buffered >= n;
  }

  /** Whether the source has ended and nothing is buffered beyond what's asked. */
  async endsAfter(n: number): Promise<boolean> {
    return !(await this.fill(n + 1));
  }

  take(n: number): Uint8Array {
    if (n > this.buffered) throw new Error('take past buffered data');
    const out = new Uint8Array(n);
    let at = 0;
    while (at < n) {
      const c = this.chunks[0];
      const k = Math.min(c.length, n - at);
      out.set(c.subarray(0, k), at);
      at += k;
      if (k === c.length) this.chunks.shift();
      else this.chunks[0] = c.subarray(k);
    }
    this.buffered -= n;
    return out;
  }
}

/**
 * Encrypt `plain` as object `name`. Yields the header (only when starting at
 * piece 0) and then each sealed piece in order.
 *
 * `fromPiece`/`toPiece` encrypt one multipart part on its own: the caller
 * feeds plaintext starting at `fromPiece × PIECE_SIZE`, and the output is
 * byte-identical to that span of the whole object. When encrypting through
 * the last piece, input longer than `totalLength` throws (the file changed).
 */
export async function* encryptPieces(
  keys: LibraryKeys,
  name: string,
  salt: Uint8Array,
  plain: AsyncIterable<Uint8Array> | Uint8Array,
  opts?: { fromPiece?: number; toPiece?: number; totalLength: number },
): AsyncIterable<Uint8Array> {
  const totalLength = opts?.totalLength ?? (plain instanceof Uint8Array ? plain.length : NaN);
  if (!Number.isSafeInteger(totalLength) || totalLength < 0) throw new Error('encryptPieces needs totalLength');
  const pieces = pieceCount(totalLength);
  const from = opts?.fromPiece ?? 0;
  const to = opts?.toPiece ?? pieces;
  if (!(Number.isInteger(from) && Number.isInteger(to) && 0 <= from && from < to && to <= pieces)) {
    throw new Error(`bad piece range ${from}..${to} of ${pieces}`);
  }
  const h = header(salt);
  const key = objectKey(keys, name, salt);
  const reader = new Reader(plain);
  if (from === 0) yield h;
  for (let i = from; i < to; i++) {
    const len = Math.min(PIECE_SIZE, totalLength - i * PIECE_SIZE);
    if (!(await reader.fill(len))) throw new Error(`input ended before piece ${i} (wanted ${len} bytes)`);
    const last = i === pieces - 1;
    if (last && !(await reader.endsAfter(len))) throw new Error('input is longer than totalLength');
    yield seal(key, h, i, last, reader.take(len));
  }
}

export async function encryptBytes(keys: LibraryKeys, name: string, plain: Uint8Array): Promise<Uint8Array> {
  const parts: Uint8Array[] = [];
  for await (const p of encryptPieces(keys, name, newSalt(), plain, { totalLength: plain.length })) parts.push(p);
  return new Uint8Array(Buffer.concat(parts));
}

/**
 * Decrypt object `name`, yielding each piece's plaintext once it has
 * authenticated. Throws ObjectFormatError on any damage, after yielding only
 * the pieces before it, so callers must write to a temporary file and discard
 * it on error.
 */
export async function* decryptPieces(
  keys: LibraryKeys,
  name: string,
  encrypted: AsyncIterable<Uint8Array> | Uint8Array,
): AsyncIterable<Uint8Array> {
  const reader = new Reader(encrypted);
  if (!(await reader.fill(HEADER_SIZE))) throw new ObjectFormatError('object is shorter than its header');
  const h = reader.take(HEADER_SIZE);
  for (let i = 0; i < MAGIC.length; i++) if (h[i] !== MAGIC[i]) throw new ObjectFormatError('not a Booth object');
  if (h[8] !== VERSION) throw new ObjectFormatError(`unknown object format version ${h[8]}`);
  const pieceSize = new DataView(h.buffer, h.byteOffset).getUint32(12);
  if (pieceSize === 0 || pieceSize > MAX_PIECE_SIZE) throw new ObjectFormatError(`bad piece size ${pieceSize}`);
  const key = objectKey(keys, name, h.subarray(16, 32));
  const sealedSize = pieceSize + TAG_SIZE;
  for (let i = 0; ; i++) {
    // A full piece with more bytes after it is not the last; anything else is.
    if (await reader.fill(sealedSize + 1)) {
      yield open(key, h, i, false, reader.take(sealedSize));
      continue;
    }
    if (reader.available === 0) throw new ObjectFormatError('object ends without its last piece');
    yield open(key, h, i, true, reader.take(reader.available));
    return;
  }
}

export async function decryptBytes(keys: LibraryKeys, name: string, encrypted: Uint8Array): Promise<Uint8Array> {
  const parts: Uint8Array[] = [];
  for await (const p of decryptPieces(keys, name, encrypted)) parts.push(p);
  return new Uint8Array(Buffer.concat(parts));
}

/**
 * Byte range of piece `index` in the stored object, for ranged reads. The last
 * piece may be shorter than the range; a ranged read clamps to the object.
 */
export function pieceRange(index: number): { start: number; end: number } {
  const start = HEADER_SIZE + index * (PIECE_SIZE + TAG_SIZE);
  return { start, end: start + PIECE_SIZE + TAG_SIZE };
}
