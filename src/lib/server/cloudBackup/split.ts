/**
 * Cutting a music file into its audio bytes and its tag bytes, and putting the
 * two back together exactly.
 *
 * The cloud stores each file's audio once, named by the hash of the audio
 * bytes, and its tags (everything before and after the audio: ID3, FLAC
 * metadata, the MP4 boxes around `mdat`, AIFF chunks, APE and ID3v1 tails) as
 * a separate small object. A retag changes only the tag bytes, so it never
 * re-uploads the audio; two copies of one recording with different tags share
 * one audio object. Head ‖ audio ‖ tail is the original file byte for byte, so
 * restore can check a whole-file hash as well as the fingerprint.
 *
 * The audio span is the one the fingerprint covers: MPEG frames for MP3, FLAC
 * frames, the `mdat` payload for MP4, the `SSND` sample data for AIFF. MP4
 * chunk offsets point into `mdat`; because the head is restored verbatim they
 * still point at the right samples.
 *
 * Anything this doesn't recognise, or that doesn't parse cleanly (two `mdat`
 * boxes, a size running past the end, no audio where audio should start), is
 * stored whole. That costs a re-upload on retag, never a wrong restore.
 */
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { open, stat } from 'node:fs/promises';

export type SplitFormat = 'mp3' | 'flac' | 'mp4' | 'aiff';
export type Layout =
  | { kind: 'split'; format: SplitFormat; size: number; audioStart: number; audioLength: number }
  | { kind: 'whole'; size: number; reason: string };
type Split = Extract<Layout, { kind: 'split' }>;

class Whole extends Error {}

/**
 * Positioned reads through a file handle. Not `Bun.file().slice()`: in Bun
 * 1.2.21 a sliced file's `stream()` (and `Bun.write` of it) ignores the slice
 * and yields the whole file.
 */
async function readAt(fh: Awaited<ReturnType<typeof open>>, start: number, length: number): Promise<Uint8Array> {
  const out = new Uint8Array(length);
  let got = 0;
  while (got < length) {
    const { bytesRead } = await fh.read(out, got, length - got, start + got);
    if (bytesRead === 0) throw new Error('file shrank while it was being read');
    got += bytesRead;
  }
  return out;
}

/** Random access to a file by byte range, reading only what's asked. */
class Bytes {
  constructor(private readonly fh: Awaited<ReturnType<typeof open>>, readonly size: number) {}
  async at(start: number, length: number): Promise<Uint8Array> {
    if (start < 0 || length < 0 || start + length > this.size) throw new Whole('a size runs past the end of the file');
    return readAt(this.fh, start, length);
  }
  async ascii(start: number, length: number): Promise<string> {
    if (start < 0 || start + length > this.size) return '';
    return String.fromCharCode(...(await this.at(start, length)));
  }
}

const u32be = (b: Uint8Array, o: number) => new DataView(b.buffer, b.byteOffset).getUint32(o);
const u32le = (b: Uint8Array, o: number) => new DataView(b.buffer, b.byteOffset).getUint32(o, true);
const u24be = (b: Uint8Array, o: number) => (b[o] << 16) | (b[o + 1] << 8) | b[o + 2];

/** Where audio starts after every ID3v2 tag (and zero padding) at the front. */
async function skipId3v2(f: Bytes, from = 0): Promise<number> {
  let at = from;
  while ((await f.ascii(at, 3)) === 'ID3') {
    const h = await f.at(at, 10);
    if ((h[6] | h[7] | h[8] | h[9]) & 0x80) throw new Whole('ID3v2 size is not syncsafe');
    const size = (h[6] << 21) | (h[7] << 14) | (h[8] << 7) | h[9];
    at += 10 + size + (h[5] & 0x10 ? 10 : 0);
    if (at > f.size) throw new Whole('ID3v2 tag runs past the end');
  }
  // Some taggers leave zero padding after the tag that its size doesn't
  // count. It belongs with the tag, not the audio.
  if (at > from) {
    const window = await f.at(at, Math.min(65536, f.size - at));
    let i = 0;
    while (i < window.length && window[i] === 0) i++;
    at += i;
  }
  return at;
}

/** Peel ID3v1, Lyrics3v2 and APEv2 tails off the end, in any order. */
async function peelMp3Tail(f: Bytes, start: number): Promise<number> {
  let end = f.size;
  for (;;) {
    if (end - 128 >= start && (await f.ascii(end - 128, 3)) === 'TAG') { end -= 128; continue; }
    if (end - 15 >= start && (await f.ascii(end - 9, 9)) === 'LYRICS200') {
      const digits = await f.ascii(end - 15, 6);
      if (!/^\d{6}$/.test(digits)) throw new Whole('Lyrics3 size is not a number');
      end -= Number(digits) + 15;
      if (end < start) throw new Whole('Lyrics3 tag runs past the audio');
      continue;
    }
    if (end - 32 >= start && (await f.ascii(end - 32, 8)) === 'APETAGEX') {
      const footer = await f.at(end - 32, 32);
      const size = u32le(footer, 12);
      const hasHeader = (u32le(footer, 20) & 0x80000000) !== 0;
      end -= size + (hasHeader ? 32 : 0);
      if (size < 32 || end < start) throw new Whole('APE tag runs past the audio');
      continue;
    }
    return end;
  }
}

