/**
 * Booth Cloud's storage client against the local B2 stand-in. Load-bearing:
 *  - presigned PUT and GET links work, ranged GETs work, a tampered or expired link is refused;
 *  - multipart uploads create, list, complete and abort;
 *  - listing pages through more than one page of keys and filters by prefix;
 *  - delete removes; head gives the size or null;
 *  - without all five B2 variables there is no storage config.
 *
 * Run: bun verify scripts/verify-cloud-storage.ts
 */
import { startFakeS3 } from './fake-s3';
import { createStorage, storageConfigFromEnv } from '../cloud/storage';

function fail(msg: string): never { console.error(`FAIL: ${msg}`); process.exit(1); }
function assert(cond: unknown, msg: string): asserts cond { if (!cond) fail(msg); }
const bytes = (n: number, seed = 1) => Uint8Array.from({ length: n }, (_, i) => (i * 31 + seed) & 255);

let clock = new Date();
const creds = { accessKeyId: 'AKIAFAKEFAKEFAKE', secretAccessKey: 'fake-secret-not-real', bucket: 'booth-test', region: 'us-west-004' };
const fake = startFakeS3({ ...creds, now: () => clock });
try {
  const s = createStorage({ endpoint: fake.endpoint, region: creds.region, bucket: creds.bucket, keyId: creds.accessKeyId, appKey: creds.secretAccessKey });
  const key = 'a/' + 'f'.repeat(64);

  // Single PUT and ranged GET through presigned links.
  const put = await s.presignPut(key, 900);
  assert(!put.includes(creds.secretAccessKey), 'link never carries the secret');
  assert((await fetch(put, { method: 'PUT', body: bytes(1000) })).ok, 'presigned PUT works');
  assert(await s.head(key) === 1000, 'head gives size');
  assert(await s.head('a/' + '0'.repeat(64)) === null, 'head of a missing key is null');
  const get = await s.presignGet(key, 900);
  const ranged = await fetch(get, { headers: { range: 'bytes=10-19' } });
  const rangedBytes = new Uint8Array(await ranged.arrayBuffer());
  assert(ranged.status === 206 && rangedBytes.byteLength === 10 && rangedBytes[0] === bytes(1000)[10], 'ranged GET');
  assert((await fetch(get.replace(/X-Amz-Signature=[0-9a-f]+/, 'X-Amz-Signature=' + '0'.repeat(64)))).status === 403, 'tampered link refused');
  const badClient = createStorage({ endpoint: fake.endpoint, region: creds.region, bucket: creds.bucket, keyId: creds.accessKeyId, appKey: 'wrong' });
  assert((await fetch(await badClient.presignGet(key, 900))).status === 403, 'link signed with the wrong key refused');
  let threw = false;
  try { await badClient.head(key); } catch { threw = true; }
  assert(threw, 'a signed call with the wrong key fails loudly, not as missing');

  // Expiry: past 900 s the link is refused.
  clock = new Date(clock.getTime() + 899_000);
  assert((await fetch(get)).ok, 'link works inside its lifetime');
  clock = new Date(clock.getTime() + 2_000);
  assert((await fetch(get)).status === 403, 'expired link refused');
  clock = new Date();

  // Multipart: 5 MiB + 1 KiB.
  const mkey = 'a/' + 'e'.repeat(64);
  const uploadId = await s.createMultipart(mkey);
  const p1 = await fetch(await s.presignPart(mkey, uploadId, 1, 900), { method: 'PUT', body: bytes(5 * 1024 * 1024, 2) });
  const p2 = await fetch(await s.presignPart(mkey, uploadId, 2, 900), { method: 'PUT', body: bytes(1024, 3) });
  assert(p1.ok && p2.ok && p1.headers.get('etag') && p2.headers.get('etag'), 'parts upload and answer an ETag');
  const parts = await s.listParts(mkey, uploadId);
  assert(parts.length === 2 && parts[0].part === 1 && parts[0].size === 5 * 1024 * 1024 && parts[1].etag === p2.headers.get('etag'), `list parts: ${JSON.stringify(parts)}`);
  assert((await s.listMultipartUploads()).some((u) => u.uploadId === uploadId && u.key === mkey), 'upload listed while open');
  await s.completeMultipart(mkey, uploadId, parts.map((p) => ({ part: p.part, etag: p.etag })));
  assert(await s.head(mkey) === 5 * 1024 * 1024 + 1024, 'completed object has the summed size');
  assert(fake.objects.get(mkey)![5 * 1024 * 1024] === bytes(1024, 3)[0], 'parts joined in order');

  // Abort.
  const akey = 'a/' + 'd'.repeat(64);
  const aid = await s.createMultipart(akey);
  await fetch(await s.presignPart(akey, aid, 1, 900), { method: 'PUT', body: bytes(10) });
  await s.abortMultipart(akey, aid);
  assert((await s.listMultipartUploads()).length === 0, 'no open uploads after abort');
  assert(await s.head(akey) === null, 'aborted upload leaves no object');

  // Listing 1,050 keys across pages, and by prefix.
  for (let i = 0; i < 1050; i++) fake.objects.set(`t/${i.toString(16).padStart(64, '0')}`, bytes(i % 7));
  const all: { key: string; size: number }[] = [];
  for await (const o of s.list()) all.push(o);
  assert(all.length === 1052, `list gives every key: ${all.length}`);
  const listCalls = fake.requests.filter((r) => r.method === 'GET' && r.query.includes('list-type=2')).length;
  assert(listCalls >= 2, 'list pages through more than one request');
  const tOnly: string[] = [];
  for await (const o of s.list('t/')) tOnly.push(o.key);
  assert(tOnly.length === 1050 && tOnly.every((k) => k.startsWith('t/')), 'prefix filters');
  assert(all.find((o) => o.key === key)?.size === 1000, 'list gives sizes');

  // A listing that says "more" without saying where from fails rather than stopping short.
  const noToken: typeof fetch = (async (input: Request | string | URL, init?: RequestInit) => {
    const res = await fetch(input as Request, init);
    const url = input instanceof Request ? input.url : String(input);
    if (!url.includes('list-type=2')) return res;
    return new Response((await res.text()).replace(/<NextContinuationToken>[^<]*<\/NextContinuationToken>/, ''), { status: res.status, headers: res.headers });
  }) as typeof fetch;
  const cut = createStorage({ endpoint: fake.endpoint, region: creds.region, bucket: creds.bucket, keyId: creds.accessKeyId, appKey: creds.secretAccessKey }, noToken);
  let cutThrew = false;
  try { for await (const _ of cut.list()) { /* drain */ } } catch { cutThrew = true; }
  assert(cutThrew, 'a truncated listing with no token throws');

  // Delete.
  await s.delete(key);
  assert(await s.head(key) === null, 'deleted object is gone');
  await s.delete(key); // deleting again is fine

  // Config from the environment.
  assert(storageConfigFromEnv({}) === null, 'no config without all five variables');
  const env = { BOOTH_CLOUD_B2_ENDPOINT: 'https://s3.example', BOOTH_CLOUD_B2_REGION: 'r', BOOTH_CLOUD_B2_BUCKET: 'b', BOOTH_CLOUD_B2_KEY_ID: 'k', BOOTH_CLOUD_B2_APP_KEY: 's' };
  assert(storageConfigFromEnv({ ...env, BOOTH_CLOUD_B2_APP_KEY: '' }) === null, 'an empty variable counts as missing');
  const cfg = storageConfigFromEnv(env);
  assert(cfg?.endpoint === 'https://s3.example' && cfg.bucket === 'b' && cfg.keyId === 'k' && cfg.appKey === 's' && cfg.region === 'r', 'config read from all five');

  // A folder per user: everything stays under it, and nothing outside it is seen or touched.
  assert(storageConfigFromEnv(env)?.prefix === '', 'no folder by default');
  assert(storageConfigFromEnv({ ...env, BOOTH_CLOUD_B2_PREFIX: '/u/k3x9/' })?.prefix === 'u/k3x9/', 'folder normalised to one trailing slash');
  let badPrefix = false;
  try { storageConfigFromEnv({ ...env, BOOTH_CLOUD_B2_PREFIX: 'u/../x' }); } catch { badPrefix = true; }
  assert(badPrefix, 'a folder with .. or odd characters is refused loudly, not ignored');
  const base = { endpoint: fake.endpoint, region: creds.region, bucket: creds.bucket, keyId: creds.accessKeyId, appKey: creds.secretAccessKey };
  const mine = createStorage({ ...base, prefix: 'u/one/' });
  const theirs = createStorage({ ...base, prefix: 'u/two/' });
  const k = 'a/' + 'c'.repeat(64);
  assert((await fetch(await mine.presignPut(k, 900), { method: 'PUT', body: bytes(100) })).ok, 'PUT under a folder');
  assert(fake.objects.has(`u/one/${k}`) && !fake.objects.has(k), 'the object lands inside the folder');
  assert(await mine.head(k) === 100 && await theirs.head(k) === null, 'head sees only its own folder');
  assert((await fetch(await mine.presignGet(k, 900))).status === 200, 'GET under a folder');
  const listed: string[] = [];
  for await (const o of mine.list()) listed.push(o.key);
  assert(listed.join() === k, `list shows its own keys without the folder: ${listed.join()}`);
  const none: string[] = [];
  for await (const o of theirs.list()) none.push(o.key);
  assert(none.length === 0, 'another folder lists nothing of it');
  const myUp = await mine.createMultipart(k);
  const theirUp = await theirs.createMultipart(k);
  const ups = await mine.listMultipartUploads();
  assert(ups.length === 1 && ups[0].uploadId === myUp && ups[0].key === k, `uploads listed are only its own, without the folder: ${JSON.stringify(ups)}`);
  await mine.abortMultipart(k, myUp);
  await theirs.abortMultipart(k, theirUp);
  await theirs.delete(k);
  assert(await mine.head(k) === 100, "deleting in another folder doesn't touch it");
  await mine.delete(k);
  assert(!fake.objects.has(`u/one/${k}`), 'deleted inside its folder');

  // Unsigned requests are refused.
  assert((await fetch(`${fake.endpoint}/${creds.bucket}/${mkey}`)).status === 403, 'unsigned request refused');
} finally {
  fake.stop();
}
console.log('OK: storage client signs links and calls that the B2 stand-in accepts');
