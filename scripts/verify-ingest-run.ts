/**
 * End-to-end drop folder: a file lands in the inbox, settles, is moved into the
 * library tree, and comes back out of the scan as a track the DB can collate.
 *
 * Runs against temp directories only — it never touches the real inbox, the
 * real library tree, or the real database.
 */
import { Database } from 'bun:sqlite';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runMigrations } from '../src/lib/server/db/migrate';
import { collate } from '../src/lib/server/library/collate';
import { listAudioFiles, runInboxIngest, settleState } from '../src/lib/server/sources/local/ingest';
import { buildLocalResult } from '../src/lib/server/sources/local/localResult';
import { readTags } from '../src/lib/server/library/tags';
import { releaseIdForTags } from '../src/lib/server/sources/local/sync';

function fail(msg: string): never {
  console.error(`FAIL: ${msg}`);
  process.exit(1);
}
function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) fail(msg);
}

const root = mkdtempSync(join(tmpdir(), 'booth-ingest-'));
const inbox = join(root, 'inbox');
const library = join(root, 'library');

/** A valid, tagless WAV of `ms` silence — enough for the parser, no tags. */
function writeWav(path: string, ms = 200): void {
  const rate = 44100;
  const samples = Math.round((rate * ms) / 1000);
  const dataBytes = samples * 2;
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(rate, 24);
  buf.writeUInt32LE(rate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataBytes, 40);
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, buf);
}

// --- Nothing in the inbox is not an error --------------------------
// Every pass reads the clock once; make each one a full settle window after the last.
let clock = 0;
settleState.now = () => (clock += 3000);
const empty = await runInboxIngest(inbox, library);
assert(empty.ingested === 0 && empty.waiting === 0, 'an empty inbox does nothing');
assert(existsSync(inbox), 'the inbox is created so there is somewhere to drop files');

// --- A new file waits one pass before being taken ------------------
const dropped = join(inbox, 'Some Download.wav');
writeWav(dropped);
const firstPass = await runInboxIngest(inbox, library);
assert(firstPass.ingested === 0, 'a file is not taken the moment it appears');
assert(firstPass.waiting === 1, `it is reported as waiting, got ${firstPass.waiting}`);
assert(existsSync(dropped), 'and it is still sitting in the inbox');

const secondPass = await runInboxIngest(inbox, library);
assert(secondPass.ingested === 1, `settled file is ingested, got ${secondPass.ingested}`);
assert(secondPass.failed.length === 0, `no failures: ${JSON.stringify(secondPass.failed)}`);
assert(!existsSync(dropped), 'the inbox is emptied, not copied from');

// Tagless file falls back to the filename, under Unknown Artist/Unknown Album.
const landed = listAudioFiles(library);
assert(landed.length === 1, `one file in the library, got ${landed.length}`);
assert(
  landed[0] === join(library, 'Unknown Artist', 'Unknown Album', 'Some Download.wav'),
  `fallback naming, got ${landed[0]}`,
);

// --- A file still growing is left alone ----------------------------
const growing = join(inbox, 'Growing.wav');
writeWav(growing, 200);
await runInboxIngest(inbox, library); // first sighting
writeWav(growing, 400); // still being written
const midCopy = await runInboxIngest(inbox, library);
assert(midCopy.ingested === 0, 'a file that changed size is not ingested');
assert(existsSync(growing), 'it stays in the inbox');
const settled = await runInboxIngest(inbox, library);
assert(settled.ingested === 1, 'once it stops growing it goes in');

// --- Two files that would land on the same name both survive -------
writeWav(join(inbox, 'Some Download.wav'));
await runInboxIngest(inbox, library);
await runInboxIngest(inbox, library);
const afterCollision = listAudioFiles(library).filter((p) => p.includes('Some Download'));
assert(afterCollision.length === 2, `both copies kept, got ${afterCollision.length}`);
assert(
  afterCollision.some((p) => p.endsWith('Some Download (2).wav')),
  `the second is renamed, got ${JSON.stringify(afterCollision)}`,
);

// --- Non-audio is ignored entirely ---------------------------------
writeFileSync(join(inbox, 'cover.jpg'), 'not audio');
writeFileSync(join(inbox, 'notes.txt'), 'not audio');
writeFileSync(join(inbox, 'half.wav.part'), 'still downloading');
const withJunk = await runInboxIngest(inbox, library);
await runInboxIngest(inbox, library);
assert(withJunk.ingested === 0 && withJunk.waiting === 0, 'sidecar files are not seen at all');
assert(existsSync(join(inbox, 'cover.jpg')), 'and are left where they are');

// --- The tree reads back as collatable tracks ----------------------
const db = new Database(':memory:');
runMigrations(db);
const scan = () =>
  buildLocalResult(db, { catalogs: [], boothFiles: listAudioFiles(library), groupIdFor: releaseIdForTags }, {
    // Untagged WAV fixtures carry no audio worth hashing apart, and ffmpeg may
    // be absent on CI; a path hash keeps them distinct and the test portable.
    fingerprint: async (path) => Bun.hash(path).toString(16),
    readTags,
  });
