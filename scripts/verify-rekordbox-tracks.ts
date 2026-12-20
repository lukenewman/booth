/**
 * rekordbox's collection brings in tracks (BOO-341). Load-bearing claims:
 *  - which entries come in: the whole collection, some playlists' tracks, or
 *    none; what's in from rekordbox already stays in whatever is chosen;
 *  - what a newer export would take out is said first, and only tracks
 *    nothing else holds count;
 *  - rekordbox's track numbers can be reused: one only counts as the same
 *    song while its title or artist still agrees;
 *  - library syncs read Booth's copy of the export, never the export itself:
 *    moving or deleting it changes nothing, and a lost copy stops the sync;
 *  - one file is one track: iTunes' names win, then rekordbox's, then tags;
 *  - a missing, moved or renamed file keeps its track, star and note.
 * Needs ffmpeg. Made-up tracks in a temp folder, throwaway databases.
 *
 * Run: bun verify scripts/verify-rekordbox-tracks.ts
 */
import { Database } from 'bun:sqlite';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const tmp = mkdtempSync(join(tmpdir(), 'booth-rekordbox-tracks-'));
process.env.BOOTH_DB_PATH = join(tmp, 'data', 'test.db');
process.env.BOOTH_LIBRARY_PATH = join(tmp, 'Booth');
process.env.BOOTH_INBOX_PATH = join(tmp, 'Inbox');
process.env.BOOTH_ARTWORK_PATH = join(tmp, 'artwork');
process.env.BOOTH_KEPT_ORIGINALS_PATH = join(tmp, 'kept');
process.env.BOOTH_SETTINGS_PATH = join(tmp, 'settings.env');
process.env.BOOTH_MUSIC_HELPER = join(tmp, 'no-helper');
process.env.REKORDBOX_XML_PATH = join(tmp, 'rekordbox.xml');
delete process.env.ITUNES_XML_PATH;
delete process.env.BANDCAMP_USERNAME;
delete process.env.ITUNES_SCOPE;
delete process.env.ITUNES_SCOPE_PLAYLISTS;
mkdirSync(join(tmp, 'data'));
// A sync looks for missing covers online, behind itself: not from here.
globalThis.fetch = Object.assign(async () => { throw new Error('no network in this script'); }, { preconnect() {} }) as never;

const { runMigrations } = await import('../src/lib/server/db/migrate');
const { readRekordboxCollection } = await import('../src/lib/server/cdj/rekordbox-xml');
const { readRekordboxPlaylists } = await import('../src/lib/server/library/rekordboxPlaylists');
const { saveImportChoices } = await import('../src/lib/server/grid/rekordboxChoice');
const { readBring, saveBring, selectTracks, settleNumbers, whatLeaves } = await import('../src/lib/server/library/rekordboxTracks');
const { getDb } = await import('../src/lib/server/db');
const { runFreshSync } = await import('../src/lib/server/library/sync_run');
const { addFolderSource } = await import('../src/lib/server/library/folders');
const { rekordboxCopyPath } = await import('../src/lib/server/sources/local/rekordboxCatalog');
type Bring = NonNullable<ReturnType<typeof readBring>>;

let failures = 0;
function check(label: string, ok: unknown, detail: unknown = '') {
  if (!ok) failures++;
  console.log(`${ok ? '✓' : '✗'} ${label}${ok || detail === '' ? '' : `\n    ${JSON.stringify(detail)}`}`);
}
const same = (a: unknown, b: unknown) => Bun.deepEquals(a, b);

// ---- made-up exports ----
interface Entry { id: number; name: string; at: string; artist?: string; attrs?: string; body?: string }
interface List { name: string; ids?: number[]; lists?: List[] }
const abs = (at: string) => (at.startsWith('/') ? at : join(tmp, at));
const esc = (s: string) => s.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');
const node = (l: List): string =>
  l.lists
    ? `<NODE Name="${esc(l.name)}" Type="0" Count="${l.lists.length}">${l.lists.map(node).join('')}</NODE>`
    : `<NODE Name="${esc(l.name)}" Type="1" KeyType="0" Entries="${l.ids?.length ?? 0}">${(l.ids ?? []).map((i) => `<TRACK Key="${i}"/>`).join('')}</NODE>`;
