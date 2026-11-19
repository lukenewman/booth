/**
 * Where hand-over puts the originals (migration step 7).
 * Run: bun verify scripts/verify-handover-paths.ts
 */
import { Database } from 'bun:sqlite';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runMigrations } from '../src/lib/server/db/migrate';
import { keptPathFor, keptRootFor, sameDisk } from '../src/lib/server/handover/paths';

function fail(msg: string): never { console.error(`FAIL: ${msg}`); process.exit(1); }
function assert(cond: unknown, msg: string): asserts cond { if (!cond) fail(msg); }

assert(keptRootFor('/Users/x/Music/Booth') === '/Users/x/Music/Booth Kept Originals', 'next to Booth\'s folder');
assert(keptRootFor('/Users/x/Music/Booth/') === '/Users/x/Music/Booth Kept Originals', 'a trailing slash changes nothing');

// Laid out like Booth's copy, under the original's own file name.
const root = '/M/Booth', kept = '/M/Booth Kept Originals';
let p = keptPathFor('/M/Music/Media.localized/Music/Frits Wentink/Family Dinner EP/01 Shrewd.m4a', '/M/Booth/Frits Wentink/Family Dinner EP/01 Shrewd.m4a', root, kept, () => false);
assert(p === '/M/Booth Kept Originals/Frits Wentink/Family Dinner EP/01 Shrewd.m4a', `mirrors the copy's folders, got ${p}`);
p = keptPathFor('/D/bandcamp/x/track one.mp3', '/M/Booth/Artist/Album/01 Track One.mp3', root, kept, () => false);
assert(p === '/M/Booth Kept Originals/Artist/Album/track one.mp3', `keeps the original's file name, got ${p}`);
// A name already taken (on disk or earlier in the same batch) gets a number.
const taken = new Set(['/M/Booth Kept Originals/Artist/Album/a.mp3', '/M/Booth Kept Originals/Artist/Album/a (2).mp3']);
p = keptPathFor('/D/a.mp3', '/M/Booth/Artist/Album/01 A.mp3', root, kept, (q) => taken.has(q));
assert(p === '/M/Booth Kept Originals/Artist/Album/a (3).mp3', `numbered past what's taken, got ${p}`);

const tmp = mkdtempSync(join(tmpdir(), 'booth-kept-'));
mkdirSync(join(tmp, 'a')); mkdirSync(join(tmp, 'b'));
assert(sameDisk(join(tmp, 'a'), join(tmp, 'b')), 'two folders in one temp dir share a disk');

const db = new Database(':memory:');
runMigrations(db);
const cols = (db.prepare(`PRAGMA table_info(handover_file)`).all() as { name: string }[]).map((c) => c.name);
for (const c of ['original_id', 'unit', 'from_path', 'kept_path', 'music_id', 'place', 'music_on_copy', 'complete', 'handed_over_at']) assert(cols.includes(c), `handover_file has ${c}`);

console.log('PASS verify-handover-paths');
