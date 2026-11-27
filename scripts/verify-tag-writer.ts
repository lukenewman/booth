/**
 * verify-tag-writer.ts — writing Booth's facts into a file without touching its audio.
 *
 * The safety property slice 3 depends on: a tagged file must carry the same
 * audio as its source, byte for byte in the coded stream. The writer asserts it
 * and this pins the assertion down, along with the round trip through the
 * slice-1 reader on both container formats.
 *
 * Run: bun verify scripts/verify-tag-writer.ts
 */
import { existsSync, mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writeTags, TagWriteError } from '../src/lib/server/library/tag_writer';
import { audioFingerprint } from '../src/lib/server/library/fingerprint';
import { readTags } from '../src/lib/server/library/tags';
import { hasFfmpeg } from '../src/lib/server/analysis/decode';
import { tagDifferences } from '../src/lib/server/takeover/rebuild';

let failures = 0;
function check(label: string, actual: unknown, expected: unknown) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failures++;
  console.log(
    `${ok ? '✓' : '✗'} ${label}` +
      (ok ? '' : `\n    expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`),
  );
}

if (!(await hasFfmpeg())) {
  console.error('ffmpeg not on PATH — install it (brew install ffmpeg)');
  process.exit(1);
}

const tmp = mkdtempSync(join(tmpdir(), 'booth-writer-'));

async function tone(name: string, codec: string): Promise<string> {
  const path = join(tmp, name);
  const proc = Bun.spawn(
    ['ffmpeg', '-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2',
     '-c:a', codec, '-metadata', 'title=Original Title', '-metadata', 'artist=Original Artist', path],
    { stdout: 'ignore', stderr: 'pipe' },
  );
  if ((await proc.exited) !== 0) throw new Error(await new Response(proc.stderr).text());
  return path;
}

const FACTS = {
  dateAdded: '2020-10-05T18:22:00Z',
  dateAddedOrigin: 'recovered',
  starred: true,
  note: 'peak time',
  bpm: 124,
  fingerprint: 'placeholder',
  // The deck field: JSON with quotes, which MP4 custom fields have dropped things on before.
  deck: '{"v":1,"g":[12450,123.457,3,"e","b"],"c":[[0,1000,"In \\"quotes\\"","305aff"],[-1,64000,"",""]]}',
};

for (const [label, codec, ext] of [['mp3', 'libmp3lame', 'mp3'], ['m4a', 'aac', 'm4a']] as const) {
  const src = await tone(`s.${ext}`, codec);
  const before = await audioFingerprint(src);
  const srcMtimeBefore = statSync(src).mtimeMs;
  const dest = join(tmp, `d.${ext}`);

  const returned = await writeTags(src, FACTS, dest);

  // The guarantee the migration rests on: writing to a destination leaves the
  // source completely alone, so a bad write is a copy to discard rather than
  // damage to an irreplaceable original. `applyTags` rewrites whatever path it
  // is handed, so this used to tag the source as well — invisibly, because
  // every other assertion here only ever looked at the destination.
  check(`${label}: source file is not rewritten`, statSync(src).mtimeMs, srcMtimeBefore);
  const sourceAfter = await readTags(src);
  check(`${label}: source gains no Booth fields`, Object.keys(sourceAfter.booth).length, 0);
  check(`${label}: source gains no rating`, sourceAfter.rating, undefined);
  check(`${label}: source keeps its own comment`, sourceAfter.comment, undefined);
  check(`${label}: audio is untouched`, await audioFingerprint(dest), before);
  check(`${label}: returns the written file's fingerprint`, returned, before);

  const back = await readTags(dest);
  check(`${label}: acquisition date round-trips`, back.booth.DATE_ADDED, '2020-10-05T18:22:00Z');
  check(`${label}: date provenance round-trips`, back.booth.DATE_ADDED_ORIGIN, 'recovered');
  check(`${label}: star round-trips as a Booth field`, back.booth.STARRED, '1');
  check(`${label}: note lands in the standard comment`, back.comment, 'peak time');
  check(`${label}: tempo lands in the standard field`, back.bpm, 124);
  check(`${label}: deck field round-trips`, back.booth.DECK, FACTS.deck);
  check(`${label}: existing tags are preserved`, back.title, 'Original Title');
}

// Takeover writes the names Booth shows into the copy's standard tags.
const NAMES = { title: 'Booth Title', artist: 'Booth Artist', album: 'Booth Album', albumArtist: 'Booth Album Artist', year: 1997, trackNumber: 4 };
for (const [label, codec, ext] of [['mp3', 'libmp3lame', 'mp3'], ['m4a', 'aac', 'm4a']] as const) {
  const src = await tone(`n.${ext}`, codec);
  const dest = join(tmp, `nd.${ext}`);
  await writeTags(src, { names: NAMES }, dest);
  const back = await readTags(dest);
  check(`${label}: names round-trip`, [back.title, back.artist, back.album, back.albumArtist, back.year, back.trackNumber], Object.values(NAMES));
  check(`${label}: source keeps its own names`, (await readTags(src)).title, 'Original Title');
}