const scanned = await scan();
assert(scanned.tracks.length === 3, `three ingested tracks, got ${scanned.tracks.length}`);
assert(
  scanned.tracks.every((t) => t.filePath && t.durableId && t.externalId !== t.filePath),
  'an ingested track is identified by its file-list id, not its path',
);
assert(
  scanned.tracks.every((t) => (t.facets as any)?.origin === 'download'),
  'every ingested track is marked as a download, distinct from a vinyl rip',
);

// --- Acquisition date is witnessed, and holds still -----------------
// Date-added is the library's default sort, so a dropped file with no date
// sorts as though it has no age — and a date recomputed on every scan would
// leave it permanently "just added".
for (const t of scanned.tracks) {
  const f = t.facets as any;
  assert(typeof f.dateAdded === 'string', `every ingested track carries a date: ${t.title}`);
  assert(!Number.isNaN(Date.parse(f.dateAdded)), `the date parses: ${f.dateAdded}`);
  assert(f.dateAddedOrigin === 'witnessed', `marked witnessed, got ${f.dateAddedOrigin}`);
  // Nothing reported a date for these — that absence is what distinguishes a
  // witnessed date from one grafted on from the old library.
  assert(f.dateAddedReported === undefined, 'no reported date is invented');
}
const datesFirst = scanned.tracks.map((t) => (t.facets as any).dateAdded);
// Space the scans out. Back to back they land in the same millisecond, and a
// date stamped with the clock on every scan then looks identical to one read
// off the file — which is exactly the bug this assertion exists to catch.
await new Promise((r) => setTimeout(r, 25));
const rescanned = await scan();
const datesAgain = rescanned.tracks.map((t) => (t.facets as any).dateAdded);
assert(
  JSON.stringify(datesFirst) === JSON.stringify(datesAgain),
  'the date is stable across scans, not re-stamped each sync',
);
assert(
  JSON.stringify(scanned.tracks.map((t) => t.externalId)) === JSON.stringify(rescanned.tracks.map((t) => t.externalId)),
  'file ids are stable across scans',
);

const first = collate(db, 'local', scanned);
assert(first.tracksUpserted === 3, `collate takes them, got ${first.tracksUpserted}`);
const playable = db
  .prepare(`SELECT COUNT(*) AS n FROM match_key WHERE entity_kind='track' AND key_type='file_path'`)
  .get() as { n: number };
assert(playable.n === 3, `each gets a file_path key so it can play, got ${playable.n}`);

// --- Re-running changes nothing ------------------------------------
const again = collate(db, 'local', await scan());
assert(again.tracksDeleted === 0, 'a second pass deletes nothing');
const total = db.prepare('SELECT COUNT(*) AS n FROM track').get() as { n: number };
assert(total.n === 3, `no duplicates on re-sync, got ${total.n}`);

// --- Deleting the file removes the track ---------------------------
// Unchanged in this step: replaced by a "missing file" finding in step 2.
rmSync(scanned.tracks[0].filePath!);
const pruned = collate(db, 'local', await scan());
assert(pruned.tracksDeleted === 1, `deleted file prunes its track, got ${pruned.tracksDeleted}`);

