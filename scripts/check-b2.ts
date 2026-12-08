/**
 * Check a B2 bucket before Booth Cloud uses it: its settings, then a round trip
 * through the same storage client and presigned links the cloud hands out.
 *
 *   bun scripts/check-b2.ts --env ~/.booth/b2-check.env   a real bucket
 *   bun scripts/check-b2.ts --fake                        the local stand-in
 *
 * The env file holds the five BOOTH_CLOUD_B2_* variables (KEY=value lines) and
 * must be readable by you alone (chmod 600). Settings, real bucket only, via
 * B2's native API: private, lifecycle keeping only the last version, no CORS
 * rules, SSE-B2 on, a key limited to this bucket with exactly the capabilities
 * the cloud needs, and, with BOOTH_CLOUD_B2_PREFIX, the folder it's limited to.
 * Round trip, under `check/` (inside the folder, if there is one): list; a presigned 1 MiB PUT,
 * HEAD, ranged GET and DELETE; a two-part multipart upload completed and
 * deleted; a multipart upload started and aborted. Exits non-zero naming the
 * first failing step. Never prints the key or a link.
 */
import { randomBytes } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { createStorage, storageConfigFromEnv, type ObjectStorage, type StorageConfig } from '../cloud/storage';
import { startFakeS3 } from './fake-s3';

const NEEDED = ['listBuckets', 'listFiles', 'readFiles', 'writeFiles', 'deleteFiles'];
const MIB = 1024 * 1024;
const TTL = 15 * 60;

function die(msg: string): never {
  console.error(`FAIL: ${msg}`);
  process.exit(1);
}
const ok = (msg: string) => console.log(`ok    ${msg}`);
const warn = (msg: string) => console.log(`warn  ${msg}`);

/** Strip anything link- or key-shaped from an error before it's printed. */
function clean(e: unknown, secrets: string[]): string {
  let s = e instanceof Error ? e.message : String(e);
  for (const x of secrets) if (x) s = s.split(x).join('<redacted>');
  return s.replace(/https?:\/\/\S+/g, '<link>');
}

