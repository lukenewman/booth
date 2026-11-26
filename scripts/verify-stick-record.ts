// Stick paths every player's file system can hold, unique and stable, and the
// record Booth keeps on the stick of what it wrote.
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { safeSegment, stickPathFor } from '../src/lib/server/stick/paths';
import { readRecord, writeRecord, type StickRecord } from '../src/lib/server/stick/record';

let failures = 0;
const assert = (c: boolean, m: string) => (c ? console.log('ok:', m) : (console.error('FAIL:', m), failures++));
const illegal = /[\u0000-\u001f\\/:*?"<>|]/;

assert(!illegal.test(safeSegment('AC/DC: Live?')) && safeSegment('AC/DC: Live?').includes('AC'), `illegal characters replaced (${safeSegment('AC/DC: Live?')})`);
assert(safeSegment('...') === 'Unknown' && safeSegment('   ') === 'Unknown', 'nothing left → Unknown');
assert(!/[. ]$/.test(safeSegment('Mr. ')), 'no trailing dot or space');
assert(safeSegment('x'.repeat(300)).length <= 80, 'long names capped');
assert(safeSegment('Café') === safeSegment('Café'), 'decomposed and composed spell the same');
const emoji = safeSegment('🎛️ Deck '.repeat(20));
assert(emoji.length <= 80 && !/[\ud800-\udbff]$/.test(emoji), 'a cap never splits a surrogate pair');

const taken = new Set<string>();
const a = stickPathFor({ artist: 'Artist', album: 'Album', fileName: 'x.mp3' }, taken);
const b = stickPathFor({ artist: 'artist', album: 'album', fileName: 'X.mp3' }, taken);
assert(a === '/Contents/Artist/Album/x.mp3', `first path (${a})`);
assert(b === '/Contents/Artist/Album/X (2).mp3', `case-insensitive collision numbered, folder spelled as before (${b})`);
assert(stickPathFor({ artist: 'A', album: null, fileName: 'y.flac' }, taken).startsWith('/Contents/A/Unknown Album/'), 'no album → Unknown Album');

const root = mkdtempSync(join(tmpdir(), 'booth-stick-'));
assert(readRecord(root) === null, 'no record on a fresh stick');
const rec: StickRecord = {
	version: 1, stickId: 's1', writtenAt: '2026-11-26T00:00:00Z', pdbSha1: 'abc', nextTrackId: 3,
	tracks: [{ fileId: 'f1', stickTrackId: 1, usbPath: a, size: 10, source: { path: '/x.mp3', size: 10, mtimeMs: 1 }, converted: null, analysisKey: 'booth:1:t', anlz: { folder: '/PIONEER/USBANLZ/P001/00000001', stem: 'ANLZ0000' }, artworkId: 0 }],
	artwork: [],
};
writeRecord(root, rec);
assert(JSON.stringify(readRecord(root)) === JSON.stringify(rec), 'record round-trips');
mkdirSync(join(root, 'PIONEER/booth'), { recursive: true });
writeFileSync(join(root, 'PIONEER/booth/stick.json'), '{ not json');
assert(readRecord(root) === null, 'a damaged record reads as none');
if (failures) process.exit(1);
