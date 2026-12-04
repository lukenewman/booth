/**
 * Splitting music files into audio bytes and tag bytes. Load-bearing claims:
 *  - MP3, FLAC, M4A (moov first and moov last) and AIFF split;
 *  - a retag through Booth's own tag writer that grows the tag block leaves
 *    the audio bytes' hash unchanged;
 *  - the tag object plus a separate copy of the audio bytes reassemble into
 *    the file byte for byte (so MP4 chunk offsets still point at the samples);
 *  - an MP3 with ID3v2 at the front and APEv2 + ID3v1 at the back keeps both
 *    tails out of the audio span;
 *  - WAV, a truncated M4A, an M4A with two mdat boxes and an empty file are
 *    stored whole rather than throwing;
 *  - reassembly refuses audio that isn't the audio the tags were made with;
 *  - two copies of one recording with different tags share the audio hash and
 *    differ in their tag objects.
 * Made-up tones and tags in a temp dir. Needs ffmpeg; skips without it.
 *
 * Run: bun verify scripts/verify-cloud-backup-split.ts
 */
import { createHash } from 'node:crypto';
import { appendFileSync, copyFileSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { hashLayout, hashSpan, layoutOf, parseTagObject, reassemble, tagObject, type Layout } from '../src/lib/server/cloudBackup/split';
import { audioFingerprint } from '../src/lib/server/library/fingerprint';
import { writeTags } from '../src/lib/server/library/tag_writer';

function fail(msg: string): never { console.error(`FAIL: ${msg}`); process.exit(1); }
function assert(cond: unknown, msg: string): asserts cond { if (!cond) fail(msg); }
const sha256 = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
type Split = Extract<Layout, { kind: 'split' }>;

if (Bun.spawnSync(['ffmpeg', '-version']).exitCode !== 0) {
  console.log('SKIP verify-cloud-backup-split: ffmpeg not found');
  process.exit(0);
}

const tmp = mkdtempSync(join(tmpdir(), 'booth-split-'));
function ffmpeg(...args: string[]) {
  const r = Bun.spawnSync(['ffmpeg', '-hide_banner', '-loglevel', 'error', '-y', ...args]);
  if (r.exitCode !== 0) fail(`ffmpeg ${args.join(' ')}: ${r.stderr.toString()}`);
}
const cover = join(tmp, 'cover.png');
ffmpeg('-f', 'lavfi', '-i', 'color=c=red:s=64x64', '-frames:v', '1', cover);
const tone = ['-f', 'lavfi', '-i', 'sine=frequency=440:duration=3'];
const meta = ['-metadata', 'title=Test Tone', '-metadata', 'artist=Made Up Artist'];
const withCover = ['-i', cover, '-map', '0:a', '-map', '1:v', '-c:v', 'copy', '-disposition:v', 'attached_pic'];
const f = (n: string) => join(tmp, n);
ffmpeg(...tone, ...withCover, ...meta, '-c:a', 'libmp3lame', '-id3v2_version', '3', f('t.mp3'));
ffmpeg(...tone, ...withCover, ...meta, '-c:a', 'flac', f('t.flac'));
ffmpeg(...tone, ...withCover, ...meta, '-c:a', 'aac', '-movflags', '+faststart', f('fast.m4a'));
ffmpeg(...tone, ...withCover, ...meta, '-c:a', 'aac', f('late.m4a'));
ffmpeg(...tone, ...meta, '-write_id3v2', '1', '-c:a', 'pcm_s16be', f('t.aiff'));
ffmpeg(...tone, ...meta, '-c:a', 'pcm_s16le', f('t.wav'));

// Before any retag, keep a pristine MP3 for the APE case and the duplicate case.
copyFileSync(f('t.mp3'), f('plain.mp3'));
copyFileSync(f('t.mp3'), f('dup.mp3'));

// M4A moov-last really has moov after mdat, and moov-first before it.
{
  const order = (p: string) => { const s = readFileSync(p).toString('latin1'); return s.indexOf('moov') < s.indexOf('mdat') ? 'first' : 'last'; };
  assert(order(f('fast.m4a')) === 'first' && order(f('late.m4a')) === 'last', 'm4a fixtures have moov first and last');
}

let lastTagObj: ReturnType<typeof parseTagObject> | null = null;
for (const name of ['t.mp3', 't.flac', 'fast.m4a', 'late.m4a', 't.aiff']) {
  const p = f(name);
  const before = await layoutOf(p);
  assert(before.kind === 'split', `${name} splits (${before.kind === 'whole' ? before.reason : ''})`);
  const sha = await hashSpan(p, before.audioStart, before.audioLength);
  const fp = await audioFingerprint(p);
  // retag in place through Booth's own writer, with a big comment so the tag block must grow
  await writeTags(p, { note: 'x'.repeat(20_000), starred: true, names: { title: 'Retitled Tone', artist: 'Another Made Up Artist' } });
  const after = await layoutOf(p);
  assert(after.kind === 'split', `${name} still splits after a retag`);
  assert(after.size > before.size, `${name}: the retag grew the file (${before.size} → ${after.size})`);
  assert(await hashSpan(p, after.audioStart, after.audioLength) === sha, `${name}: retag leaves the audio bytes alone`);
  assert(await audioFingerprint(p) === fp, `${name}: fingerprint unchanged (sanity)`);
  // reassemble from the tag object + a separate audio file = the original, byte for byte
  const tobj = parseTagObject(await tagObject(p, after, sha));
  const audioOnly = f(`${name}.audio`);
  writeFileSync(audioOnly, readFileSync(p).subarray(after.audioStart, after.audioStart + after.audioLength));
  const out = f(`${name}.out`);
  await reassemble(tobj, audioOnly, out);
  assert(sha256(readFileSync(out)) === sha256(readFileSync(p)), `${name}: byte-identical`);
  if (name.endsWith('.m4a')) {
    const r = Bun.spawnSync(['ffmpeg', '-v', 'error', '-i', out, '-f', 'null', '-']);
    assert(r.exitCode === 0 && r.stderr.toString().trim() === '', `${name}: reassembled file decodes cleanly`);
  }
  console.log(`  ${name}: ${after.format}, head ${after.audioStart} B, audio ${after.audioLength} B, tail ${after.size - after.audioStart - after.audioLength} B`);
  lastTagObj = tobj;
}

assert((await layoutOf(f('t.wav'))).kind === 'whole', 'WAV is stored whole');

// MP3 with ID3v2 + APEv2 + ID3v1: append a hand-made APE tag (with header) and a TAG block.
{
  const plain = (await layoutOf(f('plain.mp3'))) as Split;
  assert(plain.kind === 'split', 'plain mp3 splits');
  const audioSha = await hashSpan(f('plain.mp3'), plain.audioStart, plain.audioLength);
  const key = Buffer.from('Comment\0');
  const value = Buffer.from('made up APE comment');
  const item = Buffer.concat([u32le(value.length), u32le(0), key, value]);
  const apeHeaderFooter = (isHeader: boolean) => Buffer.concat([
    Buffer.from('APETAGEX'), u32le(2000), u32le(item.length + 32), u32le(1),
    u32le(0x80000000 | (isHeader ? 0x20000000 : 0)), Buffer.alloc(8),
  ]);
  const id3v1 = Buffer.alloc(128); id3v1.write('TAG'); id3v1.write('Made Up', 3);
  copyFileSync(f('plain.mp3'), f('ape.mp3'));
  appendFileSync(f('ape.mp3'), Buffer.concat([apeHeaderFooter(true), item, apeHeaderFooter(false), id3v1]));
  const l = (await layoutOf(f('ape.mp3'))) as Split;
  assert(l.kind === 'split' && l.audioStart === plain.audioStart && l.audioLength === plain.audioLength, 'APEv2 and ID3v1 tails are outside the audio span');
  assert(await hashSpan(f('ape.mp3'), l.audioStart, l.audioLength) === audioSha, 'APE tail: audio hash unchanged');
}

// broken files fall back to whole instead of throwing
{
  const late = readFileSync(f('late.m4a'));
  writeFileSync(f('truncated.m4a'), late.subarray(0, Math.floor(late.length / 2)));
  assert((await layoutOf(f('truncated.m4a'))).kind === 'whole', 'mdat running past the end is whole');
  const box = (type: string, body: Buffer) => Buffer.concat([u32be(body.length + 8), Buffer.from(type), body]);
  writeFileSync(f('twomdat.m4a'), Buffer.concat([box('ftyp', Buffer.from('M4A \0\0\0\0')), box('mdat', Buffer.alloc(100, 1)), box('mdat', Buffer.alloc(100, 2))]));
  assert((await layoutOf(f('twomdat.m4a'))).kind === 'whole', 'two mdat atoms is whole');
  writeFileSync(f('empty.mp3'), '');
  assert((await layoutOf(f('empty.mp3'))).kind === 'whole', 'empty file is whole');
  writeFileSync(f('junk.mp3'), Buffer.from('not audio at all, just words'));
  assert((await layoutOf(f('junk.mp3'))).kind === 'whole', 'unrecognised bytes are whole');
  writeFileSync(f('badid3.mp3'), Buffer.concat([Buffer.from('ID3\x03\x00\x00\x7f\x7f\x7f\x7f'), Buffer.alloc(10)]));
  assert((await layoutOf(f('badid3.mp3'))).kind === 'whole', 'ID3v2 running past the end is whole');
}

// reassemble refuses an audio file that doesn't match
{
  assert(lastTagObj, 'have a tag object');
  const audio = readFileSync(f('t.aiff.audio'));
  const flipped = Buffer.from(audio); flipped[100] ^= 1;
  writeFileSync(f('other.audio'), flipped);
  let refused = false;
  try { await reassemble(lastTagObj, f('other.audio'), f('bad.out')); } catch { refused = true; }
  assert(refused, 'wrong audio (same length) refused');
  refused = false;
  try { await reassemble(lastTagObj, f('t.mp3.audio'), f('bad2.out')); } catch { refused = true; }
  assert(refused, 'wrong audio (other length) refused');
  let threw = false;
  try { parseTagObject(new TextEncoder().encode('{"v":1}\nxx')); } catch { threw = true; }
  assert(threw, 'malformed tag object refused');
}

// duplicates: a copy of the MP3 with different tags has the same audio sha and a different tag object
{
  await writeTags(f('dup.mp3'), { note: 'a different made-up note', names: { title: 'Dup', artist: 'Someone Else' } });
  const a = (await layoutOf(f('t.mp3'))) as Split, b = (await layoutOf(f('dup.mp3'))) as Split;
  const sa = await hashSpan(f('t.mp3'), a.audioStart, a.audioLength), sb = await hashSpan(f('dup.mp3'), b.audioStart, b.audioLength);
  assert(sa === sb, 'duplicates share the audio hash');
  assert(sha256(await tagObject(f('t.mp3'), a, sa)) !== sha256(await tagObject(f('dup.mp3'), b, sb)), 'duplicates have different tag objects');
}

function u32le(n: number) { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b; }
function u32be(n: number) { const b = Buffer.alloc(4); b.writeUInt32BE(n >>> 0); return b; }

// hashLayout: one read gives the audio hash and the whole file's hash, for every format.
for (const name of ['t.mp3', 't.flac', 'fast.m4a', 'late.m4a', 't.aiff', 't.wav', 'ape.mp3', 'plain.mp3']) {
  const p = f(name);
  const l = await layoutOf(p);
  const h = await hashLayout(p, l);
  const whole = createHash('sha256').update(readFileSync(p)).digest('hex');
  assert(h.fileSha256 === whole, `${name}: hashLayout's file hash is the whole file's sha256`);
  if (l.kind === 'split') assert(h.audioSha256 === (await hashSpan(p, l.audioStart, l.audioLength)), `${name}: hashLayout's audio hash agrees with hashSpan`);
  else assert(h.audioSha256 === null, `${name}: a whole layout has no audio hash`);
}

console.log(`OK verify-cloud-backup-split (${basename(tmp)})`);