function readEnvFile(arg: string): Record<string, string> {
  const path = arg.replace(/^~(?=\/)/, homedir());
  let mode: number;
  try { mode = statSync(path).mode; } catch { die(`no env file at ${arg}`); }
  if (mode & 0o077) die(`${arg} is readable by others; run chmod 600 ${arg}`);
  const env: Record<string, string> = {};
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    const m = line.match(/^\s*(?:export\s+)?([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m) env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
  return env;
}

/** The bucket's settings and the key's reach, from B2's native API. */
async function checkSettings(cfg: StorageConfig): Promise<void> {
  const auth = await fetch('https://api.backblazeb2.com/b2api/v4/b2_authorize_account', {
    headers: { authorization: `Basic ${Buffer.from(`${cfg.keyId}:${cfg.appKey}`).toString('base64')}` },
  });
  if (!auth.ok) throw new Error(`authorize answered ${auth.status}`);
  const a = await auth.json() as any;
  const storage = a.apiInfo?.storageApi ?? a;
  // v4 nests capabilities and buckets under `allowed`; a v3 answer had them on storageApi itself.
  const allowed = storage.allowed ?? storage;
  const caps: string[] = allowed.capabilities ?? [];
  const missing = NEEDED.filter((c) => !caps.includes(c));
  if (missing.length) throw new Error(`the key lacks ${missing.join(', ')}`);
  const extra = caps.filter((c) => !NEEDED.includes(c));
  if (extra.length) warn(`the key can also ${extra.join(', ')}; make one with only ${NEEDED.join(', ')}`);
  else ok('key capabilities are exactly what the cloud needs');
  const keyPrefix: string | null = allowed.namePrefix ?? null;
  if (keyPrefix && keyPrefix !== cfg.prefix) throw new Error(`the key is limited to folder ${keyPrefix} but BOOTH_CLOUD_B2_PREFIX is ${cfg.prefix || 'unset'}`);
  if (cfg.prefix && !keyPrefix) warn(`the key reaches the whole bucket; one limited to ${cfg.prefix} keeps this cloud out of others' folders`);
  else if (keyPrefix) ok(`key is limited to folder ${keyPrefix}`);
  const buckets: { name?: string }[] = allowed.buckets ?? (allowed.bucketName ? [{ name: allowed.bucketName }] : []);
  if (buckets.length !== 1 || buckets[0].name !== cfg.bucket) throw new Error('the key is not limited to this one bucket');
  ok('key is limited to this bucket');

  const res = await fetch(`${storage.apiUrl}/b2api/v4/b2_list_buckets`, {
    method: 'POST',
    headers: { authorization: a.authorizationToken, 'content-type': 'application/json' },
    body: JSON.stringify({ accountId: a.accountId, bucketName: cfg.bucket }),
  });
  if (!res.ok) throw new Error(`list buckets answered ${res.status}`);
  const b = ((await res.json()) as any).buckets?.[0];
  if (!b) throw new Error('the bucket was not found');
  if (b.bucketType !== 'allPrivate') throw new Error(`the bucket is ${b.bucketType}, not private`);
  ok('bucket is private');
  const rules: any[] = b.lifecycleRules ?? [];
  const keepLast = rules.some((r) => (r.fileNamePrefix ?? '') === '' && r.daysFromHidingToDeleting === 1 && !r.daysFromUploadingToHiding);
  if (!keepLast) throw new Error('lifecycle is not "keep only the last version" (daysFromHidingToDeleting 1 on the whole bucket)');
  ok('lifecycle keeps only the last version');
  if ((b.corsRules ?? []).length) throw new Error('the bucket has CORS rules; it needs none');
  ok('no CORS rules');
  const sse = b.defaultServerSideEncryption;
  if (sse?.isClientAuthorizedToRead === false) warn('the key cannot read the encryption setting; check SSE-B2 in the B2 web UI');
  else if (sse?.value?.mode !== 'SSE-B2') throw new Error('default encryption (SSE-B2) is off');
  else ok('encryption at rest (SSE-B2) is on');
}

async function put(url: string, body: Uint8Array): Promise<Response> {
  const res = await fetch(url, { method: 'PUT', body });
  if (!res.ok) throw new Error(`PUT answered ${res.status}`);
  return res;
}

async function roundTrip(s: ObjectStorage): Promise<void> {
  const id = randomBytes(8).toString('hex');
  const single = `check/${id}-single`;
  const multi = `check/${id}-multi`;
  const abandoned = `check/${id}-abandoned`;
  const leftovers: (() => Promise<void>)[] = [];
  let step = '';
  try {
    step = 'list';
    for await (const _ of s.list('check/')) break;
    ok('list');

    step = 'single PUT through a link';
    const body = new Uint8Array(randomBytes(MIB));
    leftovers.push(() => s.delete(single));
    await put(await s.presignPut(single, TTL), body);
    ok(step);
    step = 'HEAD';
    if ((await s.head(single)) !== MIB) throw new Error('wrong size');
    ok(step);
    step = 'ranged GET through a link';
    const ranged = await fetch(await s.presignGet(single, TTL), { headers: { range: 'bytes=1000-1999' } });
    if (ranged.status !== 206) throw new Error(`answered ${ranged.status}`);
    if (!Buffer.from(await ranged.arrayBuffer()).equals(Buffer.from(body.subarray(1000, 2000)))) throw new Error('wrong bytes');
    ok(step);
    step = 'DELETE';
    await s.delete(single);
    if ((await s.head(single)) !== null) throw new Error('still there');
    ok(step);

    step = 'multipart upload';
    const uploadId = await s.createMultipart(multi);
    leftovers.push(() => s.abortMultipart(multi, uploadId), () => s.delete(multi));
    const p1 = new Uint8Array(randomBytes(5 * MIB));
    const p2 = new Uint8Array(randomBytes(1000));
    const e1 = (await put(await s.presignPart(multi, uploadId, 1, TTL), p1)).headers.get('etag');
    const e2 = (await put(await s.presignPart(multi, uploadId, 2, TTL), p2)).headers.get('etag');
    const listed = await s.listParts(multi, uploadId);
    if (listed.length !== 2) throw new Error(`${listed.length} parts listed, expected 2`);
    await s.completeMultipart(multi, uploadId, [{ part: 1, etag: e1 ?? listed[0].etag }, { part: 2, etag: e2 ?? listed[1].etag }]);
    if ((await s.head(multi)) !== p1.byteLength + p2.byteLength) throw new Error('completed object has the wrong size');
    await s.delete(multi);
    ok('multipart upload in two parts, completed and deleted');

    step = 'abandoned multipart upload';
    const abId = await s.createMultipart(abandoned);
    leftovers.push(() => s.abortMultipart(abandoned, abId));
    if (!(await s.listMultipartUploads()).some((u) => u.uploadId === abId)) throw new Error('not listed');
    await s.abortMultipart(abandoned, abId);
    if ((await s.listMultipartUploads()).some((u) => u.uploadId === abId)) throw new Error('still listed after abort');
    ok('multipart upload started, listed and aborted');
    leftovers.length = 0;
  } catch (e) {
    for (const undo of leftovers) await undo().catch(() => {});
    throw new Error(`${step}: ${e instanceof Error ? e.message : String(e)}`);
  }
}

const args = process.argv.slice(2);
let cfg: StorageConfig;
let stop = () => {};
if (args.includes('--fake')) {
  const creds = { accessKeyId: 'AKIAFAKECHECK', secretAccessKey: 'fake-secret-not-real', bucket: 'booth-check', region: 'us-west-004' };
  const fake = startFakeS3(creds);
  stop = fake.stop;
  cfg = { endpoint: fake.endpoint, region: creds.region, bucket: creds.bucket, keyId: creds.accessKeyId, appKey: creds.secretAccessKey };
} else {
  const i = args.indexOf('--env');
  if (i < 0 || !args[i + 1]) die('usage: bun scripts/check-b2.ts --env <file> | --fake');
  const c = storageConfigFromEnv(readEnvFile(args[i + 1]));
  if (!c) die('the env file needs all five BOOTH_CLOUD_B2_* variables');
  cfg = c;
}
const secrets = [cfg.appKey, cfg.keyId];

try {
  if (args.includes('--fake')) warn('settings skipped: the stand-in has no native API');
  else {
    try { await checkSettings(cfg); } catch (e) { die(`settings: ${clean(e, secrets)}`); }
  }
  try { await roundTrip(createStorage(cfg)); } catch (e) { die(clean(e, secrets)); }
  console.log(`OK: bucket ${cfg.bucket}${cfg.prefix ? `, folder ${cfg.prefix},` : ''} is ready for Booth Cloud`);
} finally {
  stop();
}
