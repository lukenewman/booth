/**
 * Starting Booth Cloud the way the Fly image does (`bun cloud/server.ts`). Load-bearing:
 *  - behind Fly (BOOTH_CLOUD_BEHIND_FLY=1) without BOOTH_CLOUD_ORIGIN it refuses to start,
 *    exits non-zero and says why (passkeys and the cross-site check need the pinned origin);
 *  - behind Fly with the origin set, it starts;
 *  - not behind Fly (local development) it starts without an origin.
 *
 * Run: bun verify scripts/verify-cloud-main.ts
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

function fail(msg: string): never { console.error(`FAIL: ${msg}`); process.exit(1); }
function assert(cond: unknown, msg: string): asserts cond { if (!cond) fail(msg); }

const root = join(import.meta.dir, '..');
const scratch = mkdtempSync(join(tmpdir(), 'booth-cloud-main-'));
let nextPort = 18000 + Math.floor(Math.random() * 2000);

/** Runs the main block with the given env; resolves when it exits or prints its listening line. */
async function start(env: Record<string, string>): Promise<{ exitCode: number | null; output: string }> {
  const dataDir = mkdtempSync(join(scratch, 'data-'));
  const base: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('BOOTH_CLOUD_')) base[k] = v;
  const proc = Bun.spawn(['bun', 'cloud/server.ts'], {
    cwd: root, stdout: 'pipe', stderr: 'pipe',
    env: { ...base, BOOTH_CLOUD_DATA: dataDir, PORT: String(nextPort++), ...env },
  });
  let output = '';
  const read = async (s: ReadableStream<Uint8Array>) => { for await (const c of s) output += new TextDecoder().decode(c); };
  void read(proc.stdout); void read(proc.stderr);
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    if (proc.exitCode !== null) { await Bun.sleep(50); return { exitCode: proc.exitCode, output }; }
    if (output.includes('listening on')) { proc.kill(); await proc.exited; return { exitCode: null, output }; }
    await Bun.sleep(50);
  }
  proc.kill();
  fail(`the server neither started nor exited within 10s; output: ${output}`);
}

try {
  {
    const r = await start({ BOOTH_CLOUD_BEHIND_FLY: '1' });
    assert(r.exitCode !== null && r.exitCode !== 0, `behind Fly without an origin it should refuse to start; it ${r.exitCode === null ? 'started' : `exited ${r.exitCode}`}`);
    assert(r.output.includes('BOOTH_CLOUD_ORIGIN'), `the refusal should name BOOTH_CLOUD_ORIGIN; output: ${r.output}`);
    assert(!r.output.includes('listening on'), 'it printed a listening line before refusing');
  }
  {
    const r = await start({ BOOTH_CLOUD_BEHIND_FLY: '1', BOOTH_CLOUD_ORIGIN: 'https://booth-cloud-test.fly.dev' });
    assert(r.exitCode === null, `behind Fly with an origin it should start; it exited ${r.exitCode}: ${r.output}`);
  }
  {
    const r = await start({});
    assert(r.exitCode === null, `not behind Fly it should start without an origin; it exited ${r.exitCode}: ${r.output}`);
  }
  console.log('OK: behind Fly the cloud refuses to start without BOOTH_CLOUD_ORIGIN, and starts with it or off Fly');
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
process.exit(0);
