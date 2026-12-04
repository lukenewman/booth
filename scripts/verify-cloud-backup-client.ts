/**
 * The Mac's client for Booth Cloud's backup routes, against a real cloud and
 * the local B2 stand-in. Load-bearing claims:
 *  - large objects go up in parts straight to storage; an expired link is
 *    asked for again; a stopped upload resumes with only the missing parts;
 *  - a last-moment "the file changed" aborts the upload and records nothing;
 *  - names are sent in batches of 1,000, the used-list in pages of 5,000;
 *  - the cloud down → offline; a detached Mac → detached (but it can read);
 *    an emptied bucket → storage_empty;
 *  - a complete whose answer was lost is retried once.
 *
 * Run: bun verify scripts/verify-cloud-backup-client.ts
 */
import { createBackupClient, CloudBackupError, recoverWithCode, type EncryptPart } from '../src/lib/server/cloudBackup/client';
import { encryptPieces, decryptBytes, newSalt } from '../src/lib/server/cloudBackup/format';
import { deriveKeys } from '../src/lib/server/cloudBackup/keys';
import { codesForKey, deriveFromCode } from '../src/lib/server/cloudBackup/recovery';
import { encryptedSize, PIECE_SIZE } from '../src/lib/cloudBackupProtocol';
import { startTestCloud } from './cloud-backup-fixture';

function fail(msg: string): never { console.error(`FAIL: ${msg}`); process.exit(1); }
function assert(cond: unknown, msg: string): asserts cond { if (!cond) fail(msg); }
async function code(f: () => Promise<unknown>): Promise<string | null> {
  try { await f(); return null; } catch (e) { return e instanceof CloudBackupError ? e.code : `other: ${e}`; }
}

const tc = await startTestCloud();
let cloudCalls: string[] = [];
const counted = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const req = new Request(input, init);
  if (req.url.startsWith(tc.url)) cloudCalls.push(new URL(req.url).pathname.replace('/api/cloud/v1', ''));
  return tc.fetch(req);
}) as typeof fetch;
const client = createBackupClient({ url: tc.url, token: tc.desktopToken, fetch: counted });
const keys = deriveKeys(new Uint8Array(32).fill(7));
const name = (kind: string, c: string) => `${kind}/${c.repeat(64)}`;
const partPuts = () => tc.fake.requests.filter((r) => r.method === 'PUT' && r.query.includes('partNumber')).length;

/** Encrypted parts of `plain` under one salt, with a hook before each part. */
function encrypter(objName: string, plain: Uint8Array, before?: (from: number) => void): EncryptPart {
  const salt = newSalt();
  return (from, to) => {
    before?.(from);
    return encryptPieces(keys, objName, salt, plain.subarray(from * PIECE_SIZE, Math.min(to * PIECE_SIZE, plain.length)), { fromPiece: from, toPiece: to, totalLength: plain.length });
  };
}
const plain40 = Uint8Array.from({ length: 40 * 1024 * 1024 }, (_, i) => (i * 7) & 255);
const size40 = encryptedSize(plain40.length);