// --- 6b (BOO-77): tags on arrival, nothing filed twice ----------------------
{
  const { audioFingerprint } = await import('../src/lib/server/library/fingerprint');
  const { writeTags } = await import('../src/lib/server/library/tag_writer');
  const { ingestedFromFiles } = await import('../src/lib/server/sources/local/ingest');
  const inbox2 = join(root, 'inbox2');
  const library2 = join(root, 'library2');
  mkdirSync(inbox2, { recursive: true });
  const tone = async (path: string, freq: number) => {
    const proc = Bun.spawn(['ffmpeg', '-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', `sine=frequency=${freq}:duration=1`, '-c:a', 'libmp3lame', '-metadata', 'title=Dropped', '-metadata', 'artist=Dropper', '-metadata', 'album=Drops', path], { stderr: 'pipe' });
    if ((await proc.exited) !== 0) throw new Error(await new Response(proc.stderr).text());
  };
  const have = new Set<string>();
  const deps = { fingerprint: audioFingerprint, writeTags, known: (fp: string) => have.has(fp) };
  const pass = () => runInboxIngest(inbox2, library2, deps);

  // 1. A dropped file is filed with Booth's tags written.
  await tone(join(inbox2, 'drop.mp3'), 440);
  await pass(); // first sighting
  const first = await pass();
  const filed = listAudioFiles(library2);
  assert(first.ingested === 1 && filed.length === 1, `filed, got ${JSON.stringify(first)} ${filed}`);
  const tags = await readTags(filed[0]);
  assert(tags.booth.DATE_ADDED && tags.booth.ORIGIN === 'download' && tags.booth.DATE_ADDED_ORIGIN === 'witnessed', `Booth's tags written on arrival, got ${JSON.stringify(tags.booth)}`);
  assert(tags.booth.FINGERPRINT === (await audioFingerprint(filed[0])), 'its fingerprint is in the file');
  have.add(await audioFingerprint(filed[0]));

  // 2. The same audio dropped again under another name isn't filed twice: it waits in "Already in Booth".
  await tone(join(inbox2, 'again.mp3'), 440);
  await pass();
  const second = await pass();
  assert(second.alreadyHave === 1 && second.ingested === 0, `skipped as already in Booth, got ${JSON.stringify(second)}`);
  assert(JSON.stringify(second.alreadyHaveNames) === JSON.stringify(['again.mp3']), `the parked file is named, got ${JSON.stringify(second.alreadyHaveNames)}`);
  assert(existsSync(join(inbox2, 'Already in Booth', 'again.mp3')), 'moved to the drop folder’s “Already in Booth” folder, not deleted');
  assert(listAudioFiles(library2).length === 1, 'no second copy in the library');

  // 3. A later pass leaves the "Already in Booth" folder alone.
  await pass();
  const third = await pass();
  assert(third.ingested === 0 && third.alreadyHave === 0 && existsSync(join(inbox2, 'Already in Booth', 'again.mp3')), `left alone, got ${JSON.stringify(third)}`);

  // 5. A drop's own comment (Bandcamp's "Visit …") is kept in a Booth field on arrival, and the
  //    "from Bandcamp" line reads it even after a note takes the comment field.
  {
    const p = join(inbox2, 'bc.mp3');
    const proc = Bun.spawn(['ffmpeg', '-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=660:duration=1', '-c:a', 'libmp3lame', '-metadata', 'title=BC', '-metadata', 'artist=Seller', p], { stderr: 'pipe' });
    if ((await proc.exited) !== 0) throw new Error(await new Response(proc.stderr).text());
    await writeTags(p, { restoreComment: 'Visit https://seller.bandcamp.com' }); // a standard comment, as Bandcamp writes it
    await pass(); await pass();
    const bc = listAudioFiles(library2).find((f) => f.includes('BC'))!;
    const t = await readTags(bc);
    assert(t.booth.ORIGINAL_COMMENT === 'Visit https://seller.bandcamp.com', `the drop's comment kept on arrival, got ${JSON.stringify(t.booth)}`);
    const noted = { ...t, comment: 'my note' };
    const built = ingestedFromFiles([{ id: 'b', path: bc, present: true, excluded: false, ownership: 'booth', tags: noted }] as never, releaseIdForTags);
    assert(built.tracks[0].facets?.bandcampHost === 'seller.bandcamp.com', `the Bandcamp line survives a note, got ${JSON.stringify(built.tracks[0].facets)}`);
  }

  // 4. The date in the file wins over the file system's.
  const rows = [{ id: 'x', path: filed[0], present: true, excluded: false, ownership: 'booth', tags: { ...tags, booth: { ...tags.booth, DATE_ADDED: '2020-01-01T00:00:00.000Z' } } }];
  const built = ingestedFromFiles(rows as never, releaseIdForTags);
  assert(built.tracks[0].facets?.dateAdded === '2020-01-01T00:00:00.000Z', `the tag's date wins, got ${JSON.stringify(built.tracks[0].facets)}`);
  console.log('ok tags on arrival, nothing filed twice');
}

// --- What a drop brought in is grouped by album ------------------------------
{
  const inbox3 = join(root, 'inbox3');
  const library3 = join(root, 'library3');
  mkdirSync(inbox3, { recursive: true });
  const tagged = async (name: string, tags: Record<string, string>, freq: number) => {
    const meta = Object.entries(tags).flatMap(([k, v]) => ['-metadata', `${k}=${v}`]);
    const proc = Bun.spawn(['ffmpeg', '-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', `sine=frequency=${freq}:duration=1`, '-c:a', 'libmp3lame', ...meta, join(inbox3, name)], { stderr: 'pipe' });
    if ((await proc.exited) !== 0) throw new Error(await new Response(proc.stderr).text());
  };
  await tagged('a1.mp3', { title: 'One', artist: 'Album Artist', album: 'The Album' }, 300);
  await tagged('a2.mp3', { title: 'Two', artist: 'Album Artist', album: 'The Album' }, 350);
  await tagged('z.mp3', { title: 'Lonely', artist: 'Solo Artist' }, 400);
  await runInboxIngest(inbox3, library3);
  const done = await runInboxIngest(inbox3, library3);
  assert(done.ingested === 3, `three filed, got ${done.ingested}`);
  assert(
    JSON.stringify(done.added) === JSON.stringify([{ artist: 'Album Artist', album: 'The Album', tracks: 2 }, { artist: 'Solo Artist – Lonely', album: null, tracks: 1 }]),
    `grouped by album with the single apart, got ${JSON.stringify(done.added)}`,
  );
  console.log('ok what came in');
}

rmSync(root, { recursive: true, force: true });
console.log('OK: ingest run');
