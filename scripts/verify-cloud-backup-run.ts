/**
 * Backing up to Booth Cloud (BOO-125 stage 3). Load-bearing claims:
 *  - Booth Cloud is a kind of backup destination; it's online only when the
 *    live cloud state says so, and the folder runner refuses it.
 * In-memory database only.
 *
 * Run: bun verify scripts/verify-cloud-backup-run.ts
 */
import { Database } from 'bun:sqlite';
import { runMigrations } from '../src/lib/server/db/migrate';
import { addCloudDestination, listDestinations, runLibraryBackup, type BackupDeps } from '../src/lib/server/backup/library';

function fail(msg: string): never { console.error(`FAIL: ${msg}`); process.exit(1); }
function assert(cond: unknown, msg: string): asserts cond { if (!cond) fail(msg); }
async function assertRejects(f: () => Promise<unknown>, msg: string) {
  let threw = false;
  try { await f(); } catch { threw = true; }
  assert(threw, msg);
}

// --- the destination ------------------------------------------------------------
{
  const db = new Database(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  runMigrations(db);
  const deps: BackupDeps = { fingerprint: async () => 'x', snapshotDb: () => {}, freeBytes: () => 1e12 };
  const d = addCloudDestination(db, 'https://cloud.test');
  assert(d.kind === 'cloud' && !d.online, 'cloud destination is offline until the live state says otherwise');
  assert(listDestinations(db, { libraryRoots: [], cloud: { online: true, needsCode: false, problem: null } }).find((x) => x.id === d.id)!.online, 'online from the cloud state');
  assert(addCloudDestination(db, 'https://cloud.test').id === d.id, 'adding the same cloud again adopts it');
  await assertRejects(() => runLibraryBackup(db, deps, { destinationId: d.id }), 'folder runner refuses a cloud destination');
}

console.log('OK');
