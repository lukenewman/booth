/**
 * Where the app's Discogs key ends up in a build. Load-bearing:
 *  - a release carries the key and secret in its server code, or "Log in with Discogs" is dead;
 *  - neither is anywhere in the code sent to the page;
 *  - a release can't be built without them, and the release workflow passes both.
 *
 * Builds with obviously fake values and every BOOTH_* path in a scratch folder.
 *
 * Run: bun run verify scripts/verify-discogs-secret.ts
 */
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

function fail(msg: string): never { console.error(`FAIL: ${msg}`); process.exit(1); }
function assert(cond: unknown, msg: string): asserts cond { if (!cond) fail(msg); }

const root = process.cwd();
const scratch = mkdtempSync(join(tmpdir(), 'booth-discogs-secret-'));
process.on('exit', () => rmSync(scratch, { recursive: true, force: true }));
const KEYS = { DISCOGS_CONSUMER_KEY: 'fakekeyforbuildcheck', DISCOGS_CONSUMER_SECRET: 'fakesecretforbuildcheck' };

/** This shell's environment without Booth's settings or the real Discogs key Bun read from .env. */
function env(extra: Record<string, string>): Record<string, string> {
  const e: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !/^(BOOTH_|DISCOGS_|CI$)/.test(k)) e[k] = v;
  return { ...e, ...extra };
}

// ---- A release can't be built without the key ------------------------------------------------------
// Stand-ins for the build tools, so a script that fails to stop builds nothing.
const bin = join(scratch, 'bin');
const ran = join(scratch, 'ran');
Bun.spawnSync(['mkdir', '-p', bin]);
for (const tool of ['bun', 'hutch']) {
  writeFileSync(join(bin, tool), `#!/bin/bash\necho "${tool} $*" >> "${ran}"\n[ "$1" = --version ] && echo 0 && exit 0\nexit 99\n`);
  chmodSync(join(bin, tool), 0o755);
}
const PATH = `${bin}:/usr/bin:/bin`;
for (const script of ['desktop/build.sh', 'packaging/build-mac.sh']) {
  for (const missing of Object.keys(KEYS)) {
    for (const how of ['unset', 'empty'] as const) { // a secret GitHub doesn't have arrives empty
      const given: Record<string, string> = { ...KEYS };
      if (how === 'unset') delete given[missing]; else given[missing] = '';
      const p = Bun.spawnSync(['bash', script], { cwd: root, env: env({ PATH, CI: '1', BOOTH_VERSION: 'v0', ...given }), stdout: 'pipe', stderr: 'pipe' });
      const said = p.stderr.toString();
      assert(p.exitCode !== 0 && said.includes(missing), `${script} with ${missing} ${how} stops and names it (exit ${p.exitCode}): ${said}`);
      assert(!said.includes(KEYS.DISCOGS_CONSUMER_SECRET), 'and never prints the secret');
      assert(!existsSync(ran), `${script} stops before building: ${existsSync(ran) ? readFileSync(ran, 'utf8') : ''}`);
    }
  }
  const p = Bun.spawnSync(['bash', script], { cwd: root, env: env({ PATH, CI: '1', BOOTH_VERSION: 'v0', ...KEYS }), stdout: 'pipe', stderr: 'pipe' });
  assert(p.exitCode === 99 && existsSync(ran), `${script} carries on with both: ${p.stderr.toString()}`);
  rmSync(ran, { force: true });
}
console.log('ok: release builds need the key');

// ---- The release workflow passes it, to the two build steps only -------------------------------------
const steps = readFileSync(join(root, '.github/workflows/release.yml'), 'utf8').split(/^ {6}- /m);
const passes = (s: string) => Object.keys(KEYS).filter((k) => s.includes(`${k}: \${{ secrets.${k} }}`)).length;
for (const script of ['desktop/build.sh', 'packaging/build-mac.sh x64']) {
  const step = steps.find((s) => s.startsWith(`run: ${script}`));
  assert(step && passes(step) === 2, `the ${script} step gets both secrets`);
}
assert(steps.filter((s) => s.includes('DISCOGS_')).length === 2, 'and no other step does');
console.log('ok: the release workflow passes the key');

// ---- The build --------------------------------------------------------------------------------------
const p = (name: string) => join(scratch, 'booth', name);
const build = Bun.spawnSync(['bun', 'run', 'build'], {
  cwd: root, stdout: 'pipe', stderr: 'pipe',
  env: env({
    ...KEYS, HOME: join(scratch, 'home'), BOOTH_DB_PATH: p('booth.db'), BOOTH_BACKUP_PATH: p('backups'), BOOTH_SETTINGS_PATH: p('settings.env'),
    BOOTH_LIBRARY_PATH: p('library'), BOOTH_ARTWORK_PATH: p('artwork'), BOOTH_INBOX_PATH: p('inbox'), BOOTH_RECORDINGS_PATH: p('recordings'),
    BOOTH_KEPT_ORIGINALS_PATH: p('kept-originals'), BOOTH_SYNC_INTERVAL_MINUTES: '0', BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0',
  }),
});
assert(build.exitCode === 0, `the build: ${build.stderr.toString().slice(-2000)}`);
function holding(dir: string, text: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const f = join(dir, n);
    return statSync(f).isDirectory() ? holding(f, text) : readFileSync(f).includes(text) ? [f] : [];
  });
}
for (const [name, value] of Object.entries(KEYS)) {
  assert(holding(join(root, 'build/server'), value).length > 0, `${name} is in the server code`);
  const leaked = holding(join(root, 'build/client'), value);
  assert(leaked.length === 0, `${name} is in page code: ${leaked.join(', ')}`);
}
console.log('OK: the Discogs key is built into the server, never the page, and releases need it');
process.exit(0);
