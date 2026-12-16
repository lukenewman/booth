/**
 * iTunes entries pointing into the Trash (BOO-264). iTunes can list one song
 * twice: once at a file in the Trash, once at a good copy. Load-bearing claims:
 *  - the Trash entry is left out when the same song (name, artist, size and
 *    length) is also listed outside the Trash: no track, no finding, also not
 *    under "left as they are", and no empty release;
 *  - stars, notes, tapped BPM and playlist entries on it end up on the good
 *    copy, whether the two had a track each, shared one, the good copy is only
 *    listed now, or iTunes itself moved the entry into the Trash;
 *  - a Trash entry stays as it was when it's the only one, when size, length
 *    or artist differ or the size isn't known, when every other entry is in
 *    the Trash too, when the user removed the good copy from Booth, and when
 *    Booth manages a copy of it or the user located it elsewhere;
 *  - with the good copy no longer listed, the Trash entry is back;
 *  - an imported playlist listing the Trash entry gets the good copy;
 *  - all of it holds for a picked export and for the library read live.
 * Real sync against a throwaway database and made-up files in a temp folder;
 * the live read runs a stand-in helper. Needs ffmpeg.
 *
 * Run: bun verify scripts/verify-trash-entries.ts
 */
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const tmp = mkdtempSync(join(tmpdir(), 'booth-trash-entries-'));
process.env.BOOTH_DB_PATH = join(tmp, 'data', 'test.db');
process.env.BOOTH_LIBRARY_PATH = join(tmp, 'Booth');
process.env.BOOTH_INBOX_PATH = join(tmp, 'Inbox');
process.env.BOOTH_ARTWORK_PATH = join(tmp, 'artwork');
process.env.BOOTH_KEPT_ORIGINALS_PATH = join(tmp, 'kept');
process.env.BOOTH_SETTINGS_PATH = join(tmp, 'settings.env');
process.env.BOOTH_MUSIC_HELPER = join(tmp, 'helper');
process.env.ITUNES_XML_PATH = join(tmp, 'Library.xml');
delete process.env.REKORDBOX_XML_PATH;
delete process.env.BANDCAMP_USERNAME;
mkdirSync(join(tmp, 'data'));

const { getDb } = await import('../src/lib/server/db');
const { setEnv } = await import('../src/lib/server/env');
const { collate } = await import('../src/lib/server/library/collate');
const { relinkMissing } = await import('../src/lib/server/library/relink');
const { refreshFindings, listOpenFindings, listLeftMissing, settleFinding } = await import('../src/lib/server/library/findings');
const { createPlaylist, addTrack } = await import('../src/lib/server/library/playlists');
const { importPlaylists, musicTrackFor } = await import('../src/lib/server/library/playlistImport');
const { readMusicPlaylists } = await import('../src/lib/server/sources/local/musicPlaylists');
const { liveSnapshotPath } = await import('../src/lib/server/sources/local/music_live');
const { syncITunesLibrary } = await import('../src/lib/server/sources/local/sync');

let failures = 0;
function check(label: string, ok: unknown, detail: unknown = '') {
  if (!ok) failures++;
  console.log(`${ok ? '✓' : '✗'} ${label}${ok || detail === '' ? '' : `\n    ${JSON.stringify(detail)}`}`);
}

interface Entry { pid: string; name: string; at: string; artist?: string; album?: string; no?: number; size?: number; ms?: number }
/** Persistent ids are hex, and the other-library guard only counts those. */
const hex = (pid: string) => Buffer.from(pid).toString('hex').toUpperCase().padStart(16, '0');
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
const url = (rel: string) => 'file://' + encodeURI(join(tmp, rel));
function libraryXml(entries: Entry[], opts: { sizes: boolean }, lists: { id: string; name: string; pids: string[] }[] = []): string {
  const idOf = new Map(entries.map((e, i) => [e.pid, i + 1]));
  const tracks = entries.map((e, i) => `<key>${i + 1}</key><dict><key>Track ID</key><integer>${i + 1}</integer>
<key>Persistent ID</key><string>${hex(e.pid)}</string><key>Name</key><string>${esc(e.name)}</string><key>Artist</key><string>${e.artist ?? 'Made Up'}</string>
${e.album ? `<key>Album</key><string>${e.album}</string>` : ''}${e.no ? `<key>Track Number</key><integer>${e.no}</integer>` : ''}
${opts.sizes ? `<key>Size</key><integer>${e.size ?? 5000}</integer>` : ''}<key>Total Time</key><integer>${e.ms ?? 200000}</integer>
<key>Location</key><string>${url(e.at)}</string></dict>`).join('\n');
  const playlists = lists.map((l) => `<dict><key>Name</key><string>${l.name}</string><key>Playlist Persistent ID</key><string>${l.id}</string>
<key>Playlist Items</key><array>${l.pids.map((p) => `<dict><key>Track ID</key><integer>${idOf.get(p)}</integer></dict>`).join('')}</array></dict>`).join('');
  return `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>Tracks</key><dict>${tracks}</dict><key>Playlists</key><array>${playlists}</array></dict></plist>`;
}

