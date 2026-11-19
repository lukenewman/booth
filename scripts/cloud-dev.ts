/**
 * Run Booth Cloud locally on :8787 with a fresh data directory and a random
 * setup secret, for trying it against a throwaway desktop server. Nothing is
 * served at / (no phone pages yet). Ctrl-C stops it; the data directory is
 * left behind for poking at with sqlite3. Set BOOTH_CLOUD_DISCOGS_TOKEN
 * (optional) to try Discogs search from the phone.
 *
 * Run: bun scripts/cloud-dev.ts
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCloud, LIMITS } from '../cloud/server';

const port = 8787;
const dataDir = mkdtempSync(join(tmpdir(), 'booth-cloud-dev-'));
// 48 hex characters: above the cloud's 32-character minimum.
const setupSecret = Buffer.from(crypto.getRandomValues(new Uint8Array(24))).toString('hex');

// Optional: Booth Cloud's own Discogs token, so search and add/remove work locally too.
const discogsToken = process.env.BOOTH_CLOUD_DISCOGS_TOKEN || undefined;
const cloud = createCloud({ dataDir, migrationsDir: join(import.meta.dir, '..', 'src', 'lib', 'server', 'db', 'migrations'), setupSecret, discogsToken });
// The same server settings as `bun cloud/server.ts`.
const server = Bun.serve({ port, fetch: (req, srv) => cloud.fetch(req, srv), idleTimeout: 60, maxRequestBodySize: LIMITS.snapshot + 1024 * 1024 });

console.log(`Booth Cloud on http://localhost:${port}
data:         ${dataDir}
setup secret: ${setupSecret}   (shown once; it is not saved anywhere)
discogs:      ${discogsToken ? 'using BOOTH_CLOUD_DISCOGS_TOKEN' : 'off (set BOOTH_CLOUD_DISCOGS_TOKEN to search Discogs from the phone)'}

Try it against a throwaway desktop server on :5197 (scratch library copy and
scratch BOOTH_SETTINGS_PATH, never your real one):

  1. connect the desktop:
     curl -X POST localhost:5197/api/cloud/connect -H 'content-type: application/json' \\
       -d '{"url":"http://localhost:${port}","setupSecret":"${setupSecret}"}'

  2. get a pairing code:
     curl -X POST localhost:5197/api/cloud/pair

  3. claim it as a phone (prints the phone's token):
     curl -X POST localhost:${port}/api/cloud/v1/pair/claim -H 'content-type: application/json' \\
       -d '{"code":"<code from step 2>","deviceName":"Phone","returnToken":true}'
`);

process.on('SIGINT', () => {
  server.stop(true);
  cloud.close();
  process.exit(0);
});
