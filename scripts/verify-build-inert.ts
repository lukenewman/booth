/**
 * Building the app must never touch a library. SvelteKit imports the server
 * hook while it analyses and prerenders, and the hook's boot work (settings,
 * database, syncs, backup snapshot) used to run against the real ~/.booth
 * during `bun run build`.
 *
 * Runs both builds with HOME and every BOOTH_* path pointed at a fresh scratch
 * directory and the scheduler off, then asserts the scratch directory is still
 * empty of any database, backup, artwork or settings file, and that both
 * builds succeeded. Nothing here can reach the real library.
 *
 * Run: bun verify scripts/verify-build-inert.ts
 */
import { mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

function fail(msg: string): never { console.error(`FAIL: ${msg}`); process.exit(1); }

const root = process.cwd();
const scratch = mkdtempSync(join(tmpdir(), 'booth-build-inert-'));

function listAll(dir: string, prefix = ''): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const rel = prefix + name;
    out.push(rel);
    if (statSync(join(dir, name)).isDirectory()) out.push(...listAll(join(dir, name), rel + '/'));
  }
  return out;
}

function env(): Record<string, string> {
  const e: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('BOOTH_')) e[k] = v;
  const p = (name: string) => join(scratch, 'booth', name);
  return {
    ...e,
    HOME: join(scratch, 'home'),
    BOOTH_DB_PATH: p('booth.db'),
    BOOTH_BACKUP_PATH: p('backups'),
    BOOTH_SETTINGS_PATH: p('settings.env'),
    BOOTH_LIBRARY_PATH: p('library'),
    BOOTH_ARTWORK_PATH: p('artwork'),
    BOOTH_INBOX_PATH: p('inbox'),
    BOOTH_RECORDINGS_PATH: p('recordings'),
    BOOTH_KEPT_ORIGINALS_PATH: p('kept-originals'),
    BOOTH_SYNC_INTERVAL_MINUTES: '0',
    // Bun's own transpiler cache is not Booth data; keep it out of the scratch home.
    BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0',
  };
}

try {
  for (const script of ['build', 'build:cloud']) {
    const proc = Bun.spawnSync(['bun', 'run', script], { cwd: root, env: env(), stdout: 'pipe', stderr: 'pipe' });
    if (proc.exitCode !== 0) {
      console.error(proc.stdout.toString().slice(-2000), proc.stderr.toString().slice(-2000));
      fail(`bun run ${script} exited ${proc.exitCode}`);
    }
    console.log(`ok: bun run ${script} succeeded`);
    const created = listAll(scratch);
    if (created.length > 0) fail(`bun run ${script} created files in the scratch home: ${created.join(', ')}`);
    console.log(`ok: bun run ${script} left the scratch home empty`);
  }
  console.log('PASS: builds are inert');
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
