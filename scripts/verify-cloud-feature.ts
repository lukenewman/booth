/**
 * Booth Cloud behind a build flag (BOO-238). Load-bearing:
 *  - a desktop build with VITE_BOOTH_CLOUD_FEATURE=0 (what the release workflow
 *    makes) carries no Booth Cloud panel in its client chunks, and its server
 *    refuses the cloud routes (the flag folded in, not read at run time);
 *  - the same build with the flag at 1 (what desktop/build.sh makes off CI)
 *    carries the panel and serves the routes, the positive control;
 *  - the same goes for the restore screens the first run opens, and neither
 *    build carries the first-run gallery or pretend run (BOO-251, BOO-205);
 *  - desktop/build.sh and packaging/build-mac.sh pick 1 off CI and 0 on it,
 *    and the release workflow passes 0 explicitly;
 *  - the address usage numbers go to (BOO-243) is in the server of a build made
 *    on CI, never in its page code, and nowhere in one made off CI.
 *
 * Builds into build/ twice; doesn't start a server (builds don't touch the
 * library, see verify-build-inert).
 *
 * Run: bun verify scripts/verify-cloud-feature.ts
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

function fail(msg: string): never { console.error(`FAIL: ${msg}`); process.exit(1); }
function assert(cond: unknown, msg: string): asserts cond { if (!cond) fail(msg); }

const root = process.cwd();
const files = (dir: string, ext: string) => {
  const out: string[] = [];
  (function walk(d: string) { for (const e of readdirSync(d, { withFileTypes: true })) e.isDirectory() ? walk(join(d, e.name)) : e.name.endsWith(ext) && out.push(join(d, e.name)); })(dir);
  return out.map((f) => readFileSync(f, 'utf8'));
};

const USAGE_URL = 'https://usage.example.test';
/** Both builds are given the usage address; only the one on CI may use it. */
function buildWith(flag: '0' | '1', ci: boolean) {
  const { CI: _ci, ...env } = process.env;
  const r = Bun.spawnSync(['bun', 'run', 'build'], { cwd: root, stdout: 'pipe', stderr: 'pipe', env: { ...env, ...(ci ? { CI: '1' } : {}), BOOTH_BUILD: '', VITE_BOOTH_CLOUD_FEATURE: flag, BOOTH_USAGE_URL: USAGE_URL, BOOTH_VERSION: 'v12.34.56' } });
  assert(r.exitCode === 0, `build with the flag at ${flag} failed: ${r.stderr.toString().slice(-800)}`);
  return { client: files(join(root, 'build/client/_app'), '.js'), server: files(join(root, 'build/server'), '.js') };
}

// The panel's own markers: its test id and the pairing endpoint only it calls.
const panel = (js: string[]) => js.some((s) => s.includes('data-testid="cloud-panel"') || s.includes('/api/cloud/pair'));

// The restore screens, which the first run and Settings both open, and the dev gallery's marker (firstRunStates.ts).
const restore = (js: string[]) => js.some((s) => s.includes('data-testid="restore-flow"'));
const gallery = (b: { client: string[]; server: string[] }) => [...b.client, ...b.server].some((s) => s.includes('booth-dev-first-run'));
assert(readFileSync(join(root, 'src/lib/dev/firstRunStates.ts'), 'utf8').includes('booth-dev-first-run'), 'the gallery lost the marker this looks for');

const off = buildWith('0', true);
assert(!panel(off.client), 'the release build still ships the Booth Cloud panel');
assert(!off.client.some((s) => s.includes('VITE_BOOTH_CLOUD_FEATURE')) && !off.server.some((s) => s.includes('VITE_BOOTH_CLOUD_FEATURE')), 'the flag was left as a run-time lookup');

// The server's 404 for the cloud routes is live only when the flag is off (folded away when on).
const gate = (js: string[]) => js.some((s) => s.includes('(cloud|restore|backup\\/cloud)'));
assert(gate(off.server), 'the release build\'s server doesn\'t refuse the cloud routes');

assert(!restore(off.client), 'the release build still ships the restore screens');
assert(!gallery(off), 'the release build carries the first-run gallery');

const address = (js: string[]) => js.some((s) => s.includes('usage.example.test'));
assert(address(off.server), 'the release build\'s server doesn\'t know where usage numbers go');
assert(!address(off.client), 'the release build\'s page code carries the usage address');
assert(off.server.some((s) => s.includes('12.34.56')) && !off.server.some((s) => s.includes('v12.34.56')), 'the release build doesn\'t know its version');

const on = buildWith('1', false);
assert(!address(on.server) && !address(on.client), 'a build made off CI carries the usage address');
assert(restore(on.client), 'a local build lost the restore screens');
assert(!gallery(on), 'a local build carries the first-run gallery');
assert(panel(on.client), 'a local build lost the Booth Cloud panel');
assert(!gate(on.server), 'a local build\'s server still refuses the cloud routes');

// The scripts' choice, read back from a shell with and without CI.
const pick = (ci: string) => {
  const line = readFileSync(join(root, 'desktop/build.sh'), 'utf8').split('\n').find((l) => l.startsWith('export VITE_BOOTH_CLOUD_FEATURE='));
  assert(line, 'desktop/build.sh no longer sets the flag');
  const r = Bun.spawnSync(['bash', '-c', `${line}; echo $VITE_BOOTH_CLOUD_FEATURE`], { env: { PATH: process.env.PATH ?? '', ...(ci ? { CI: ci } : {}) } });
  return r.stdout.toString().trim();
};
assert(pick('') === '1', `off CI the flag is ${pick('')}, expected 1`);
assert(pick('true') === '0', `on CI the flag is ${pick('true')}, expected 0`);
assert(readFileSync(join(root, 'packaging/build-mac.sh'), 'utf8').includes('export VITE_BOOTH_CLOUD_FEATURE="${VITE_BOOTH_CLOUD_FEATURE:-$([ -n "${CI:-}" ] && echo 0 || echo 1)}"'), 'the Intel zip script lost the flag');
const wf = readFileSync(join(root, '.github/workflows/release.yml'), 'utf8');
assert((wf.match(/VITE_BOOTH_CLOUD_FEATURE: '0'/g) ?? []).length === 2, 'the release workflow must pass the flag at 0 to both builds');

assert((wf.match(/BOOTH_USAGE_URL: \$\{\{ secrets\.BOOTH_CLOUD_URL \}\}\n          DISCOGS/g) ?? []).length === 2, 'the release workflow must give both builds the usage address');

console.log('OK: release builds leave Booth Cloud out; local builds keep it');