async function mp3(f: Bytes): Promise<Split> {
  const audioStart = await skipId3v2(f);
  const end = await peelMp3Tail(f, audioStart);
  if (end - audioStart < 2) throw new Whole('no MPEG audio');
  const s = await f.at(audioStart, 2);
  if (!(s[0] === 0xff && (s[1] & 0xe0) === 0xe0)) throw new Whole('MPEG audio does not start with a frame');
  return { kind: 'split', format: 'mp3', size: f.size, audioStart, audioLength: end - audioStart };
}

async function flac(f: Bytes, magicAt: number): Promise<Split> {
  let at = magicAt + 4;
  for (;;) {
    const h = await f.at(at, 4);
    at += 4 + u24be(h, 1);
    if (h[0] & 0x80) break;
  }
  let end = f.size;
  if (end - 128 >= at && (await f.ascii(end - 128, 3)) === 'TAG') end -= 128;
  if (end - at < 2) throw new Whole('no FLAC audio');
  const s = await f.at(at, 2);
  if (!(s[0] === 0xff && (s[1] & 0xfe) === 0xf8)) throw new Whole('FLAC audio does not start with a frame');
  return { kind: 'split', format: 'flac', size: f.size, audioStart: at, audioLength: end - at };
}

async function mp4(f: Bytes): Promise<Split> {
  let at = 0;
  let found: { start: number; length: number } | null = null;
  while (at < f.size) {
    if (f.size - at < 8) throw new Whole('MP4 ends inside a box header');
    const h = await f.at(at, 8);
    let size = u32be(h, 0);
    let headerLen = 8;
    if (size === 1) {
      const big = await f.at(at + 8, 8);
      size = Number(new DataView(big.buffer).getBigUint64(0));
      headerLen = 16;
    } else if (size === 0) {
      size = f.size - at;
    }
    if (size < headerLen || at + size > f.size) throw new Whole('an MP4 box runs past the end');
    if (String.fromCharCode(...h.subarray(4, 8)) === 'mdat') {
      if (found) throw new Whole('more than one mdat');
      found = { start: at + headerLen, length: size - headerLen };
    }
    at += size;
  }
  if (!found || found.length === 0) throw new Whole('no mdat');
  return { kind: 'split', format: 'mp4', size: f.size, audioStart: found.start, audioLength: found.length };
}

async function aiff(f: Bytes): Promise<Split> {
  const formEnd = Math.min(f.size, 8 + u32be(await f.at(4, 4), 0));
  let at = 12;
  let found: { start: number; length: number } | null = null;
  while (at + 8 <= formEnd) {
    const h = await f.at(at, 8);
    const size = u32be(h, 4);
    const dataStart = at + 8;
    if (dataStart + size > f.size) throw new Whole('an AIFF chunk runs past the end');
    if (String.fromCharCode(...h.subarray(0, 4)) === 'SSND') {
      if (found) throw new Whole('more than one SSND');
      if (size < 8) throw new Whole('SSND too short');
      const offset = u32be(await f.at(dataStart, 4), 0);
      if (8 + offset > size) throw new Whole('SSND offset runs past the chunk');
      found = { start: dataStart + 8 + offset, length: size - 8 - offset };
    }
    at = dataStart + size + (size & 1);
  }
  if (!found || found.length === 0) throw new Whole('no SSND');
  return { kind: 'split', format: 'aiff', size: f.size, audioStart: found.start, audioLength: found.length };
}

/**
 * How `path` divides into tag bytes and audio bytes. Reads box and chunk
 * headers and the ends of the file, never the whole of it.
 */
export async function layoutOf(path: string): Promise<Layout> {
  const fh = await open(path, 'r');
  const size = (await fh.stat()).size;
  const f = new Bytes(fh, size);
  try {
    if (size === 0) throw new Whole('empty file');
    const magic = await f.ascii(0, 12);
    if (magic.startsWith('RIFF')) throw new Whole('WAV is stored whole');
    if (magic.startsWith('OggS')) throw new Whole('Ogg is stored whole');
    if (magic.slice(4, 8) === 'ftyp') return await mp4(f);
    if (magic.startsWith('FORM') && (magic.slice(8, 12) === 'AIFF' || magic.slice(8, 12) === 'AIFC')) return await aiff(f);
    if (magic.startsWith('fLaC')) return await flac(f, 0);
    const afterId3 = await skipId3v2(f);
    if ((await f.ascii(afterId3, 4)) === 'fLaC') return await flac(f, afterId3);
    return await mp3(f);
  } catch (e) {
    if (e instanceof Whole) return { kind: 'whole', size, reason: e.message };
    throw e;
  } finally {
    await fh.close();
  }
}