function exportXml(entries: Entry[], lists: List[] = []): string {
  const tracks = entries.map((e) => {
    const loc = e.at.includes(':') ? `file://localhost${e.at}` : 'file://localhost' + encodeURI(abs(e.at));
    return `<TRACK TrackID="${e.id}" Name="${esc(e.name)}" Artist="${esc(e.artist ?? `${e.name} Artist`)}" Location="${loc}" ${e.attrs ?? ''}>${e.body ?? ''}</TRACK>`;
  });
  return `<?xml version="1.0" encoding="UTF-8"?><DJ_PLAYLISTS Version="1.0.0"><COLLECTION Entries="${entries.length}">${tracks.join('\n')}</COLLECTION>
<PLAYLISTS><NODE Type="0" Name="ROOT" Count="${lists.length}">${lists.map(node).join('')}</NODE></PLAYLISTS></DJ_PLAYLISTS>`;
}
let made = 0;
function parse(entries: Entry[], lists: List[] = []) {
  const path = join(tmp, `export-${++made}.xml`);
  writeFileSync(path, exportXml(entries, lists));
  return { tracks: readRekordboxCollection(path), playlists: readRekordboxPlaylists(readFileSync(path, 'utf8')) };
}
const picked = (...ids: string[]): Bring => ({ kind: 'playlists', picked: ids.map((id) => ({ id, name: id.slice(2) })) });

const A: Entry = { id: 1, name: 'Alpha', at: 'Music/a.mp3' };
const B: Entry = { id: 2, name: 'Bravo', at: 'Music/b.mp3' };
const C: Entry = { id: 3, name: 'Charlie', at: 'Music/c.mp3' };
const D: Entry = { id: 4, name: 'Delta', at: 'Music/d.mp3' };
const E: Entry = { id: 5, name: 'Echo', at: 'Music/e.mp3' };
const five = [A, B, C, D, E];
const lists: List[] = [{ name: 'warmup', ids: [1] }, { name: 'gigs', lists: [{ name: 'peak', ids: [2] }] }];

let freq = 200;
/** A made-up song; the same path again is different audio. */
function audio(at: string, tags: Record<string, string> = {}) {
  mkdirSync(dirname(abs(at)), { recursive: true });
  const meta = Object.entries(tags).flatMap(([k, v]) => ['-metadata', `${k}=${v}`]);
  const r = Bun.spawnSync(['ffmpeg', '-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', `sine=frequency=${(freq += 50)}:duration=1`, ...meta, abs(at)]);
  if (r.exitCode !== 0) throw new Error(r.stderr.toString());
}

