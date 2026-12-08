/**
 * Run Booth Cloud locally on :8787 with a fresh data directory and a random
 * setup secret, for trying it against a throwaway desktop server. It serves
 * the phone app from cloud/public: build it first with `bun run build:cloud`.
 * Ctrl-C stops it; the data directory is left behind for poking at with
 * sqlite3. Set BOOTH_CLOUD_DISCOGS_TOKEN (optional) to try Discogs from the
 * phone; that token's collection is real, so add or remove only on purpose.
 *
 * With --env <file> (the BOOTH_CLOUD_B2_* variables, chmod 600) cloud backup
 * uses that bucket. The file must name a folder (BOOTH_CLOUD_B2_PREFIX), and
 * its key should be limited to it, so a test run can't reach a deployed
 * cloud's backup in the same bucket. `kill -USR1 <pid>` runs backup
 * housekeeping now instead of waiting for the daily timer.
 *
 * Run: bun scripts/cloud-dev.ts [--env ~/.booth/b2-sandbox.env]
 */
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCloud, LIMITS } from '../cloud/server';
import { createStorage, storageConfigFromEnv } from '../cloud/storage';
import { readEnvFile } from './b2-env';

function die(msg: string): never {
  console.error(`FAIL: ${msg}`);
  process.exit(1);
}

const args = process.argv.slice(2);
const envAt = args.indexOf('--env');
if (envAt >= 0 && !args[envAt + 1]) die('usage: bun scripts/cloud-dev.ts [--env <file>]');
let storageCfg: ReturnType<typeof storageConfigFromEnv> = null;
if (envAt >= 0) {
  try { storageCfg = storageConfigFromEnv(readEnvFile(args[envAt + 1], die)); } catch (e) { die(e instanceof Error ? e.message : String(e)); }
  if (!storageCfg) die('the env file needs all five BOOTH_CLOUD_B2_* variables');
  if (!storageCfg.prefix) die('the env file needs BOOTH_CLOUD_B2_PREFIX: a test cloud keeps to its own folder of the bucket');
}

const port = 8787;
const dataDir = mkdtempSync(join(tmpdir(), 'booth-cloud-dev-'));
// 48 hex characters: above the cloud's 32-character minimum.
const setupSecret = Buffer.from(crypto.getRandomValues(new Uint8Array(24))).toString('hex');

// Optional: Booth Cloud's own Discogs token, so search and add/remove work locally too.
const discogsToken = process.env.BOOTH_CLOUD_DISCOGS_TOKEN || undefined;
const publicDir = join(import.meta.dir, '..', 'cloud', 'public');
const cloud = createCloud({ dataDir, migrationsDir: join(import.meta.dir, '..', 'src', 'lib', 'server', 'db', 'migrations'), setupSecret, discogsToken, publicDir, storage: storageCfg ? createStorage(storageCfg) : undefined });
// The same server settings as `bun cloud/server.ts`.
const server = Bun.serve({ port, fetch: (req, srv) => cloud.fetch(req, srv), idleTimeout: 60, maxRequestBodySize: LIMITS.snapshot + 1024 * 1024 });

console.log(`Booth Cloud on http://localhost:${port}
data:         ${dataDir}
setup secret: ${setupSecret}   (shown once; it is not saved anywhere)
discogs:      ${discogsToken ? 'using BOOTH_CLOUD_DISCOGS_TOKEN' : 'off (set BOOTH_CLOUD_DISCOGS_TOKEN to search Discogs from the phone)'}
backup:       ${storageCfg ? `bucket ${storageCfg.bucket}, folder ${storageCfg.prefix} (kill -USR1 ${process.pid} runs housekeeping now)` : 'off (pass --env <file> to use a B2 bucket)'}
phone app:    ${existsSync(join(publicDir, 'index.html')) ? `http://localhost:${port}/` : 'not built (run bun run build:cloud first)'}

Try it against a throwaway desktop server on :5197 (a scratch copy of the
library and every BOOTH_*_PATH in scratch, never your real ones: the recipe
is in cloud/README.md):

  1. connect the desktop:
     curl -X POST localhost:5197/api/cloud/connect -H 'content-type: application/json' \\
       -d '{"url":"http://localhost:${port}","setupSecret":"${setupSecret}"}'

  2. get a pairing code:
     curl -X POST localhost:5197/api/cloud/pair

  3. claim it as a phone (prints the phone's token):
     curl -X POST localhost:${port}/api/cloud/v1/pair/claim -H 'content-type: application/json' \\
       -d '{"code":"<code from step 2>","deviceName":"Phone","returnToken":true}'
`);

process.on('SIGUSR1', () => {
  if (!storageCfg) return console.log('[cloud-dev] no backup storage: housekeeping skipped');
  console.log('[cloud-dev] running backup housekeeping');
  cloud.backupHousekeeping()
    .then((r) => console.log('[cloud-dev] housekeeping done', JSON.stringify(r ?? {})))
    .catch((e) => console.error(`[cloud-dev] housekeeping failed: ${e instanceof Error ? e.message : String(e)}`));
});

process.on('SIGINT', () => {
  server.stop(true);
  cloud.close();
  process.exit(0);
});
