/**
 * The Mac's Booth Cloud panel, below the UI: the words it shows and the two
 * desktop routes it reads.
 *  1. sync problems in plain words, naming the side that's behind when the
 *     migrations differ ("Booth Cloud needs updating" vs "Booth needs updating");
 *  2. recovery codes grouped XXXX-XXXX-XXXX-XXXX, times as "10 seconds ago",
 *     the pairing countdown as m:ss;
 *  3. GET /api/cloud/devices lists the cloud's devices and marks this Mac;
 *     DELETE ?id= removes a phone, refuses this Mac, 404s an unknown id;
 *     both 409 with no cloud, 502 when it can't be reached;
 *  4. GET /api/cloud/status carries both migrations, and never the token.
 *
 * The cloud runs in-process on a random localhost port; the desktop routes are
 * called directly, with a scratch BOOTH_DB_PATH (the status route counts the outbox).
 *
 * Run: bun verify scripts/verify-cloud-panel.ts
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

function fail(msg: string): never { console.error(`FAIL: ${msg}`); process.exit(1); }
function assert(cond: unknown, msg: string): asserts cond { if (!cond) fail(msg); }

const scratch = mkdtempSync(join(tmpdir(), 'booth-cloud-panel-'));
// Before anything opens the database: never the real library.
process.env.BOOTH_DB_PATH = join(scratch, 'booth.db');
process.env.BOOTH_SETTINGS_PATH = join(scratch, 'settings.env');
delete process.env.BOOTH_CLOUD_URL;
delete process.env.BOOTH_CLOUD_TOKEN;
let server: ReturnType<typeof Bun.serve> | null = null;
let cloud: { close(): void } | null = null;
process.on('exit', () => {
  try { server?.stop(true); } catch { /* stopped */ }
  try { cloud?.close(); } catch { /* closed */ }
  rmSync(scratch, { recursive: true, force: true });
});

const { syncProblem, versionBehind, groupRecoveryCode, agoText, countdownText } = await import('../src/lib/cloudPanel');

// --- 1. Sync problems in plain words. ---
const older = '0040_old.sql', newer = '0050_new.sql';
assert(versionBehind(newer, older) === 'cloud', 'the cloud on an older migration is the side behind');
assert(versionBehind(older, newer) === 'desktop', 'the Mac on an older migration is the side behind');
assert(versionBehind(newer, newer) === null && versionBehind(newer, null) === null && versionBehind(null, newer) === null, 'same or unknown: nobody is behind');
const cloudBehind = syncProblem({ lastError: 'Booth Cloud needs updating to match this version of Booth.', desktopMigration: newer, cloudMigration: older });
assert(cloudBehind?.startsWith('Booth Cloud needs updating'), `cloud behind: ${cloudBehind}`);
const macBehind = syncProblem({ lastError: 'Booth needs updating to read edits from Booth Cloud.', desktopMigration: older, cloudMigration: newer });
assert(macBehind?.startsWith('Booth needs updating'), `Mac behind: ${macBehind}`);
// Named from the migrations even when the loop's last message says otherwise, or nothing.
assert(syncProblem({ lastError: null, desktopMigration: older, cloudMigration: newer })?.startsWith('Booth needs updating'), 'a version gap shows with no error yet');
assert(syncProblem({ lastError: null, desktopMigration: newer, cloudMigration: newer }) === null, 'no error, same version: nothing to say');
const unreachable = syncProblem({ lastError: 'Unable to connect. Is the computer able to access the url?', desktopMigration: newer, cloudMigration: null });
assert(unreachable?.startsWith("Can't reach Booth Cloud"), `network error: ${unreachable}`);
const refused = syncProblem({ lastError: 'GET /api/cloud/v1/edits → 401 {"error":"signed_out"}', desktopMigration: newer, cloudMigration: newer });
assert(refused?.includes('no longer accepts this Mac'), `401: ${refused}`);
const broken = syncProblem({ lastError: 'POST /api/cloud/v1/edits → 500 oops', desktopMigration: newer, cloudMigration: newer });
assert(broken?.includes('had a problem') && !broken.includes('oops'), `500: ${broken}`);
const other = syncProblem({ lastError: 'something odd', desktopMigration: newer, cloudMigration: newer });
assert(other !== null && !other.includes('something odd'), `anything else in plain words: ${other}`);

// --- 2. Codes, times, countdown. ---
assert(groupRecoveryCode('abcd2345efgh6789') === 'ABCD-2345-EFGH-6789', `grouped: ${groupRecoveryCode('abcd2345efgh6789')}`);
assert(groupRecoveryCode('ABCD-2345 efgh6789') === 'ABCD-2345-EFGH-6789', 'already grouped or spaced: the same');
const now = Date.parse('2026-11-19T12:00:00Z');
const ago = (ms: number) => agoText(new Date(now - ms).toISOString(), now);
assert(ago(2_000) === 'just now', ago(2_000));
assert(ago(10_000) === '10 seconds ago', ago(10_000));
assert(ago(61_000) === '1 minute ago', ago(61_000));
assert(ago(120_000) === '2 minutes ago', ago(120_000));
assert(ago(3 * 3_600_000) === '3 hours ago', ago(3 * 3_600_000));
assert(ago(2 * 86_400_000) === '2 days ago', ago(2 * 86_400_000));
assert(countdownText(299_400) === '4:59' && countdownText(5_000) === '0:05' && countdownText(-1) === '0:00', 'countdown m:ss');

