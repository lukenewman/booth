import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defaultInboxRoot, defaultLibraryRoot } from '../src/lib/server/sources/local/ingest_paths';
import { keptRootFor } from '../src/lib/server/handover/paths';
import { hasAudioFiles, listAudioFiles } from '../src/lib/server/sources/local/ingest';
import { moveLegacyInbox } from '../src/lib/server/sources/local/legacy_inbox';

function fail(msg: string): never {
  console.error(`FAIL: ${msg}`);
  process.exit(1);
}
function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) fail(msg);
}

// --- Defaults live where a person can see them ---------------------
assert(defaultLibraryRoot().endsWith('/Music/Booth/Library'), 'library defaults to ~/Music/Booth/Library');
assert(defaultInboxRoot().endsWith('/Music/Booth/Add to Library'), 'drop folder defaults to ~/Music/Booth/Add to Library');

// --- Kept originals: beside a folder named Booth's child, else as before
assert(keptRootFor('/x/Music/Booth/Library') === '/x/Music/Booth/Kept Originals', 'kept originals sit in Booth');
assert(keptRootFor('/x/Music/Booth') === '/x/Music/Booth Kept Originals', 'an existing layout is unchanged');

const tmp = mkdtempSync(join(tmpdir(), 'booth-storage-'));
try {
  // --- The library scan skips the drop folder ----------------------
  const lib = join(tmp, 'lib');
  mkdirSync(join(lib, 'A'), { recursive: true });
  mkdirSync(join(lib, 'Add to Library'), { recursive: true });
  writeFileSync(join(lib, 'A', 'a.mp3'), 'x');
  writeFileSync(join(lib, 'Add to Library', 'b.mp3'), 'x');
  const all = listAudioFiles(lib);
  assert(all.length === 2, 'without skip both files are listed');
  const skipped = listAudioFiles(lib, { skip: [join(lib, 'Add to Library')] });
  assert(skipped.length === 1 && skipped[0].endsWith('a.mp3'), 'skip leaves only the library file');

  const dropOnly = join(tmp, 'dropOnly');
  mkdirSync(join(dropOnly, 'Add to Library'), { recursive: true });
  writeFileSync(join(dropOnly, 'Add to Library', 'c.mp3'), 'x');
  assert(!hasAudioFiles(dropOnly, { skip: [join(dropOnly, 'Add to Library')] }), 'only the drop folder’s files: no files');
  assert(hasAudioFiles(lib, { skip: [join(lib, 'Add to Library')] }), 'a real audio file: has files');
  assert(!hasAudioFiles(join(tmp, 'nowhere')), 'a missing folder has none');

  // --- The old inbox moves to the new one --------------------------
  const old = join(tmp, 'old');
  const fresh = join(tmp, 'fresh');
  mkdirSync(join(old, 'sub'), { recursive: true });
  writeFileSync(join(old, 'x.flac'), 'x');
  writeFileSync(join(old, 'sub', 'y.zip'), 'y');
  mkdirSync(fresh);
  writeFileSync(join(fresh, 'x.flac'), 'already here');
  assert(moveLegacyInbox(old, fresh) === 2, 'both files move');
  assert(statSync(join(fresh, 'sub', 'y.zip')).isFile(), 'relative path is kept');
  assert(statSync(join(fresh, 'x (2).flac')).isFile(), 'a name clash is numbered, not overwritten');
  assert(readdirSync(old).length === 0, 'emptied legacy folders are removed');
  assert(moveLegacyInbox(old, fresh) === 0, 'a second call moves nothing');
  assert(moveLegacyInbox(fresh, fresh) === 0, 'same path is a no-op');
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
console.log('PASS: storage defaults');