let freq = 200;
function audio(rel: string) {
  const path = join(tmp, rel);
  mkdirSync(dirname(path), { recursive: true });
  const r = Bun.spawnSync(['ffmpeg', '-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', `sine=frequency=${(freq += 50)}:duration=1`, path]);
  if (r.exitCode !== 0) throw new Error(r.stderr.toString());
}

try {
  const db = getDb();
  const sync = async () => {
    const r = await syncITunesLibrary();
    const c = collate(db, 'local', r);
    refreshFindings(db, null, r.fileIds!, { leaveAlone: r.offlineFileIds });
    relinkMissing(db);
    return c;
  };
  const write = (entries: Entry[], sizes = true) => writeFileSync(join(tmp, 'Library.xml'), libraryXml(entries, { sizes }));
  type Row = { id: string; starred_at: string | null; note: string | null; tapped_bpm: number | null; title: string };
  /** The track whose own link is the file at `rel`. */
  const trackAt = (rel: string) => db.prepare(
    `SELECT t.* FROM track t JOIN source_link sl ON sl.entity_kind = 'track' AND sl.source = 'local' AND sl.entity_id = t.id
       JOIN audio_file f ON f.id = sl.external_id WHERE f.path = ?`).get(join(tmp, rel)) as Row | null;
  const entries = (pl: string) => (db.prepare(`SELECT track_id FROM playlist_track WHERE playlist_id = ?`).all(pl) as { track_id: string | null }[]).map((r) => r.track_id);
  const missingAt = (rel: string) => listOpenFindings(db).find((f) => f.kind === 'missing' && f.files[0]?.path === join(tmp, rel));
  const star = (rel: string, note: string) => {
    const t = trackAt(rel);
    if (!t) throw new Error(`scenario: no track at ${rel}`);
    db.prepare(`UPDATE track SET starred_at = '2026-01-01', note = ?, tapped_bpm = 121 WHERE id = ?`).run(note, t.id);
    const pl = createPlaylist(db, note);
    addTrack(db, pl.id, t.id);
    return { pl: pl.id, track: t.id };
  };

  for (const f of ['apart', 'shared', 'late', 'moved-old', 'left', 'forgot', 'size', 'length', 'artist', 'volume', 'managed', 'located']) audio(`Music/${f}.mp3`);
  audio('.Trash/shared.mp3'); // one Trash file that can still be read
  audio('elsewhere/located.mp3');

  const apartTrash: Entry = { pid: 'A1', name: 'Apart', at: '.Trash/apart.mp3', album: 'Only In Trash', no: 1 };
  const apartGood: Entry = { pid: 'A2', name: 'Apart', at: 'Music/apart.mp3', album: 'Good Album', no: 1 };
  const before: Entry[] = [
    apartTrash, apartGood,
    { pid: 'B1', name: 'Shared', at: '.Trash/shared.mp3', album: 'Same Album', no: 2 },
    { pid: 'B2', name: 'Shared', at: 'Music/shared.mp3', album: 'Same Album', no: 2 },
    { pid: 'C1', name: 'Late', at: '.Trash/late.mp3', album: 'Late Album', no: 3 },
    { pid: 'M1', name: 'Moved', at: 'Music/moved-old.mp3', album: 'Moved Album', no: 4 },
    { pid: 'L1', name: 'Left', at: '.Trash/left.mp3' }, { pid: 'L2', name: 'Left', at: 'Music/left.mp3', album: 'Left Album', no: 1 },
    { pid: 'V1', name: 'Volume', at: 'Drive/.Trashes/501/volume.mp3' }, { pid: 'V2', name: 'Volume', at: 'Music/volume.mp3', album: 'Volume Album', no: 1 },
    { pid: 'D1', name: 'Only', at: '.Trash/only.mp3' },
    { pid: 'T1', name: 'Both Trashed', at: '.Trash/t1.mp3' }, { pid: 'T2', name: 'Both Trashed', at: '.Trash/t2.mp3' },
    { pid: 'S1', name: 'Size', at: '.Trash/size.mp3', size: 1 }, { pid: 'S2', name: 'Size', at: 'Music/size.mp3', album: 'Size Album' },
    { pid: 'E1', name: 'Length', at: '.Trash/length.mp3', ms: 1 }, { pid: 'E2', name: 'Length', at: 'Music/length.mp3', album: 'Length Album' },
    { pid: 'R1', name: 'Artist', at: '.Trash/artist.mp3', artist: 'Someone Else' }, { pid: 'R2', name: 'Artist', at: 'Music/artist.mp3', album: 'Artist Album' },
    { pid: 'F1', name: 'Forgot', at: '.Trash/forgot.mp3' }, { pid: 'F2', name: 'Forgot', at: 'Music/forgot.mp3', album: 'Forgot Album' },
    { pid: 'G1', name: 'Managed', at: '.Trash/managed.mp3' }, { pid: 'G2', name: 'Managed', at: 'Music/managed.mp3', album: 'Managed Album' },
    { pid: 'O1', name: 'Located', at: '.Trash/located.mp3' }, { pid: 'O2', name: 'Located', at: 'Music/located.mp3', album: 'Located Album' },
  ];

  // --- The library as Booth had it: no sizes known, so every entry is its own.
  write(before, false);
  await sync();
  check('without sizes nothing is left out, and Trash files are flagged', missingAt('.Trash/apart.mp3') && missingAt('.Trash/only.mp3'));
  const apart = star('.Trash/apart.mp3', 'trash note');
  db.prepare(`UPDATE track SET note = 'good note' WHERE id = ?`).run(trackAt('Music/apart.mp3')!.id);
  const both = createPlaylist(db, 'both').id;
  addTrack(db, both, apart.track); addTrack(db, both, trackAt('Music/apart.mp3')!.id);
  const shared = star('.Trash/shared.mp3', 'shared note');
  check('scenario: the good copy on the same album position has no track of its own', !trackAt('Music/shared.mp3'));
  const late = star('.Trash/late.mp3', 'late note');
  const moved = star('Music/moved-old.mp3', 'moved note');
  const only = star('.Trash/only.mp3', 'only note');
  const managed = star('.Trash/managed.mp3', 'managed note');
  settleFinding(db, missingAt('.Trash/left.mp3')!.id, { type: 'leave' });
  check('scenario: a Trash file left as it is', listLeftMissing(db).length === 1);
  db.prepare(`UPDATE audio_file SET excluded = 1 WHERE path = ?`).run(join(tmp, 'Music/forgot.mp3'));
  // Booth's own copy of a trashed original, as a takeover leaves it.
  audio('Booth/managed.mp3');
  const originalId = (db.prepare(`SELECT id FROM audio_file WHERE path = ?`).get(join(tmp, '.Trash/managed.mp3')) as { id: string }).id;
  db.prepare(`INSERT INTO audio_file (id, path, ownership, present, copy_of) VALUES ('COPY', ?, 'booth', 1, ?)`).run(join(tmp, 'Booth/managed.mp3'), originalId);
  db.prepare(`UPDATE source_link SET external_id = 'COPY' WHERE external_id = ?`).run(originalId);
  // A Trash file the user pointed Booth at elsewhere.
  const locatedId = (db.prepare(`SELECT id FROM audio_file WHERE path = ?`).get(join(tmp, '.Trash/located.mp3')) as { id: string }).id;
  db.prepare(`UPDATE audio_file SET path = ? WHERE id = ?`).run(join(tmp, 'elsewhere/located.mp3'), locatedId);
  db.prepare(`INSERT INTO located_file (from_path, to_path, file_id) VALUES (?, ?, ?)`).run(join(tmp, '.Trash/located.mp3'), join(tmp, 'elsewhere/located.mp3'), locatedId);

  // --- The same library with sizes, a good copy of Late, and Moved trashed and added again.
  const after: Entry[] = [
    ...before.map((e) => (e.pid === 'M1' ? { ...e, at: '.Trash/moved.mp3' } : e)),
    { pid: 'C2', name: 'Late', at: 'Music/late.mp3', album: 'Late Again', no: 7 },
    { pid: 'M2', name: 'Moved', at: 'Music/moved-new.mp3', album: 'Moved Again', no: 8 },
  ];
  audio('Music/moved-new.mp3');
  rmSync(join(tmp, 'Music/moved-old.mp3'));
  write(after);
  await sync();

  const gone = ['.Trash/apart.mp3', '.Trash/shared.mp3', '.Trash/late.mp3', '.Trash/moved.mp3', 'Music/moved-old.mp3', '.Trash/left.mp3', 'Drive/.Trashes/501/volume.mp3'];
  check('a Trash entry with a good copy has no track', gone.every((g) => !trackAt(g)), gone.filter((g) => trackAt(g)));
  check('and no open finding', gone.every((g) => !missingAt(g)), gone.filter((g) => missingAt(g)));
  check('and isn’t kept under "left as they are"', listLeftMissing(db).length === 0);
  check('its album doesn’t stay behind empty', !db.prepare(`SELECT 1 FROM release WHERE title = 'Only In Trash'`).get());

  const a = trackAt('Music/apart.mp3');
  check('star, tapped BPM and both notes are on the good copy', a?.starred_at && a.tapped_bpm === 121 && a.note === 'good note\n\ntrash note', a);
  check('its playlist entry points at the good copy', a && entries(apart.pl).join() === a.id, entries(apart.pl));
  check('a playlist that had both has the good copy once', a && entries(both).join() === a.id, entries(both));
  const carried = (label: string, rel: string, was: { pl: string; track: string }, note: string) => {
    const t = trackAt(rel);
    check(label, t && t.id === was.track && t.starred_at && t.note === note && entries(was.pl).join() === t.id, { t, entries: entries(was.pl) });
  };
  carried('a track the two shared stays, on the good copy', 'Music/shared.mp3', shared, 'shared note');
  carried('a good copy listed only now takes the track over', 'Music/late.mp3', late, 'late note');
  carried('an entry iTunes moved into the Trash hands its track on', 'Music/moved-new.mp3', moved, 'moved note');

  const o = trackAt('.Trash/only.mp3');
  check('a song only in the Trash stays, flagged, star and all', o?.id === only.track && o.starred_at && entries(only.pl).join() === o.id && missingAt('.Trash/only.mp3'), o);
  for (const [why, rel] of [
    ['every entry is in the Trash', '.Trash/t1.mp3'], ['every entry is in the Trash (the other)', '.Trash/t2.mp3'],
    ['the size differs', '.Trash/size.mp3'], ['the length differs', '.Trash/length.mp3'], ['the artist differs', '.Trash/artist.mp3'],
    ['the good copy was removed from Booth', '.Trash/forgot.mp3'],
  ] as const) check(`stays when ${why}`, trackAt(rel));
  const m = trackAt('Booth/managed.mp3');
  check('stays when Booth manages a copy of it', m?.id === managed.track && m.starred_at && m.title === 'Managed', m);
  check('stays when the user located it outside the Trash', trackAt('elsewhere/located.mp3') && trackAt('Music/located.mp3'));

  // --- Importing an iTunes playlist that lists the Trash entries.
  const xml = libraryXml(after, { sizes: true }, [{ id: 'PL', name: 'From iTunes', pids: ['A1', 'B1', 'D1', 'G1', 'A2'] }]);
  const deps = { journal: new Proxy({}, { get: () => () => {} }) } as unknown as Parameters<typeof importPlaylists>[1];
  const got = importPlaylists(db, deps, 'music', readMusicPlaylists(xml), ['PL'], musicTrackFor(db));
  const imported = db.prepare(`SELECT id FROM playlist WHERE name = 'From iTunes'`).get() as { id: string };
  check('an imported playlist gets the good copies, and nothing is missing', got.missing === 0 && got.tracks === 4 && got.duplicates === 1
    && entries(imported.id).sort().join() === [a!.id, shared.track, only.track, managed.track].sort().join(), { got, entries: entries(imported.id) });

  // --- Settled: another sync changes nothing.
  const state = () => JSON.stringify([db.prepare(`SELECT id, starred_at, note FROM track ORDER BY id`).all(), db.prepare(`SELECT id, track_id FROM playlist_track ORDER BY id`).all()]);
  const was = state();
  const again = await sync();
  check('another sync changes nothing', state() === was && again.tracksDeleted === 0, again);

  // --- Read live: the helper's copy, through the same path.
  writeFileSync(join(tmp, 'live.xml'), xml);
  writeFileSync(join(tmp, 'helper'), `#!/bin/sh\ncp '${join(tmp, 'live.xml')}' "$1"\necho '{"tracks":1,"playlists":1}'\n`);
  chmodSync(join(tmp, 'helper'), 0o755);
  setEnv('ITUNES_XML_PATH', liveSnapshotPath());
  const live = await sync();
  check('read live, the same entries are left out', existsSync(liveSnapshotPath()) && state() === was && live.tracksDeleted === 0 && live.conflicts === again.conflicts, live);
  check('the live helper writes file sizes', /t\["Size"\]/.test(readFileSync('packaging/music-library/main.swift', 'utf8')));
  setEnv('ITUNES_XML_PATH', join(tmp, 'Library.xml'));

  // --- The good copy is taken out of iTunes: the Trash entry is all there is.
  write(after.filter((e) => e !== apartGood && e.pid !== 'A2'));
  await sync();
  check('with the good copy no longer listed, the Trash entry is back', trackAt('.Trash/apart.mp3') && missingAt('.Trash/apart.mp3'));
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
if (failures) { console.error(`FAIL: ${failures}`); process.exit(1); }
console.log('PASS verify-trash-entries');
