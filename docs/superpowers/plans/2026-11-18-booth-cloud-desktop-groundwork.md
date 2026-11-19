# Booth Cloud desktop groundwork (milestone 1, plan 1 of 3) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give the desktop app everything Booth Cloud needs from it, testable with no cloud: read queries that can't reach the disk, and one edit model (a statement of fact with an origin) that every hand-made edit goes through, with newest-wins per fact.

**Architecture:** The library read modules lose their three links to disk code, and a verify script walks the import graph so they can't regain one. A new `src/lib/server/edits/` module defines edit entries, a per-fact clock, and `applyEdit`, which calls the existing domain functions, writes the history logs, and queues managed-file writes through injected dependencies. The desktop edit routes become thin wrappers around `applyEdit` with origin `desktop`, so a phone edit applied later on the laptop runs the exact same code. The cloud (plan 2) will call the same `applyEdit` with no-op dependencies.

**Tech Stack:** SvelteKit 2 + Svelte 5, Bun, `bun:sqlite`, `ulid`. No test runner: tests are `bun verify scripts/verify-*.ts` scripts with in-memory databases.

**Spec:** `docs/superpowers/specs/2026-11-18-booth-cloud-phone-design.md`. Task 9 amends it where this plan refines it (see "Spec refinements").

**Plans for this milestone:** 1. desktop groundwork (this plan, BOO-119 plus the desktop halves of BOO-122/123); 2. cloud service and sync (BOO-120 to BOO-123); 3. phone app against the cloud and Fly deploy (BOO-124). Plan 2 is written after this one lands, against the names defined here.

## Spec refinements

Found while reading the code; Task 9 writes them into the spec.

1. **Playlist edits are operations keyed by ids the originating device chooses, not copies of playlist-log entries.** The playlist log records consequences (a track-add plus the crate row a gig adds as a side effect, each with locally generated ids). Replaying consequences on another device would either skip side effects or duplicate them with different ids. So an edit says what the person did ("add track T to playlist P as entry E"), and every row it creates uses an id the originator chose: playlist, Unsorted section, section and entry ids. Crate rows are addressed by (playlist, release), which the schema already keeps unique. Annotation edits keep the history-log shape.
2. **Covers (release and playlist) and copying a smart playlist are desktop-only in milestone 1.** A cover edit carries an image file, which needs the artwork transfer from plan 2. Copying a smart playlist is rare and creates many entries at once.
3. **Edits made on the laptop always apply locally**, even if a phone edit with a later clock time exists for that fact. The person just did it on the laptop. The laptop's edit is stamped just after the latest known change to that fact (and to any entry a crate removal or section deletion carries with it), and that stamp is what it sends on, so it wins on both sides.

## Global Constraints

- Nothing in this plan talks to a network or a cloud. Everything is testable on one machine.
- Read queries and `src/lib/server/edits/apply.ts` (and everything they import at runtime) must not import `node:fs`, `fs`, `node:child_process`, `taglib-wasm`, `music-metadata`, `$env/dynamic/private`, `@sveltejs/kit`, `src/lib/server/db/index.ts`, `src/lib/server/env.ts`, `src/lib/server/sources/registry.ts`, or anything under `src/lib/server/{sources/local,sources/discogs,takeover,handover,analysis,recording,backup}/`. Type-only imports are fine.
- Desktop behaviour must be observably unchanged: same HTTP responses, same status codes, same history-log entries (plus an `origin` field), same managed-file write queueing.
- History logs are append-only and best-effort; a failed append never fails a request (existing rule, keep it).
- Applying an edit never deletes a track, a release, or a file. The only removals are playlist rows (entries, crate rows, sections, whole playlists), which the playlist log can already restore.
- Tests never touch the real library: in-memory databases only, and no test imports `src/lib/server/backup/index.ts` or `src/lib/server/db/index.ts`.
- `bun check` must be clean after every task. Run only the verify scripts named in each task, never a loop over all of them.
- Commits go straight to `main`, reference BOO-119 (Task 1) or BOO-122 (Tasks 2–9), and end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Don't push.

## Review Focus

1. **An edit stamped by a phone clock that runs fast.** A laptop edit made afterwards must still apply on the laptop (spec refinement 3). Pinned in Task 5's test.
2. **The same edit arriving twice** (retry after a dropped connection). The second must change nothing: no second history-log entry, no second managed-file write. Pinned in Task 5 and Task 9.
3. **An edit whose playlist, section, entry, track, release or finding has gone** (deleted on the laptop, cleared by a sync). Must come back `missing`, change nothing, and not throw. Pinned in Tasks 5, 7 and 8.
4. **An edit aimed at a smart playlist.** Track, section, crate, target and vinyl-only edits must be refused (409), exactly as the routes refuse them today. Pinned in Task 6.
5. **A settle edit for an action that touches disk** (keep one, forget). Must be refused by the edit path, so a phone can never trigger a file exclusion or trash. Pinned in Task 8.

---

### Task 1: Read queries can't reach the disk (BOO-119)