// The standard rating is the rekordbox-visible carrier, and only MP3 gets it.
const mp3Rating = (await readTags(join(tmp, 'd.mp3'))).rating;
check('mp3: a star writes full marks to the standard rating', mp3Rating, 100);

// Writing in place is the same operation with the destination defaulted.
const inPlace = await tone('inplace.mp3', 'libmp3lame');
const inPlaceBefore = await audioFingerprint(inPlace);
await writeTags(inPlace, { dateAdded: '2019-01-01T00:00:00Z' });
check('in-place write leaves audio alone', await audioFingerprint(inPlace), inPlaceBefore);
check('in-place write applied the tag', (await readTags(inPlace)).booth.DATE_ADDED, '2019-01-01T00:00:00Z');

// No temp files may survive a successful write.
const strays = readdirSync(tmp).filter((f) => f.includes('booth-tmp'));
check('no temp files left behind', strays, []);

let errored: unknown = null;
try {
  await writeTags(join(tmp, 'missing.mp3'), FACTS);
} catch (e) {
  errored = e;
}
check('a missing source throws TagWriteError', errored instanceof TagWriteError, true);
check('...and writes no destination', existsSync(join(tmp, 'missing.mp3')), false);

// --- 6b: clearing what's gone (2026-11-15) ------------------------------------
for (const [name, codec] of [['clear.mp3', 'libmp3lame'], ['clear.m4a', 'aac'], ['clear.flac', 'flac']] as const) {
  const path = await tone(name, codec);
  await writeTags(path, { starred: true, vetted: true, note: 'warm-up', releaseKey: 'itunes-album:abc', restoreComment: 'https://x.bandcamp.com' });
  let t = await readTags(path);
  check(`${name}: starred, vetted, note and release key written`, [t.booth.STARRED, t.booth.VETTED, t.comment, t.booth.RELEASE_KEY], ['1', '1', 'warm-up', 'itunes-album:abc']);
  await writeTags(path, { starred: false, vetted: false, releaseKey: 'itunes-album:abc', restoreComment: 'https://x.bandcamp.com' });
  t = await readTags(path);
  check(`${name}: un-starred and un-vetted are gone`, [t.booth.STARRED ?? null, t.booth.VETTED ?? null], [null, null]);
  check(`${name}: a cleared note gives the original's comment back`, t.comment, 'https://x.bandcamp.com');
  check(`${name}: rating cleared`, t.rating ?? 0, 0);
  check(`${name}: release key kept`, t.booth.RELEASE_KEY, 'itunes-album:abc');
  await writeTags(path, { starred: false });
  t = await readTags(path);
  check(`${name}: no note and nothing to restore: no comment`, t.comment ?? null, null);
}
// A fractional tempo (rekordbox's) is written rounded: the tempo field holds whole numbers, and a
// truncated 122.6 would read back as 122 where Booth expects 123.
{
  const path = await tone('frac.mp3', 'libmp3lame');
  await writeTags(path, { bpm: 122.6 });
  check('a fractional tempo is written rounded', (await readTags(path)).bpm, 123);
}
// A whole-state write (one that states the star) removes the Booth fields Booth no longer
// knows: a copy once wrongly labelled a download must lose the label, or the startup check
// finds it out of date at every start and rewrites it without ever fixing it (2026-11-18).
// Every field the check compares has to be removable this way.
{
  const path = await tone('forget.mp3', 'libmp3lame');
  await writeTags(path, { starred: true, origin: 'download', dateAdded: '2021-01-01T00:00:00Z', dateAddedReported: '2021-01-01T00:00:00Z', dateAddedOrigin: 'reported', discogsReleaseId: '123', releaseKey: 'itunes-album:abc' });
  const facts = { starred: true, releaseKey: 'itunes-album:abc' };
  await writeTags(path, facts);
  const t = await readTags(path);
  check('a whole-state write removes an origin, dates and Discogs link Booth no longer knows', [t.booth.ORIGIN, t.booth.DATE_ADDED, t.booth.DATE_ADDED_REPORTED, t.booth.DATE_ADDED_ORIGIN, t.booth.DISCOGS_RELEASE_ID].map((v) => v ?? null), [null, null, null, null, null]);
  check('...and the file then agrees with Booth', tagDifferences(facts, t), []);
  await writeTags(path, { dateAdded: '2022-02-02T00:00:00Z' });
  check('a write that says nothing about the star leaves other fields alone', (await readTags(path)).booth.RELEASE_KEY, 'itunes-album:abc');
}
// A write that says nothing about the star (the drop folder) leaves a file's own rating alone.
{
  const path = await tone('keep-rating.mp3', 'libmp3lame');
  await writeTags(path, { starred: true });
  await writeTags(path, { dateAdded: '2021-01-01T00:00:00Z' });
  check('a write without a star leaves the rating', (await readTags(path)).rating, 100);
}

rmSync(tmp, { recursive: true, force: true });
console.log(failures === 0 ? '\nall checks passed' : `\n${failures} check(s) failed`);
process.exit(failures === 0 ? 0 : 1);