// --- 3 and 4. The routes, against a real cloud. ---
const { createCloud } = await import('../cloud/server');
const { expectedMigration } = await import('../cloud/library');
const migrationsDir = join(process.cwd(), 'src/lib/server/db/migrations');
const SECRET = 'a-setup-secret-that-is-long-enough-1234';
const c = createCloud({ dataDir: join(scratch, 'cloud'), migrationsDir, setupSecret: SECRET });
cloud = c;
server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: (req, srv) => c.fetch(req, srv) });
const base = `http://127.0.0.1:${server.port}`;

const devicesRoute = await import('../src/routes/api/cloud/devices/+server');
const statusRoute = await import('../src/routes/api/cloud/status/+server');
const { setEnv } = await import('../src/lib/server/env');
const { latestMigration } = await import('../src/lib/server/db/migrate');
const ev = (path: string) => ({ url: new URL(`http://localhost${path}`) }) as never;
const body = async (res: Response) => ({ status: res.status, data: (await res.json()) as any });

// No cloud configured.
assert((await body(await devicesRoute.GET(ev('/api/cloud/devices')))).status === 409, 'devices: 409 with no cloud');
assert((await body(await devicesRoute.DELETE(ev('/api/cloud/devices?id=x')))).status === 409, 'remove: 409 with no cloud');

const setup = await (await fetch(`${base}/api/cloud/v1/setup`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ secret: SECRET, deviceName: 'Studio Mac' }) })).json() as { token: string };
setEnv('BOOTH_CLOUD_URL', base);
setEnv('BOOTH_CLOUD_TOKEN', setup.token);
const pair = await (await fetch(`${base}/api/cloud/v1/pair`, { method: 'POST', headers: { authorization: `Bearer ${setup.token}` } })).json() as { code: string };
const claim = await fetch(`${base}/api/cloud/v1/pair/claim`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: pair.code, deviceName: 'iPhone', returnToken: true }) });
assert(claim.status === 200, `phone paired: ${claim.status}`);

const listed = await body(await devicesRoute.GET(ev('/api/cloud/devices')));
assert(listed.status === 200 && listed.data.devices.length === 2, `devices listed: ${JSON.stringify(listed)}`);
const mac = listed.data.devices.find((d: any) => d.kind === 'desktop');
const phone = listed.data.devices.find((d: any) => d.kind === 'phone');
assert(mac?.name === 'Studio Mac' && mac.thisMac === true, 'this Mac is marked');
assert(phone?.name === 'iPhone' && phone.thisMac === false && typeof phone.lastSeenAt === 'string', 'the phone, with when it was last seen');
assert(!JSON.stringify(listed.data).includes(setup.token), 'the device list never carries the token');

const refuseMac = await body(await devicesRoute.DELETE(ev(`/api/cloud/devices?id=${mac.id}`)));
assert(refuseMac.status === 403, `this Mac can't be removed from here: ${refuseMac.status}`);
assert((await body(await devicesRoute.DELETE(ev('/api/cloud/devices?id=nope')))).status === 404, 'an unknown id is 404');
assert((await body(await devicesRoute.DELETE(ev('/api/cloud/devices')))).status === 400, 'no id is 400');
const removed = await body(await devicesRoute.DELETE(ev(`/api/cloud/devices?id=${phone.id}`)));
assert(removed.status === 200 && removed.data.ok, `phone removed: ${JSON.stringify(removed)}`);
const after = await body(await devicesRoute.GET(ev('/api/cloud/devices')));
assert(after.data.devices.length === 1 && after.data.devices[0].kind === 'desktop', 'the phone is gone');

const status = await body(await statusRoute.GET(ev('/api/cloud/status')));
assert(status.status === 200 && status.data.configured === true, 'status: configured');
assert(status.data.desktopMigration === latestMigration(), `status carries this Mac's migration: ${status.data.desktopMigration}`);
assert(status.data.cloudMigration === expectedMigration(migrationsDir), `status carries the cloud's migration: ${status.data.cloudMigration}`);
assert(!JSON.stringify(status.data).includes(setup.token), 'status never carries the token');

// Unreachable.
server.stop(true);
server = null;
assert((await body(await devicesRoute.GET(ev('/api/cloud/devices')))).status === 502, 'devices: 502 when the cloud is unreachable');
const down = await body(await statusRoute.GET(ev('/api/cloud/status')));
assert(down.data.cloud === null && down.data.cloudMigration === null, 'status: no cloud answer, no cloud migration');

console.log('OK: cloud panel words, devices route and status migrations');
process.exit(0);
