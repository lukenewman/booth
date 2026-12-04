/**
 * A real Booth Cloud, in-process, backed by the local B2 stand-in, for the
 * cloud backup tests. `fetch` sends requests for the cloud's address to the
 * cloud and everything else (presigned links) to the real network, where the
 * fake S3 listens.
 *
 *  - `dropNextAnswer(suffix)`: the next request whose path ends with `suffix`
 *    reaches the cloud, which handles it, but the caller sees a network error
 *    (an answer lost on the way back).
 *  - `setDown(true)`: the cloud can't be reached at all.
 *  - `advance(ms)`: moves the fake storage's clock (links expire).
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCloud } from '../cloud/server';
import { createStorage } from '../cloud/storage';
import { startFakeS3, type FakeS3 } from './fake-s3';

const SECRET = 'a-setup-secret-that-is-long-enough-1234';

export interface TestCloud {
  cloud: ReturnType<typeof createCloud>;
  fake: FakeS3;
  url: string;
  dataDir: string;
  desktopToken: string;
  /** The recovery codes the cloud made at setup. */
  setupCodes: string[];
  fetch: typeof fetch;
  dropNextAnswer(pathSuffix: string): void;
  setDown(down: boolean): void;
  advance(ms: number): void;
  stop(): void;
}

export async function startTestCloud(): Promise<TestCloud> {
  let offsetMs = 0;
  const creds = { accessKeyId: 'AKIAFAKEFAKEFAKE', secretAccessKey: 'fake-secret-not-real', bucket: 'booth-test', region: 'us-west-004' };
  const fake = startFakeS3({ ...creds, now: () => new Date(Date.now() + offsetMs) });
  const storage = createStorage({ endpoint: fake.endpoint, region: creds.region, bucket: creds.bucket, keyId: creds.accessKeyId, appKey: creds.secretAccessKey });
  const dataDir = mkdtempSync(join(tmpdir(), 'booth-cloud-backup-'));
  const cloud = createCloud({ dataDir, migrationsDir: join(process.cwd(), 'src/lib/server/db/migrations'), setupSecret: SECRET, storage });
  const url = 'http://cloud.test';
  const drops: string[] = [];
  let down = false;

  const testFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init);
    if (!req.url.startsWith(url + '/')) return fetch(req);
    if (down) throw new TypeError('fetch failed: the cloud is down');
    const path = new URL(req.url).pathname;
    const drop = drops.findIndex((s) => path.endsWith(s));
    const res = await cloud.fetch(req);
    if (drop >= 0) {
      drops.splice(drop, 1);
      await res.arrayBuffer();
      throw new TypeError('fetch failed: connection reset');
    }
    return res;
  }) as typeof fetch;

  const setup = await testFetch(`${url}/api/cloud/v1/setup`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ secret: SECRET, deviceName: 'Mac' }),
  });
  if (!setup.ok) throw new Error(`test cloud setup failed: ${setup.status}`);
  const s = (await setup.json()) as { token: string; recoveryCodes: string[] };

  return {
    cloud, fake, url, dataDir, desktopToken: s.token, setupCodes: s.recoveryCodes, fetch: testFetch,
    dropNextAnswer: (suffix) => { drops.push(suffix); },
    setDown: (d) => { down = d; },
    advance: (ms) => { offsetMs += ms; },
    stop: () => { cloud.close(); fake.stop(); },
  };
}
