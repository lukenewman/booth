/**
 * Read a BOOTH_CLOUD_B2_* env file (KEY=value lines) for the scripts that talk
 * to a real bucket. Refuses a file anyone but you can read: it holds a B2 key.
 */
import { readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';

export function readEnvFile(arg: string, die: (msg: string) => never): Record<string, string> {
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