/** sha256 hex of `length` bytes of `path` from `start`, streamed. */
export async function hashSpan(path: string, start: number, length: number): Promise<string> {
  const h = createHash('sha256');
  if (length > 0) for await (const chunk of createReadStream(path, { start, end: start + length - 1 })) h.update(chunk);
  return h.digest('hex');
}

/**
 * The audio span's sha256 and the whole file's, in one pass of positioned
 * reads (reading the file twice would double the first backup's disk time).
 * `audioSha256` is null for a whole layout. Throws when the file is no longer
 * the size the layout was read at.
 */
export async function hashLayout(path: string, layout: Layout): Promise<{ audioSha256: string | null; fileSha256: string }> {
  const file = createHash('sha256');
  const audio = layout.kind === 'split' ? createHash('sha256') : null;
  const audioStart = layout.kind === 'split' ? layout.audioStart : 0;
  const audioEnd = layout.kind === 'split' ? layout.audioStart + layout.audioLength : 0;
  const fh = await open(path, 'r');
  try {
    if ((await fh.stat()).size !== layout.size) throw new Error(`${path} changed size since its layout was read`);
    const CHUNK = 1024 * 1024;
    for (let at = 0; at < layout.size; at += CHUNK) {
      const buf = await readAt(fh, at, Math.min(CHUNK, layout.size - at));
      file.update(buf);
      if (audio) {
        const from = Math.max(at, audioStart), to = Math.min(at + buf.length, audioEnd);
        if (from < to) audio.update(buf.subarray(from - at, to - at));
      }
    }
  } finally {
    await fh.close();
  }
  return { audioSha256: audio ? audio.digest('hex') : null, fileSha256: file.digest('hex') };
}

interface TagObjectHeader {
  v: 1;
  format: SplitFormat;
  audioLength: number;
  audioSha256: string;
  headLength: number;
  tailLength: number;
}

/** One JSON line describing the split, then the head bytes, then the tail bytes. */
export async function tagObject(path: string, layout: Split, audioSha256: string): Promise<Uint8Array> {
  const fh = await open(path, 'r');
  let head: Uint8Array, tail: Uint8Array;
  try {
    if ((await fh.stat()).size !== layout.size) throw new Error(`${path} changed size since its layout was read`);
    const tailStart = layout.audioStart + layout.audioLength;
    head = await readAt(fh, 0, layout.audioStart);
    tail = await readAt(fh, tailStart, layout.size - tailStart);
  } finally {
    await fh.close();
  }
  const meta: TagObjectHeader = {
    v: 1, format: layout.format, audioLength: layout.audioLength, audioSha256,
    headLength: head.length, tailLength: tail.length,
  };
  return new Uint8Array(Buffer.concat([Buffer.from(`${JSON.stringify(meta)}\n`), head, tail]));
}

export function parseTagObject(bytes: Uint8Array): { format: string; audioLength: number; audioSha256: string; head: Uint8Array; tail: Uint8Array } {
  const nl = bytes.indexOf(0x0a);
  if (nl < 0) throw new Error('tag object has no header line');
  let meta: TagObjectHeader;
  try {
    meta = JSON.parse(Buffer.from(bytes.subarray(0, nl)).toString('utf8'));
  } catch {
    throw new Error('tag object header is not JSON');
  }
  const ok = meta && meta.v === 1 && typeof meta.format === 'string' && /^[0-9a-f]{64}$/.test(meta.audioSha256)
    && [meta.audioLength, meta.headLength, meta.tailLength].every((n) => Number.isSafeInteger(n) && n >= 0)
    && nl + 1 + meta.headLength + meta.tailLength === bytes.length;
  if (!ok) throw new Error('tag object is malformed');
  const body = nl + 1;
  return {
    format: meta.format, audioLength: meta.audioLength, audioSha256: meta.audioSha256,
    head: bytes.subarray(body, body + meta.headLength),
    tail: bytes.subarray(body + meta.headLength),
  };
}

/**
 * Write head ‖ audio ‖ tail to `out`. Refuses, before writing anything, when
 * the audio file isn't the one the tag object was made with.
 */
export async function reassemble(tagObj: ReturnType<typeof parseTagObject>, audioPath: string, out: string): Promise<void> {
  const size = (await stat(audioPath)).size;
  if (size !== tagObj.audioLength) throw new Error(`audio is ${size} bytes, the tags expect ${tagObj.audioLength}`);
  if ((await hashSpan(audioPath, 0, size)) !== tagObj.audioSha256) throw new Error('audio does not match the tags it is being put back with');
  const fh = await open(out, 'w');
  try {
    await fh.write(tagObj.head);
    if (size > 0) for await (const chunk of createReadStream(audioPath)) await fh.write(chunk);
    await fh.write(tagObj.tail);
  } finally {
    await fh.close();
  }
}