try {
  // --- a large object in parts; an expired link along the way -------------------
  {
    const n = name('a', '1');
    const before = partPuts();
    let expiredOnce = false;
    const enc = encrypter(n, plain40, (from) => {
      // The second part's link has run out by the time it's sent (storage answers 403).
      if (from === 32 && !expiredOnce) { expiredOnce = true; tc.fake.failNext(1, 403); }
    });
    const r = await client.upload(n, size40, enc);
    assert(r.result === 'uploaded' && r.bytes === size40, `uploaded: ${JSON.stringify(r)}`);
    assert(partPuts() - before === 4, `3 parts, one sent twice after its link expired: ${partPuts() - before}`);
    assert(tc.fake.objects.get(n)?.byteLength === size40, 'stored at the declared size');
    assert((await decryptBytes(keys, n, tc.fake.objects.get(n)!)).every((b, i) => b === plain40[i]), 'decrypts to the original');
    assert((await client.exists([n])).has(n), 'held');
    assert((await client.upload(n, size40, enc)).result === 'held', 'uploading again → held');
  }

  // --- a small object in one PUT ---------------------------------------------------
  {
    const n = name('t', '2');
    const small = new Uint8Array(5000).fill(3);
    const r = await client.upload(n, encryptedSize(small.length), encrypter(n, small));
    assert(r.result === 'uploaded' && tc.fake.objects.has(n), 'single PUT uploaded');
  }

  // --- stop after part 1, then resume -----------------------------------------------
  {
    const n = name('a', '3');
    let id: string | null = null;
    let sent = 0;
    const enc = encrypter(n, plain40, () => { sent++; });
    const c = await code(() => client.upload(n, size40, enc, { onUploadId: (u) => { id = u; }, shouldStop: () => sent >= 1 }));
    assert(c === 'stopped' && id, `stopped with an upload id: ${c}`);
    const before = partPuts();
    const r = await client.upload(n, size40, enc, { resumeUploadId: id! });
    assert(r.result === 'uploaded' && partPuts() - before === 2, `resume sent only parts 2 and 3: ${partPuts() - before}`);
    assert((await decryptBytes(keys, n, tc.fake.objects.get(n)!)).length === plain40.length, 'the resumed object decrypts');
  }

  // --- the file changed before completing ------------------------------------------------
  {
    const n = name('a', '4');
    const r = await client.upload(n, size40, encrypter(n, plain40), { beforeComplete: async () => false });
    assert(r.result === 'skipped', 'skipped');
    assert(![...tc.fake.uploads.values()].some((u) => u.key === n), 'the part upload is aborted in storage');
    assert(!tc.fake.objects.has(n) && !(await client.exists([n])).has(n), 'nothing stored or recorded');
  }

  // --- batching ----------------------------------------------------------------------------
  {
    const names = Array.from({ length: 2500 }, (_, i) => `a/${i.toString(16).padStart(64, '0')}`);
    cloudCalls = [];
    await client.exists(names);
    assert(cloudCalls.filter((p) => p === '/backup/exists').length === 3, `exists in 3 requests: ${cloudCalls.length}`);
    const used = Array.from({ length: 12000 }, (_, i) => `a/${i.toString(16).padStart(64, '0')}`);
    cloudCalls = [];
    await client.usedList(used);
    assert(JSON.stringify(cloudCalls) === JSON.stringify(['/backup/used/start', '/backup/used/add', '/backup/used/add', '/backup/used/add', '/backup/used/finish']), `used-list pages: ${cloudCalls}`);
  }

  // --- a lost complete answer is retried -------------------------------------------------------
  {
    const n = name('t', '5');
    const small = new Uint8Array(100).fill(9);
    tc.dropNextAnswer('/backup/upload/complete');
    cloudCalls = [];
    const r = await client.upload(n, encryptedSize(small.length), encrypter(n, small));
    assert(r.result === 'uploaded' && cloudCalls.filter((p) => p === '/backup/upload/complete').length === 2, 'complete retried once');
    assert((await client.exists([n])).has(n), 'recorded');
  }

  // --- abort mid-multipart ----------------------------------------------------------------------
  {
    const n = name('a', '6');
    let id: string | null = null;
    let sent = 0;
    await code(() => client.upload(n, size40, encrypter(n, plain40, () => { sent++; }), { onUploadId: (u) => { id = u; }, shouldStop: () => sent >= 1 }));
    assert(id && [...tc.fake.uploads.values()].some((u) => u.key === n), 'an open upload');
    await client.abortUpload(n, id!);
    assert(![...tc.fake.uploads.values()].some((u) => u.key === n), 'aborted in storage');
    await client.abortUpload(n, id!);
  }

  // --- the cloud down ------------------------------------------------------------------------------
  tc.setDown(true);
  assert((await code(() => client.exists([name('a', '1')]))) === 'offline', 'cloud down → offline');
  tc.setDown(false);

  // --- a detached Mac reads but can't upload -------------------------------------------------------
  {
    const { codes, upload } = await codesForKey(keys.key);
    await client.replaceRecovery(upload);
    assert(JSON.stringify(await client.recoveryLeft()) === JSON.stringify({ left: 8, withKey: 8 }), 'eight codes with key copies');
    const { proof } = await deriveFromCode(codes[0]);
    const rec = await recoverWithCode(tc.url, proof, 'New Mac', tc.fetch);
    assert(rec.token && rec.keyCopy === upload[0].keyCopy, 'recovered with the key copy');
    const detached = createBackupClient({ url: tc.url, token: rec.token, fetch: tc.fetch });
    assert((await code(() => detached.upload(name('a', '7'), 100, encrypter(name('a', '7'), new Uint8Array(10))))) === 'detached', 'detached → detached on upload');
    assert((await detached.exists([name('a', '1')])).has(name('a', '1')), 'a detached Mac still reads');
    assert((await code(() => recoverWithCode(tc.url, proof, 'Again', tc.fetch))) === 'refused', 'a spent code is refused');
  }

  // --- audit, then an emptied bucket -------------------------------------------------------------------
  {
    const a = await client.audit();
    assert(a.missing === 0 && a.checked > 0, `audit: ${JSON.stringify(a)}`);
    tc.fake.objects.clear();
    assert((await code(() => client.audit())) === 'storage_empty', 'emptied bucket → storage_empty');
  }
} finally {
  tc.stop();
}
console.log('OK');
