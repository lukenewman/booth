/**
 * Booth Cloud runs the library read queries and the edit applier on a server
 * with no music, no Music.app and no drives. Load-bearing claim: nothing those
 * modules import at runtime can scan a disk, write a file, run a sync or open
 * the real database. A link to any of that would let the cloud conclude a
 * library had vanished. Type-only imports are erased and don't count.
 *
 * Also checks the playable-sources and source-meta constants against the
 * adapters, since the queries and the cloud no longer ask the registry.
 *
 * Run: bun verify scripts/verify-cloud-safe-imports.ts
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { PLAYABLE_SOURCE_IDS } from '../src/lib/server/library/playableSources';
import { SOURCE_META } from '../src/lib/server/library/sourceMeta';

function fail(msg: string): never { console.error(`FAIL: ${msg}`); process.exit(1); }
function assert(cond: unknown, msg: string): asserts cond { if (!cond) fail(msg); }

const root = process.cwd();
const cloudDir = resolve(root, 'cloud') + '/';

/** Modules the cloud may import. Later tasks append to this list. */
const CLOUD_SAFE_MODULES = [
  'src/lib/server/library/queries.ts',
  'src/lib/server/library/playlists.ts',
  'src/lib/server/library/findings.ts',
  'src/lib/server/library/annotations.ts',
  'src/lib/server/library/sync_history.ts',
  'src/lib/server/genres/colors.ts',
  'src/lib/server/genres/manual.ts',
  'src/lib/server/edits/types.ts',
  'src/lib/server/edits/facts.ts',
  'src/lib/server/edits/apply.ts',
  'src/lib/server/api/reads.ts',
  'src/lib/server/edits/validate.ts',
  'src/lib/server/edits/playlists.ts',
  'src/lib/smartRule.ts',
  'src/lib/server/library/sourceMeta.ts',
  // Discogs with a token passed in: no env, no disk, no library writes.
  'src/lib/server/sources/discogs/client.ts',
  'src/lib/server/sources/discogs/format.ts',
  'src/lib/server/sources/discogs/media.ts',
  'src/lib/server/sources/discogs/youtube.ts',
  'src/lib/server/api/discogs.ts',
  // Cloud backup's object-name rules and sizes: pure.
  'src/lib/cloudBackupProtocol.ts',
  // The usage report's fixed shape: imports nothing.
  'src/lib/usageReport.ts',
  // A feedback message's shape: imports nothing.
  'src/lib/feedback.ts',
];

const FORBIDDEN_EXTERNAL = new Set([
  'fs', 'node:fs', 'fs/promises', 'node:fs/promises', 'child_process', 'node:child_process',
  'taglib-wasm', 'music-metadata', '$env/dynamic/private', '@sveltejs/kit',
]);
const FORBIDDEN_FILES = [
  'src/lib/server/db/index.ts',
  'src/lib/server/env.ts',
  'src/lib/server/sources/registry.ts',
];
const FORBIDDEN_DIRS = [
  'src/lib/server/sources/local/', 'src/lib/server/sources/discogs/', 'src/lib/server/takeover/',
  'src/lib/server/handover/', 'src/lib/server/analysis/', 'src/lib/server/recording/', 'src/lib/server/backup/',
];

function resolveSpec(from: string, spec: string): string {
  let p: string;
  if (spec.startsWith('$lib/')) p = resolve(root, 'src/lib', spec.slice(5));
  else if (spec.startsWith('.')) p = resolve(dirname(from), spec);
  else return `EXT:${spec}`;
  for (const c of [p, `${p}.ts`, join(p, 'index.ts'), p.replace(/\.js$/, '.ts')]) {
    if (existsSync(c) && c.endsWith('.ts')) return c;
  }
  fail(`cannot resolve ${spec} from ${from}`);
}