The read modules reach disk code through three links: the query module imports the source registry (which loads every adapter's sync and file code) to learn which sources can stream; the sync-history query lives in the sync runner; and nothing stops a new link appearing. Cut the first two, and add a verify script that walks the runtime import graph from every cloud-safe module.

**Files:**
- Create: `src/lib/server/library/playableSources.ts`
- Create: `src/lib/server/library/sync_history.ts`
- Create: `scripts/verify-cloud-safe-imports.ts`
- Modify: `src/lib/server/library/queries.ts:1-10`
- Modify: `src/lib/server/library/sync_run.ts` (move `listSyncRuns` and `parseRow` out)
- Modify: `src/routes/api/sources/[id]/runs/+server.ts:4`

**Interfaces:**
- Produces: `PLAYABLE_SOURCE_IDS: ReadonlySet<string>` from `playableSources.ts`; `listSyncRuns(db, sourceId, limit?): SyncRunRow[]` and `parseSyncRunRow(row): SyncRunRow` from `sync_history.ts`; `CLOUD_SAFE_MODULES: string[]` (the entry list inside the verify script; Tasks 3 and 5 add to it).

- [ ] **Step 1: Write the failing guard script**

Create `scripts/verify-cloud-safe-imports.ts`:

```ts
/**
 * Booth Cloud runs the library read queries and the edit applier on a server
 * with no music, no Music.app and no drives. Load-bearing claim: nothing those
 * modules import at runtime can scan a disk, write a file, run a sync or open
 * the real database. A link to any of that would let the cloud conclude a
 * library had vanished. Type-only imports are erased and don't count.
 *
 * Also checks the playable-sources constant against the adapters, since the
 * queries no longer ask the registry.
 *
 * Run: bun verify scripts/verify-cloud-safe-imports.ts
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { PLAYABLE_SOURCE_IDS } from '../src/lib/server/library/playableSources';

function fail(msg: string): never { console.error(`FAIL: ${msg}`); process.exit(1); }
function assert(cond: unknown, msg: string): asserts cond { if (!cond) fail(msg); }

const root = process.cwd();

/** Modules the cloud may import. Later tasks append to this list. */
const CLOUD_SAFE_MODULES = [
  'src/lib/server/library/queries.ts',
  'src/lib/server/library/playlists.ts',
  'src/lib/server/library/findings.ts',
  'src/lib/server/library/annotations.ts',
  'src/lib/server/library/sync_history.ts',
  'src/lib/server/genres/colors.ts',
  'src/lib/server/genres/manual.ts',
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

/** Walk the graph from one entry; return the first forbidden chain found. */
function findForbidden(entry: string): string[] | null {
  const parent = new Map<string, string | null>([[entry, null]]);
  const queue = [entry];
  while (queue.length) {
    const f = queue.shift()!;
    const rel = f.startsWith('EXT:') ? f : f.replace(`${root}/`, '');
    const bad = f.startsWith('EXT:')
      ? FORBIDDEN_EXTERNAL.has(f.slice(4))
      : FORBIDDEN_FILES.includes(rel) || FORBIDDEN_DIRS.some((d) => rel.startsWith(d));
    if (bad) {
      const chain: string[] = [];
      for (let c: string | null = f; c; c = parent.get(c) ?? null) chain.unshift(c.replace(`${root}/`, ''));
      return chain;
    }
    if (f.startsWith('EXT:')) continue;
    for (const d of runtimeImports(f)) if (!parent.has(d)) { parent.set(d, f); queue.push(d); }
  }
  return null;
}

for (const m of CLOUD_SAFE_MODULES) {
  const chain = findForbidden(resolve(root, m));
  assert(!chain, `${m} reaches disk code: ${chain?.join(' → ')}`);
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

console.log(`OK: ${CLOUD_SAFE_MODULES.length} cloud-safe modules reach no disk code; playable sources match`);
```

- [ ] **Step 2: Run it to see it fail**

Run: `bun verify scripts/verify-cloud-safe-imports.ts`
Expected: FAIL, because `playableSources.ts` doesn't exist yet (module not found). After Step 3 creates only that file, it fails with `src/lib/server/library/queries.ts reaches disk code: … → src/lib/server/sources/registry.ts`.

- [ ] **Step 3: Add the playable-sources constant and use it in the queries**

Create `src/lib/server/library/playableSources.ts`:

```ts
/**
 * Sources whose tracks can be streamed: the adapters that implement
 * `resolveTrackStream`. A constant rather than a registry lookup so the read
 * queries don't import the registry, which loads every adapter's sync and file
 * code. Booth Cloud runs these queries on a server with no files.
 * `scripts/verify-cloud-safe-imports.ts` checks it against the adapters.
 */
export const PLAYABLE_SOURCE_IDS: ReadonlySet<string> = new Set(['local']);
```

In `src/lib/server/library/queries.ts`, replace lines 4–10:

```ts
import { listSources } from '../sources/registry';
import { isPlayable } from '../sources/types';

// Computed once at module load — source registry is static.
const playableSources = new Set(
  listSources().filter(isPlayable).map((s) => s.id),
);
```

with:

```ts
import { PLAYABLE_SOURCE_IDS } from './playableSources';

const playableSources = PLAYABLE_SOURCE_IDS;
```

- [ ] **Step 4: Move the sync-history query out of the sync runner**

Create `src/lib/server/library/sync_history.ts`:

```ts
import type { Database } from 'bun:sqlite';
import type { SyncRunRow, SyncRunSummary } from './sync_run';

/**
 * Reading sync history, apart from running syncs: the runner imports every
 * adapter and the file scanner, and Booth Cloud shows sync history with
 * neither.
 */

interface SyncRunDbRow {
  id: string;
  source: string;
  started_at: string;
  finished_at: string | null;
  summary: string | null;
  error: string | null;
}

export function parseSyncRunRow(row: SyncRunDbRow): SyncRunRow {
  return {
    id: row.id,
    source: row.source,
    started_at: row.started_at,
    finished_at: row.finished_at,
    summary: row.summary ? (JSON.parse(row.summary) as SyncRunSummary) : null,
    error: row.error,
  };
}

export function listSyncRuns(db: Database, sourceId: string, limit = 20): SyncRunRow[] {
  const rows = db
    .prepare(
      `SELECT id, source, started_at, finished_at, summary, error
         FROM sync_run
        WHERE source = ?
        ORDER BY started_at DESC
        LIMIT ?`,
    )
    .all(sourceId, limit) as SyncRunDbRow[];
  return rows.map(parseSyncRunRow);
}
```

In `src/lib/server/library/sync_run.ts`:
- delete the `listSyncRuns` function (lines 307–329) and the `parseRow` function (lines 367–383);
- add `import { parseSyncRunRow } from './sync_history';` to the imports;
- replace the remaining `parseRow(` call (around line 364) with `parseSyncRunRow(`;
- add `export { listSyncRuns } from './sync_history';` after the imports, so existing callers keep working.

In `src/routes/api/sources/[id]/runs/+server.ts`, change line 4 to:

```ts
import { listSyncRuns } from '$lib/server/library/sync_history';
```

- [ ] **Step 5: Run the guard and the type check**

Run: `bun verify scripts/verify-cloud-safe-imports.ts`
Expected: `OK: 7 cloud-safe modules reach no disk code; playable sources match`

Run: `bun check`
Expected: no errors.

Run: `bun verify scripts/verify-gigs.ts` and `bun verify scripts/verify-findings.ts`
Expected: both pass unchanged (they exercise the queries and playlists).

- [ ] **Step 6: Commit**

```bash
git add src/lib/server/library/playableSources.ts src/lib/server/library/sync_history.ts src/lib/server/library/queries.ts src/lib/server/library/sync_run.ts "src/routes/api/sources/[id]/runs/+server.ts" scripts/verify-cloud-safe-imports.ts
git commit -m "refactor(library): read queries can't reach disk code, checked by a verify script (BOO-119)

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 2: History-log entries carry an origin and a given time

Edits from the phone must land in the laptop's history logs marked as phone edits, at the time they were made.

**Files:**
- Modify: `src/lib/server/backup/journal.ts` (the `AnnotationEvent` interface)
- Modify: `src/lib/server/backup/playlistJournal.ts:32` (the `PlaylistEvent` type)
- Modify: `src/lib/server/backup/index.ts` (`recordAnnotation`, `recordStyleColor`, `recordPlaylistEvent`, `recordNewCrateRows`)
- Test: `scripts/verify-journal-origin.ts`

**Interfaces:**
- Produces: `interface JournalMeta { at?: string; origin?: string }` exported from `src/lib/server/backup/journal.ts`; an optional last parameter `meta?: JournalMeta` on `recordAnnotation`, `recordStyleColor`, `recordPlaylistEvent` and `recordNewCrateRows`; `origin?: string` on `AnnotationEvent` and `PlaylistEvent`.

- [ ] **Step 1: Write the failing test**

Create `scripts/verify-journal-origin.ts`:

```ts
/**
 * History-log entries record where an edit came from. Load-bearing claims:
 *  - an entry written with an origin reads back with it;
 *  - entries written before origins existed still read and replay;
 *  - replay ignores origin (it is provenance, not state).
 * Temp files only; never the real backups folder.
 *
 * Run: bun verify scripts/verify-journal-origin.ts
 */
import { mkdtempSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appendEvent, readEvents, replayEvents, type AnnotationEvent } from '../src/lib/server/backup/journal';
import { appendPlaylistEvent, readPlaylistEvents, replayPlaylistEvents } from '../src/lib/server/backup/playlistJournal';

function fail(msg: string): never { console.error(`FAIL: ${msg}`); process.exit(1); }
function assert(cond: unknown, msg: string): asserts cond { if (!cond) fail(msg); }

const dir = mkdtempSync(join(tmpdir(), 'booth-journal-origin-'));

const annotations = join(dir, 'annotations.log');
const old = { at: '2026-01-01T00:00:00.000Z', kind: 'track', id: 'T1', action: 'star', value: '2026-01-01T00:00:00.000Z', artist: 'A', title: 'One', album: null };
appendFileSync(annotations, JSON.stringify(old) + '\n');
const fromPhone: AnnotationEvent = { at: '2026-02-01T00:00:00.000Z', kind: 'track', id: 'T2', action: 'star', value: '2026-02-01T00:00:00.000Z', artist: 'A', title: 'Two', album: null, origin: 'phone' };
appendEvent(annotations, fromPhone);

const events = readEvents(annotations);
assert(events.length === 2, `both entries read back: ${events.length}`);
assert(events[0].origin === undefined, 'an entry from before origins has none');
assert(events[1].origin === 'phone', `origin reads back: ${events[1].origin}`);
const state = replayEvents(events);
assert(state.stars.has('T1') && state.stars.has('T2'), 'replay applies entries with and without an origin');

const playlists = join(dir, 'playlists.log');
appendPlaylistEvent(playlists, { at: '2026-02-01T00:00:00.000Z', playlistId: 'P1', playlistName: 'Sat', unsortedId: 'U1', action: 'create', targetMinutes: null, origin: 'phone' });
const pEvents = readPlaylistEvents(playlists);
assert(pEvents[0].origin === 'phone', `playlist entry keeps its origin: ${pEvents[0].origin}`);
assert(replayPlaylistEvents(pEvents).has('P1'), 'playlist replay ignores origin');

console.log('OK: history-log entries carry an origin; old entries still replay');
```

- [ ] **Step 2: Run it to see it fail**

Run: `bun check`
Expected: FAIL with `Object literal may only specify known properties, and 'origin' does not exist in type 'AnnotationEvent'` (and the same for `PlaylistEvent`). Bun strips types at runtime, so the type check is where this test fails first.

- [ ] **Step 3: Add the origin field and the meta parameter**

In `src/lib/server/backup/journal.ts`, add to `AnnotationEvent` after `album`:

```ts
  /**
   * Where the edit was made: 'desktop', 'phone', 'web', later a device name.
   * Absent on entries written before Booth Cloud, which were all desktop.
   */
  origin?: string;
```

and add after the interface:

```ts
/** When and where an entry's edit happened, when the caller knows better than "now, here". */
export interface JournalMeta {
  at?: string;
  origin?: string;
}
```

In `src/lib/server/backup/playlistJournal.ts`, change line 32 to:

```ts
export type PlaylistEvent = { at: string; playlistId: string; playlistName: string; unsortedId: string; origin?: string } & PlaylistEventBody;
```

In `src/lib/server/backup/index.ts`:
- change the journal import to `import { appendEvent, type AnnotationEvent, type JournalMeta } from './journal';`
- `recordPlaylistEvent(db, playlistId, body, meta?: JournalMeta)`: use `at: meta?.at ?? new Date().toISOString()` and spread `...(meta?.origin ? { origin: meta.origin } : {})` into the appended object before `...body`;
- `recordNewCrateRows(db, playlistId, before, meta?: JournalMeta)`: pass `meta` through to `recordPlaylistEvent`;
- `recordAnnotation(db, kind, id, action, value, meta?: JournalMeta)`: same `at` and `origin` handling;
- `recordStyleColor(style, slot, meta?: JournalMeta)`: same.

The full new `recordAnnotation` append call reads:

```ts
    appendEvent(journalPath(), {
      at: meta?.at ?? new Date().toISOString(),
      kind,
      id,
      action,
      value,
      artist: row?.artist ?? '(unknown)',
      title: row?.title ?? '(unknown)',
      album: row?.album ?? null,
      ...(meta?.origin ? { origin: meta.origin } : {}),
    });
```

- [ ] **Step 4: Run the test and the type check**

Run: `bun check`
Expected: no errors.

Run: `bun verify scripts/verify-journal-origin.ts`
Expected: `OK: history-log entries carry an origin; old entries still replay`

- [ ] **Step 5: Commit**

```bash
git add src/lib/server/backup/journal.ts src/lib/server/backup/playlistJournal.ts src/lib/server/backup/index.ts scripts/verify-journal-origin.ts
git commit -m "feat(backup): history-log entries record where and when an edit was made (BOO-122)

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 3: Edit entries and the per-fact clock

**Files:**
- Create: `src/lib/server/edits/types.ts`
- Create: `src/lib/server/edits/facts.ts`
- Create: `src/lib/server/db/migrations/026_edit_fact.sql`
- Modify: `scripts/verify-cloud-safe-imports.ts` (add the two new modules to `CLOUD_SAFE_MODULES`)
- Test: `scripts/verify-edit-facts.ts`

**Interfaces:**
- Produces (from `types.ts`): `Origin`, `AnnotationEdit`, `PlaylistEdit`, `FindingEdit`, `DiscogsEdit`, `EditBody`, `EditEntry`, `DECISION_SETTLES`.
- Produces (from `facts.ts`): `factKey(body: EditBody): string | null`, `interface FactStamp { at: string; origin: string }`, `factStamp(db, key): FactStamp | null`, `isNewer(incoming: FactStamp, stored: FactStamp | null): boolean`, `recordFact(db, key, stamp): void`.

- [ ] **Step 1: Write the failing test**

Create `scripts/verify-edit-facts.ts`:

```ts
/**
 * Newest wins, per fact. Load-bearing claims:
 *  - star and unstar of one track are the same fact; star and note are not;
 *  - adding and removing one playlist entry are the same fact; moving it is another;
 *  - a later time wins; an equal time is broken by origin, the same way on every device;
 *  - recording an older stamp never moves a fact's clock backwards;
 *  - a fact never edited has no stamp, so any edit wins.
 *
 * Run: bun verify scripts/verify-edit-facts.ts
 */
import { Database } from 'bun:sqlite';
import { runMigrations } from '../src/lib/server/db/migrate';
import { factKey, factStamp, isNewer, recordFact } from '../src/lib/server/edits/facts';

function fail(msg: string): never { console.error(`FAIL: ${msg}`); process.exit(1); }
function assert(cond: unknown, msg: string): asserts cond { if (!cond) fail(msg); }

assert(
  factKey({ type: 'track.star', trackId: 'T', starred: true }) === factKey({ type: 'track.star', trackId: 'T', starred: false }),
  'star and unstar share a fact',
);
assert(factKey({ type: 'track.star', trackId: 'T', starred: true }) !== factKey({ type: 'track.note', trackId: 'T', note: 'x' }), 'star and note differ');
assert(
  factKey({ type: 'entry.add', playlistId: 'P', entryId: 'E', trackId: 'T', sectionId: null }) === factKey({ type: 'entry.remove', playlistId: 'P', entryId: 'E' }),
  'add and remove of an entry share a fact',
);
assert(
  factKey({ type: 'entry.move', playlistId: 'P', entryId: 'E', sectionId: 'S', index: 0 }) !== factKey({ type: 'entry.remove', playlistId: 'P', entryId: 'E' }),
  'moving an entry is a different fact from its membership',
);
assert(factKey({ type: 'crate.add', playlistId: 'P', releaseId: 'R' }) === factKey({ type: 'crate.remove', playlistId: 'P', releaseId: 'R' }), 'crate add/remove share a fact');
assert(factKey({ type: 'discogs.changed', discogsReleaseId: 1, change: 'add' }) === null, 'a Discogs change has no fact: Discogs is the truth');

const a = { at: '2026-11-18T10:00:00.000Z', origin: 'phone' };
const b = { at: '2026-11-18T10:00:01.000Z', origin: 'desktop' };
assert(isNewer(b, a) && !isNewer(a, b), 'a later time wins');
assert(isNewer({ at: a.at, origin: 'web' }, a) && !isNewer(a, { at: a.at, origin: 'web' }), 'an equal time is broken by origin');
assert(!isNewer(a, a), 'the same stamp is not newer than itself (a repeat changes nothing)');
assert(isNewer(a, null), 'any edit beats a fact never edited');

const db = new Database(':memory:');
runMigrations(db);
assert(factStamp(db, 'track:T:star') === null, 'no stamp before any edit');
recordFact(db, 'track:T:star', b);
recordFact(db, 'track:T:star', a);
const s = factStamp(db, 'track:T:star');
assert(s?.at === b.at && s.origin === 'desktop', `an older stamp never moves the clock back: ${JSON.stringify(s)}`);

console.log('OK: fact keys, newest-wins and the fact clock behave');
```

- [ ] **Step 2: Run it to see it fail**

Run: `bun verify scripts/verify-edit-facts.ts`
Expected: FAIL with `Cannot find module '../src/lib/server/edits/facts'`.

- [ ] **Step 3: Write the migration**

Create `src/lib/server/db/migrations/026_edit_fact.sql`:

```sql
-- Booth Cloud (P-BOO-4): when each hand-made fact last changed and on which
-- device, so an edit arriving from another device applies only if it is newer.
-- Newest wins, per fact: "this track's star", "this section's order". A fact
-- never changed through an edit has no row, and any edit wins over it.
CREATE TABLE edit_fact (
  fact_key  TEXT PRIMARY KEY,
  at        TEXT NOT NULL,
  origin    TEXT NOT NULL
);
```

- [ ] **Step 4: Write the edit types**

Create `src/lib/server/edits/types.ts`:

```ts
import type { SmartRule } from '$lib/smartRule';

/**
 * Booth Cloud edits: a statement of what a person did, where, and when, so any
 * device can apply it later and reach the same answer. Every hand-made edit on
 * the desktop goes through these too, so a phone edit applied on the laptop
 * runs the same code.
 *
 * Every row an edit creates uses an id chosen by the device where it was made
 * (playlist, Unsorted section, section, entry). That is what lets a later edit
 * on another device refer to it. Crate rows are addressed by (playlist,
 * release), which the schema keeps unique.
 */

/** Where an edit was made. Later: a device name. */
export type Origin = 'desktop' | 'phone' | 'web' | (string & {});

export type AnnotationEdit =
  | { type: 'track.star'; trackId: string; starred: boolean }
  | { type: 'track.note'; trackId: string; note: string | null }
  | { type: 'track.bpm'; trackId: string; bpm: number | null }
  | { type: 'release.vet'; releaseId: string; vetted: boolean }
  | { type: 'release.tags'; releaseId: string; tags: { genres: string[]; styles: string[] } | null }
  | { type: 'style.color'; style: string; slot: number };

export type PlaylistEdit =
  | { type: 'playlist.create'; playlistId: string; unsortedId: string; name: string; targetMinutes: number | null; rule: SmartRule | null }
  | { type: 'playlist.rename'; playlistId: string; name: string }
  | { type: 'playlist.delete'; playlistId: string }
  | { type: 'playlist.target'; playlistId: string; minutes: number | null }
  | { type: 'playlist.vinylOnly'; playlistId: string; on: boolean }
  | { type: 'playlist.rule'; playlistId: string; rule: SmartRule }
  | { type: 'section.add'; playlistId: string; sectionId: string; name: string }
  | { type: 'section.rename'; playlistId: string; sectionId: string; name: string }
  | { type: 'section.delete'; playlistId: string; sectionId: string }
  | { type: 'section.order'; playlistId: string; sectionIds: string[] }
  | { type: 'entry.add'; playlistId: string; entryId: string; trackId: string; sectionId: string | null }
  | { type: 'entry.remove'; playlistId: string; entryId: string }
  | { type: 'entry.move'; playlistId: string; entryId: string; sectionId: string; index: number }
  /** The Unsorted section's order, as track ids (what the playlist view sends). */
  | { type: 'entry.order'; playlistId: string; trackIds: string[] }
  | { type: 'crate.add'; playlistId: string; releaseId: string }
  | { type: 'crate.remove'; playlistId: string; releaseId: string };

/** Settling actions that only record a decision. Keep-one and forget touch files and stay desktop-only. */
export const DECISION_SETTLES = ['keep_both', 'leave', 'acknowledge'] as const;
export type FindingEdit = { type: 'finding.settle'; findingId: string; action: (typeof DECISION_SETTLES)[number] };

/** The cloud already changed the Discogs collection; the desktop only needs to sync. */
export type DiscogsEdit = { type: 'discogs.changed'; discogsReleaseId: number; change: 'add' | 'remove' };

export type EditBody = AnnotationEdit | PlaylistEdit | FindingEdit | DiscogsEdit;

export interface EditEntry {
  /** When the edit was made, by the clock of the device where it was made (ISO8601). */
  at: string;
  origin: Origin;
  body: EditBody;
  /** Assigned by the cloud on arrival; absent for an edit applied where it was made. */
  id?: string;
}
```

- [ ] **Step 5: Write the fact clock**

Create `src/lib/server/edits/facts.ts`:

```ts
import type { Database } from 'bun:sqlite';
import type { EditBody } from './types';

/**
 * Newest wins, per fact. The key names the one fact an edit changes; two edits
 * with the same key compete, and the one made later wins. Null: the edit has
 * no competing fact (a Discogs change, where Discogs itself is the truth).
 */
export function factKey(body: EditBody): string | null {
  switch (body.type) {
    case 'track.star': return `track:${body.trackId}:star`;
    case 'track.note': return `track:${body.trackId}:note`;
    case 'track.bpm': return `track:${body.trackId}:bpm`;
    case 'release.vet': return `release:${body.releaseId}:vet`;
    case 'release.tags': return `release:${body.releaseId}:tags`;
    case 'style.color': return `style:${body.style}:color`;
    case 'playlist.create':
    case 'playlist.delete': return `playlist:${body.playlistId}`;
    case 'playlist.rename': return `playlist:${body.playlistId}:name`;
    case 'playlist.target': return `playlist:${body.playlistId}:target`;
    case 'playlist.vinylOnly': return `playlist:${body.playlistId}:vinyl`;
    case 'playlist.rule': return `playlist:${body.playlistId}:rule`;
    case 'section.add':
    case 'section.delete': return `section:${body.sectionId}`;
    case 'section.rename': return `section:${body.sectionId}:name`;
    case 'section.order': return `playlist:${body.playlistId}:sections`;
    case 'entry.add':
    case 'entry.remove': return `entry:${body.entryId}`;
    case 'entry.move': return `entry:${body.entryId}:place`;
    case 'entry.order': return `playlist:${body.playlistId}:unsorted`;
    case 'crate.add':
    case 'crate.remove': return `crate:${body.playlistId}:${body.releaseId}`;
    case 'finding.settle': return `finding:${body.findingId}`;
    case 'discogs.changed': return null;
  }
}

export interface FactStamp {
  at: string;
  origin: string;
}

export function factStamp(db: Database, key: string): FactStamp | null {
  return (db.prepare(`SELECT at, origin FROM edit_fact WHERE fact_key = ?`).get(key) as FactStamp | null) ?? null;
}

/**
 * Later wins. An equal time is broken by comparing origins as strings, so
 * every device breaks the tie the same way. The same stamp is not newer than
 * itself, which is what makes a repeated edit change nothing.
 */
export function isNewer(incoming: FactStamp, stored: FactStamp | null): boolean {
  if (!stored) return true;
  if (incoming.at !== stored.at) return incoming.at > stored.at;
  return incoming.origin > stored.origin;
}

/** Record that a fact changed. Keeps the newer of the stored and given stamps. */
export function recordFact(db: Database, key: string, stamp: FactStamp): void {
  if (!isNewer(stamp, factStamp(db, key))) return;
  db.prepare(
    `INSERT INTO edit_fact (fact_key, at, origin) VALUES (?, ?, ?)
       ON CONFLICT(fact_key) DO UPDATE SET at = excluded.at, origin = excluded.origin`,
  ).run(key, stamp.at, stamp.origin);
}
```

- [ ] **Step 6: Add the new modules to the import guard**

In `scripts/verify-cloud-safe-imports.ts`, append to `CLOUD_SAFE_MODULES`:

```ts
  'src/lib/server/edits/types.ts',
  'src/lib/server/edits/facts.ts',
```

- [ ] **Step 7: Run the tests and the type check**

Run: `bun verify scripts/verify-edit-facts.ts`
Expected: `OK: fact keys, newest-wins and the fact clock behave`

Run: `bun verify scripts/verify-cloud-safe-imports.ts`
Expected: `OK: 9 cloud-safe modules reach no disk code; playable sources match`

Run: `bun check`
Expected: no errors.

- [ ] **Step 8: Commit**

```bash
git add src/lib/server/edits/types.ts src/lib/server/edits/facts.ts src/lib/server/db/migrations/026_edit_fact.sql scripts/verify-edit-facts.ts scripts/verify-cloud-safe-imports.ts
git commit -m "feat(edits): edit entries and a per-fact clock for newest-wins (BOO-122)

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 4: Playlist functions accept ids chosen by the caller

So that a playlist, section or entry created on the phone has the same id on the laptop, and later edits can refer to it.

**Files:**
- Modify: `src/lib/server/library/playlists.ts` (`createPlaylist`, `createSection`, `addTrack`, and export `isGigNow`)
- Test: `scripts/verify-playlist-ids.ts`

**Interfaces:**
- Produces: `createPlaylist(db, name, targetMinutes?, rule?, ids?: { id: string; unsortedId: string })`; `createSection(db, playlistId, name, id?: string)`; `addTrack(db, playlistId, trackId, sectionId?, entryId?: string)`; `export function isGigNow(db, playlistId): boolean`. Omitting an id keeps today's behaviour (a fresh ULID).

- [ ] **Step 1: Write the failing test**

Create `scripts/verify-playlist-ids.ts`:

```ts
/**
 * Rows created on one device keep their ids on another. Load-bearing claims:
 *  - createPlaylist, createSection and addTrack use the ids they're given;
 *  - without ids they still make fresh ones (desktop behaviour unchanged);
 *  - adding a track that's already there keeps the existing entry's id.
 *
 * Run: bun verify scripts/verify-playlist-ids.ts
 */
import { Database } from 'bun:sqlite';
import { ulid } from 'ulid';
import { runMigrations } from '../src/lib/server/db/migrate';
import { addTrack, createPlaylist, createSection, getPlaylist, isGigNow } from '../src/lib/server/library/playlists';

function fail(msg: string): never { console.error(`FAIL: ${msg}`); process.exit(1); }
function assert(cond: unknown, msg: string): asserts cond { if (!cond) fail(msg); }

const db = new Database(':memory:');
db.exec('PRAGMA foreign_keys = ON');
runMigrations(db);
const artist = ulid();
db.prepare(`INSERT INTO artist (id, name) VALUES (?, 'Artist')`).run(artist);
const release = ulid();
db.prepare(`INSERT INTO release (id, title, artist_id, year) VALUES (?, 'LP', ?, 2001)`).run(release, artist);
const track = ulid();
db.prepare(`INSERT INTO track (id, title, artist_id, album, release_id, position, duration_ms) VALUES (?, 'A1', ?, 'LP', ?, 'A1', 300000)`).run(track, artist, release);

const ids = { id: 'PHONE-PLAYLIST', unsortedId: 'PHONE-UNSORTED' };
const p = createPlaylist(db, 'From phone', null, null, ids);
assert(p.id === ids.id, `playlist uses the given id: ${p.id}`);
const d = getPlaylist(db, p.id)!;
assert(d.sections[0].id === ids.unsortedId, `Unsorted uses the given id: ${d.sections[0].id}`);

const s = createSection(db, p.id, 'Warm-up', 'PHONE-SECTION');
assert(s.id === 'PHONE-SECTION', `section uses the given id: ${s.id}`);

const added = addTrack(db, p.id, track, s.id, 'PHONE-ENTRY');
assert(added.added && added.entryId === 'PHONE-ENTRY', `entry uses the given id: ${added.entryId}`);
const again = addTrack(db, p.id, track, undefined, 'OTHER-ENTRY');
assert(!again.added && again.entryId === 'PHONE-ENTRY', 'a track already there keeps its entry id');

const plain = createPlaylist(db, 'Desktop');
assert(plain.id !== ids.id && plain.id.length === 26, 'without ids, a fresh ULID');
assert(createSection(db, plain.id, 'Peak').id.length === 26, 'section without id gets a ULID');

assert(isGigNow(db, p.id) === true, 'a playlist with a named section is a gig');
assert(isGigNow(db, plain.id) === true, 'and so is the other one now it has a section');

console.log('OK: playlist rows keep ids chosen by the device that made them');
```

- [ ] **Step 2: Run it to see it fail**

Run: `bun verify scripts/verify-playlist-ids.ts`
Expected: FAIL with `isGigNow` not exported (`SyntaxError: Export named 'isGigNow' not found`).

- [ ] **Step 3: Accept the ids**

In `src/lib/server/library/playlists.ts`:

`createPlaylist` gains a fifth parameter and uses it:

```ts
export function createPlaylist(
  db: Database,
  name: string,
  targetMinutes: number | null = null,
  rule: SmartRule | null = null,
  ids?: { id: string; unsortedId: string },
): PlaylistSummary {
  const clean = name.trim();
  if (!clean) throw new Error('playlist name required');
  const id = ids?.id ?? ulid();
  db.transaction(() => {
    db.prepare(`INSERT INTO playlist (id, name, target_minutes, rule) VALUES (?, ?, ?, ?)`)
      .run(id, clean, rule ? null : targetMinutes, rule ? JSON.stringify(rule) : null);
    db.prepare(
      `INSERT INTO playlist_section (id, playlist_id, name, position, is_unsorted) VALUES (?, ?, 'Unsorted', 0, 1)`,
    ).run(ids?.unsortedId ?? ulid(), id);
  })();
```

(the rest of the function is unchanged).

`createSection(db, playlistId, name, id?: string)`: replace `const id = ulid();` with `const sectionId = id ?? ulid();` and use `sectionId` in the insert and the return value.

`addTrack(db, playlistId, trackId, sectionId?, entryId?: string)`: replace `const entryId = ulid();` with `const newEntryId = entryId ?? ulid();` and use `newEntryId` in the insert and the returned `entryId`.

Change `function isGigNow(` to `export function isGigNow(`.

- [ ] **Step 4: Run the tests and the type check**

Run: `bun verify scripts/verify-playlist-ids.ts`
Expected: `OK: playlist rows keep ids chosen by the device that made them`

Run: `bun verify scripts/verify-gigs.ts`
Expected: passes unchanged.

Run: `bun check`
Expected: no errors.

- [ ] **Step 5: Commit**

```bash
git add src/lib/server/library/playlists.ts scripts/verify-playlist-ids.ts
git commit -m "feat(playlists): rows can be created with ids chosen by the caller (BOO-122)

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 5: `applyEdit`, with annotation edits, and the annotation routes go through it

**Files:**
- Create: `src/lib/server/edits/result.ts`
- Create: `src/lib/server/edits/apply.ts`
- Create: `src/lib/server/edits/annotations.ts`
- Create: `src/lib/server/edits/playlists.ts` and `src/lib/server/edits/findings.ts` (stubs; Tasks 6–8 fill them in)
- Create: `src/lib/server/edits/live.ts`
- Create: `scripts/edits-fixture.ts` (shared test fixture, used by Tasks 5–9)
- Modify: `src/routes/api/library/tracks/[id]/star/+server.ts`
- Modify: `src/routes/api/library/tracks/[id]/note/+server.ts`
- Modify: `src/routes/api/library/tracks/[id]/bpm/+server.ts`
- Modify: `src/routes/api/library/releases/[id]/vet/+server.ts`
- Modify: `src/routes/api/library/releases/[id]/genres/+server.ts`
- Modify: `src/routes/api/genres/styles/[style]/color/+server.ts`
- Modify: `scripts/verify-cloud-safe-imports.ts` (add `apply.ts` and `annotations.ts`)
- Test: `scripts/verify-edit-annotations.ts`

**Interfaces:**
- Consumes: `EditEntry`, `EditBody` (Task 3); `factKey`, `factStamp`, `isNewer`, `recordFact` (Task 3); `JournalMeta` (Task 2).
- Produces (from `result.ts`, with the types re-exported by `apply.ts`):
  - `interface JournalSink { annotation(db, kind: 'track' | 'release', id, action: AnnotationEvent['action'], value: string | null, meta: Required<JournalMeta>): void; styleColor(style: string, slot: number | null, meta: Required<JournalMeta>): void; playlist(db, playlistId: string, body: PlaylistEventBody, meta: Required<JournalMeta>): void }`
  - `interface ApplyDeps { localOrigin: string; journal: JournalSink; ownedWrites: { tracks(db, trackIds: string[]): void; release(db, releaseId: string): void }; requestDiscogsSync(db): void }`
  - `type ApplyStatus = 'applied' | 'stale' | 'missing' | 'refused'`
  - `interface ApplyResult { status: ApplyStatus; reason?: string; code?: 400 | 409; data?: unknown }`
  - helpers `applied(data?)`, `missing(reason)`, `refused(reason, code?)` for the per-kind modules.
- Produces (from `apply.ts`): `applyEdit(db, entry: EditEntry, deps: ApplyDeps): ApplyResult`.
- Produces (from `live.ts`, desktop only): `liveDeps: ApplyDeps`, `applyLocal(db, body: EditBody): unknown` (returns `data`; throws SvelteKit `error(404)` for missing and `error(code ?? 400)` for refused).
- Produces (from `scripts/edits-fixture.ts`): `makeFixture(): Fixture` with `db`, `artist`, `release`, `tracks: string[]`, `deps: ApplyDeps & { log: { journal: unknown[]; ownedTracks: string[][]; ownedReleases: string[]; discogsSyncs: number } }`, `at(n: number): string` (an ISO time n seconds after a fixed base), `entry(body, at, origin?): EditEntry`, `rowCounts(): { tracks: number; releases: number }`.

- [ ] **Step 1: Write the shared fixture**

Create `scripts/edits-fixture.ts`:

```ts
/**
 * Shared fixture for the edit verify scripts: an in-memory library with one
 * release of three tracks, and ApplyDeps that record what they were asked to
 * do instead of touching the history logs, files or Discogs.
 */
import { Database } from 'bun:sqlite';
import { ulid } from 'ulid';
import { runMigrations } from '../src/lib/server/db/migrate';
import type { ApplyDeps } from '../src/lib/server/edits/apply';
import type { EditBody, EditEntry } from '../src/lib/server/edits/types';

export interface DepsLog {
  journal: { kind: string; id: string; body: unknown; origin: string; at: string }[];
  ownedTracks: string[][];
  ownedReleases: string[];
  discogsSyncs: number;
}

export function makeFixture() {
  const db = new Database(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  runMigrations(db);
  const artist = ulid();
  db.prepare(`INSERT INTO artist (id, name) VALUES (?, 'Artist')`).run(artist);
  const release = ulid();
  db.prepare(`INSERT INTO release (id, title, artist_id, year) VALUES (?, 'LP', ?, 2001)`).run(release, artist);
  const tracks = ['A1', 'A2', 'B1'].map((pos) => {
    const id = ulid();
    db.prepare(`INSERT INTO track (id, title, artist_id, album, release_id, position, duration_ms) VALUES (?, ?, ?, 'LP', ?, ?, 300000)`)
      .run(id, `${pos} tune`, artist, release, pos);
    return id;
  });

  const log: DepsLog = { journal: [], ownedTracks: [], ownedReleases: [], discogsSyncs: 0 };
  const deps: ApplyDeps & { log: DepsLog } = {
    localOrigin: 'desktop',
    journal: {
      annotation: (_db, kind, id, action, value, meta) => log.journal.push({ kind, id, body: { action, value }, origin: meta.origin, at: meta.at }),
      styleColor: (style, slot, meta) => log.journal.push({ kind: 'style', id: style, body: { action: 'color', slot }, origin: meta.origin, at: meta.at }),
      playlist: (_db, playlistId, body, meta) => log.journal.push({ kind: 'playlist', id: playlistId, body, origin: meta.origin, at: meta.at }),
    },
    ownedWrites: {
      tracks: (_db, ids) => log.ownedTracks.push(ids),
      release: (_db, id) => log.ownedReleases.push(id),
    },
    requestDiscogsSync: () => { log.discogsSyncs++; },
    log,
  };

  const base = Date.parse('2026-11-18T10:00:00.000Z');
  const at = (n: number) => new Date(base + n * 1000).toISOString();
  const entry = (body: EditBody, when: string, origin = 'phone'): EditEntry => ({ at: when, origin, body });
  const rowCounts = () => ({
    tracks: (db.prepare(`SELECT COUNT(*) AS n FROM track`).get() as { n: number }).n,
    releases: (db.prepare(`SELECT COUNT(*) AS n FROM release`).get() as { n: number }).n,
  });
  return { db, artist, release, tracks, deps, at, entry, rowCounts };
}
```

- [ ] **Step 2: Write the failing test**

Create `scripts/verify-edit-annotations.ts`:

```ts
/**
 * Annotation edits through applyEdit. Load-bearing claims:
 *  - a phone edit applies, lands in the history log with origin and time, and queues a managed-file write;
 *  - newest wins: an older phone edit to the same fact is skipped and changes nothing;
 *  - a desktop edit applies even when a phone edit with a later clock time exists (phone clock running fast);
 *  - the same edit twice changes nothing the second time: no second log entry, no second file write;
 *  - an edit for a track that's gone is "missing" and changes nothing;
 *  - out-of-range tempo and bad genres are refused with 400.
 *
 * Run: bun verify scripts/verify-edit-annotations.ts
 */
import { applyEdit } from '../src/lib/server/edits/apply';
import { makeFixture } from './edits-fixture';

function fail(msg: string): never { console.error(`FAIL: ${msg}`); process.exit(1); }
function assert(cond: unknown, msg: string): asserts cond { if (!cond) fail(msg); }

const { db, release, tracks: [t1, t2], deps, at, entry } = makeFixture();
const starredAt = (id: string) => (db.prepare(`SELECT starred_at FROM track WHERE id = ?`).get(id) as { starred_at: string | null }).starred_at;
const note = (id: string) => (db.prepare(`SELECT note FROM track WHERE id = ?`).get(id) as { note: string | null }).note;

// A phone star applies, is journalled as a phone edit at its own time, and queues a file write.
let r = applyEdit(db, entry({ type: 'track.star', trackId: t1, starred: true }, at(10)), deps);
assert(r.status === 'applied', `phone star applies: ${r.status}`);
assert(starredAt(t1) !== null, 'track is starred');
const j = deps.log.journal.at(-1)!;
assert(j.origin === 'phone' && j.at === at(10) && (j.body as { action: string }).action === 'star', `journalled as phone at its time: ${JSON.stringify(j)}`);
assert(JSON.stringify(deps.log.ownedTracks.at(-1)) === JSON.stringify([t1]), 'managed-file write queued');

// The same edit again changes nothing.
const journalBefore = deps.log.journal.length;
const writesBefore = deps.log.ownedTracks.length;
r = applyEdit(db, entry({ type: 'track.star', trackId: t1, starred: true }, at(10)), deps);
assert(r.status === 'stale', `a repeat is stale: ${r.status}`);
assert(deps.log.journal.length === journalBefore && deps.log.ownedTracks.length === writesBefore, 'a repeat writes no log entry and queues no file write');

// An older phone unstar loses to the newer star.
r = applyEdit(db, entry({ type: 'track.star', trackId: t1, starred: false }, at(5)), deps);
assert(r.status === 'stale' && starredAt(t1) !== null, 'an older unstar is skipped');

// Phone clock running fast: a phone note "at" +1h, then a desktop note now. The desktop one still applies.
r = applyEdit(db, entry({ type: 'track.note', trackId: t2, note: 'from phone' }, at(3600)), deps);
assert(r.status === 'applied' && note(t2) === 'from phone', 'phone note applies');
r = applyEdit(db, entry({ type: 'track.note', trackId: t2, note: 'from laptop' }, at(20), 'desktop'), deps);
assert(r.status === 'applied' && note(t2) === 'from laptop', `a desktop edit always applies locally: ${r.status} ${note(t2)}`);

// Missing target.
r = applyEdit(db, entry({ type: 'track.star', trackId: 'GONE', starred: true }, at(30)), deps);
assert(r.status === 'missing', `star on a missing track: ${r.status}`);
r = applyEdit(db, entry({ type: 'release.vet', releaseId: 'GONE', vetted: true }, at(30)), deps);
assert(r.status === 'missing', `vet on a missing release: ${r.status}`);

// Refusals.
r = applyEdit(db, entry({ type: 'track.bpm', trackId: t1, bpm: 900 }, at(40)), deps);
assert(r.status === 'refused' && r.code === 400, `out-of-range tempo refused: ${r.status} ${r.code}`);
r = applyEdit(db, entry({ type: 'release.tags', releaseId: release, tags: { genres: ['Not A Genre'], styles: [] } }, at(40)), deps);
assert(r.status === 'refused' && r.code === 400, `invalid genres refused: ${r.status} ${r.code}`);

// Vetting queues a release write; a cleared tempo is journalled as null.
r = applyEdit(db, entry({ type: 'release.vet', releaseId: release, vetted: true }, at(50)), deps);
assert(r.status === 'applied' && deps.log.ownedReleases.at(-1) === release, 'vet applies and queues a release write');
r = applyEdit(db, entry({ type: 'track.bpm', trackId: t1, bpm: 124 }, at(60)), deps);
assert(r.status === 'applied', 'tempo applies');
r = applyEdit(db, entry({ type: 'track.bpm', trackId: t1, bpm: null }, at(61)), deps);
assert(r.status === 'applied' && (deps.log.journal.at(-1)!.body as { value: unknown }).value === null, 'cleared tempo journalled as null');

console.log('OK: annotation edits apply once, newest wins, desktop edits always land locally');
```

- [ ] **Step 3: Run it to see it fail**

Run: `bun verify scripts/verify-edit-annotations.ts`
Expected: FAIL with `Cannot find module '../src/lib/server/edits/apply'`.

- [ ] **Step 4: Write `applyEdit`**

The shared types and result helpers live in their own module, `result.ts`, so the per-kind modules can import them without a circular import through `apply.ts`.

Create `src/lib/server/edits/result.ts`:

```ts
import type { Database } from 'bun:sqlite';
import type { AnnotationEvent, JournalMeta } from '$lib/server/backup/journal';
import type { PlaylistEventBody } from '$lib/server/backup/playlistJournal';

/**
 * What applying an edit needs from its surroundings, and what it answers.
 * Disk-touching work (history logs, managed-file writes, a Discogs sync) is
 * injected, so the edit modules stay importable by Booth Cloud, which has no
 * disk (checked by scripts/verify-cloud-safe-imports.ts).
 */

export interface JournalSink {
  annotation(db: Database, kind: 'track' | 'release', id: string, action: AnnotationEvent['action'], value: string | null, meta: Required<JournalMeta>): void;
  styleColor(style: string, slot: number | null, meta: Required<JournalMeta>): void;
  playlist(db: Database, playlistId: string, body: PlaylistEventBody, meta: Required<JournalMeta>): void;
}

export interface ApplyDeps {
  /** Edits from this origin always apply: the person just made them here. */
  localOrigin: string;
  journal: JournalSink;
  ownedWrites: { tracks(db: Database, trackIds: string[]): void; release(db: Database, releaseId: string): void };
  requestDiscogsSync(db: Database): void;
}

export type ApplyStatus = 'applied' | 'stale' | 'missing' | 'refused';

export interface ApplyResult {
  status: ApplyStatus;
  /** Why, for missing and refused; shown to the person or logged. */
  reason?: string;
  /** HTTP status the desktop route answers a refusal with. */
  code?: 400 | 409;
  /** What the matching desktop route returns. */
  data?: unknown;
}

export const applied = (data?: unknown): ApplyResult => ({ status: 'applied', data });
export const missing = (reason: string): ApplyResult => ({ status: 'missing', reason });
export const refused = (reason: string, code: 400 | 409 = 400): ApplyResult => ({ status: 'refused', reason, code });
```

Create `src/lib/server/edits/apply.ts`:

```ts
import type { Database } from 'bun:sqlite';
import { applyAnnotation } from './annotations';
import { applyFinding } from './findings';
import { applyPlaylist } from './playlists';
import { factKey, factStamp, isNewer, recordFact } from './facts';
import { applied, type ApplyDeps, type ApplyResult } from './result';
import type { EditEntry } from './types';

export type { ApplyDeps, ApplyResult, ApplyStatus, JournalSink } from './result';

/**
 * One way in for every hand-made edit, wherever it was made. The desktop
 * routes call this with origin 'desktop'; edits from the phone arrive later
 * with origin 'phone' and run the same code, so the history logs and managed
 * files can't tell the difference except by origin.
 */
export function applyEdit(db: Database, entry: EditEntry, deps: ApplyDeps): ApplyResult {
  const key = factKey(entry.body);
  const stamp = { at: entry.at, origin: entry.origin };
  if (key && entry.origin !== deps.localOrigin && !isNewer(stamp, factStamp(db, key))) {
    return { status: 'stale' };
  }
  const meta = { at: entry.at, origin: entry.origin };
  const body = entry.body;
  let result: ApplyResult;
  switch (body.type) {
    case 'track.star':
    case 'track.note':
    case 'track.bpm':
    case 'release.vet':
    case 'release.tags':
    case 'style.color':
      result = applyAnnotation(db, body, meta, deps);
      break;
    case 'finding.settle':
      result = applyFinding(db, body);
      break;
    case 'discogs.changed':
      deps.requestDiscogsSync(db);
      result = applied();
      break;
    default:
      result = applyPlaylist(db, body, meta, deps);
  }
  if (result.status === 'applied' && key) recordFact(db, key, stamp);
  return result;
}
```

Create placeholder-free stubs now so this file compiles; Tasks 6–8 replace them with the real thing. Create `src/lib/server/edits/playlists.ts`:

```ts
import type { Database } from 'bun:sqlite';
import type { JournalMeta } from '$lib/server/backup/journal';
import { refused, type ApplyDeps, type ApplyResult } from './result';
import type { PlaylistEdit } from './types';

/** Playlist edits. Task 6 and Task 7 of the groundwork plan fill this in. */
export function applyPlaylist(_db: Database, body: PlaylistEdit, _meta: Required<JournalMeta>, _deps: ApplyDeps): ApplyResult {
  return refused(`${body.type} is not supported yet`, 400);
}
```

Create `src/lib/server/edits/findings.ts`:

```ts
import type { Database } from 'bun:sqlite';
import { refused, type ApplyResult } from './result';
import type { FindingEdit } from './types';

/** Settling a finding by a decision. Task 8 of the groundwork plan fills this in. */
export function applyFinding(_db: Database, body: FindingEdit): ApplyResult {
  return refused(`${body.type} is not supported yet`, 400);
}
```

- [ ] **Step 5: Write the annotation edits**

Create `src/lib/server/edits/annotations.ts`:

```ts
import type { Database } from 'bun:sqlite';
import type { JournalMeta } from '$lib/server/backup/journal';
import { MAX_TAPPED_BPM, MIN_TAPPED_BPM, setReleaseVetted, setTrackNote, setTrackStar, setTrackTappedBpm } from '$lib/server/library/annotations';
import { pinStyleColor } from '$lib/server/genres/colors';
import { setManualTags, TagValidationError } from '$lib/server/genres/manual';
import { applied, missing, refused, type ApplyDeps, type ApplyResult } from './result';
import type { AnnotationEdit } from './types';

const trackExists = (db: Database, id: string) => !!db.prepare(`SELECT 1 FROM track WHERE id = ?`).get(id);
const releaseExists = (db: Database, id: string) => !!db.prepare(`SELECT 1 FROM release WHERE id = ?`).get(id);

/**
 * Stars, notes, tapped tempo, vetting, genres and style colours. Mirrors what
 * the desktop routes did before they called applyEdit, including journalling
 * an unstar, unvet or cleared genres *before* the change, while the row still
 * has the names a rebuilt database needs to replay it.
 */
export function applyAnnotation(db: Database, body: AnnotationEdit, meta: Required<JournalMeta>, deps: ApplyDeps): ApplyResult {
  const j = deps.journal;
  switch (body.type) {
    case 'track.star': {
      if (!trackExists(db, body.trackId)) return missing(`track not found: ${body.trackId}`);
      if (!body.starred) j.annotation(db, 'track', body.trackId, 'unstar', null, meta);
      const r = setTrackStar(db, body.trackId, body.starred);
      if (body.starred) j.annotation(db, 'track', body.trackId, 'star', r.starredAt, meta);
      deps.ownedWrites.tracks(db, [body.trackId]);
      return applied(r);
    }
    case 'track.note': {
      if (!trackExists(db, body.trackId)) return missing(`track not found: ${body.trackId}`);
      const r = setTrackNote(db, body.trackId, body.note);
      j.annotation(db, 'track', body.trackId, 'note', r.note, meta);
      deps.ownedWrites.tracks(db, [body.trackId]);
      return applied(r);
    }
    case 'track.bpm': {
      if (body.bpm !== null && (!Number.isFinite(body.bpm) || body.bpm < MIN_TAPPED_BPM || body.bpm > MAX_TAPPED_BPM)) {
        return refused(`bpm must be between ${MIN_TAPPED_BPM} and ${MAX_TAPPED_BPM}`);
      }
      if (!trackExists(db, body.trackId)) return missing(`track not found: ${body.trackId}`);
      const r = setTrackTappedBpm(db, body.trackId, body.bpm);
      j.annotation(db, 'track', body.trackId, 'bpm', r.tappedBpm === null ? null : String(r.tappedBpm), meta);
      deps.ownedWrites.tracks(db, [body.trackId]);
      return applied(r);
    }
    case 'release.vet': {
      if (!releaseExists(db, body.releaseId)) return missing(`release not found: ${body.releaseId}`);
      if (!body.vetted) j.annotation(db, 'release', body.releaseId, 'unvet', null, meta);
      const r = setReleaseVetted(db, body.releaseId, body.vetted);
      if (body.vetted) j.annotation(db, 'release', body.releaseId, 'vet', r.vettedAt, meta);
      deps.ownedWrites.release(db, body.releaseId);
      return applied(r);
    }
    case 'release.tags': {
      if (!releaseExists(db, body.releaseId)) return missing(`release not found: ${body.releaseId}`);
      if (body.tags === null) {
        j.annotation(db, 'release', body.releaseId, 'tags', null, meta);
        return applied(setManualTags(db, body.releaseId, null));
      }
      try {
        const r = setManualTags(db, body.releaseId, body.tags);
        j.annotation(db, 'release', body.releaseId, 'tags', JSON.stringify({ genres: r.genres, styles: r.styles }), meta);
        return applied(r);
      } catch (e) {
        if (e instanceof TagValidationError) return refused(e.message);
        throw e;
      }
    }
    case 'style.color': {
      const style = body.style.trim();
      if (!style) return refused('bad style');
      try {
        pinStyleColor(db, style, body.slot);
      } catch (e) {
        if (e instanceof RangeError) return refused(e.message);
        throw e;
      }
      j.styleColor(style, body.slot, meta);
      return applied({ ok: true });
    }
  }
}
```

- [ ] **Step 6: Wire the desktop dependencies**

Create `src/lib/server/edits/live.ts`:

```ts
import { error } from '@sveltejs/kit';
import type { Database } from 'bun:sqlite';
import { recordAnnotation, recordPlaylistEvent, recordStyleColor } from '$lib/server/backup';
import { writeReleaseSoon, writeTracksSoon } from '$lib/server/library/ownedWritesLive';
import { runFreshSync } from '$lib/server/library/sync_run';
import { applyEdit, type ApplyDeps } from './apply';
import type { EditBody } from './types';

/** The desktop's real history logs, managed-file queue and Discogs sync. Desktop only. */
export const liveDeps: ApplyDeps = {
  localOrigin: 'desktop',
  journal: {
    annotation: (db, kind, id, action, value, meta) => recordAnnotation(db, kind, id, action, value, meta),
    styleColor: (style, slot, meta) => recordStyleColor(style, slot, meta),
    playlist: (db, playlistId, body, meta) => recordPlaylistEvent(db, playlistId, body, meta),
  },
  ownedWrites: {
    tracks: (db, ids) => writeTracksSoon(db, ids),
    release: (db, id) => writeReleaseSoon(db, id),
  },
  requestDiscogsSync: (db: Database) => {
    runFreshSync(db, 'discogs').catch((e) => console.warn('[edits] discogs sync after a cloud change failed:', e));
  },
};

/**
 * Apply an edit made here, now. Answers a missing target with 404 and a
 * refusal with its code, the way the routes did before they came through here.
 */
export function applyLocal(db: Database, body: EditBody): unknown {
  const r = applyEdit(db, { at: new Date().toISOString(), origin: 'desktop', body }, liveDeps);
  if (r.status === 'missing') throw error(404, r.reason ?? 'not found');
  if (r.status === 'refused') throw error(r.code ?? 400, r.reason ?? 'refused');
  return r.data;
}
```

- [ ] **Step 7: Route the annotation endpoints through `applyLocal`**

`src/routes/api/library/tracks/[id]/star/+server.ts`:

```ts
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { applyLocal } from '$lib/server/edits/live';

export const PUT: RequestHandler = async ({ params }) =>
  json(applyLocal(getDb(), { type: 'track.star', trackId: params.id, starred: true }));

export const DELETE: RequestHandler = async ({ params }) =>
  json(applyLocal(getDb(), { type: 'track.star', trackId: params.id, starred: false }));
```

`src/routes/api/library/releases/[id]/vet/+server.ts`:

```ts
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { applyLocal } from '$lib/server/edits/live';

export const PUT: RequestHandler = async ({ params }) =>
  json(applyLocal(getDb(), { type: 'release.vet', releaseId: params.id, vetted: true }));

export const DELETE: RequestHandler = async ({ params }) =>
  json(applyLocal(getDb(), { type: 'release.vet', releaseId: params.id, vetted: false }));
```

`src/routes/api/library/tracks/[id]/note/+server.ts`: keep the existing body validation (the 400 and 413 checks and their comment), then replace everything from `const db = getDb();` to the end of the handler with:

```ts
  return json(applyLocal(getDb(), { type: 'track.note', trackId: params.id, note: (body.note as string | null) ?? null }));
```

and change the imports to `json, error` from kit, `getDb`, `MAX_NOTE_LENGTH` from annotations, and `applyLocal` from `$lib/server/edits/live`.

`src/routes/api/library/tracks/[id]/bpm/+server.ts`: keep the existing validation, then replace everything from `const db = getDb();` with:

```ts
  return json(applyLocal(getDb(), { type: 'track.bpm', trackId: params.id, bpm: (body.bpm as number | null) ?? null }));
```

with imports `json, error`, `getDb`, `MIN_TAPPED_BPM, MAX_TAPPED_BPM`, `applyLocal`.

`src/routes/api/library/releases/[id]/genres/+server.ts`:

```ts
import { json, isHttpError } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { applyLocal } from '$lib/server/edits/live';

/**
 * PUT { genres, styles } → set a hand-made override; returns the resolved
 * { genres, styles, genreOrigin }. 404 unknown release, 400 invalid tags.
 */
export const PUT: RequestHandler = async ({ params, request }) => {
  const body = (await request.json().catch(() => ({}))) as { genres?: unknown; styles?: unknown };
  if (!Array.isArray(body.genres) || !Array.isArray(body.styles)) return json({ error: 'bad body' }, { status: 400 });
  return answer(() => applyLocal(getDb(), {
    type: 'release.tags', releaseId: params.id, tags: { genres: body.genres as string[], styles: body.styles as string[] },
  }));
};

/** DELETE → drop the override; the sources' answer (or untagged) comes back. */
export const DELETE: RequestHandler = async ({ params }) =>
  answer(() => applyLocal(getDb(), { type: 'release.tags', releaseId: params.id, tags: null }));

/** This route has always answered errors as { error } JSON rather than kit's error page. */
function answer(run: () => unknown): Response {
  try {
    return json(run());
  } catch (e) {
    if (isHttpError(e)) return json({ error: e.status === 404 ? 'not_found' : e.body.message }, { status: e.status });
    throw e;
  }
}
```

`src/routes/api/genres/styles/[style]/color/+server.ts`:

```ts
import { json, isHttpError } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { applyLocal } from '$lib/server/edits/live';

/** PUT { slot } → pin a style to a palette slot. 400 for a slot outside the palette. */
export const PUT: RequestHandler = async ({ params, request }) => {
  const body = (await request.json().catch(() => ({}))) as { slot?: unknown };
  const slot = typeof body.slot === 'number' ? body.slot : NaN;
  try {
    return json(applyLocal(getDb(), { type: 'style.color', style: params.style, slot }));
  } catch (e) {
    if (isHttpError(e)) return json({ error: e.body.message }, { status: e.status });
    throw e;
  }
};
```

- [ ] **Step 8: Add the new modules to the import guard**

In `scripts/verify-cloud-safe-imports.ts`, append to `CLOUD_SAFE_MODULES`:

```ts
  'src/lib/server/edits/apply.ts',
```

(`apply.ts` imports `annotations.ts`, `playlists.ts` and `findings.ts`, so the walk covers them.)

- [ ] **Step 9: Run the tests, the guard and the type check**

Run: `bun verify scripts/verify-edit-annotations.ts`
Expected: `OK: annotation edits apply once, newest wins, desktop edits always land locally`

Run: `bun verify scripts/verify-cloud-safe-imports.ts`
Expected: `OK: 10 cloud-safe modules reach no disk code; playable sources match`

Run: `bun verify scripts/verify-manual-tags.ts` and `bun verify scripts/verify-owned-writes.ts`
Expected: both pass unchanged.

Run: `bun check`
Expected: no errors.

- [ ] **Step 10: Check the routes against a throwaway server**

Start a throwaway dev server on a scratch copy (never the live one on :5173):

```bash
mkdir -p /tmp/booth-groundwork && sqlite3 ~/.booth/booth.db ".backup /tmp/booth-groundwork/booth.db"
BOOTH_DB_PATH=/tmp/booth-groundwork/booth.db BOOTH_BACKUP_PATH=/tmp/booth-groundwork/backups BOOTH_SETTINGS_PATH=/tmp/booth-groundwork/settings.env BOOTH_LIBRARY_PATH=/tmp/booth-groundwork/library BOOTH_SYNC_INTERVAL_MINUTES=0 bun --bun vite dev --port 5197 --strictPort &
```

Pick a track id: `sqlite3 /tmp/booth-groundwork/booth.db "SELECT id FROM track LIMIT 1"`, then:

```bash
curl -s -X PUT localhost:5197/api/library/tracks/<id>/star          # → {"starredAt":"…"}
curl -s -X DELETE localhost:5197/api/library/tracks/<id>/star       # → {"starredAt":null}
curl -s -X PUT localhost:5197/api/library/tracks/NOPE/star -o /dev/null -w '%{http_code}\n'   # → 404
tail -2 /tmp/booth-groundwork/backups/annotations.log               # star then unstar, both "origin":"desktop"
```

Note: before this change a star on a missing track returned 200 with `starredAt: null`; it now returns 404. That's the one intended behaviour change (a missing target is now reported).

Stop the server by its PID (`kill %1` in that shell); never broad-kill vite or bun.

- [ ] **Step 11: Commit**

```bash
git add src/lib/server/edits/ scripts/edits-fixture.ts scripts/verify-edit-annotations.ts scripts/verify-cloud-safe-imports.ts "src/routes/api/library/tracks/[id]/star/+server.ts" "src/routes/api/library/tracks/[id]/note/+server.ts" "src/routes/api/library/tracks/[id]/bpm/+server.ts" "src/routes/api/library/releases/[id]/vet/+server.ts" "src/routes/api/library/releases/[id]/genres/+server.ts" "src/routes/api/genres/styles/[style]/color/+server.ts"
git commit -m "feat(edits): applyEdit, and stars, notes, tempo, vetting, genres and colours go through it (BOO-122)

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 6: Playlist and section edits, and their routes go through `applyEdit`

**Files:**
- Modify: `src/lib/server/edits/playlists.ts` (replace the stub)
- Modify: `src/routes/api/playlists/+server.ts` (POST)
- Modify: `src/routes/api/playlists/[id]/+server.ts` (PATCH, DELETE)
- Modify: `src/routes/api/playlists/[id]/rule/+server.ts`
- Modify: `src/routes/api/playlists/[id]/sections/+server.ts`
- Modify: `src/routes/api/playlists/[id]/sections/[sectionId]/+server.ts`
- Test: `scripts/verify-edit-playlists.ts`

**Interfaces:**
- Consumes: `applied`, `missing`, `refused`, `ApplyDeps`, `ApplyResult` (Task 5); `createPlaylist(…, ids)`, `createSection(…, id)`, `isGigNow` (Task 4).
- Produces: `applyPlaylist(db, body: PlaylistEdit, meta, deps): ApplyResult` handling `playlist.*` and `section.*`; `journalNewCrateRows(db, playlistId, before: Set<string>, meta, deps): void` and `crateIds(db, playlistId): Set<string>` (exported for Task 7). Entry and crate edit types still return the "not supported yet" refusal until Task 7.

- [ ] **Step 1: Write the failing test**

Create `scripts/verify-edit-playlists.ts`:

```ts
/**
 * Playlist and section edits through applyEdit. Load-bearing claims:
 *  - a playlist created on the phone keeps the phone's ids for itself and its Unsorted section;
 *  - section add/rename/order/delete apply and are journalled with origin;
 *  - smart playlists refuse target, vinyl-only and section edits with 409; a rule edit on a plain playlist is 409;
 *  - Unsorted can't be deleted (400);
 *  - edits to a playlist or section that's gone are "missing";
 *  - deleting a playlist journals before it goes, so the log still has its name.
 *
 * Run: bun verify scripts/verify-edit-playlists.ts
 */
import { applyEdit } from '../src/lib/server/edits/apply';
import { getPlaylist, listPlaylists } from '../src/lib/server/library/playlists';
import { makeFixture } from './edits-fixture';

function fail(msg: string): never { console.error(`FAIL: ${msg}`); process.exit(1); }
function assert(cond: unknown, msg: string): asserts cond { if (!cond) fail(msg); }

const { db, deps, at, entry } = makeFixture();
const apply = (body: Parameters<typeof entry>[0], n: number, origin = 'phone') => applyEdit(db, entry(body, at(n), origin), deps);

let r = apply({ type: 'playlist.create', playlistId: 'P1', unsortedId: 'U1', name: 'Saturday', targetMinutes: null, rule: null }, 1);
assert(r.status === 'applied', `create applies: ${r.status} ${r.reason}`);
let d = getPlaylist(db, 'P1')!;
assert(d && d.sections[0].id === 'U1', 'phone ids kept for playlist and Unsorted');
assert(deps.log.journal.at(-1)!.origin === 'phone', 'create journalled as phone');

r = apply({ type: 'section.add', playlistId: 'P1', sectionId: 'S1', name: 'Warm-up' }, 2);
assert(r.status === 'applied', `section add: ${r.status}`);
r = apply({ type: 'section.add', playlistId: 'P1', sectionId: 'S2', name: 'Peak' }, 3);
r = apply({ type: 'section.rename', playlistId: 'P1', sectionId: 'S1', name: 'Opening' }, 4);
assert(r.status === 'applied' && getPlaylist(db, 'P1')!.sections.some((s) => s.name === 'Opening'), 'section renamed');
r = apply({ type: 'section.order', playlistId: 'P1', sectionIds: ['U1', 'S2', 'S1'] }, 5);
d = getPlaylist(db, 'P1')!;
assert(r.status === 'applied' && d.sections.map((s) => s.id).join() === 'U1,S2,S1', `sections reordered: ${d.sections.map((s) => s.id)}`);

r = apply({ type: 'section.delete', playlistId: 'P1', sectionId: 'U1' }, 6);
assert(r.status === 'refused' && r.code === 400, `Unsorted can't be deleted: ${r.status} ${r.code}`);
r = apply({ type: 'section.delete', playlistId: 'P1', sectionId: 'S2' }, 7);
assert(r.status === 'applied' && !getPlaylist(db, 'P1')!.sections.some((s) => s.id === 'S2'), 'section deleted');

r = apply({ type: 'playlist.rename', playlistId: 'P1', name: 'Sat night' }, 8);
assert(r.status === 'applied' && getPlaylist(db, 'P1')!.name === 'Sat night', 'renamed');
r = apply({ type: 'playlist.target', playlistId: 'P1', minutes: 120 }, 9);
assert(r.status === 'applied' && getPlaylist(db, 'P1')!.targetMinutes === 120, 'target set');
r = apply({ type: 'playlist.vinylOnly', playlistId: 'P1', on: true }, 10);
assert(r.status === 'applied', 'vinyl-only set');

// Smart playlists.
const rule = { starred: true };
r = apply({ type: 'playlist.create', playlistId: 'SMART', unsortedId: 'SU', name: 'Starred', targetMinutes: null, rule }, 11);
assert(r.status === 'applied', `smart create: ${r.status} ${r.reason}`);
for (const body of [
  { type: 'playlist.target', playlistId: 'SMART', minutes: 60 },
  { type: 'playlist.vinylOnly', playlistId: 'SMART', on: true },
  { type: 'section.add', playlistId: 'SMART', sectionId: 'X', name: 'x' },
] as const) {
  r = apply(body, 12);
  assert(r.status === 'refused' && r.code === 409, `${body.type} on a smart playlist is refused 409: ${r.status} ${r.code}`);
}
r = apply({ type: 'playlist.rule', playlistId: 'P1', rule }, 13);
assert(r.status === 'refused' && r.code === 409, `rule on a plain playlist is refused 409: ${r.status} ${r.code}`);

// Missing targets.
r = apply({ type: 'playlist.rename', playlistId: 'GONE', name: 'x' }, 14);
assert(r.status === 'missing', `rename of a missing playlist: ${r.status}`);
r = apply({ type: 'section.rename', playlistId: 'P1', sectionId: 'GONE', name: 'x' }, 14);
assert(r.status === 'missing', `rename of a missing section: ${r.status}`);

// Delete journals first, with the name still there.
const journalled = deps.log.journal.length;
r = apply({ type: 'playlist.delete', playlistId: 'P1' }, 15);
assert(r.status === 'applied' && !listPlaylists(db).some((p) => p.id === 'P1'), 'playlist deleted');
const del = deps.log.journal[journalled];
assert((del.body as { action: string }).action === 'delete' && del.id === 'P1', 'delete journalled');

console.log('OK: playlist and section edits apply, refuse and journal like the routes did');
```

- [ ] **Step 2: Run it to see it fail**

Run: `bun verify scripts/verify-edit-playlists.ts`
Expected: FAIL at the first assertion: `create applies: refused playlist.create is not supported yet`.

- [ ] **Step 3: Write the playlist and section edits**

Replace `src/lib/server/edits/playlists.ts` with:

```ts
import type { Database } from 'bun:sqlite';
import type { JournalMeta } from '$lib/server/backup/journal';
import {
  createPlaylist, createSection, deletePlaylist, getPlaylist, isSmart, renamePlaylist, renameSection,
  reorderSections, sectionOf, setPlaylistRule, setTargetMinutes, setVinylOnly, deleteSection,
} from '$lib/server/library/playlists';
import { validateRule } from '$lib/smartRule';
import { applied, missing, refused, type ApplyDeps, type ApplyResult } from './result';
import type { PlaylistEdit } from './types';

type Meta = Required<JournalMeta>;

const SMART = 'smart playlists are read-only';
const playlistExists = (db: Database, id: string) => !!db.prepare(`SELECT 1 FROM playlist WHERE id = ?`).get(id);

/** Crate row ids now on a playlist: take before a write, pass to journalNewCrateRows after. */
export function crateIds(db: Database, playlistId: string): Set<string> {
  return new Set(getPlaylist(db, playlistId)?.crate.map((c) => c.entryId) ?? []);
}

/**
 * Journal every crate row a write added, including side effects (a sketched
 * track's record, the backfill when a playlist becomes a gig), so replay never
 * has to re-derive them. Same as the desktop's recordNewCrateRows.
 */
export function journalNewCrateRows(db: Database, playlistId: string, before: Set<string>, meta: Meta, deps: ApplyDeps): void {
  for (const c of getPlaylist(db, playlistId)?.crate ?? []) {
    if (before.has(c.entryId) || !c.releaseId) continue;
    deps.journal.playlist(db, playlistId, { action: 'crate-add', entryId: c.entryId, releaseId: c.releaseId, artist: c.artist, title: c.title, year: c.year }, meta);
  }
}

export function applyPlaylist(db: Database, body: PlaylistEdit, meta: Meta, deps: ApplyDeps): ApplyResult {
  const j = (playlistId: string, e: Parameters<ApplyDeps['journal']['playlist']>[2]) => deps.journal.playlist(db, playlistId, e, meta);

  if (body.type === 'playlist.create') {
    if (playlistExists(db, body.playlistId)) return { status: 'stale', reason: 'playlist already exists' };
    const name = body.name.trim();
    if (!name) return refused('name required');
    let rule = null;
    if (body.rule !== null) {
      rule = validateRule(body.rule);
      if (!rule) return refused('invalid rule');
    }
    const created = createPlaylist(db, name, body.targetMinutes, rule, { id: body.playlistId, unsortedId: body.unsortedId });
    j(created.id, { action: 'create', targetMinutes: created.targetMinutes, rule });
    return applied(created);
  }

  if (!playlistExists(db, body.playlistId)) return missing(`playlist not found: ${body.playlistId}`);
  const smart = isSmart(db, body.playlistId);

  switch (body.type) {
    case 'playlist.rename': {
      const name = body.name.trim();
      if (!name) return refused('name required');
      renamePlaylist(db, body.playlistId, name);
      j(body.playlistId, { action: 'rename', name });
      return applied();
    }
    case 'playlist.delete': {
      // Journal first: the name is gone afterwards.
      j(body.playlistId, { action: 'delete' });
      deletePlaylist(db, body.playlistId);
      return applied();
    }
    case 'playlist.target': {
      if (smart) return refused(SMART, 409);
      const before = crateIds(db, body.playlistId);
      setTargetMinutes(db, body.playlistId, body.minutes);
      j(body.playlistId, { action: 'target', minutes: body.minutes });
      journalNewCrateRows(db, body.playlistId, before, meta, deps);
      return applied();
    }
    case 'playlist.vinylOnly': {
      if (smart) return refused(SMART, 409);
      setVinylOnly(db, body.playlistId, body.on);
      j(body.playlistId, { action: 'vinyl-only', on: body.on });
      return applied();
    }
    case 'playlist.rule': {
      if (!smart) return refused('not a smart playlist', 409);
      const rule = validateRule(body.rule);
      if (!rule) return refused('invalid rule');
      setPlaylistRule(db, body.playlistId, rule);
      j(body.playlistId, { action: 'rule', rule });
      return applied({ rule });
    }
    case 'section.add': {
      if (smart) return refused(SMART, 409);
      const name = body.name.trim();
      if (!name) return refused('name required');
      if (sectionOf(db, body.playlistId, body.sectionId)) return { status: 'stale', reason: 'section already exists' };
      const before = crateIds(db, body.playlistId);
      const s = createSection(db, body.playlistId, name, body.sectionId);
      j(body.playlistId, { action: 'section-add', sectionId: s.id, name: s.name });
      journalNewCrateRows(db, body.playlistId, before, meta, deps);
      return applied(s);
    }
    case 'section.rename': {
      if (smart) return refused(SMART, 409);
      const name = body.name.trim();
      if (!name) return refused('name required');
      if (!sectionOf(db, body.playlistId, body.sectionId)) return missing(`section not found: ${body.sectionId}`);
      renameSection(db, body.playlistId, body.sectionId, name);
      j(body.playlistId, { action: 'section-rename', sectionId: body.sectionId, name });
      return applied();
    }
    case 'section.delete': {
      if (smart) return refused(SMART, 409);
      const s = sectionOf(db, body.playlistId, body.sectionId);
      if (!s) return missing(`section not found: ${body.sectionId}`);
      if (s.isUnsorted) return refused('Unsorted cannot be deleted');
      deleteSection(db, body.playlistId, body.sectionId);
      j(body.playlistId, { action: 'section-delete', sectionId: body.sectionId });
      return applied();
    }
    case 'section.order': {
      if (smart) return refused(SMART, 409);
      reorderSections(db, body.playlistId, body.sectionIds);
      j(body.playlistId, { action: 'section-order', sectionIds: body.sectionIds });
      return applied();
    }
    default:
      return refused(`${body.type} is not supported yet`, 400);
  }
}
```

Check `sectionOf`'s return shape in `playlists.ts` (around line 237) has `isUnsorted`; the existing section DELETE route already reads `s.isUnsorted`, so it does.

- [ ] **Step 4: Route the playlist and section endpoints through `applyLocal`**

`src/routes/api/playlists/+server.ts` POST: keep the existing name, target and rule validation, then replace the last three lines with:

```ts
  const created = applyLocal(getDb(), {
    type: 'playlist.create', playlistId: ulid(), unsortedId: ulid(), name, targetMinutes: target ?? null, rule,
  });
  return json(created, { status: 201 });
```

adding `import { ulid } from 'ulid';` and `import { applyLocal } from '$lib/server/edits/live';`, and removing the now-unused `createPlaylist` and `recordPlaylistEvent` imports.

`src/routes/api/playlists/[id]/+server.ts`: keep GET. PATCH keeps its validation (including the 404 when the playlist doesn't exist and the "required" 400s); replace the three mutation blocks with:

```ts
  if (name !== undefined) {
    if (!name) throw error(400, 'name required');
    applyLocal(db, { type: 'playlist.rename', playlistId: params.id, name });
  }
  if (target !== undefined) applyLocal(db, { type: 'playlist.target', playlistId: params.id, minutes: target });
  if (vinylOnly !== undefined) applyLocal(db, { type: 'playlist.vinylOnly', playlistId: params.id, on: vinylOnly });
```

and delete the `refuseSmart` line above them (the edit now refuses with the same 409). DELETE becomes:

```ts
export const DELETE: RequestHandler = async ({ params }) => {
  applyLocal(getDb(), { type: 'playlist.delete', playlistId: params.id });
  return new Response(null, { status: 204 });
};
```

Note: deleting a playlist that doesn't exist used to answer 204; it now answers 404.

`src/routes/api/playlists/[id]/rule/+server.ts` PUT:

```ts
export const PUT: RequestHandler = async ({ params, request }) => {
  const body = (await request.json().catch(() => ({}))) as { rule?: unknown };
  const rule = validateRule(body.rule);
  if (!rule) throw error(400, 'invalid rule');
  return json(applyLocal(getDb(), { type: 'playlist.rule', playlistId: params.id, rule }));
};
```

Note the order of checks changes slightly: an invalid rule on a missing playlist now answers 400 rather than 404. Keep the original order instead if you prefer: check `SELECT 1 FROM playlist` first and throw 404, exactly as before, then validate.

`src/routes/api/playlists/[id]/sections/+server.ts`: POST keeps the name check, then:

```ts
  const s = applyLocal(getDb(), { type: 'section.add', playlistId: params.id, sectionId: ulid(), name });
  return json(s, { status: 201 });
```

PATCH keeps the order check, then:

```ts
  applyLocal(getDb(), { type: 'section.order', playlistId: params.id, sectionIds: order });
  return new Response(null, { status: 204 });
```

`src/routes/api/playlists/[id]/sections/[sectionId]/+server.ts`: PATCH keeps the name check, then `applyLocal(getDb(), { type: 'section.rename', playlistId: params.id, sectionId: params.sectionId, name });` and returns 204. DELETE becomes `applyLocal(getDb(), { type: 'section.delete', playlistId: params.id, sectionId: params.sectionId });` and returns 204.

In each of these files, remove `refuseSmart`, the domain-function imports and `recordPlaylistEvent`/`crateEntryIds`/`recordNewCrateRows` imports that are no longer used. `bun check` will flag any leftovers.

- [ ] **Step 5: Run the tests and the type check**

Run: `bun verify scripts/verify-edit-playlists.ts`
Expected: `OK: playlist and section edits apply, refuse and journal like the routes did`

Run: `bun verify scripts/verify-gigs.ts` and `bun verify scripts/verify-cloud-safe-imports.ts`
Expected: both pass.

Run: `bun check`
Expected: no errors.

- [ ] **Step 6: Commit**

```bash
git add src/lib/server/edits/playlists.ts scripts/verify-edit-playlists.ts src/routes/api/playlists/+server.ts "src/routes/api/playlists/[id]/+server.ts" "src/routes/api/playlists/[id]/rule/+server.ts" "src/routes/api/playlists/[id]/sections/+server.ts" "src/routes/api/playlists/[id]/sections/[sectionId]/+server.ts"
git commit -m "feat(edits): playlist and section edits go through applyEdit (BOO-122)

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 7: Entry and crate edits, and their routes go through `applyEdit`

**Files:**
- Modify: `src/lib/server/edits/playlists.ts` (add the entry and crate cases, and `expandDrop`)
- Modify: `src/routes/api/playlists/[id]/tracks/+server.ts` (POST, PATCH)
- Modify: `src/routes/api/playlists/[id]/tracks/[trackId]/+server.ts` (DELETE)
- Modify: `src/routes/api/playlists/[id]/entries/[entryId]/+server.ts` (PATCH, DELETE)
- Modify: `src/routes/api/playlists/[id]/crate/+server.ts` (POST)
- Modify: `src/routes/api/playlists/[id]/crate/[entryId]/+server.ts` (DELETE)
- Test: `scripts/verify-edit-entries.ts`

**Interfaces:**
- Consumes: `crateIds`, `journalNewCrateRows` (Task 6); `addTrack(…, entryId)`, `isGigNow` (Task 4).
- Produces: `entry.*` and `crate.*` handled by `applyPlaylist`; `expandDrop(db, playlistId, releaseId): PlaylistEdit[]` (a record dropped on a playlist, as the edits it stands for: one `crate.add` on a gig, otherwise an `entry.add` per track not already there, in record order, each with a fresh entry id).

- [ ] **Step 1: Write the failing test**

Create `scripts/verify-edit-entries.ts`:

```ts
/**
 * Entry and crate edits through applyEdit. Load-bearing claims:
 *  - an entry added on the phone keeps the phone's entry id, so a later move or remove finds it;
 *  - adding a track to a gig crates its record, journalled as a side effect;
 *  - removing a crate record takes its sketched tracks with it, journalled one by one;
 *  - a drop on a plain playlist expands to track adds; on a gig, to one crate add;
 *  - edits to an entry or crate row that's gone are "missing" and change nothing;
 *  - no track or release row is ever deleted.
 *
 * Run: bun verify scripts/verify-edit-entries.ts
 */
import { applyEdit } from '../src/lib/server/edits/apply';
import { expandDrop } from '../src/lib/server/edits/playlists';
import { getPlaylist } from '../src/lib/server/library/playlists';
import { makeFixture } from './edits-fixture';

function fail(msg: string): never { console.error(`FAIL: ${msg}`); process.exit(1); }
function assert(cond: unknown, msg: string): asserts cond { if (!cond) fail(msg); }

const { db, release, tracks: [t1, t2, t3], deps, at, entry, rowCounts } = makeFixture();
const apply = (body: Parameters<typeof entry>[0], n: number) => applyEdit(db, entry(body, at(n)), deps);
const counts = rowCounts();

apply({ type: 'playlist.create', playlistId: 'G', unsortedId: 'GU', name: 'Club', targetMinutes: 120, rule: null }, 1);
apply({ type: 'section.add', playlistId: 'G', sectionId: 'GS', name: 'Peak' }, 2);

let r = apply({ type: 'entry.add', playlistId: 'G', entryId: 'E1', trackId: t1, sectionId: 'GS' }, 3);
assert(r.status === 'applied', `entry add: ${r.status} ${r.reason}`);
let d = getPlaylist(db, 'G')!;
assert(d.sections.find((s) => s.id === 'GS')!.entries.some((e) => e.entryId === 'E1'), 'phone entry id kept');
assert(d.crate.some((c) => c.releaseId === release), "adding to a gig crates the track's record");
const actions = deps.log.journal.filter((x) => x.id === 'G').map((x) => (x.body as { action: string }).action);
assert(actions.includes('track-add') && actions.includes('crate-add'), `side effect journalled: ${actions}`);

r = apply({ type: 'entry.move', playlistId: 'G', entryId: 'E1', sectionId: 'GU', index: 0 }, 4);
d = getPlaylist(db, 'G')!;
assert(r.status === 'applied' && d.sections.find((s) => s.id === 'GU')!.entries[0]?.entryId === 'E1', 'moved by the phone id');

apply({ type: 'entry.add', playlistId: 'G', entryId: 'E2', trackId: t2, sectionId: null }, 5);
r = apply({ type: 'entry.order', playlistId: 'G', trackIds: [t2, t1] }, 6);
d = getPlaylist(db, 'G')!;
assert(r.status === 'applied' && d.sections.find((s) => s.isUnsorted)!.entries.map((e) => e.entryId).join() === 'E2,E1', 'Unsorted reordered');

r = apply({ type: 'entry.remove', playlistId: 'G', entryId: 'E2' }, 7);
assert(r.status === 'applied' && !getPlaylist(db, 'G')!.sections.flatMap((s) => s.entries).some((e) => e.entryId === 'E2'), 'entry removed');
r = apply({ type: 'entry.remove', playlistId: 'G', entryId: 'E2' }, 8);
assert(r.status === 'missing', `removing it again is missing: ${r.status}`);
r = apply({ type: 'entry.move', playlistId: 'G', entryId: 'NOPE', sectionId: 'GU', index: 0 }, 8);
assert(r.status === 'missing', `moving a missing entry: ${r.status}`);

// Crate removal takes sketched tracks with it.
r = apply({ type: 'crate.remove', playlistId: 'G', releaseId: release }, 9);
d = getPlaylist(db, 'G')!;
assert(r.status === 'applied' && d.crate.length === 0 && d.sections.flatMap((s) => s.entries).length === 0, 'record and its tracks gone from the crate');
r = apply({ type: 'crate.remove', playlistId: 'G', releaseId: release }, 10);
assert(r.status === 'missing', `removing a record not in the crate: ${r.status}`);

// Drops.
apply({ type: 'playlist.create', playlistId: 'PL', unsortedId: 'PLU', name: 'Plain', targetMinutes: null, rule: null }, 11);
apply({ type: 'entry.add', playlistId: 'PL', entryId: 'X', trackId: t2, sectionId: null }, 12);
const plainDrop = expandDrop(db, 'PL', release);
assert(plainDrop.length === 2 && plainDrop.every((e) => e.type === 'entry.add'), `plain drop → adds for tracks not there: ${JSON.stringify(plainDrop.map((e) => e.type))}`);
assert(plainDrop.map((e) => (e as { trackId: string }).trackId).join() === [t1, t3].join(), 'in record order, skipping what is there');
const gigDrop = expandDrop(db, 'G', release);
assert(gigDrop.length === 1 && gigDrop[0].type === 'crate.add', 'gig drop → one crate add');

const after = rowCounts();
assert(after.tracks === counts.tracks && after.releases === counts.releases, 'no track or release row was deleted');

console.log('OK: entry and crate edits keep phone ids, journal side effects, and never delete library rows');
```

- [ ] **Step 2: Run it to see it fail**

Run: `bun verify scripts/verify-edit-entries.ts`
Expected: FAIL: `SyntaxError: Export named 'expandDrop' not found`.

- [ ] **Step 3: Add the entry and crate cases**

In `src/lib/server/edits/playlists.ts`:

Add to the imports: `addRelease, addTrack, isGigNow, moveEntry, removeCrateEntry, removeEntry, reorderTracks` from `$lib/server/library/playlists`, and `import { ulid } from 'ulid';`.

Add above `applyPlaylist`:

```ts
const entryRow = (db: Database, playlistId: string, entryId: string) =>
  db.prepare(`SELECT id FROM playlist_track WHERE id = ? AND playlist_id = ?`).get(entryId, playlistId) as { id: string } | null;

/**
 * A record dropped on a playlist, as the edits it stands for. A gig crates it;
 * a plain playlist gets the record's tracks it doesn't have yet, in record
 * order (BOO-114). Expanded where the drop happens, so every entry has an id
 * chosen there.
 */
export function expandDrop(db: Database, playlistId: string, releaseId: string): PlaylistEdit[] {
  if (isGigNow(db, playlistId)) return [{ type: 'crate.add', playlistId, releaseId }];
  const have = new Set(
    (db.prepare(`SELECT track_id FROM playlist_track WHERE playlist_id = ? AND track_id IS NOT NULL`).all(playlistId) as { track_id: string }[]).map((r) => r.track_id),
  );
  return (db.prepare(`SELECT id, position FROM track WHERE release_id = ?`).all(releaseId) as { id: string; position: string | null }[])
    .sort((a, b) => (a.position ?? '').localeCompare(b.position ?? '', undefined, { numeric: true }))
    .filter((t) => !have.has(t.id))
    .map((t) => ({ type: 'entry.add' as const, playlistId, entryId: ulid(), trackId: t.id, sectionId: null }));
}
```

Replace the `default:` case of the switch in `applyPlaylist` with these cases:

```ts
    case 'entry.add': {
      if (smart) return refused(SMART, 409);
      if (!db.prepare(`SELECT 1 FROM track WHERE id = ?`).get(body.trackId)) return missing(`track not found: ${body.trackId}`);
      if (body.sectionId && !sectionOf(db, body.playlistId, body.sectionId)) return missing(`section not found: ${body.sectionId}`);
      const before = crateIds(db, body.playlistId);
      const res = addTrack(db, body.playlistId, body.trackId, body.sectionId ?? undefined, body.entryId);
      if (res.added) {
        const e = getPlaylist(db, body.playlistId)!.sections.flatMap((s) => s.entries).find((x) => x.entryId === res.entryId)!;
        j(body.playlistId, { action: 'track-add', entryId: res.entryId, sectionId: e.sectionId, sectionName: res.sectionName, trackId: body.trackId, ...e.snapshot });
        journalNewCrateRows(db, body.playlistId, before, meta, deps);
      }
      return applied({ added: res.added, sectionName: res.sectionName });
    }
    case 'entry.remove': {
      if (smart) return refused(SMART, 409);
      if (!entryRow(db, body.playlistId, body.entryId)) return missing(`entry not found: ${body.entryId}`);
      removeEntry(db, body.playlistId, body.entryId);
      j(body.playlistId, { action: 'track-remove', entryId: body.entryId });
      return applied();
    }
    case 'entry.move': {
      if (smart) return refused(SMART, 409);
      if (!entryRow(db, body.playlistId, body.entryId)) return missing(`entry not found: ${body.entryId}`);
      const section = sectionOf(db, body.playlistId, body.sectionId);
      if (!section) return missing(`section not found: ${body.sectionId}`);
      moveEntry(db, body.playlistId, body.entryId, body.sectionId, body.index);
      j(body.playlistId, { action: 'track-move', entryId: body.entryId, sectionId: body.sectionId, sectionName: section.name, index: body.index });
      return applied();
    }
    case 'entry.order': {
      if (smart) return refused(SMART, 409);
      reorderTracks(db, body.playlistId, body.trackIds);
      const unsorted = getPlaylist(db, body.playlistId)?.sections.find((s) => s.isUnsorted);
      if (unsorted) j(body.playlistId, { action: 'track-order', sectionId: unsorted.id, entryIds: unsorted.entries.map((e) => e.entryId) });
      return applied();
    }
    case 'crate.add': {
      if (smart) return refused(SMART, 409);
      if (!db.prepare(`SELECT 1 FROM release WHERE id = ?`).get(body.releaseId)) return missing(`release not found: ${body.releaseId}`);
      const before = crateIds(db, body.playlistId);
      const res = addRelease(db, body.playlistId, body.releaseId);
      journalNewCrateRows(db, body.playlistId, before, meta, deps);
      return applied({ kind: 'crated', added: res.added });
    }
    case 'crate.remove': {
      if (smart) return refused(SMART, 409);
      const before = getPlaylist(db, body.playlistId)!;
      const row = before.crate.find((c) => c.releaseId === body.releaseId);
      if (!row) return missing(`release not in the crate: ${body.releaseId}`);
      const going = before.sections.flatMap((s) => s.entries).filter((e) => e.track?.release_id === body.releaseId);
      const { removedTracks } = removeCrateEntry(db, body.playlistId, row.entryId);
      for (const e of going) j(body.playlistId, { action: 'track-remove', entryId: e.entryId });
      j(body.playlistId, { action: 'crate-remove', entryId: row.entryId });
      return applied({ removedTracks });
    }
```

TypeScript will now flag the `switch` as exhaustive; if `bun check` complains that the function lacks an ending return, add `return refused('unknown edit', 400);` after the switch.

- [ ] **Step 4: Route the entry and crate endpoints through `applyLocal`**

`src/routes/api/playlists/[id]/tracks/+server.ts`:
- POST keeps the `trackId` 400 check and the playlist/track/section 404 checks (they give the same messages as before), then:

```ts
  const res = applyLocal(db, { type: 'entry.add', playlistId: params.id, entryId: ulid(), trackId, sectionId: sectionId ?? null }) as { added: boolean; sectionName: string };
  return json({ added: res.added, sectionName: res.sectionName, trackCount: trackCount(params.id) });
```

  Remove the `refuseSmart` line; the edit refuses with the same 409.
- PATCH keeps the order check, then `applyLocal(getDb(), { type: 'entry.order', playlistId: params.id, trackIds: order });` and returns 204.

`src/routes/api/playlists/[id]/tracks/[trackId]/+server.ts` DELETE:

```ts
export const DELETE: RequestHandler = async ({ params }) => {
  const db = getDb();
  const row = db.prepare(`SELECT id FROM playlist_track WHERE playlist_id = ? AND track_id = ?`).get(params.id, params.trackId) as { id: string } | undefined;
  if (row) applyLocal(db, { type: 'entry.remove', playlistId: params.id, entryId: row.id });
  const trackCount = listPlaylists(db).find((p) => p.id === params.id)?.trackCount ?? 0;
  return json({ trackCount });
};
```

(Removing a track that isn't there stays a quiet success, as before.)

`src/routes/api/playlists/[id]/entries/[entryId]/+server.ts`: PATCH keeps the body checks, then `applyLocal(getDb(), { type: 'entry.move', playlistId: params.id, entryId: params.entryId, sectionId, index });` and returns 204. DELETE: `applyLocal(db, { type: 'entry.remove', playlistId: params.id, entryId: params.entryId });` then returns the same `{ trackCount }`. The edit's "missing" gives the same 404s as the old `entryExists` and `sectionOf` checks.

`src/routes/api/playlists/[id]/crate/+server.ts` POST keeps the `releaseId` 400 and the playlist/release 404 checks, then:

```ts
  if (body.drop === true) {
    const edits = expandDrop(db, params.id, releaseId);
    if (edits.length === 1 && edits[0].type === 'crate.add') {
      const res = applyLocal(db, edits[0]) as { added: boolean };
      return json({ kind: 'crated', added: res.added });
    }
    let added = 0;
    for (const e of edits) if ((applyLocal(db, e) as { added: boolean }).added) added++;
    return json({ kind: 'tracks', added });
  }
  const res = applyLocal(db, { type: 'crate.add', playlistId: params.id, releaseId }) as { added: boolean };
  return json({ kind: 'crated', added: res.added });
```

Remove `refuseSmart`; `expandDrop` on a smart playlist yields edits that `applyLocal` refuses with 409 on the first one, as before. (If the smart playlist would expand to zero edits, return `refused` explicitly: add `if (isSmart(db, params.id)) throw error(409, 'smart playlists are read-only');` at the top, importing `isSmart` from playlists, to keep the old behaviour exactly.)

`src/routes/api/playlists/[id]/crate/[entryId]/+server.ts` DELETE:

```ts
export const DELETE: RequestHandler = async ({ params }) => {
  const db = getDb();
  const before = getPlaylist(db, params.id);
  if (!before) throw error(404, `playlist not found: ${params.id}`);
  const crateRow = before.crate.find((c) => c.entryId === params.entryId);
  if (!crateRow) throw error(404, `crate entry not found: ${params.entryId}`);
  if (!crateRow.releaseId) throw error(409, 'this record is no longer in the library; remove it on the desktop');
  const { removedTracks } = applyLocal(db, { type: 'crate.remove', playlistId: params.id, releaseId: crateRow.releaseId }) as { removedTracks: number };
  return json({ removedTracks, trackCount: listPlaylists(db).find((p) => p.id === params.id)?.trackCount ?? 0 });
};
```

The `releaseId` null case: crate rows for records deleted from the library keep a snapshot with no release id. They can't be addressed by release, so they can't be removed through an edit. Before this change they could be removed. To keep that working on the desktop, handle it directly instead of refusing: in that branch, call `removeCrateEntry(db, params.id, params.entryId)` and `recordPlaylistEvent(db, params.id, { action: 'crate-remove', entryId: params.entryId })` as the old route did, and return the same JSON. It stays desktop-only, which is fine: it's a cleanup of something already gone from the library.

Remove leftover imports; `bun check` flags them.

- [ ] **Step 5: Run the tests and the type check**

Run: `bun verify scripts/verify-edit-entries.ts`
Expected: `OK: entry and crate edits keep phone ids, journal side effects, and never delete library rows`

Run: `bun verify scripts/verify-edit-playlists.ts`, `bun verify scripts/verify-gigs.ts`, `bun verify scripts/verify-cloud-safe-imports.ts`
Expected: all pass.

Run: `bun check`
Expected: no errors.

- [ ] **Step 6: Check the gig flows in the UI**

On the throwaway server from Task 5 Step 10 (port 5197, scratch database), drive the desktop UI with the CDP harness at `--window-size=1400,900`: create a gig, add a section, drag a track into it, drop a record on a plain playlist, remove a crate record with sketched tracks. Diff a before/after snapshot of each playlist's detail JSON (`GET /api/playlists/<id>`) against the same actions on the commit before this task. They must match apart from ids. Check `/tmp/booth-groundwork/backups/playlists.log` shows the same actions as before, now with `"origin":"desktop"`.

- [ ] **Step 7: Commit**

```bash
git add src/lib/server/edits/playlists.ts scripts/verify-edit-entries.ts "src/routes/api/playlists/[id]/tracks/+server.ts" "src/routes/api/playlists/[id]/tracks/[trackId]/+server.ts" "src/routes/api/playlists/[id]/entries/[entryId]/+server.ts" "src/routes/api/playlists/[id]/crate/+server.ts" "src/routes/api/playlists/[id]/crate/[entryId]/+server.ts"
git commit -m "feat(edits): playlist entry and crate edits go through applyEdit (BOO-122)

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 8: Settling findings by decision, and Discogs changes

**Files:**
- Modify: `src/lib/server/edits/findings.ts` (replace the stub)
- Modify: `src/routes/api/attention/[id]/+server.ts`
- Test: `scripts/verify-edit-findings.ts`

**Interfaces:**
- Consumes: `DECISION_SETTLES` (Task 3); `settleFinding`, `FindingError` from `findings.ts`.
- Produces: `applyFinding(db, body: FindingEdit): ApplyResult`.

- [ ] **Step 1: Write the failing test**

Create `scripts/verify-edit-findings.ts`:

```ts
/**
 * Findings and Discogs through applyEdit. Load-bearing claims:
 *  - keep both / leave / acknowledge settle a finding and stay settled;
 *  - keep one and forget can't come through an edit (they exclude files);
 *  - a finding that's gone or already settled is "missing", not an error;
 *  - a Discogs change asks for a Discogs sync and nothing else.
 *
 * Run: bun verify scripts/verify-edit-findings.ts
 */
import { ulid } from 'ulid';
import { applyEdit } from '../src/lib/server/edits/apply';
import { makeFixture } from './edits-fixture';

function fail(msg: string): never { console.error(`FAIL: ${msg}`); process.exit(1); }
function assert(cond: unknown, msg: string): asserts cond { if (!cond) fail(msg); }

const { db, deps, at, entry } = makeFixture();

function finding(kind: 'duplicate' | 'missing' | 'unsupported'): string {
  const id = ulid();
  db.prepare(`INSERT INTO finding (id, kind, subject_key, file_ids) VALUES (?, ?, ?, '[]')`).run(id, kind, id);
  return id;
}
const state = (id: string) => (db.prepare(`SELECT state FROM finding WHERE id = ?`).get(id) as { state: string }).state;

const dup = finding('duplicate');
let r = applyEdit(db, entry({ type: 'finding.settle', findingId: dup, action: 'keep_both' }, at(1)), deps);
assert(r.status === 'applied' && state(dup) === 'settled', `keep both settles: ${r.status} ${state(dup)}`);

const miss = finding('missing');
r = applyEdit(db, entry({ type: 'finding.settle', findingId: miss, action: 'leave' }, at(2)), deps);
assert(r.status === 'applied' && state(miss) === 'settled', 'leave settles');

const unsup = finding('unsupported');
r = applyEdit(db, entry({ type: 'finding.settle', findingId: unsup, action: 'acknowledge' }, at(3)), deps);
assert(r.status === 'applied', 'acknowledge settles');

const other = finding('missing');
r = applyEdit(db, entry({ type: 'finding.settle', findingId: other, action: 'forget' as never }, at(4)), deps);
assert(r.status === 'refused' && state(other) === 'open', `forget can't come through an edit: ${r.status}`);

r = applyEdit(db, entry({ type: 'finding.settle', findingId: dup, action: 'keep_both' }, at(5)), deps);
assert(r.status === 'missing', `settling an already-settled finding is missing: ${r.status}`);
r = applyEdit(db, entry({ type: 'finding.settle', findingId: 'GONE', action: 'leave' }, at(6)), deps);
assert(r.status === 'missing', `a finding that's gone is missing: ${r.status}`);

r = applyEdit(db, entry({ type: 'finding.settle', findingId: finding('duplicate'), action: 'leave' }, at(7)), deps);
assert(r.status === 'refused', `an action that doesn't fit the kind is refused: ${r.status}`);

const syncs = deps.log.discogsSyncs;
r = applyEdit(db, entry({ type: 'discogs.changed', discogsReleaseId: 123, change: 'add' }, at(8)), deps);
assert(r.status === 'applied' && deps.log.discogsSyncs === syncs + 1, 'a Discogs change asks for a sync');

console.log('OK: decisions settle findings; file-touching settles and Discogs stay where they belong');
```

- [ ] **Step 2: Run it to see it fail**

Run: `bun verify scripts/verify-edit-findings.ts`
Expected: FAIL: `keep both settles: refused open`.

- [ ] **Step 3: Write the findings edit**

Replace `src/lib/server/edits/findings.ts` with:

```ts
import type { Database } from 'bun:sqlite';
import { FindingError, settleFinding } from '$lib/server/library/findings';
import { applied, missing, refused, type ApplyResult } from './result';
import { DECISION_SETTLES, type FindingEdit } from './types';

/**
 * Settling a finding by a decision only: keep both, leave, acknowledge. Keep
 * one and forget exclude files and need a sync, so they stay on the desktop's
 * own route and never come through an edit.
 */
export function applyFinding(db: Database, body: FindingEdit): ApplyResult {
  if (!(DECISION_SETTLES as readonly string[]).includes(body.action)) {
    return refused(`${body.action} can only be done on the desktop`);
  }
  const row = db.prepare(`SELECT state FROM finding WHERE id = ?`).get(body.findingId) as { state: string } | null;
  if (!row || row.state !== 'open') return missing(`finding no longer open: ${body.findingId}`);
  try {
    const r = settleFinding(db, body.findingId, { type: body.action });
    if (r.needsSync || r.trash?.length) {
      // A decision never needs a sync or trashes files; if one ever does, something changed underneath.
      throw new Error(`settling by ${body.action} unexpectedly needs a sync or trash`);
    }
    return applied();
  } catch (e) {
    if (e instanceof FindingError) return refused(e.message);
    throw e;
  }
}
```

- [ ] **Step 4: Route decision settles through `applyLocal`**

In `src/routes/api/attention/[id]/+server.ts`, at the top of the POST handler after parsing `action`:

```ts
  if ((DECISION_SETTLES as readonly string[]).includes(action.type)) {
    applyLocal(db, { type: 'finding.settle', findingId: params.id, action: action.type as (typeof DECISION_SETTLES)[number] });
    return json({ ok: true, synced: false, notTrashed: [] });
  }
```

importing `DECISION_SETTLES` from `$lib/server/edits/types` and `applyLocal` from `$lib/server/edits/live`. The rest of the handler (keep one, forget) is unchanged.

Note: settling a finding that's no longer open used to answer 400 ("this finding is no longer open"); through the edit it answers 404. Check the needs-attention UI handles both the same way (it shows the error message); if it relies on 400, map 404 back to 400 here with the same message.

Check `src/routes/api/attention/bulk/+server.ts`: bulk settling uses `settleAllOfKind`, which only ever applies the safe action per kind. Leave it as is in this plan. It is a desktop-only convenience and plan 2 decides whether the phone gets bulk settling.

- [ ] **Step 5: Run the tests and the type check**

Run: `bun verify scripts/verify-edit-findings.ts`
Expected: `OK: decisions settle findings; file-touching settles and Discogs stay where they belong`

Run: `bun verify scripts/verify-findings.ts`, `bun verify scripts/verify-findings-edges.ts`, `bun verify scripts/verify-cloud-safe-imports.ts`
Expected: all pass.

Run: `bun check`
Expected: no errors.

- [ ] **Step 6: Commit**

```bash
git add src/lib/server/edits/findings.ts "src/routes/api/attention/[id]/+server.ts" scripts/verify-edit-findings.ts
git commit -m "feat(edits): settling a finding by decision goes through applyEdit; Discogs changes ask for a sync (BOO-122)

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 9: A phone session replayed end to end, and the docs

**Files:**
- Test: `scripts/verify-edit-replay.ts`
- Modify: `docs/superpowers/specs/2026-11-18-booth-cloud-phone-design.md` (the three spec refinements)
- Modify: `docs/CONTEXT.md` (file map and a Booth Cloud section)

**Interfaces:**
- Consumes: everything above.

- [ ] **Step 1: Write the end-to-end test**

Create `scripts/verify-edit-replay.ts`:

```ts
/**
 * A phone session applied on the laptop, the way plan 2 will deliver it.
 * Load-bearing claims (spec section 7, behaviours 1, 3, 5 and 7):
 *  - a batch of phone edits lands, journalled as phone edits at their own times;
 *  - the same fact edited on both: the newer wins regardless of arrival order;
 *  - applying the whole batch twice changes nothing: same database, no new log entries;
 *  - edits whose targets went away are skipped and reported, and nothing is deleted.
 *
 * Run: bun verify scripts/verify-edit-replay.ts
 */
import { applyEdit, type ApplyResult } from '../src/lib/server/edits/apply';
import type { EditEntry } from '../src/lib/server/edits/types';
import { makeFixture } from './edits-fixture';

function fail(msg: string): never { console.error(`FAIL: ${msg}`); process.exit(1); }
function assert(cond: unknown, msg: string): asserts cond { if (!cond) fail(msg); }

function dump(db: ReturnType<typeof makeFixture>['db']): string {
  const q = (sql: string) => JSON.stringify(db.prepare(sql).all());
  return [
    q(`SELECT id, starred_at IS NOT NULL AS s, note, tapped_bpm FROM track ORDER BY id`),
    q(`SELECT id, vetted_at IS NOT NULL AS v FROM release ORDER BY id`),
    q(`SELECT id, name, target_minutes FROM playlist ORDER BY id`),
    q(`SELECT id, playlist_id, name, position FROM playlist_section ORDER BY id`),
    q(`SELECT id, section_id, track_id, position FROM playlist_track ORDER BY id`),
    q(`SELECT playlist_id, release_id, position FROM playlist_release ORDER BY playlist_id, release_id`),
  ].join('\n');
}

const { db, release, tracks: [t1, t2, t3], deps, at, rowCounts } = makeFixture();
const counts = rowCounts();

// The laptop edits t1's note at +100s while the phone is offline from the laptop.
applyEdit(db, { at: at(100), origin: 'desktop', body: { type: 'track.note', trackId: t1, note: 'laptop' } }, deps);

const phone: EditEntry[] = [
  { at: at(10), origin: 'phone', body: { type: 'track.star', trackId: t1, starred: true } },
  { at: at(20), origin: 'phone', body: { type: 'track.note', trackId: t1, note: 'phone, older' } },
  { at: at(30), origin: 'phone', body: { type: 'release.vet', releaseId: release, vetted: true } },
  { at: at(40), origin: 'phone', body: { type: 'playlist.create', playlistId: 'G', unsortedId: 'GU', name: 'Club', targetMinutes: 90, rule: null } },
  { at: at(41), origin: 'phone', body: { type: 'section.add', playlistId: 'G', sectionId: 'GS', name: 'Peak' } },
  { at: at(42), origin: 'phone', body: { type: 'entry.add', playlistId: 'G', entryId: 'E1', trackId: t2, sectionId: 'GS' } },
  { at: at(43), origin: 'phone', body: { type: 'entry.add', playlistId: 'G', entryId: 'E2', trackId: t3, sectionId: 'GS' } },
  { at: at(44), origin: 'phone', body: { type: 'entry.move', playlistId: 'G', entryId: 'E2', sectionId: 'GS', index: 0 } },
  { at: at(45), origin: 'phone', body: { type: 'track.star', trackId: 'FORGOTTEN', starred: true } },
  { at: at(46), origin: 'phone', body: { type: 'entry.remove', playlistId: 'DELETED', entryId: 'X' } },
];

const first: ApplyResult[] = phone.map((e) => applyEdit(db, e, deps));
const statuses = first.map((r) => r.status);
assert(statuses.filter((s) => s === 'applied').length === 7, `seven apply: ${statuses}`);
assert(statuses[1] === 'stale', `the older phone note loses to the laptop's: ${statuses[1]}`);
assert(statuses[8] === 'missing' && statuses[9] === 'missing', `gone targets are missing: ${statuses.slice(8)}`);
const note = (db.prepare(`SELECT note FROM track WHERE id = ?`).get(t1) as { note: string }).note;
assert(note === 'laptop', `newest note kept: ${note}`);
const phoneEntries = deps.log.journal.filter((x) => x.origin === 'phone');
assert(phoneEntries.length > 0 && phoneEntries.every((x) => phone.some((e) => e.at === x.at)), 'every phone log entry carries its own time');

// The same batch again: nothing changes.
const before = dump(db);
const logBefore = deps.log.journal.length;
const second = phone.map((e) => applyEdit(db, e, deps).status);
assert(second.every((s) => s === 'stale' || s === 'missing'), `second pass applies nothing: ${second}`);
assert(dump(db) === before, 'database unchanged by the second pass');
assert(deps.log.journal.length === logBefore, 'no new log entries on the second pass');

// Arrival order doesn't matter: a fresh library, same edits in reverse, same answer.
const other = makeFixture();
const remap = (e: EditEntry): EditEntry => JSON.parse(JSON.stringify(e).replaceAll(t1, other.tracks[0]).replaceAll(t2, other.tracks[1]).replaceAll(t3, other.tracks[2]).replaceAll(release, other.release));
applyEdit(other.db, remap({ at: at(100), origin: 'desktop', body: { type: 'track.note', trackId: t1, note: 'laptop' } }), other.deps);
for (const e of [...phone].reverse()) applyEdit(other.db, remap(e), other.deps);
const otherNote = (other.db.prepare(`SELECT note FROM track WHERE id = ?`).get(other.tracks[0]) as { note: string }).note;
assert(otherNote === 'laptop', `reverse order, same winner: ${otherNote}`);

const after = rowCounts();
assert(after.tracks === counts.tracks && after.releases === counts.releases, 'no track or release row deleted');

console.log('OK: a phone session replays once, newest wins in any order, gone targets are skipped');
```

Note: entries that depend on earlier ones (adding to a section before it exists) come back `missing` when replayed in reverse. That's expected and is why plan 2 delivers edits in arrival order. The reverse pass only checks that the competing fact (the note) resolves the same way.

- [ ] **Step 2: Run it**

Run: `bun verify scripts/verify-edit-replay.ts`
Expected: `OK: a phone session replays once, newest wins in any order, gone targets are skipped`. If it fails, fix the code in the task that owns the behaviour, not the test.

- [ ] **Step 3: Amend the spec**

In `docs/superpowers/specs/2026-11-18-booth-cloud-phone-design.md`:

In section 2, replace the bullet "the same body as a history-log entry (annotation or playlist);" with:

```markdown
- a **body**: for stars, notes, tempo, vetting, genres and colours, the same shape as a history-log entry. For playlists, an operation keyed by ids the originating device chose ("add track T to playlist P as entry E"); crate rows are addressed by (playlist, release). The playlist log records consequences with locally generated ids, so replaying it on another device would skip or duplicate side effects;
```

In section 2, under **The laptop applies phone edits**, add after step 4:

```markdown
   Edits made on the laptop itself always apply there, even when a phone edit with a later clock time exists for that fact; the fact clock keeps the later of the two times.
```

In section 4, move "covers" from **Edit** to **Says "needs your Mac"**, and add "copying a smart playlist" to that list, with this sentence after it:

```markdown
Cover edits carry an image file, which needs the artwork transfer built in plan 2 of this milestone; until then they stay on the Mac.
```

- [ ] **Step 4: Update CONTEXT.md**

In `docs/CONTEXT.md`:
- In the file map, add `src/lib/server/edits/` with one line per file: `types.ts` (edit entries), `facts.ts` (newest-wins per fact), `apply.ts` (one way in for every hand-made edit), `annotations.ts`, `playlists.ts`, `findings.ts` (per-kind edits), `live.ts` (the desktop's real logs, file queue and Discogs sync; desktop only). Add `library/playableSources.ts` and `library/sync_history.ts`.
- Add a **Booth Cloud groundwork** section: every hand-made edit goes through `applyEdit` with an origin; why (so a phone edit applied on the laptop runs the same code); newest wins per fact via `edit_fact` (migration 026), and desktop edits always apply locally; playlist edits use originator-chosen ids and crate rows are addressed by release; covers and copying smart playlists are desktop-only for now; `scripts/verify-cloud-safe-imports.ts` keeps the read queries and the applier free of disk code, and why that matters (the cloud must not be able to conclude a library vanished). Link the spec and this plan.
- Note the intended behaviour changes: a star, vet or delete aimed at something that doesn't exist now answers 404 instead of a quiet 200/204.

- [ ] **Step 5: Run every verify script this plan touched, and the type check**

Run each, one at a time: `verify-cloud-safe-imports`, `verify-journal-origin`, `verify-edit-facts`, `verify-playlist-ids`, `verify-edit-annotations`, `verify-edit-playlists`, `verify-edit-entries`, `verify-edit-findings`, `verify-edit-replay`, `verify-gigs`, `verify-findings`, `verify-findings-edges`, `verify-manual-tags`, `verify-owned-writes`, all as `bun verify scripts/<name>.ts`.
Expected: every one prints OK.

Run: `bun check`
Expected: no errors.

- [ ] **Step 6: Commit**

```bash
git add scripts/verify-edit-replay.ts docs/superpowers/specs/2026-11-18-booth-cloud-phone-design.md docs/CONTEXT.md
git commit -m "docs: Booth Cloud groundwork in CONTEXT and spec refinements; phone session replay check (BOO-122)

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```
