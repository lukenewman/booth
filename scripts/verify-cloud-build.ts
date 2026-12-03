/**
 * The cloud build of the phone app. Load-bearing:
 *  - `bun run build:cloud` writes cloud/public/index.html and the assets it references;
 *  - the cloud serves that index for / and for a deep link, with its CSP;
 *  - every inline script in the built index is hashed into the CSP's script-src;
 *  - the CLOUD flag is compiled in for the cloud build;
 *  - with BOOTH_BUILD unset the desktop config still uses adapter-node;
 *  - each build carries only its own side's code: no passkey wrappers or passkey
 *    endpoints in the desktop's client chunks, no QR-code library in the cloud's.
 *
 * Builds the desktop app first (into build/), then the cloud app (into
 * cloud/public): the desktop output is the positive control for the checks on
 * the cloud's, and must be this tree's, not a stale one. Builds don't touch the
 * library (see verify-build-inert).
 *
 * Run: bun verify scripts/verify-cloud-build.ts
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCloud } from '../cloud/server';

function fail(msg: string): never { console.error(`FAIL: ${msg}`); process.exit(1); }
function assert(cond: unknown, msg: string): asserts cond { if (!cond) fail(msg); }

const root = process.cwd();
const publicDir = join(root, 'cloud/public');

// The desktop config, with BOOTH_BUILD unset, in a fresh process (the config reads the env at import).
{
  const p = Bun.spawnSync(['bun', '-e', "const c=(await import('./svelte.config.js')).default; console.log(c.kit.adapter.name)"], { cwd: root, env: { ...process.env, BOOTH_BUILD: '' } });
  assert(p.exitCode === 0, `desktop config failed to load: ${p.stderr.toString()}`);
  assert(p.stdout.toString().trim() === '@sveltejs/adapter-node', `desktop adapter is ${p.stdout.toString().trim()}`);
  const q = Bun.spawnSync(['bun', '-e', "const c=(await import('./svelte.config.js')).default; console.log(c.kit.adapter.name)"], { cwd: root, env: { ...process.env, BOOTH_BUILD: 'cloud' } });
  assert(q.stdout.toString().trim() === '@sveltejs/adapter-static', `cloud adapter is ${q.stdout.toString().trim()}`);
  // The CLOUD flag's compile-time value: empty for desktop, '1' for the cloud.
  const flag = (env: string) => {
    const r = Bun.spawnSync(['bun', '-e', "const c=(await import('./vite.config.ts')).default; console.log(JSON.stringify(c.define['import.meta.env.VITE_BOOTH_CLOUD']))"], { cwd: root, env: { ...process.env, BOOTH_BUILD: env } });
    assert(r.exitCode === 0, `vite config failed to load: ${r.stderr.toString()}`);
    return r.stdout.toString().trim();
  };
  assert(flag('') === '"\\"\\""', `desktop CLOUD define is ${flag('')}, expected an empty string`);
  assert(flag('cloud') === '"\\"1\\""', `cloud CLOUD define is ${flag('cloud')}, expected "1"`);
}

const desktopBuild = Bun.spawnSync(['bun', 'run', 'build'], { cwd: root, stdout: 'pipe', stderr: 'pipe', env: { ...process.env, BOOTH_BUILD: '' } });
assert(desktopBuild.exitCode === 0, `desktop build failed: ${desktopBuild.stdout.toString().slice(-800)}${desktopBuild.stderr.toString().slice(-800)}`);

const build = Bun.spawnSync(['bun', 'run', 'build:cloud'], { cwd: root, stdout: 'pipe', stderr: 'pipe' });
assert(build.exitCode === 0, `build:cloud failed: ${build.stdout.toString().slice(-800)}${build.stderr.toString().slice(-800)}`);

const indexPath = join(publicDir, 'index.html');
assert(existsSync(indexPath), 'cloud/public/index.html was not written');
const html = readFileSync(indexPath, 'utf8');
const assets = [...html.matchAll(/(?:src|href)="(\/?_app\/[^"]+)"/g)].map((m) => m[1]);
const imports = [...html.matchAll(/import\(\s*["']([^"']*_app\/[^"']+)["']/g)].map((m) => m[1]);
assert(assets.length + imports.length > 0, 'index.html references no built assets');
for (const a of [...assets, ...imports]) {
  const rel = a.replace(/^(\.\/|\/)/, '').replace(/^(\.\.\/)+/, '');
  assert(existsSync(join(publicDir, rel)), `index.html references ${a}, which was not built`);
}

// The flag is compiled in: some built chunk carries no unresolved env lookup and the cloud-only path is live.
const appDir = join(publicDir, '_app');
const js: string[] = [];
(function walk(d: string) { for (const e of readdirSync(d, { withFileTypes: true })) e.isDirectory() ? walk(join(d, e.name)) : e.name.endsWith('.js') && js.push(join(d, e.name)); })(appDir);
assert(!js.some((f) => readFileSync(f, 'utf8').includes('VITE_BOOTH_CLOUD')), 'the CLOUD flag was left as a run-time lookup in the cloud build');

// The cloud-only branch is live: the playlist view, shared by phone and Mac, asks which sticks
// hold a playlist only when CLOUD is false, so that fetch is dead code in the cloud build and is
// dropped. (Markup is no use as a marker: Svelte keeps a dead branch's template string.)
const probe = /\/api\/sticks\/for-playlist\//;
assert(!js.some((f) => probe.test(readFileSync(f, 'utf8'))), 'the playlist view still asks for sticks in the cloud build: CLOUD is not live');
// Positive control: the desktop build, just made, does carry it.
const desktopApp = join(root, 'build/client/_app');
assert(existsSync(desktopApp), 'the desktop build wrote no build/client/_app');
const djs: string[] = [];
(function walk(d: string) { for (const e of readdirSync(d, { withFileTypes: true })) e.isDirectory() ? walk(join(d, e.name)) : e.name.endsWith('.js') && djs.push(join(d, e.name)); })(desktopApp);
assert(djs.some((f) => probe.test(readFileSync(f, 'utf8'))), 'the desktop build lost the playlist view\'s sticks lookup');

// Each build carries only its own side's code. The passkey wrappers (their endpoints, and the
// WebAuthn library's messages) belong to the phone app; the QR-code library (its "No input text"
// error and its Shift-JIS hook) to the Mac's add-a-phone panel. Each side is the other's control.
const carrying = (files: string[], re: RegExp) => files.filter((f) => re.test(readFileSync(f, 'utf8'))).map((f) => f.slice(root.length + 1));
const passkeyCode = /passkey\/(register|login)|WebAuthn/;
const qrCode = /No input text|toSJISFunc/;
assert(carrying(js, passkeyCode).length > 0, 'the cloud build has no passkey code: the passkey check is looking for the wrong thing');
assert(carrying(djs, qrCode).length > 0, 'the desktop build has no QR-code library: the QR check is looking for the wrong thing');
assert(carrying(djs, passkeyCode).length === 0, `passkey code in the desktop build: ${carrying(djs, passkeyCode).join(', ')}`);
assert(carrying(js, qrCode).length === 0, `the QR-code library in the cloud build: ${carrying(js, qrCode).join(', ')}`);

const cloud = createCloud({
  dataDir: mkdtempSync(join(tmpdir(), 'booth-cloud-build-')),
  migrationsDir: join(root, 'src/lib/server/db/migrations'),
  setupSecret: 'a-setup-secret-that-is-long-enough-1234',
  publicDir,
});
const inline = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)].filter((m) => !/\bsrc\s*=/i.test(m[1]) && m[2]);
assert(inline.length > 0, 'expected an inline boot script in the built index.html');
for (const path of ['/', '/pair']) {
  const res = await cloud.fetch(new Request(`http://cloud.test${path}`));
  assert(res.status === 200, `${path} answered ${res.status}`);
  assert((await res.text()) === html, `${path} did not serve the built index`);
  const csp = res.headers.get('content-security-policy');
  assert(csp, `${path} has no CSP`);
  const scriptSrc = csp.split(';').map((d) => d.trim()).find((d) => d.startsWith('script-src '));
  assert(scriptSrc, `${path}: CSP has no script-src`);
  for (const m of inline) {
    const hash = `'sha256-${createHash('sha256').update(m[2]).digest('base64')}'`;
    assert(scriptSrc.includes(hash), `${path}: inline script ${hash} is not allowed by script-src`);
  }
}

console.log('PASS: verify-cloud-build');
process.exit(0);