try {
  // ---- Task 1: which entries come in, and which would leave ----
  {
    const boothRoot = join(tmp, 'Booth');
    const fresh = () => {
      const db = new Database(':memory:');
      runMigrations(db);
      db.exec(`INSERT INTO artist (id, name) VALUES ('ar', 'Made Up')`);
      return db;
    };
    const gone = new Set([abs(E.at)]);
    const exists = (p: string) => !gone.has(p);
    /** A file with a track on it, and optionally rekordbox's listing of it. */
    const have = (db: Database, e: Entry, o: { rekordbox?: boolean; excluded?: boolean; star?: boolean; note?: boolean } = {}) => {
      const t = `t-${e.name}`;
      const f = `f-${e.name}`;
      db.prepare(`INSERT INTO audio_file (id, path, excluded) VALUES (?, ?, ?)`).run(f, abs(e.at), o.excluded ? 1 : 0);
      if (!o.excluded) {
        db.prepare(`INSERT INTO track (id, title, artist_id, starred_at, note) VALUES (?, ?, 'ar', ?, ?)`).run(t, e.name, o.star ? '2026-01-01' : null, o.note ? 'mine' : null);
        db.prepare(`INSERT INTO source_link (entity_kind, entity_id, source, external_id, match_method) VALUES ('track', ?, 'local', ?, 'new')`).run(t, f);
      }
      if (o.rekordbox) list(db, 'rekordbox', String(e.id), e);
      return t;
    };
    const list = (db: Database, catalog: string, id: string, e: Entry) =>
      db.prepare(`INSERT INTO catalog_entry (catalog, catalog_id, file_id, location, seen_at, names) VALUES (?, ?, ?, ?, '2026-01-01', ?)`)
        .run(catalog, id, `f-${e.name}`, abs(e.at), JSON.stringify({ title: e.name, artist: e.artist ?? `${e.name} Artist` }));
    const names = (s: { tracks: { title: string | null }[] }) => s.tracks.map((t) => t.title).sort().join(',');
    const select = (db: Database, entries: Entry[], l: List[], bring: Bring, ex = exists) => {
      const x = parse(entries, l);
      return selectTracks(db, x.tracks, x.playlists, bring, { boothRoot, exists: ex });
    };

    const empty = fresh();
    const sel = (b: Bring) => select(empty, five, lists, b);
    check('whole collection: every entry with a file', sel({ kind: 'library' }).tracks.length === 4 && sel({ kind: 'library' }).newTracks === 4 && sel({ kind: 'library' }).missingFiles === 1, sel({ kind: 'library' }));
    check('some playlists: only their tracks, a folder’s included', names(sel(picked('p:warmup', 'f:gigs'))) === 'Alpha,Bravo', names(sel(picked('p:warmup', 'f:gigs'))));
    check('a missing file outside the choice isn’t counted', sel(picked('p:warmup')).missingFiles === 0);
    const later: List[] = [{ name: 'warmup', ids: [1] }, { name: 'gigs', lists: [{ name: 'peak', ids: [2] }, { name: 'late', ids: [4] }] }];
    check('a playlist added to a picked folder later counts', names(select(empty, five, later, picked('f:gigs'))) === 'Bravo,Delta');

    const imported = fresh();
    have(imported, A, { rekordbox: true });
    have(imported, B, { rekordbox: true });
    const none = select(imported, five, lists, { kind: 'none' });
    check('none: only tracks already in from rekordbox', sel({ kind: 'none' }).tracks.length === 0 && names(none) === 'Alpha,Bravo' && none.newTracks === 0, none);
    check('in Booth but out of the playlists: still comes in', names(select(imported, five, [{ name: 'other', ids: [3] }], picked('p:other'))) === 'Alpha,Bravo,Charlie');
    const unplugged = select(imported, [A, B], lists, { kind: 'library' }, () => false);
    check('a track in Booth whose file is gone stays, and isn’t counted as missing', names(unplugged) === 'Alpha,Bravo' && unplugged.missingFiles === 0, unplugged);
    check('a renamed playlist is named', sel(picked('p:old name')).gone.join() === 'old name' && sel(picked('p:warmup')).gone.length === 0);

    const withFolder = fresh();
    have(withFolder, A);
    const selWithFolder = select(withFolder, five, lists, { kind: 'library' });
    check('an entry Booth has from a folder isn’t new', selWithFolder.newTracks === 3 && selWithFolder.tracks.length === 4, selWithFolder);
    const removed = fresh();
    have(removed, A, { excluded: true });
    const selRemoved = select(removed, five, lists, { kind: 'library' });
    check('one the user removed from Booth isn’t counted as new', selRemoved.newTracks === 3, selRemoved);
    const copyRemoved = fresh();
    have(copyRemoved, A);
    copyRemoved.exec(`DELETE FROM source_link; INSERT INTO audio_file (id, path, ownership, copy_of, excluded) VALUES ('copy', '${join(boothRoot, 'a.mp3')}', 'booth', 'f-Alpha', 1)`);
    check('nor one whose copy in Booth’s folder was removed', select(copyRemoved, five, lists, { kind: 'library' }).newTracks === 3);

    const trashed = select(empty, [...five, { id: 6, name: 'Foxtrot', at: '.Trash/f.mp3' }], lists, { kind: 'library' });
    const inBooth = select(empty, [A, { ...E, at: 'Booth/e.mp3' }], lists, { kind: 'library' }, () => true);
    check('files in the Trash count as missing; files in Booth’s own folder are left to Booth', trashed.missingFiles === 2 && names(inBooth) === 'Alpha' && inBooth.missingFiles === 0, { trashed, inBooth });
    const streaming = select(empty, [...five, { id: 7, name: 'Streamed', at: 'soundcloud:tracks:7' }], lists, { kind: 'library' });
    check('an entry with no local file is left out and not counted', streaming.tracks.length === 4 && streaming.missingFiles === 1, streaming);
    const twice = select(empty, [A, { ...A, id: 9, name: 'Alpha again' }], [], { kind: 'library' });
    check('a file listed twice is one track, the last entry’s', names(twice) === 'Alpha again' && twice.newTracks === 1, names(twice));
    const composed: Entry = { id: 8, name: 'Café', at: 'Music/café.mp3'.normalize('NFC') };
    const nfd = fresh();
    have(nfd, { ...composed, at: composed.at.normalize('NFD') }, { rekordbox: true });
    const accent = select(nfd, [composed], [], { kind: 'none' });
    check('a name spelled composed or decomposed is one file', accent.tracks.length === 1 && accent.newTracks === 0 && whatLeaves(nfd, parse([composed]).tracks).tracks === 0, accent);

    // What leaves.
    const db = fresh();
    have(db, A, { rekordbox: true, star: true });
    have(db, B, { rekordbox: true, note: true });
    have(db, C, { rekordbox: true });
    db.exec(`INSERT INTO playlist (id, name) VALUES ('pl', 'mine');
      INSERT INTO playlist_section (id, playlist_id, name, position) VALUES ('s', 'pl', '', 0);
      INSERT INTO playlist_track (id, playlist_id, section_id, track_id, position) VALUES ('e', 'pl', 's', 't-Bravo', 0);`);
    const leaving = whatLeaves(db, parse([C]).tracks);
    check('what leaves, with stars, notes and playlists', same(leaving, { tracks: 2, starred: 1, withNotes: 1, inPlaylists: 1, anotherLibrary: false }), leaving);
    check('the same export: nothing leaves', whatLeaves(db, parse([A, B, C]).tracks).tracks === 0);

    const db2 = fresh();
    for (const e of [A, B, C, D]) have(db2, e, { rekordbox: true });
    list(db2, 'music', 'M1', A);
    mkdirSync(join(tmp, 'Folder'), { recursive: true });
    writeFileSync(join(tmp, 'Folder', 'b.mp3'), 'x');
    db2.prepare(`INSERT INTO folder_source (id, path) VALUES ('fs', ?)`).run(join(tmp, 'Folder'));
    db2.prepare(`UPDATE audio_file SET path = ? WHERE id = 'f-Bravo'`).run(join(tmp, 'Folder', 'b.mp3'));
    db2.prepare(`UPDATE catalog_entry SET location = ? WHERE file_id = 'f-Bravo'`).run(join(tmp, 'Folder', 'b.mp3'));
    db2.exec(`INSERT INTO source_link (entity_kind, entity_id, source, external_id, match_method) VALUES ('track', 't-Charlie', 'discogs', 'd1', 'new');
      INSERT INTO audio_file (id, path, ownership, copy_of) VALUES ('copy', '${join(boothRoot, 'd.mp3')}', 'booth', 'f-Delta');
      UPDATE source_link SET external_id = 'copy' WHERE external_id = 'f-Delta';`);
    check('a track iTunes, a folder, Discogs or Booth’s copy also has doesn’t leave', whatLeaves(db2, []).tracks === 0, whatLeaves(db2, []));
    rmSync(join(tmp, 'Folder', 'b.mp3'));
    check('one whose file is gone from its folder does: the folder won’t list it', whatLeaves(db2, []).tracks === 1);

    const many = Array.from({ length: 30 }, (_, i): Entry => ({ id: i + 1, name: `Song ${i}`, at: `Music/s${i}.mp3` }));
    const db3 = fresh();
    for (const e of many) have(db3, e, { rekordbox: true });
    const others = many.map((e, i): Entry => ({ id: e.id, name: `Other ${i}`, at: `Elsewhere/o${i}.mp3` }));
    check('another library is noticed, though it uses the same numbers', whatLeaves(db3, parse(others).tracks).anotherLibrary);
    check('the same library with some tracks gone isn’t another one', !whatLeaves(db3, parse(many.slice(0, 20)).tracks).anotherLibrary);

    // Numbers.
    const renumbered = many.map((e, i): Entry => ({ ...e, id: many[(i + 1) % many.length].id }));
    const leavingRenumbered = whatLeaves(db3, parse(renumbered).tracks);
    const selRenumbered = select(db3, renumbered, [], { kind: 'none' });
    check('a re-created collection with new numbers: nothing leaves, nothing is new', leavingRenumbered.tracks === 0 && selRenumbered.newTracks === 0 && selRenumbered.tracks.length === 30, { leavingRenumbered, n: selRenumbered.newTracks });
    const fileOf = (d: Database, id: number) => (d.prepare(`SELECT file_id FROM catalog_entry WHERE catalog = 'rekordbox' AND catalog_id = ?`).get(String(id)) as { file_id: string } | null)?.file_id;
    settleNumbers(db3, parse(renumbered).tracks);
    check('entries listed under a new number follow it', renumbered.every((e) => fileOf(db3, e.id) === `f-${e.name}`));

    const db4 = fresh();
    have(db4, A, { rekordbox: true });
    have(db4, B, { rekordbox: true });
    const movedAlpha: Entry = { ...A, name: 'ALPHA', at: 'New/a.mp3' };
    const reused: Entry = { id: 2, name: 'Stranger', at: 'New/x.mp3' };
    const next = parse([movedAlpha, reused]);
    const selMoved = selectTracks(db4, next.tracks, next.playlists, { kind: 'library' }, { boothRoot, exists });
    check('a moved file isn’t new; a song under a reused number is, and the old one leaves', selMoved.newTracks === 1 && whatLeaves(db4, next.tracks).tracks === 1, selMoved);
    settleNumbers(db4, next.tracks);
    check('a number now on another song is forgotten, a moved song’s is kept', fileOf(db4, 1) === 'f-Alpha' && fileOf(db4, 2) === undefined);

    // The saved choice.
    const db5 = fresh();
    check('never asked: no choice', readBring(db5) === null);
    saveImportChoices(db5, { grids: false, cues: true, cuesGrid: true });
    check('cue choices alone: still never asked', readBring(db5) === null);
    const b = picked('p:warmup', 'f:gigs');
    saveBring(db5, b);
    check('the choice round trips, picked playlists and all', same(readBring(db5), b), readBring(db5));
    saveBring(db5, { kind: 'library' });
    check('and is replaced by the next', same(readBring(db5), { kind: 'library' }));

    // The reader's new fields.
    const [full, bare] = parse([
      { ...A, attrs: 'Album="Made Up LP" Year="1999" TrackNumber="3" TotalTime="201" Genre="House" Kind="MP3 File" BitRate="320" SampleRate="44100" Comments="hi"' },
      { ...B, attrs: 'Album="" Year="0" TrackNumber="0" TotalTime="0" Genre=" " Kind="" BitRate="0" SampleRate="0" Comments=""' },
    ]).tracks;
    const fields = (t: typeof full) => [t.album, t.year, t.trackNumber, t.durationMs, t.genre, t.kind, t.bitRate, t.sampleRate, t.comment];
    check('album, year, length and the rest are read; blank or zero is null', same(fields(full), ['Made Up LP', 1999, 3, 201000, 'House', 'MP3 File', 320, 44100, 'hi']) && fields(bare).every((x) => x === null), [fields(full), fields(bare)]);
  }
  // ---- Task 2: Booth's copy of the export becomes tracks ----
  {
    const db = getDb();
    const sync = () => runFreshSync(db, 'local');
    const one = <T>(sql: string, ...a: string[]) => db.prepare(sql).get(...a) as T | null;
    const titles = () => (db.prepare(`SELECT title FROM track ORDER BY title`).all() as { title: string }[]).map((r) => r.title).join(',');
    type Row = { id: string; title: string; starred_at: string | null; note: string | null };
    const at = (where: string) => db.prepare(`SELECT t.id, t.title, t.starred_at, t.note FROM audio_file f JOIN source_link sl ON sl.source = 'local' AND sl.entity_kind = 'track' AND sl.external_id = f.id JOIN track t ON t.id = sl.entity_id WHERE f.path = ?`).all(abs(where)) as Row[];
    const facet = (id: string, key: string) => JSON.parse(one<{ value: string }>(`SELECT value FROM source_facets WHERE entity_kind = 'track' AND source = 'local' AND entity_id = ? AND key = ?`, id, key)?.value ?? 'null');
    const releases = () => (db.prepare(`SELECT title FROM release ORDER BY title`).all() as { title: string }[]).map((r) => r.title);
    const missing = () => one<{ n: number }>(`SELECT COUNT(*) AS n FROM finding WHERE kind = 'missing' AND state = 'open'`)!.n;
    const setCopy = (entries: Entry[], l: List[] = []) => writeFileSync(rekordboxCopyPath(), exportXml(entries, l));
    const itunes = (entries: { pid: string; name: string; at: string; album: string }[]) => {
      const tracks = entries.map((e, i) => `<key>${i + 1}</key><dict><key>Track ID</key><integer>${i + 1}</integer><key>Persistent ID</key><string>${e.pid}</string><key>Name</key><string>${e.name}</string><key>Artist</key><string>Made Up</string><key>Album</key><string>${e.album}</string><key>Location</key><string>file://${encodeURI(abs(e.at))}</string></dict>`);
      writeFileSync(join(tmp, 'Library.xml'), `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>Tracks</key><dict>${tracks.join('')}</dict><key>Playlists</key><array/></dict></plist>`);
      process.env.ITUNES_XML_PATH = join(tmp, 'Library.xml');
    };

    for (const e of [A, B, C, D]) audio(e.at);
    const dated = { ...C, attrs: 'DateAdded="2021-03-04"' };
    const four = [{ ...A, attrs: 'Album="Alpha LP"' }, B, dated, D];
    saveImportChoices(db, { grids: false, cues: true, cuesGrid: true });
    saveBring(db, { kind: 'library' });
    setCopy(four);
    writeFileSync(join(tmp, 'rekordbox.xml'), exportXml(four));
    await sync();
    check('tracks come in with no iTunes and no folders', titles() === 'Alpha,Bravo,Charlie,Delta', titles());
    check('date added is rekordbox’s', String(facet(at(C.at)[0].id, 'dateAdded')).startsWith('2021-03-04') && facet(at(C.at)[0].id, 'dateAddedOrigin') === 'reported');

    rmSync(join(tmp, 'rekordbox.xml'));
    await sync();
    check('deleting the original export and syncing removes nothing', titles() === 'Alpha,Bravo,Charlie,Delta', titles());

    const refused = async () => { try { await sync(); return ''; } catch (e) { return (e as Error).message; } };
    renameSync(rekordboxCopyPath(), join(tmp, 'aside.xml'));
    const lost = await refused();
    check('the copy gone: the sync stops and nothing is removed', lost.includes('Import from rekordbox again') && titles() === 'Alpha,Bravo,Charlie,Delta', lost);
    writeFileSync(rekordboxCopyPath(), exportXml(four).slice(0, 400));
    const damaged = await refused();
    check('a damaged copy: the same', damaged.includes('Import from rekordbox again') && titles() === 'Alpha,Bravo,Charlie,Delta', damaged);
    renameSync(join(tmp, 'aside.xml'), rekordboxCopyPath());

    itunes([{ pid: 'AA01', name: 'Alpha (iTunes)', at: A.at, album: 'Alpha From iTunes' }]);
    await sync();
    check('in iTunes and rekordbox: one track, iTunes’ name', at(A.at).length === 1 && at(A.at)[0].title === 'Alpha (iTunes)' && titles() === 'Alpha (iTunes),Bravo,Charlie,Delta', titles());
    check('and no empty release from rekordbox’s name for its album', !releases().includes('Alpha LP') && releases().includes('Alpha From iTunes'), releases());

    // iTunes moves the file; rekordbox's copy still lists the old place.
    renameSync(abs(A.at), abs('Music/a2.mp3'));
    itunes([{ pid: 'AA01', name: 'Alpha (iTunes)', at: 'Music/a2.mp3', album: 'Alpha From iTunes' }]);
    const alphaId = at(A.at)[0].id;
    for (const round of ['', ', and at the sync after']) {
      await sync();
      check(`a file iTunes moved stays one track while rekordbox’s copy lists its old place${round}`, at('Music/a2.mp3')[0]?.id === alphaId && titles() === 'Alpha (iTunes),Bravo,Charlie,Delta' && missing() === 0, [titles(), missing()]);
    }

    // A folder had it first.
    audio('Crate/e.mp3', { title: 'Echo (file)', artist: 'Echo Artist', genre: 'House', TBPM: '124' });
    addFolderSource(db, join(tmp, 'Crate'));
    await sync();
    const before = at('Crate/e.mp3')[0];
    check('scenario: a folder’s track has its tags’ name', before.title === 'Echo (file)');
    db.prepare(`DELETE FROM source_facets WHERE entity_id = ?`).run(before.id);
    const echo: Entry = { ...E, at: 'Crate/e.mp3' };
    setCopy([...four, echo]);
    await sync();
    const after = at('Crate/e.mp3');
    check('in a folder and rekordbox: one track, rekordbox’s name, same track id', after.length === 1 && after[0].id === before.id && after[0].title === 'Echo', after);
    check('a folder track keeps the BPM and genre from its tags', facet(before.id, 'bpm') === 124 && facet(before.id, 'genre') === 'House', [facet(before.id, 'bpm'), facet(before.id, 'genre')]);

    const sampler = [1, 2, 3].map((n): Entry => ({ id: 10 + n, name: `Cut ${n}`, at: `Music/cut${n}.mp3`, attrs: `Album="Made Up Sampler" Year="2020" TrackNumber="${n}"` }));
    for (const e of sampler) audio(e.at, { album_artist: 'Various Artists' });
    setCopy([...four, echo, ...sampler]);
    await sync();
    const once = releases().filter((r) => r === 'Made Up Sampler').length;
    await sync();
    check('a compilation is one release, also at the next sync', once === 1 && releases().filter((r) => r === 'Made Up Sampler').length === 1, releases());
    setCopy([...four, echo]);
    await sync();

    db.prepare(`UPDATE track SET starred_at = '2026-01-01', note = 'mine' WHERE title IN ('Charlie', 'Delta')`).run();
    rmSync(abs(C.at));
    await sync();
    check('a file that goes missing keeps its track and star, and is a finding', !!at(C.at)[0]?.starred_at && missing() === 1, missing());

    const deltaId = at(D.at)[0].id;
    rmSync(abs(D.at));
    audio('Music/moved/d.mp3'); // other audio, so only rekordbox's number says it's the same song
    const moved: Entry = { ...D, at: 'Music/moved/d.mp3' };
    setCopy([four[0], B, dated, moved, echo]);
    await sync();
    const d = at(moved.at)[0];
    check('a file moved in rekordbox keeps its track, star and note', d?.id === deltaId && !!d.starred_at && d.note === 'mine', d);

    audio('Music/new.mp3');
    setCopy([four[0], B, dated, { id: D.id, name: 'Newcomer', at: 'Music/new.mp3' }, echo]);
    await sync();
    const fresh = at('Music/new.mp3')[0];
    check('a number reused for another song doesn’t carry the track over', !!fresh && fresh.id !== deltaId && !fresh.starred_at && !titles().includes('Delta'), [fresh, titles()]);

    setCopy([dated, echo]);
    await sync();
    check('gone from the copy: leaves; gone from the copy but in iTunes: stays', titles() === 'Alpha (iTunes),Charlie,Echo', titles());

    saveBring(db, { kind: 'none' });
    await sync();
    check('switching what comes in to nothing new removes nothing', titles() === 'Alpha (iTunes),Charlie,Echo', titles());
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

if (failures) {
  console.error(`FAIL verify-rekordbox-tracks (${failures})`);
  process.exit(1);
}
console.log('PASS verify-rekordbox-tracks');