/** Runtime imports only: `import type` and `export type` lines are skipped. */
function runtimeImports(file: string): string[] {
  const src = readFileSync(file, 'utf8');
  const out: string[] = [];
  const re = /^\s*(?:import|export)\s+(type\s+)?(?:[^'"]*?\sfrom\s+)?['"]([^'"]+)['"]/gm;
  for (const m of src.matchAll(re)) if (!m[1]) out.push(resolveSpec(file, m[2]));
  for (const m of src.matchAll(/import\(\s*['"]([^'"]+)['"]\s*\)/g)) out.push(resolveSpec(file, m[1]));
  return out;
}

/**
 * Walk the graph from one entry; return the first forbidden chain found.
 * `allowExternal` lists packages that files under cloud/ may import themselves
 * (for the cloud's own data directory); the shared modules they import may not.
 */
function findForbidden(entry: string, allowExternal: ReadonlySet<string> = new Set()): string[] | null {
  const parent = new Map<string, string | null>([[entry, null]]);
  const chainTo = (f: string) => {
    const chain: string[] = [];
    for (let c: string | null = f; c; c = parent.get(c) ?? null) chain.unshift(c.replace(`${root}/`, ''));
    return chain;
  };
  const queue = [entry];
  while (queue.length) {
    const f = queue.shift()!;
    const rel = f.replace(`${root}/`, '');
    // A forbidden directory's files are off limits unless listed as cloud-safe (and so checked themselves).
    if (FORBIDDEN_FILES.includes(rel) || (FORBIDDEN_DIRS.some((d) => rel.startsWith(d)) && !CLOUD_SAFE_MODULES.includes(rel))) return chainTo(f);
    for (const d of runtimeImports(f)) {
      if (d.startsWith('EXT:')) {
        // Judged per importing file: a package a cloud/ file may use is still forbidden to the modules it imports.
        const spec = d.slice(4);
        if (FORBIDDEN_EXTERNAL.has(spec) && !(allowExternal.has(spec) && f.startsWith(cloudDir))) return [...chainTo(f), d];
        continue;
      }
      if (!parent.has(d)) { parent.set(d, f); queue.push(d); }
    }
  }
  return null;
}

for (const m of CLOUD_SAFE_MODULES) {
  const chain = findForbidden(resolve(root, m));
  assert(!chain, `${m} reaches disk code: ${chain?.join(' → ')}`);
}

// The cloud server's own files: they reach no disk code beyond their own data
// directory, and import only cloud-safe modules, each other, bun:sqlite, ulid,
// @simplewebauthn/server (passkey checks; pure crypto and parsing, no disk),
// aws4fetch (signing for the backup bucket; pure crypto) and Node/Bun built-ins.
const CLOUD_ALLOWED_EXTERNAL = new Set(['node:fs', 'node:path', 'node:crypto', 'node:zlib']);
function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((d) =>
    d.isDirectory() ? walk(join(dir, d.name)) : d.name.endsWith('.ts') ? [join(dir, d.name)] : []);
}
const cloudFiles = walk(cloudDir);
assert(cloudFiles.length > 0, 'no files under cloud/');
const safe = new Set(CLOUD_SAFE_MODULES.map((m) => resolve(root, m)));
for (const f of cloudFiles) {
  const rel = f.replace(`${root}/`, '');
  const chain = findForbidden(f, CLOUD_ALLOWED_EXTERNAL);
  assert(!chain, `${rel} reaches disk code: ${chain?.join(' → ')}`);
  for (const d of runtimeImports(f)) {
    if (d.startsWith('EXT:')) {
      const spec = d.slice(4);
      assert(spec === 'bun:sqlite' || spec === 'ulid' || spec === '@simplewebauthn/server' || spec === 'aws4fetch' || spec.startsWith('node:') || spec.startsWith('bun:'), `${rel} imports ${spec}`);
    } else {
      assert(d.startsWith(cloudDir) || safe.has(d), `${rel} imports ${d.replace(`${root}/`, '')}, which is not in the cloud-safe list`);
    }
  }
}

// The constant must match the adapters that implement streaming.
const sourcesDir = resolve(root, 'src/lib/server/sources');
const streaming = readdirSync(sourcesDir, { withFileTypes: true })
  .filter((d) => d.isDirectory() && existsSync(join(sourcesDir, d.name, 'index.ts')))
  .filter((d) => /resolveTrackStream\s*\(/.test(readFileSync(join(sourcesDir, d.name, 'index.ts'), 'utf8')))
  .map((d) => d.name)
  .sort();
assert(
  JSON.stringify([...PLAYABLE_SOURCE_IDS].sort()) === JSON.stringify(streaming),
  `PLAYABLE_SOURCE_IDS ${[...PLAYABLE_SOURCE_IDS]} != adapters that stream ${streaming}`,
);

// The source-meta constant must match what each adapter declares (id, name, contributes, isStub).
const declared = readdirSync(sourcesDir, { withFileTypes: true })
  .filter((d) => d.isDirectory() && existsSync(join(sourcesDir, d.name, 'index.ts')))
  .map((d) => {
    const src = readFileSync(join(sourcesDir, d.name, 'index.ts'), 'utf8');
    const id = src.match(/^\s*id:\s*'([^']+)'/m)?.[1];
    const name = src.match(/^\s*name:\s*'([^']+)'/m)?.[1];
    const contributes = [...(src.match(/^\s*contributes:\s*\[([^\]]*)\]/m)?.[1] ?? '').matchAll(/'([^']+)'/g)].map((m) => m[1]);
    const isStub = /^\s*isStub:\s*true/m.test(src);
    assert(id && name, `cannot read the id and name of the ${d.name} adapter`);
    return { id, name, contributes, isStub };
  })
  .sort((a, b) => a.id.localeCompare(b.id));
const meta = [...SOURCE_META].map((m) => ({ id: m.id, name: m.name, contributes: [...m.contributes], isStub: !!m.isStub })).sort((a, b) => a.id.localeCompare(b.id));
assert(JSON.stringify(meta) === JSON.stringify(declared), `SOURCE_META ${JSON.stringify(meta)} != the adapters ${JSON.stringify(declared)}`);

console.log(`OK: ${CLOUD_SAFE_MODULES.length} cloud-safe modules and ${cloudFiles.length} cloud files reach no disk code; playable sources and source meta match`);
