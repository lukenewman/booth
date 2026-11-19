# Booth Cloud service and sync (milestone 1, plan 2 of 3) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A Booth Cloud server that runs locally, holds a copy of the library plus a log of edits, answers the phone app's reads and edits, and a desktop sync client that keeps it in step: laptop edits reach the cloud within seconds, phone edits reach the laptop when it's awake, and bulk changes travel as snapshots.

**Architecture:** The cloud server lives in `cloud/` and is plain Bun (`Bun.serve`), no framework. It imports desktop code only through the cloud-safe modules (read queries, the edit applier, a new shared read-handler module and a new edit-body validator), checked by `scripts/verify-cloud-safe-imports.ts`. It keeps two SQLite files: `cloud.db` (account, devices, pairing codes, the edit log) and `library.db` (the latest snapshot from the laptop, with cloud-applied edits on top). The desktop gets an outbox table written by `applyLocal`, and a sync loop that pushes the outbox, pulls and applies other devices' edits through `applyEdit` with the real dependencies, and uploads snapshots and cover art.

**Tech Stack:** Bun (`Bun.serve`, `bun:sqlite`, `Bun.gzipSync`, `crypto.subtle`), SvelteKit for the desktop routes, `ulid`. No new dependencies in this plan (passkeys arrive in plan 3).

**Spec:** `docs/superpowers/specs/2026-11-18-booth-cloud-phone-design.md`. Plan 1 (`docs/superpowers/plans/2026-11-18-booth-cloud-desktop-groundwork.md`) built the edit model this plan uses; read its "Spec refinements" section.

**Plans for this milestone:** 1. desktop groundwork (done); 2. cloud service and sync (this plan: BOO-120, BOO-121, BOO-122, BOO-123); 3. phone app against the cloud, passkeys, Discogs from the cloud, and Fly deploy (BOO-124).

## What plan 1 left that this plan relies on

- `applyEdit(db, entry, deps): ApplyResult` in `src/lib/server/edits/apply.ts`. `ApplyResult` has `status`, `reason`, `code`, `data`, and `at` (the canonical time actually applied, which for a local edit may be later than the clock time). `applyEdit` normalises `entry.at` and refuses an unparseable one.
- `ApplyDeps { localOrigin, journal, ownedWrites, requestDiscogsSync }` in `src/lib/server/edits/result.ts`.
- `EditBody`, `EditEntry`, `DECISION_SETTLES`, `factKey` in `src/lib/server/edits/types.ts` and `facts.ts`; fact clock table `edit_fact` (migration 028).
- `applyLocal(db, body)` and `liveDeps` in `src/lib/server/edits/live.ts` (desktop only).
- `scripts/edits-fixture.ts` (`makeFixture()`), and `scripts/verify-cloud-safe-imports.ts` with its `CLOUD_SAFE_MODULES` list.
- Latest migration on main is `028_edit_fact.sql`; this plan adds `029_cloud_sync.sql`. Check `ls src/lib/server/db/migrations` first and use the next free number if someone has landed another.

## Decisions made for this plan (rulings, recorded in the SDD ledger)

1. **The cloud serves the same `/api/...` paths the desktop does** for everything the phone app calls, so the phone interface works unchanged when served from the cloud (plan 3). The sync and account endpoints live under `/api/cloud/v1/`. The "versioned contract" is `/api/cloud/v1/` plus a `Booth-Api: 1` response header on every cloud response.
2. **Origin comes from the token, never from the request body.** A phone can't claim to be the desktop.
3. **The cloud is never "local".** Its `ApplyDeps.localOrigin` is `'cloud'`, which no edit carries, so every edit on the cloud goes through newest-wins.
4. **The desktop polls every 10 seconds while awake** for new edits (cheap, robust across sleeps). The phone gets server-sent events (plan 3 uses them).
5. **Snapshot change detection uses SQLite's `total_changes()`** on the desktop's single connection, plus "a sync run finished since the last push".
6. **Cover art is synced by manifest** (name, size, modified time), because hand-set covers keep their name when replaced.
7. **Before the first snapshot arrives, library reads answer 503** with `{ error: 'waiting_for_mac' }`. Edits are still accepted and logged.
8. **Setup needs a secret set on the server** (`BOOTH_CLOUD_SETUP_SECRET`), so whoever reaches a fresh server first can't claim it.

## Global Constraints

- The cloud server must not import, at runtime, anything outside the cloud-safe modules plus its own `cloud/` files, `bun:sqlite`, `ulid` and Node/Bun built-ins for its own data directory. `scripts/verify-cloud-safe-imports.ts` gains a check that walks every file under `cloud/` (Task 5).
- The cloud never writes into the user's library files, never runs a library sync, analysis or file operation.
- Applying an edit never deletes a track, a release or a file (plan 1 rule, unchanged). The cloud only applies edits through `applyEdit`.
- Desktop behaviour with no cloud configured must be exactly as before: no outbox rows, no timers, no network.
- Nothing in this plan deploys anything or talks to a network beyond `localhost`. Tests run the cloud in-process through its `fetch` handler; no ports needed except the manual run in Task 9.
- Tests never touch `~/.booth`: temp directories and in-memory databases only. No test imports `src/lib/server/db/index.ts` or `src/lib/server/backup/index.ts`.
- Tokens are stored only as SHA-256 hashes. Secrets (setup secret, tokens, recovery codes) never appear in logs.
- `bun check` clean after every task; run only the named verify scripts.
- Commits go straight to `main`, reference the ticket named in each task, end with a `Co-Authored-By:` trailer naming the model that did the work. Don't push.

## Review Focus

1. **A snapshot arriving while phone edits are in flight.** Edits logged during the upload must be re-applied after the swap. Pinned in Task 3.
2. **A snapshot from a different database version, or a truncated upload.** Must be refused and the previous library kept. Pinned in Task 3.
3. **A phone edit with a malformed body** (`starred: "false"`, missing ids). Must be refused with 400 before it reaches the log. Pinned in Task 4.
4. **The laptop asleep for days, then waking.** Must pull every edit since its cursor, apply them in order, then push one snapshot. Pinned in Task 8.
5. **The cloud unreachable from the laptop.** Local edits must queue durably in the outbox and go up in order on reconnect; Booth keeps working. Pinned in Task 7.

---

### Task 1: Read handlers shared by the desktop routes and the cloud

**Files:**
- Create: `src/lib/server/api/reads.ts`
- Modify: `src/routes/api/library/releases/+server.ts`, `src/routes/api/library/tracks/+server.ts`, `src/routes/api/library/artists/+server.ts`, `src/routes/api/library/releases/[id]/+server.ts`, `src/routes/api/library/tracks/[id]/+server.ts`, `src/routes/api/library/artists/[id]/+server.ts`, `src/routes/api/library/tracks/ids/+server.ts`, `src/routes/api/library/membership/+server.ts`, `src/routes/api/attention/+server.ts`, `src/routes/api/genres/+server.ts`, GET in `src/routes/api/playlists/+server.ts` and `src/routes/api/playlists/[id]/+server.ts`, `src/routes/api/sources/[id]/runs/+server.ts`
- Modify: `scripts/verify-cloud-safe-imports.ts` (add `src/lib/server/api/reads.ts`)
- Test: `scripts/verify-api-reads.ts`

**Interfaces:**
- Produces: `interface ReadResult { status: number; body: unknown }` and these functions, each `(db: Database, …) => ReadResult`: `readReleases(db, url: URL)`, `readTracks(db, url)`, `readArtists(db, url)`, `readReleaseDetail(db, id)`, `readTrackDetail(db, id)`, `readArtistDetail(db, id)`, `readTrackIds(db, url)`, `readMembership(db, url)`, `readAttention(db, url)`, `readGenres(db)`, `readPlaylists(db)`, `readPlaylistDetail(db, id)`, `readSyncRuns(db, sourceId, url, knownSource: boolean)`. A 4xx result's body is `{ message: string }`, matching SvelteKit's error body shape.

- [ ] **Step 1: Write the failing test**

Create `scripts/verify-api-reads.ts`:

```ts
/**
 * The read handlers the desktop routes and Booth Cloud share. Load-bearing:
 *  - list handlers clamp limit/offset and parse filters the way the routes did;
 *  - detail handlers answer 404 with { message } for a missing id;
 *  - membership refuses a missing source or bad entityKind with 400.
 *
 * Run: bun verify scripts/verify-api-reads.ts
 */
import {
  readArtistDetail, readAttention, readGenres, readMembership, readPlaylistDetail, readPlaylists,
  readReleaseDetail, readReleases, readSyncRuns, readTrackDetail, readTrackIds, readTracks, readArtists,
} from '../src/lib/server/api/reads';
import { makeFixture } from './edits-fixture';

function fail(msg: string): never { console.error(`FAIL: ${msg}`); process.exit(1); }
function assert(cond: unknown, msg: string): asserts cond { if (!cond) fail(msg); }
const u = (q: string) => new URL(`http://x/api${q}`);

const { db, release, tracks } = makeFixture();

const releases = readReleases(db, u('/library/releases?limit=99999&offset=-5'));
assert(releases.status === 200, 'releases 200');
assert((releases.body as { items: unknown[] }).items.length === 1, 'one release listed');

const tracksRes = readTracks(db, u('/library/tracks?q=A1'));
assert(tracksRes.status === 200 && (tracksRes.body as { items: { id: string }[] }).items.some((t) => t.id === tracks[0]), 'track search finds A1');
assert(readArtists(db, u('/library/artists')).status === 200, 'artists 200');

assert(readReleaseDetail(db, release).status === 200, 'release detail 200');
const missing = readReleaseDetail(db, 'NOPE');
assert(missing.status === 404 && (missing.body as { message: string }).message === 'release not found: NOPE', 'release 404 message');
assert(readTrackDetail(db, 'NOPE').status === 404, 'track 404');
assert(readArtistDetail(db, 'NOPE').status === 404, 'artist 404');

const ids = readTrackIds(db, u('/library/tracks/ids'));
assert((ids.body as { ids: string[] }).ids.length === 3, 'three track ids');

assert(readMembership(db, u('/library/membership')).status === 400, 'membership needs source');
assert(readMembership(db, u('/library/membership?source=local&entityKind=bad')).status === 400, 'membership checks kind');
assert(readMembership(db, u('/library/membership?source=local')).status === 200, 'membership 200');

assert(JSON.stringify(readAttention(db, u('/attention?count=1')).body) === '{"open":0}', 'attention count');
assert(readGenres(db).status === 200, 'genres 200');
assert(JSON.stringify(readPlaylists(db).body) === '{"items":[]}', 'no playlists');
assert(readPlaylistDetail(db, 'NOPE').status === 404, 'playlist 404');
assert(readSyncRuns(db, 'nope', u('/sources/nope/runs'), false).status === 404, 'unknown source 404');
assert(JSON.stringify(readSyncRuns(db, 'local', u('/sources/local/runs'), true).body) === '{"items":[]}', 'no runs');

console.log('OK: shared read handlers answer like the desktop routes');
```

- [ ] **Step 2: Run it to see it fail**

Run: `bun verify scripts/verify-api-reads.ts`
Expected: FAIL, `Cannot find module '../src/lib/server/api/reads'`.

- [ ] **Step 3: Write the handlers**

Create `src/lib/server/api/reads.ts`:

```ts
import type { Database } from 'bun:sqlite';
import { parseGenreFilter } from '$lib/genreFilter';
import { listOpenFindings, openFindingCount } from '$lib/server/library/findings';
import { getPlaylist, listPlaylists } from '$lib/server/library/playlists';
import {
  getArtistDetail, getMembershipExternalIds, getReleaseDetail, getTrackDetail, listArtists, listReleases,
  listTrackIds, listTracks, parseSort,
} from '$lib/server/library/queries';
import { listSyncRuns } from '$lib/server/library/sync_history';
import { listGenreVocabulary } from '$lib/server/genres/colors';

/**
 * What the library's read endpoints answer, apart from how they're served:
 * the desktop's SvelteKit routes and Booth Cloud's server both call these, so
 * search, paging and filters can't drift between the two. Cloud-safe: no disk.
 */

export interface ReadResult {
  status: number;
  body: unknown;
}

const ok = (body: unknown): ReadResult => ({ status: 200, body });
const notFound = (message: string): ReadResult => ({ status: 404, body: { message } });
const bad = (message: string): ReadResult => ({ status: 400, body: { message } });

const MAX_LIMIT = 500;
const DEFAULT_LIMIT = 200;

/** Tri-state: absent means "no filter"; `=== '1'` alone would turn every unfiltered request into "false". */
function triState(raw: string | null): boolean | undefined {
  return raw === null ? undefined : raw === '1';
}

function paging(url: URL): { limit: number; offset: number } {
  const rawLimit = Number(url.searchParams.get('limit') ?? DEFAULT_LIMIT);
  const limit = Math.max(1, Math.min(MAX_LIMIT, Number.isFinite(rawLimit) ? rawLimit : DEFAULT_LIMIT));
  const rawOffset = Number(url.searchParams.get('offset') ?? 0);
  const offset = Math.max(0, Number.isFinite(rawOffset) ? rawOffset : 0);
  return { limit, offset };
}

export function readReleases(db: Database, url: URL): ReadResult {
  const p = url.searchParams;
  return ok(listReleases(db, {
    source: p.get('source') ?? undefined,
    q: p.get('q') ?? undefined,
    ...paging(url),
    multiSource: p.get('multi_source') === 'true',
    sort: parseSort(p.get('sort')),
    vetted: triState(p.get('vetted')),
    hasStarred: p.get('has_starred') === '1',
    genre: parseGenreFilter(p),
    vinyl: p.get('vinyl') === '1',
  }));
}

export function readTracks(db: Database, url: URL): ReadResult {
  const p = url.searchParams;
  return ok(listTracks(db, {
    source: p.get('source') ?? undefined,
    q: p.get('q') ?? undefined,
    ...paging(url),
    multiSource: p.get('multi_source') === 'true',
    sort: parseSort(p.get('sort')),
    starred: triState(p.get('starred')),
    genre: parseGenreFilter(p),
  }));
}

export function readArtists(db: Database, url: URL): ReadResult {
  const p = url.searchParams;
  return ok(listArtists(db, {
    source: p.get('source') ?? undefined,
    q: p.get('q') ?? undefined,
    ...paging(url),
    multiSource: p.get('multi_source') === 'true',
    hasStarred: p.get('has_starred') === '1',
  }));
}

export function readReleaseDetail(db: Database, id: string): ReadResult {
  const d = getReleaseDetail(db, id);
  return d ? ok(d) : notFound(`release not found: ${id}`);
}

export function readTrackDetail(db: Database, id: string): ReadResult {
  const d = getTrackDetail(db, id);
  return d ? ok(d) : notFound(`track not found: ${id}`);
}

export function readArtistDetail(db: Database, id: string): ReadResult {
  const d = getArtistDetail(db, id);
  return d ? ok(d) : notFound(`artist not found: ${id}`);
}

export function readTrackIds(db: Database, url: URL): ReadResult {
  const p = url.searchParams;
  return ok({
    ids: listTrackIds(db, {
      source: p.get('source') ?? undefined,
      q: p.get('q') ?? undefined,
      multiSource: p.get('multi_source') === 'true',
      sort: parseSort(p.get('sort')),
      starred: triState(p.get('starred')),
      genre: parseGenreFilter(p),
    }),
  });
}

export function readMembership(db: Database, url: URL): ReadResult {
  const source = url.searchParams.get('source');
  if (!source) return bad('source query param required');
  const kind = url.searchParams.get('entityKind') ?? 'release';
  if (kind !== 'release' && kind !== 'track') return bad('invalid entityKind');
  return ok({ externalIds: getMembershipExternalIds(db, source, kind) });
}

export function readAttention(db: Database, url: URL): ReadResult {
  if (url.searchParams.get('count') === '1') return ok({ open: openFindingCount(db) });
  const findings = listOpenFindings(db);
  return ok({ open: findings.length, findings });
}

export function readGenres(db: Database): ReadResult {
  return ok(listGenreVocabulary(db));
}

export function readPlaylists(db: Database): ReadResult {
  return ok({ items: listPlaylists(db) });
}

export function readPlaylistDetail(db: Database, id: string): ReadResult {
  const d = getPlaylist(db, id);
  return d ? ok(d) : notFound(`playlist not found: ${id}`);
}

/** `knownSource`: whether the caller recognises the source id (the desktop asks its registry; the cloud asks the snapshot). */
export function readSyncRuns(db: Database, sourceId: string, url: URL, knownSource: boolean): ReadResult {
  if (!knownSource) return notFound(`unknown source: ${sourceId}`);
  const limitParam = Number(url.searchParams.get('limit'));
  const limit = Number.isFinite(limitParam) && limitParam > 0 && limitParam <= 200 ? limitParam : 20;
  return ok({ items: listSyncRuns(db, sourceId, limit) });
}
```

Check each function against its route before moving on: the parameter names and defaults above were copied from the routes as of plan 1, but re-read each route file and copy any difference you find.

- [ ] **Step 4: The desktop routes delegate**

Add to `src/lib/server/api/reads.ts` nothing more; create a small adapter in each route. The pattern, shown for `src/routes/api/library/releases/+server.ts`:

```ts
import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { readReleases, type ReadResult } from '$lib/server/api/reads';

export const GET: RequestHandler = async ({ url }) => answer(readReleases(getDb(), url));

function answer(r: ReadResult): Response {
  if (r.status >= 400) throw error(r.status, (r.body as { message: string }).message);
  return json(r.body);
}
```

To avoid repeating `answer` in thirteen files, put it in `src/lib/server/api/answer.ts` (desktop only, imports `@sveltejs/kit`):

```ts
import { error, json } from '@sveltejs/kit';
import type { ReadResult } from './reads';

/** A shared read result as a SvelteKit response: errors through kit's error page, like the routes always did. */
export function answer(r: ReadResult): Response {
  if (r.status >= 400) throw error(r.status, (r.body as { message: string }).message);
  return json(r.body);
}
```

and each route becomes two imports and one line, e.g. `src/routes/api/library/tracks/[id]/+server.ts`:

```ts
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { answer } from '$lib/server/api/answer';
import { readTrackDetail } from '$lib/server/api/reads';

export const GET: RequestHandler = async ({ params }) => answer(readTrackDetail(getDb(), params.id));
```

Do the same for every route in the Files list. Keep each file's existing comments that explain *why* (move them onto the handler in `reads.ts` if they describe the parsing). For `sources/[id]/runs`, pass `knownSource: !!getSource(params.id)` from the registry. For `playlists/+server.ts` and `playlists/[id]/+server.ts`, change only the GET handlers.

- [ ] **Step 5: Add the module to the import guard**

Append `'src/lib/server/api/reads.ts',` to `CLOUD_SAFE_MODULES` in `scripts/verify-cloud-safe-imports.ts`. (`answer.ts` is desktop-only and stays off the list.)

- [ ] **Step 6: Run the tests and the type check**

Run: `bun verify scripts/verify-api-reads.ts` → `OK: shared read handlers answer like the desktop routes`
Run: `bun verify scripts/verify-cloud-safe-imports.ts` → OK (11 modules)
Run: `bun verify scripts/verify-gigs.ts` → passes
Run: `bun check` → 0 errors

- [ ] **Step 7: Check the routes on a throwaway server**

```bash
S=/private/tmp/booth-plan2 && mkdir -p $S && sqlite3 ~/.booth/booth.db ".backup $S/booth.db"
BOOTH_DB_PATH=$S/booth.db BOOTH_BACKUP_PATH=$S/backups BOOTH_SETTINGS_PATH=$S/settings.env BOOTH_LIBRARY_PATH=$S/library BOOTH_SYNC_INTERVAL_MINUTES=0 bun --bun vite dev --port 5197 --strictPort &
```

Compare a handful of responses with the same requests on the commit before this task (or against your memory of the old code): `/api/library/releases?limit=5`, `/api/library/tracks?q=a&limit=3`, `/api/library/releases/NOPE` (404), `/api/attention?count=1`, `/api/playlists`. Stop the server by its PID.

- [ ] **Step 8: Commit**

```bash
git add src/lib/server/api/ scripts/verify-api-reads.ts scripts/verify-cloud-safe-imports.ts src/routes/api/library src/routes/api/attention/+server.ts src/routes/api/genres/+server.ts src/routes/api/playlists/+server.ts "src/routes/api/playlists/[id]/+server.ts" "src/routes/api/sources/[id]/runs/+server.ts"
git commit -m "refactor(api): read endpoints answer through shared handlers the cloud can use (BOO-120)"
```

---

### Task 2: Edit-body validation for edits arriving from other devices

Plan 1's edit path trusts the shape of an edit body because the desktop routes built it. Edits arriving from the network need checking first.

**Files:**
- Create: `src/lib/server/edits/validate.ts`
- Modify: `scripts/verify-cloud-safe-imports.ts` (add it)
- Test: `scripts/verify-edit-validate.ts`

**Interfaces:**
- Produces: `validateEditBody(raw: unknown): { ok: true; body: EditBody } | { ok: false; error: string }`.

- [ ] **Step 1: Write the failing test**

Create `scripts/verify-edit-validate.ts`:

```ts
/**
 * Edits from the network are checked before they reach the log. Load-bearing:
 *  - every edit kind's well-formed body passes, unchanged;
 *  - a wrong type (starred: "false"), a missing id, an unknown type or extra
 *    junk fields are refused, with a reason naming the field.
 *
 * Run: bun verify scripts/verify-edit-validate.ts
 */
import { validateEditBody } from '../src/lib/server/edits/validate';

function fail(msg: string): never { console.error(`FAIL: ${msg}`); process.exit(1); }
function assert(cond: unknown, msg: string): asserts cond { if (!cond) fail(msg); }

const good: unknown[] = [
  { type: 'track.star', trackId: 'T', starred: true },
  { type: 'track.note', trackId: 'T', note: null },
  { type: 'track.bpm', trackId: 'T', bpm: 124 },
  { type: 'release.vet', releaseId: 'R', vetted: false },
  { type: 'release.tags', releaseId: 'R', tags: { genres: ['House'], styles: [] } },
  { type: 'release.tags', releaseId: 'R', tags: null },
  { type: 'style.color', style: 'Deep House', slot: 3 },
  { type: 'playlist.create', playlistId: 'P', unsortedId: 'U', name: 'Sat', targetMinutes: null, rule: null },
  { type: 'playlist.rename', playlistId: 'P', name: 'x' },
  { type: 'playlist.delete', playlistId: 'P' },
  { type: 'playlist.target', playlistId: 'P', minutes: 90 },
  { type: 'playlist.vinylOnly', playlistId: 'P', on: true },
  { type: 'playlist.rule', playlistId: 'P', rule: { starred: true } },
  { type: 'section.add', playlistId: 'P', sectionId: 'S', name: 'x' },
  { type: 'section.rename', playlistId: 'P', sectionId: 'S', name: 'x' },
  { type: 'section.delete', playlistId: 'P', sectionId: 'S' },
  { type: 'section.order', playlistId: 'P', sectionIds: ['U', 'S'] },
  { type: 'entry.add', playlistId: 'P', entryId: 'E', trackId: 'T', sectionId: null },
  { type: 'entry.remove', playlistId: 'P', entryId: 'E' },
  { type: 'entry.move', playlistId: 'P', entryId: 'E', sectionId: 'S', index: 0 },
  { type: 'entry.order', playlistId: 'P', trackIds: ['T'] },
  { type: 'crate.add', playlistId: 'P', releaseId: 'R' },
  { type: 'crate.remove', playlistId: 'P', releaseId: 'R' },
  { type: 'finding.settle', findingId: 'F', action: 'keep_both' },
  { type: 'discogs.changed', discogsReleaseId: 123, change: 'add' },
];
for (const g of good) {
  const r = validateEditBody(g);
  assert(r.ok, `valid ${JSON.stringify(g)} refused: ${!r.ok && r.error}`);
  assert(JSON.stringify(r.body) === JSON.stringify(g), `valid body passes unchanged: ${JSON.stringify(g)}`);
}

const badBodies: [unknown, string][] = [
  [{ type: 'track.star', trackId: 'T', starred: 'false' }, 'starred'],
  [{ type: 'track.star', starred: true }, 'trackId'],
  [{ type: 'track.bpm', trackId: 'T', bpm: '124' }, 'bpm'],
  [{ type: 'entry.move', playlistId: 'P', entryId: 'E', sectionId: 'S', index: -1 }, 'index'],
  [{ type: 'section.order', playlistId: 'P', sectionIds: ['U', 3] }, 'sectionIds'],
  [{ type: 'finding.settle', findingId: 'F', action: 'forget' }, 'action'],
  [{ type: 'nope' }, 'type'],
  [{ type: 'track.star', trackId: 'T', starred: true, extra: 1 }, 'extra'],
  [null, 'object'],
];
for (const [b, field] of badBodies) {
  const r = validateEditBody(b);
  assert(!r.ok && r.error.includes(field), `bad ${JSON.stringify(b)} refused naming ${field}: ${JSON.stringify(r)}`);
}

console.log('OK: edit bodies from the network are checked field by field');
```

- [ ] **Step 2: Run it to see it fail**

Run: `bun verify scripts/verify-edit-validate.ts`
Expected: FAIL, module not found.

- [ ] **Step 3: Write the validator**

Create `src/lib/server/edits/validate.ts`:

```ts
import { validateRule } from '$lib/smartRule';
import { DECISION_SETTLES, type EditBody } from './types';

/**
 * Checks an edit body that arrived from another device before it is logged or
 * applied. The desktop routes build bodies themselves; the cloud and the
 * desktop's sync client receive them over the network, where a body can be
 * any JSON at all. Every field is checked for type, and unknown fields are
 * refused, so a malformed edit can't be stored and replayed forever.
 */

type Check = (v: unknown) => boolean;
const str: Check = (v) => typeof v === 'string' && v.length > 0 && v.length <= 200;
const text: Check = (v) => typeof v === 'string' && v.length <= 5000;
const bool: Check = (v) => typeof v === 'boolean';
const nullable = (c: Check): Check => (v) => v === null || c(v);
const int = (min: number): Check => (v) => typeof v === 'number' && Number.isInteger(v) && v >= min;
const num: Check = (v) => typeof v === 'number' && Number.isFinite(v);
const strList: Check = (v) => Array.isArray(v) && v.length <= 5000 && v.every(str);
const tags: Check = (v) =>
  v === null || (typeof v === 'object' && !Array.isArray(v) && Object.keys(v as object).sort().join() === 'genres,styles'
    && strList((v as { genres: unknown }).genres) && strList((v as { styles: unknown }).styles));
const rule: Check = (v) => validateRule(v) !== null;
const oneOf = (values: readonly string[]): Check => (v) => typeof v === 'string' && values.includes(v);

const SHAPES: Record<EditBody['type'], Record<string, Check>> = {
  'track.star': { trackId: str, starred: bool },
  'track.note': { trackId: str, note: nullable(text) },
  'track.bpm': { trackId: str, bpm: nullable(num) },
  'release.vet': { releaseId: str, vetted: bool },
  'release.tags': { releaseId: str, tags },
  'style.color': { style: str, slot: int(0) },
  'playlist.create': { playlistId: str, unsortedId: str, name: text, targetMinutes: nullable(int(1)), rule: nullable(rule) },
  'playlist.rename': { playlistId: str, name: text },
  'playlist.delete': { playlistId: str },
  'playlist.target': { playlistId: str, minutes: nullable(int(1)) },
  'playlist.vinylOnly': { playlistId: str, on: bool },
  'playlist.rule': { playlistId: str, rule },
  'section.add': { playlistId: str, sectionId: str, name: text },
  'section.rename': { playlistId: str, sectionId: str, name: text },
  'section.delete': { playlistId: str, sectionId: str },
  'section.order': { playlistId: str, sectionIds: strList },
  'entry.add': { playlistId: str, entryId: str, trackId: str, sectionId: nullable(str) },
  'entry.remove': { playlistId: str, entryId: str },
  'entry.move': { playlistId: str, entryId: str, sectionId: str, index: int(0) },
  'entry.order': { playlistId: str, trackIds: strList },
  'crate.add': { playlistId: str, releaseId: str },
  'crate.remove': { playlistId: str, releaseId: str },
  'finding.settle': { findingId: str, action: oneOf(DECISION_SETTLES) },
  'discogs.changed': { discogsReleaseId: int(1), change: oneOf(['add', 'remove']) },
};

export function validateEditBody(raw: unknown): { ok: true; body: EditBody } | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, error: 'edit body must be an object' };
  const o = raw as Record<string, unknown>;
  const type = o.type;
  if (typeof type !== 'string' || !(type in SHAPES)) return { ok: false, error: `unknown edit type` };
  const shape = SHAPES[type as EditBody['type']];
  for (const key of Object.keys(o)) {
    if (key !== 'type' && !(key in shape)) return { ok: false, error: `unexpected field: ${key}` };
  }
  for (const [key, check] of Object.entries(shape)) {
    if (!(key in o) || !check(o[key])) return { ok: false, error: `invalid field: ${key}` };
  }
  return { ok: true, body: o as unknown as EditBody };
}
```

- [ ] **Step 4: Guard, tests, type check**

Append `'src/lib/server/edits/validate.ts',` to `CLOUD_SAFE_MODULES`.

Run: `bun verify scripts/verify-edit-validate.ts` → OK. Run the import guard → OK. `bun check` → 0 errors.

- [ ] **Step 5: Commit**

```bash
git add src/lib/server/edits/validate.ts scripts/verify-edit-validate.ts scripts/verify-cloud-safe-imports.ts
git commit -m "feat(edits): check edit bodies from other devices field by field (BOO-122)"
```

---

### Task 3: The cloud's store: account, devices, tokens, pairing, and the edit log

**Files:**
- Create: `cloud/store.ts`
- Test: `scripts/verify-cloud-store.ts`

**Interfaces:**
- Produces (from `cloud/store.ts`):
  - `openStore(path: string): Store` (creates the schema).
  - `type DeviceKind = 'desktop' | 'phone'`; `interface Device { id: string; kind: DeviceKind; name: string; createdAt: string; lastSeenAt: string | null }`.
  - `Store` methods:
    - `setup(secret: string, expectedSecret: string | undefined, deviceName: string): { ok: true; token: string; recoveryCodes: string[] } | { ok: false; status: 403 | 409; error: string }`
    - `authenticate(token: string, now?: Date): Device | null` (updates last seen; phone tokens unused for 90 days expire)
    - `createPairingCode(now?: Date): { code: string; expiresAt: string }` (6 words? no: 8 characters, base32, 5 minutes)
    - `claimPairingCode(code: string, deviceName: string, now?: Date): { token: string; device: Device } | null`
    - `recover(code: string, deviceName: string): { token: string } | null` (consumes the recovery code, creates a new desktop device)
    - `listDevices(): Device[]`; `revokeDevice(id: string): boolean`
    - `appendEdit(e: { at: string; origin: string; body: EditBody; deviceId: string }): number` (returns the new id)
    - `editsAfter(id: number, limit?: number): { id: number; at: string; origin: string; body: EditBody }[]`
    - `latestEditId(): number`
    - `setDesktopAck(id: number, now?: Date): void`; `desktopAck(): { id: number; at: string | null }`
    - `pruneEdits(olderThan: Date): number` (deletes entries with id ≤ desktop ack and received before the date)
    - `close(): void`

- [ ] **Step 1: Write the failing test**

Create `scripts/verify-cloud-store.ts`:

```ts
/**
 * Booth Cloud's own store. Load-bearing:
 *  - setup needs the server's secret, works once, and returns a desktop token and recovery codes;
 *  - tokens are stored hashed; a revoked or unknown token authenticates nothing;
 *  - a pairing code works once, within five minutes, and makes a phone device;
 *  - phone tokens unused for 90 days stop working; desktop tokens don't expire;
 *  - a recovery code works once;
 *  - edit ids increase; editsAfter returns entries in order; pruning keeps anything the desktop hasn't acknowledged.
 *
 * Run: bun verify scripts/verify-cloud-store.ts
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Database } from 'bun:sqlite';
import { openStore } from '../cloud/store';

function fail(msg: string): never { console.error(`FAIL: ${msg}`); process.exit(1); }
function assert(cond: unknown, msg: string): asserts cond { if (!cond) fail(msg); }

const path = join(mkdtempSync(join(tmpdir(), 'booth-cloud-store-')), 'cloud.db');
const store = openStore(path);

assert(store.setup('x', undefined, 'Mac').ok === false, 'setup refused when the server has no secret');
const wrong = store.setup('wrong', 'right', 'Mac');
assert(!wrong.ok && wrong.status === 403, 'setup refused with the wrong secret');
const s = store.setup('right', 'right', 'Mac');
assert(s.ok && s.token.length >= 40 && s.recoveryCodes.length === 8, 'setup gives a token and 8 recovery codes');
const again = store.setup('right', 'right', 'Mac');
assert(!again.ok && again.status === 409, 'setup works once');
if (!s.ok) throw new Error('unreachable');

const raw = new Database(path);
const stored = JSON.stringify(raw.prepare(`SELECT * FROM device_token`).all());
assert(!stored.includes(s.token), 'token not stored in the clear');
raw.close();

const desktop = store.authenticate(s.token);
assert(desktop?.kind === 'desktop' && desktop.name === 'Mac', 'desktop token authenticates');
assert(store.authenticate('nope') === null, 'unknown token fails');

const t0 = new Date('2026-11-18T10:00:00Z');
const code = store.createPairingCode(t0);
assert(/^[A-Z2-7]{8}$/.test(code.code), `pairing code shape: ${code.code}`);
assert(store.claimPairingCode(code.code, 'Phone', new Date(t0.getTime() + 6 * 60_000)) === null, 'expired code refused');
const code2 = store.createPairingCode(t0);
const claimed = store.claimPairingCode(code2.code, 'Phone', new Date(t0.getTime() + 60_000));
assert(claimed?.device.kind === 'phone', 'claimed code makes a phone');
assert(store.claimPairingCode(code2.code, 'Other', new Date(t0.getTime() + 61_000)) === null, 'a code works once');
if (!claimed) throw new Error('unreachable');

assert(store.authenticate(claimed.token, new Date(t0.getTime() + 89 * 86_400_000)) !== null, 'phone token works within 90 days of last use');
assert(store.authenticate(claimed.token, new Date(t0.getTime() + 89 * 86_400_000 + 91 * 86_400_000)) === null, 'phone token unused for 90 days expires');
assert(store.authenticate(s.token, new Date('2030-01-01T00:00:00Z')) !== null, 'desktop token does not expire');

assert(store.revokeDevice(desktop!.id), 'revoke');
assert(store.authenticate(s.token) === null, 'revoked token fails');
const rec = store.recover(s.recoveryCodes[0], 'New Mac');
assert(rec && store.authenticate(rec.token)?.kind === 'desktop', 'recovery code makes a new desktop');
assert(store.recover(s.recoveryCodes[0], 'Again') === null, 'recovery code works once');

const a = store.appendEdit({ at: '2026-11-18T10:00:00.000Z', origin: 'phone', body: { type: 'track.star', trackId: 'T', starred: true }, deviceId: claimed.device.id });
const b = store.appendEdit({ at: '2026-11-18T10:00:01.000Z', origin: 'phone', body: { type: 'track.note', trackId: 'T', note: 'x' }, deviceId: claimed.device.id });
assert(b > a && store.latestEditId() === b, 'ids increase');
const after = store.editsAfter(a);
assert(after.length === 1 && after[0].id === b && after[0].body.type === 'track.note', 'editsAfter in order');
assert(store.pruneEdits(new Date('2100-01-01')) === 0, 'nothing pruned before the desktop acknowledges');
store.setDesktopAck(a);
assert(store.pruneEdits(new Date('2100-01-01')) === 1 && store.editsAfter(0).length === 1, 'only acknowledged entries pruned');

store.close();
console.log('OK: cloud store keeps the account, devices and edit log safely');
```

- [ ] **Step 2: Run it to see it fail**

Run: `bun verify scripts/verify-cloud-store.ts`
Expected: FAIL, `Cannot find module '../cloud/store'`.

- [ ] **Step 3: Write the store**

Create `cloud/store.ts`:

```ts
import { Database } from 'bun:sqlite';
import { ulid } from 'ulid';
import type { EditBody } from '../src/lib/server/edits/types';

/**
 * Booth Cloud's own data, apart from the library copy: the one account, its
 * devices and their tokens, short-lived pairing codes, recovery codes, and the
 * log of edits waiting for (or already sent to) the Mac.
 *
 * Secrets are stored only as SHA-256 hashes, so a copy of this file can't sign
 * anyone in. There is one account per server in milestone 1.
 */

export type DeviceKind = 'desktop' | 'phone';
export interface Device { id: string; kind: DeviceKind; name: string; createdAt: string; lastSeenAt: string | null }
export interface LoggedEdit { id: number; at: string; origin: string; body: EditBody }

const PHONE_IDLE_MS = 90 * 86_400_000;
const PAIRING_MS = 5 * 60_000;
const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function randomToken(bytes = 32): string {
  return Buffer.from(crypto.getRandomValues(new Uint8Array(bytes))).toString('base64url');
}
function randomCode(length: number): string {
  const b = crypto.getRandomValues(new Uint8Array(length));
  return Array.from(b, (x) => BASE32[x % 32]).join('');
}
function hash(secret: string): string {
  return new Bun.CryptoHasher('sha256').update(secret).digest('hex');
}
/** Constant-time string compare, so the setup secret can't be guessed by timing. */
function sameSecret(a: string, b: string): boolean {
  const x = Buffer.from(hash(a), 'hex');
  const y = Buffer.from(hash(b), 'hex');
  return crypto.timingSafeEqual ? crypto.timingSafeEqual(x, y) : x.equals(y);
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS device (
  id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('desktop','phone')), name TEXT NOT NULL,
  created_at TEXT NOT NULL, last_seen_at TEXT, revoked_at TEXT
);
CREATE TABLE IF NOT EXISTS device_token (token_hash TEXT PRIMARY KEY, device_id TEXT NOT NULL REFERENCES device(id));
CREATE TABLE IF NOT EXISTS pairing_code (code_hash TEXT PRIMARY KEY, expires_at TEXT NOT NULL, used_at TEXT);
CREATE TABLE IF NOT EXISTS recovery_code (code_hash TEXT PRIMARY KEY, used_at TEXT);
CREATE TABLE IF NOT EXISTS account (id INTEGER PRIMARY KEY CHECK (id = 1), created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS edit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, origin TEXT NOT NULL, body TEXT NOT NULL,
  device_id TEXT NOT NULL, received_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS state (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`;

export function openStore(path: string) {
  const db = new Database(path, { create: true });
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec(SCHEMA);

  const iso = (d: Date) => d.toISOString();
  const deviceRow = (r: { id: string; kind: DeviceKind; name: string; created_at: string; last_seen_at: string | null }): Device =>
    ({ id: r.id, kind: r.kind, name: r.name, createdAt: r.created_at, lastSeenAt: r.last_seen_at });

  function addDevice(kind: DeviceKind, name: string, now: Date): { token: string; device: Device } {
    const id = ulid();
    const token = randomToken();
    db.prepare(`INSERT INTO device (id, kind, name, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?)`).run(id, kind, name.slice(0, 80), iso(now), iso(now));
    db.prepare(`INSERT INTO device_token (token_hash, device_id) VALUES (?, ?)`).run(hash(token), id);
    return { token, device: { id, kind, name: name.slice(0, 80), createdAt: iso(now), lastSeenAt: iso(now) } };
  }

  return {
    setup(secret: string, expectedSecret: string | undefined, deviceName: string, now = new Date()) {
      if (!expectedSecret) return { ok: false as const, status: 403 as const, error: 'this server has no setup secret' };
      if (!sameSecret(secret, expectedSecret)) return { ok: false as const, status: 403 as const, error: 'wrong setup secret' };
      return db.transaction(() => {
        if (db.prepare(`SELECT 1 FROM account`).get()) return { ok: false as const, status: 409 as const, error: 'already set up' };
        db.prepare(`INSERT INTO account (id, created_at) VALUES (1, ?)`).run(iso(now));
        const { token } = addDevice('desktop', deviceName, now);
        const recoveryCodes = Array.from({ length: 8 }, () => randomCode(10));
        for (const c of recoveryCodes) db.prepare(`INSERT INTO recovery_code (code_hash) VALUES (?)`).run(hash(c));
        return { ok: true as const, token, recoveryCodes };
      })();
    },

    authenticate(token: string, now = new Date()): Device | null {
      const r = db.prepare(
        `SELECT d.id, d.kind, d.name, d.created_at, d.last_seen_at FROM device_token t JOIN device d ON d.id = t.device_id
          WHERE t.token_hash = ? AND d.revoked_at IS NULL`,
      ).get(hash(token)) as Parameters<typeof deviceRow>[0] | null;
      if (!r) return null;
      if (r.kind === 'phone' && r.last_seen_at && now.getTime() - Date.parse(r.last_seen_at) > PHONE_IDLE_MS) return null;
      db.prepare(`UPDATE device SET last_seen_at = ? WHERE id = ?`).run(iso(now), r.id);
      return deviceRow({ ...r, last_seen_at: iso(now) });
    },

    createPairingCode(now = new Date()): { code: string; expiresAt: string } {
      const code = randomCode(8);
      const expiresAt = iso(new Date(now.getTime() + PAIRING_MS));
      db.prepare(`INSERT INTO pairing_code (code_hash, expires_at) VALUES (?, ?)`).run(hash(code), expiresAt);
      return { code, expiresAt };
    },

    claimPairingCode(code: string, deviceName: string, now = new Date()): { token: string; device: Device } | null {
      return db.transaction(() => {
        const r = db.prepare(`SELECT expires_at, used_at FROM pairing_code WHERE code_hash = ?`).get(hash(code.toUpperCase())) as { expires_at: string; used_at: string | null } | null;
        if (!r || r.used_at || Date.parse(r.expires_at) < now.getTime()) return null;
        db.prepare(`UPDATE pairing_code SET used_at = ? WHERE code_hash = ?`).run(iso(now), hash(code.toUpperCase()));
        return addDevice('phone', deviceName, now);
      })();
    },

    recover(code: string, deviceName: string, now = new Date()): { token: string } | null {
      return db.transaction(() => {
        const r = db.prepare(`SELECT used_at FROM recovery_code WHERE code_hash = ?`).get(hash(code)) as { used_at: string | null } | null;
        if (!r || r.used_at) return null;
        db.prepare(`UPDATE recovery_code SET used_at = ? WHERE code_hash = ?`).run(iso(now), hash(code));
        return { token: addDevice('desktop', deviceName, now).token };
      })();
    },

    listDevices(): Device[] {
      return (db.prepare(`SELECT id, kind, name, created_at, last_seen_at FROM device WHERE revoked_at IS NULL ORDER BY created_at`).all() as Parameters<typeof deviceRow>[0][]).map(deviceRow);
    },

    revokeDevice(id: string, now = new Date()): boolean {
      return db.prepare(`UPDATE device SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL`).run(iso(now), id).changes > 0;
    },

    appendEdit(e: { at: string; origin: string; body: EditBody; deviceId: string }, now = new Date()): number {
      const r = db.prepare(`INSERT INTO edit_log (at, origin, body, device_id, received_at) VALUES (?, ?, ?, ?, ?)`)
        .run(e.at, e.origin, JSON.stringify(e.body), e.deviceId, iso(now));
      return Number(r.lastInsertRowid);
    },

    editsAfter(id: number, limit = 500): LoggedEdit[] {
      return (db.prepare(`SELECT id, at, origin, body FROM edit_log WHERE id > ? ORDER BY id LIMIT ?`).all(id, limit) as { id: number; at: string; origin: string; body: string }[])
        .map((r) => ({ id: r.id, at: r.at, origin: r.origin, body: JSON.parse(r.body) as EditBody }));
    },

    latestEditId(): number {
      return (db.prepare(`SELECT COALESCE(MAX(id), 0) AS n FROM edit_log`).get() as { n: number }).n;
    },

    setDesktopAck(id: number, now = new Date()): void {
      db.prepare(`INSERT INTO state (key, value) VALUES ('desktop_ack', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`)
        .run(JSON.stringify({ id, at: iso(now) }));
    },

    desktopAck(): { id: number; at: string | null } {
      const r = db.prepare(`SELECT value FROM state WHERE key = 'desktop_ack'`).get() as { value: string } | null;
      return r ? (JSON.parse(r.value) as { id: number; at: string }) : { id: 0, at: null };
    },

    pruneEdits(olderThan: Date): number {
      const ack = (db.prepare(`SELECT value FROM state WHERE key = 'desktop_ack'`).get() as { value: string } | null);
      const ackId = ack ? (JSON.parse(ack.value) as { id: number }).id : 0;
      return db.prepare(`DELETE FROM edit_log WHERE id <= ? AND received_at < ?`).run(ackId, iso(olderThan)).changes;
    },

    close(): void {
      db.close();
    },
  };
}

export type Store = ReturnType<typeof openStore>;
```

Note `crypto.timingSafeEqual` is on Node's `crypto` module, not Web Crypto. Import it: `import { timingSafeEqual } from 'node:crypto';` and use it directly (Bun supports it); drop the fallback branch.

- [ ] **Step 4: Run the test and the type check**

Run: `bun verify scripts/verify-cloud-store.ts` → `OK: cloud store keeps the account, devices and edit log safely`
Run: `bun check` → 0 errors (svelte-check may not cover `cloud/`; also run `bunx tsc --noEmit -p .` restricted is not needed; if `bun check` ignores `cloud/`, say so in the report).

- [ ] **Step 5: Commit**

```bash
git add cloud/store.ts scripts/verify-cloud-store.ts
git commit -m "feat(cloud): account, devices, hashed tokens, pairing and the edit log (BOO-120)"
```

---

### Task 4: The cloud's library copy: snapshot swap and applying edits

**Files:**
- Create: `cloud/library.ts`
- Test: `scripts/verify-cloud-library.ts`

**Interfaces:**
- Consumes: `applyEdit`, `ApplyDeps`, `validateEditBody`; `Store` (Task 3).
- Produces (from `cloud/library.ts`):
  - `cloudDeps: ApplyDeps` (localOrigin `'cloud'`, no-op journal, owned writes and Discogs sync).
  - `expectedMigration(migrationsDir: string): string` (the last `.sql` filename).
  - `openLibrary(opts: { dir: string; migrationsDir: string; store: Store }): Library` with:
    - `db(): Database | null` (null before the first snapshot)
    - `snapshotInfo(): { at: string; migration: string; editsThrough: number } | null`
    - `acceptSnapshot(gz: Uint8Array, migration: string, editsThrough: number, now?: Date): { ok: true; reapplied: number } | { ok: false; status: 400 | 409; error: string; cloud?: string }`
    - `applyIncoming(entries: { at: string; body: unknown }[], device: Device): { id: number | null; status: ApplyStatus | 'invalid'; reason?: string; data?: unknown }[]` (validates each body, appends valid ones to the log with origin = device kind, applies to the library copy if one exists)
    - `close(): void`

- [ ] **Step 1: Write the failing test**

Create `scripts/verify-cloud-library.ts`:

```ts
/**
 * The cloud's copy of the library. Load-bearing (spec section 3, review focus 1–2):
 *  - before any snapshot there is no library; edits are still logged;
 *  - a whole, current snapshot is swapped in; edits logged after its marker are re-applied;
 *  - a snapshot from another database version, or a truncated/corrupt one, is refused and the old copy kept;
 *  - incoming edits are validated; a malformed one is refused and never logged;
 *  - origin comes from the device, not the body.
 *
 * Run: bun verify scripts/verify-cloud-library.ts
 */
import { mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStore } from '../cloud/store';
import { expectedMigration, openLibrary } from '../cloud/library';
import { makeFixture } from './edits-fixture';

function fail(msg: string): never { console.error(`FAIL: ${msg}`); process.exit(1); }
function assert(cond: unknown, msg: string): asserts cond { if (!cond) fail(msg); }

const migrationsDir = join(process.cwd(), 'src/lib/server/db/migrations');
const dir = mkdtempSync(join(tmpdir(), 'booth-cloud-lib-'));
const store = openStore(join(dir, 'cloud.db'));
const setup = store.setup('s', 's', 'Mac');
if (!setup.ok) throw new Error('setup');
const pair = store.createPairingCode();
const phone = store.claimPairingCode(pair.code, 'Phone')!.device;
const lib = openLibrary({ dir, migrationsDir, store });

// A desktop library to snapshot.
const desk = makeFixture();
const snap = () => {
  const path = join(dir, `snap-${Date.now()}-${Math.random()}.db`);
  desk.db.exec(`VACUUM INTO '${path}'`);
  return Bun.gzipSync(new Uint8Array(Bun.file(path).size ? require('node:fs').readFileSync(path) : []));
};
const migration = expectedMigration(migrationsDir);
assert(migration === readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort().at(-1), 'expected migration is the last file');

// Before a snapshot: no library, edits still logged.
assert(lib.db() === null, 'no library before the first snapshot');
const early = lib.applyIncoming([{ at: desk.at(10), body: { type: 'track.star', trackId: desk.tracks[0], starred: true } }], phone);
assert(early[0].id !== null && early[0].status === 'applied' || early[0].status === 'stale' || early[0].id !== null, 'early edit logged');
assert(store.latestEditId() === early[0].id, 'logged before any library exists');

// A snapshot taken before that edit, marker 0: the edit is re-applied on top.
const first = lib.acceptSnapshot(snap(), migration, 0);
assert(first.ok && first.reapplied === 1, `snapshot accepted and the early edit re-applied: ${JSON.stringify(first)}`);
const starred = (lib.db()!.prepare(`SELECT starred_at FROM track WHERE id = ?`).get(desk.tracks[0]) as { starred_at: string | null }).starred_at;
assert(starred !== null, 'the phone star survived the swap');

// Wrong version and corrupt uploads are refused; the old copy stays.
const wrong = lib.acceptSnapshot(snap(), '000_old.sql', 0);
assert(!wrong.ok && wrong.status === 409 && wrong.cloud === migration, 'other database version refused');
const corrupt = lib.acceptSnapshot(Bun.gzipSync(new Uint8Array([1, 2, 3, 4])), migration, 0);
assert(!corrupt.ok && corrupt.status === 400, 'corrupt snapshot refused');
const truncated = lib.acceptSnapshot(snap().slice(0, 100), migration, 0);
assert(!truncated.ok && truncated.status === 400, 'truncated snapshot refused');
assert(lib.db() !== null && lib.snapshotInfo()?.editsThrough === 0, 'previous copy kept');

// Validation and origin.
const bad = lib.applyIncoming([{ at: desk.at(20), body: { type: 'track.star', trackId: desk.tracks[1], starred: 'yes' } }], phone);
assert(bad[0].status === 'invalid' && bad[0].id === null, 'malformed edit refused and not logged');
const spoof = lib.applyIncoming([{ at: desk.at(21), body: { type: 'track.note', trackId: desk.tracks[1], note: 'hi' } }], phone);
assert(store.editsAfter(spoof[0].id! - 1)[0].origin === 'phone', 'origin is the device kind');

// A snapshot whose marker covers the logged edits re-applies none of them.
const covered = lib.acceptSnapshot(snap(), migration, store.latestEditId());
assert(covered.ok && covered.reapplied === 0, 'marker covers everything: nothing re-applied');

lib.close();
store.close();
console.log('OK: the cloud swaps whole, current snapshots and keeps every edit that arrived meanwhile');
```

Replace the awkward `snap()` read with `readFileSync` imported at the top (`import { readFileSync } from 'node:fs'`): `return Bun.gzipSync(readFileSync(path));`. Fix the `early` assertion to the intended claim: `assert(early[0].id !== null, 'early edit logged');` and `assert(early[0].status === 'logged', …)` per the status chosen in Step 3 (an edit with no library yet comes back `'logged'`).

- [ ] **Step 2: Run it to see it fail**

Run: `bun verify scripts/verify-cloud-library.ts`
Expected: FAIL, `Cannot find module '../cloud/library'`.

- [ ] **Step 3: Write the library holder**

Create `cloud/library.ts`:

```ts
import { Database } from 'bun:sqlite';
import { existsSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { applyEdit } from '../src/lib/server/edits/apply';
import type { ApplyDeps, ApplyStatus } from '../src/lib/server/edits/result';
import { validateEditBody } from '../src/lib/server/edits/validate';
import type { Device, Store } from './store';

/**
 * The cloud's copy of the library: the latest snapshot from the Mac, with the
 * edits that arrived since applied on top. It is never "local": every edit,
 * the Mac's included, goes through newest-wins, so the cloud and the Mac reach
 * the same answer whatever order edits arrive in.
 */

export const cloudDeps: ApplyDeps = {
  localOrigin: 'cloud',
  journal: { annotation: () => {}, styleColor: () => {}, playlist: () => {} },
  ownedWrites: { tracks: () => {}, release: () => {} },
  requestDiscogsSync: () => {},
};

export function expectedMigration(migrationsDir: string): string {
  const last = readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort().at(-1);
  if (!last) throw new Error(`no migrations in ${migrationsDir}`);
  return last;
}

type IncomingStatus = ApplyStatus | 'invalid' | 'logged';

export function openLibrary(opts: { dir: string; migrationsDir: string; store: Store }) {
  const libPath = join(opts.dir, 'library.db');
  const infoPath = join(opts.dir, 'library.json');
  const expected = expectedMigration(opts.migrationsDir);
  let db: Database | null = existsSync(libPath) ? new Database(libPath) : null;
  let info: { at: string; migration: string; editsThrough: number } | null = existsSync(infoPath)
    ? (JSON.parse(require('node:fs').readFileSync(infoPath, 'utf8')) as { at: string; migration: string; editsThrough: number })
    : null;

  function applyLogged(target: Database, after: number): number {
    let n = 0;
    for (;;) {
      const batch = opts.store.editsAfter(after);
      if (!batch.length) return n;
      for (const e of batch) {
        applyEdit(target, { at: e.at, origin: e.origin, body: e.body, id: String(e.id) }, cloudDeps);
        after = e.id;
        n++;
      }
    }
  }

  return {
    db: () => db,
    snapshotInfo: () => info,

    acceptSnapshot(gz: Uint8Array, migration: string, editsThrough: number, now = new Date()) {
      if (migration !== expected) return { ok: false as const, status: 409 as const, error: 'version_mismatch', cloud: expected };
      let bytes: Uint8Array;
      try {
        bytes = Bun.gunzipSync(gz);
      } catch {
        return { ok: false as const, status: 400 as const, error: 'snapshot is not valid gzip' };
      }
      const tmp = join(opts.dir, `library.incoming-${Date.now()}.db`);
      writeFileSync(tmp, bytes);
      let incoming: Database | null = null;
      try {
        incoming = new Database(tmp);
        const check = incoming.prepare('PRAGMA integrity_check').get() as { integrity_check: string } | null;
        if (check?.integrity_check !== 'ok') throw new Error('integrity check failed');
        const last = (incoming.prepare(`SELECT MAX(id) AS id FROM _migrations`).get() as { id: string | null }).id;
        if (last !== expected) {
          incoming.close();
          rmSync(tmp, { force: true });
          return { ok: false as const, status: 409 as const, error: 'version_mismatch', cloud: expected };
        }
        const reapplied = applyLogged(incoming, editsThrough);
        incoming.close();
      } catch (e) {
        incoming?.close();
        rmSync(tmp, { force: true });
        return { ok: false as const, status: 400 as const, error: `snapshot refused: ${e instanceof Error ? e.message : String(e)}` };
      }
      db?.close();
      renameSync(tmp, libPath);
      db = new Database(libPath);
      info = { at: now.toISOString(), migration, editsThrough };
      writeFileSync(infoPath, JSON.stringify(info));
      return { ok: true as const, reapplied: opts.store.latestEditId() > editsThrough ? countAfter(editsThrough) : 0 };
    },

    applyIncoming(entries: { at: string; body: unknown }[], device: Device) {
      return entries.map((e): { id: number | null; status: IncomingStatus; reason?: string; data?: unknown; at?: string } => {
        const v = validateEditBody(e.body);
        if (!v.ok) return { id: null, status: 'invalid', reason: v.error };
        const at = typeof e.at === 'string' && !Number.isNaN(Date.parse(e.at)) ? new Date(e.at).toISOString() : null;
        if (!at) return { id: null, status: 'invalid', reason: 'invalid time' };
        const id = opts.store.appendEdit({ at, origin: device.kind, body: v.body, deviceId: device.id });
        if (!db) return { id, status: 'logged' };
        const r = applyEdit(db, { at, origin: device.kind, body: v.body, id: String(id) }, cloudDeps);
        return { id, status: r.status, reason: r.reason, data: r.data, at: r.at };
      });
    },

    close() {
      db?.close();
      db = null;
    },
  };

  function countAfter(id: number): number {
    return opts.store.editsAfter(id, 1_000_000).length;
  }
}

export type Library = ReturnType<typeof openLibrary>;
```

Clean up while implementing: use `readFileSync` from the `node:fs` import rather than `require`; return the `reapplied` count computed by `applyLogged` directly instead of `countAfter` (keep it simple: capture `reapplied` in an outer `let`). The test pins the behaviour.

- [ ] **Step 4: Run the test, the type check**

Run: `bun verify scripts/verify-cloud-library.ts` → OK. `bun check` → 0 errors.

- [ ] **Step 5: Commit**

```bash
git add cloud/library.ts scripts/verify-cloud-library.ts
git commit -m "feat(cloud): swap in whole, current snapshots and keep edits that arrive meanwhile (BOO-121)"
```

---

### Task 5: The cloud HTTP server

**Files:**
- Create: `cloud/server.ts` (factory + `Bun.serve` entry when run directly)
- Create: `cloud/editRoutes.ts` (the phone app's edit endpoints, as edits)
- Modify: `scripts/verify-cloud-safe-imports.ts` (walk every `.ts` under `cloud/`)
- Test: `scripts/verify-cloud-server.ts`

**Interfaces:**
- Consumes: `openStore`, `openLibrary`, `cloudDeps` (Tasks 3–4); read handlers (Task 1).
- Produces:
  - `createCloud(opts: { dataDir: string; migrationsDir: string; setupSecret?: string; publicDir?: string; now?: () => Date }): { fetch(req: Request): Promise<Response>; close(): void; events: EventTarget }`.
  - Endpoints (all JSON; every response carries `Booth-Api: 1`):
    - `POST /api/cloud/v1/setup` `{ secret, deviceName }` → `{ token, recoveryCodes }` | 403 | 409 (no auth)
    - `POST /api/cloud/v1/recover` `{ code, deviceName }` → `{ token }` | 403 (no auth)
    - `POST /api/cloud/v1/pair` (desktop) → `{ code, expiresAt }`
    - `POST /api/cloud/v1/pair/claim` `{ code, deviceName }` → `{ token }` and `Set-Cookie: booth_token=…; HttpOnly; SameSite=Lax; Path=/; Max-Age=7776000` (`; Secure` when the request is https) (no auth)
    - `GET /api/cloud/v1/devices`, `DELETE /api/cloud/v1/devices/:id` (any device)
    - `GET /api/cloud/v1/status` (any device) → `{ snapshotAt, migration, editsThrough, latestEditId, waitingForMac, desktopAckAt }`
    - `PUT /api/cloud/v1/snapshot` (desktop; body = gzip; headers `Booth-Migration`, `Booth-Edits-Through`) → `{ ok, reapplied }` | 400 | 409 `{ error: 'version_mismatch', cloud }`
    - `POST /api/cloud/v1/artwork/check` (desktop) `{ files: [{ name, size, mtimeMs }] }` → `{ missing: string[] }`
    - `PUT /api/cloud/v1/artwork/:name` (desktop; body = bytes; header `Booth-Mtime`) → `{ ok }`
    - `POST /api/cloud/v1/edits` (any device) `{ entries: [{ at, body }] }` → `{ results: [...] }`
    - `GET /api/cloud/v1/edits?after=N` (desktop) → `{ entries: [{ id, at, origin, body }], latest }`
    - `POST /api/cloud/v1/edits/ack` (desktop) `{ through }` → `{ ok }`
    - `GET /api/cloud/v1/events` (any device) → `text/event-stream`, `event: change` with `{ kind: 'edit' | 'snapshot', id? }`
    - The phone app's library reads (same paths as the desktop) → Task 1 handlers, or 503 `{ error: 'waiting_for_mac' }` before the first snapshot
    - The phone app's edit endpoints (same paths and response shapes as the desktop) → `cloud/editRoutes.ts`
    - Desktop-only endpoints the phone might call (rename, cover upload, takeover, handover, sync, backup, recordings, stream, settings) → 409 `{ error: 'needs_mac', message: 'This needs your Mac.' }`
    - `GET /api/artwork/:name` → the uploaded file (auth by cookie or bearer)
    - Anything else under `/api/` → 404; other paths → static files from `publicDir` with `index.html` fallback (plan 3 fills `publicDir`; with none set, 404).
  - Auth: `Authorization: Bearer <token>` or the `booth_token` cookie. Unauthenticated → 401 `{ error: 'signed_out' }`.

- [ ] **Step 1: Write the failing test**

Create `scripts/verify-cloud-server.ts`. It drives the server through `cloud.fetch(new Request(...))`, no ports:

```ts
/**
 * Booth Cloud over HTTP, in-process. Load-bearing:
 *  - setup → desktop token; pairing → phone token and cookie; unauthenticated requests get 401;
 *  - reads answer 503 before a snapshot, then answer like the desktop;
 *  - phone edit endpoints answer with the desktop's response shapes and log edits with origin 'phone';
 *  - desktop-only endpoints answer 409 needs_mac;
 *  - the desktop can pull edits after a cursor and acknowledge them; status counts what's waiting;
 *  - only the desktop can upload snapshots, art, pull edits, or create pairing codes.
 *
 * Run: bun verify scripts/verify-cloud-server.ts
 */
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCloud } from '../cloud/server';
import { expectedMigration } from '../cloud/library';
import { makeFixture } from './edits-fixture';

function fail(msg: string): never { console.error(`FAIL: ${msg}`); process.exit(1); }
function assert(cond: unknown, msg: string): asserts cond { if (!cond) fail(msg); }

const migrationsDir = join(process.cwd(), 'src/lib/server/db/migrations');
const dataDir = mkdtempSync(join(tmpdir(), 'booth-cloud-http-'));
const cloud = createCloud({ dataDir, migrationsDir, setupSecret: 'secret' });
const base = 'http://cloud.test';
async function call(method: string, path: string, opts: { token?: string; json?: unknown; body?: BodyInit; headers?: Record<string, string> } = {}) {
  const headers: Record<string, string> = { ...(opts.headers ?? {}) };
  if (opts.token) headers.authorization = `Bearer ${opts.token}`;
  if (opts.json !== undefined) headers['content-type'] = 'application/json';
  const res = await cloud.fetch(new Request(base + path, { method, headers, body: opts.json !== undefined ? JSON.stringify(opts.json) : opts.body }));
  const text = await res.text();
  let data: unknown = text;
  try { data = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, data: data as any, headers: res.headers };
}

const setup = await call('POST', '/api/cloud/v1/setup', { json: { secret: 'secret', deviceName: 'Mac' } });
assert(setup.status === 200 && setup.data.token, `setup: ${setup.status}`);
assert(setup.headers.get('booth-api') === '1', 'Booth-Api header');
const desktop = setup.data.token as string;
assert((await call('GET', '/api/library/releases')).status === 401, 'reads need a token');

const pair = await call('POST', '/api/cloud/v1/pair', { token: desktop });
const claim = await call('POST', '/api/cloud/v1/pair/claim', { json: { code: pair.data.code, deviceName: 'iPhone' } });
assert(claim.status === 200 && claim.headers.get('set-cookie')?.includes('booth_token=') && claim.headers.get('set-cookie')?.includes('HttpOnly'), 'claim sets an HttpOnly cookie');
const phone = claim.data.token as string;
assert((await call('POST', '/api/cloud/v1/pair', { token: phone })).status === 403, 'phones cannot create pairing codes');

assert((await call('GET', '/api/library/releases', { token: phone })).data.error === 'waiting_for_mac', 'reads wait for the first snapshot');

// Snapshot from a desktop fixture.
const desk = makeFixture();
const snapPath = join(dataDir, 'desk.db');
desk.db.exec(`VACUUM INTO '${snapPath}'`);
const gz = Bun.gzipSync(readFileSync(snapPath));
assert((await call('PUT', '/api/cloud/v1/snapshot', { token: phone, body: gz, headers: { 'booth-migration': expectedMigration(migrationsDir), 'booth-edits-through': '0' } })).status === 403, 'phones cannot upload snapshots');
const up = await call('PUT', '/api/cloud/v1/snapshot', { token: desktop, body: gz, headers: { 'booth-migration': expectedMigration(migrationsDir), 'booth-edits-through': '0' } });
assert(up.status === 200 && up.data.ok, `snapshot upload: ${up.status} ${JSON.stringify(up.data)}`);

const list = await call('GET', '/api/library/releases?limit=5', { token: phone });
assert(list.status === 200 && list.data.items.length === 1, 'reads answer after the snapshot');
assert((await call('GET', '/api/library/releases/NOPE', { token: phone })).status === 404, 'detail 404');

// Phone edits through the desktop's paths and response shapes.
const star = await call('PUT', `/api/library/tracks/${desk.tracks[0]}/star`, { token: phone });
assert(star.status === 200 && typeof star.data.starredAt === 'string', `star answers like the desktop: ${JSON.stringify(star.data)}`);
const pl = await call('POST', '/api/playlists', { token: phone, json: { name: 'From phone' } });
assert(pl.status === 201 && pl.data.id && pl.data.name === 'From phone', 'create playlist answers 201 with the playlist');
const add = await call('POST', `/api/playlists/${pl.data.id}/tracks`, { token: phone, json: { trackId: desk.tracks[1] } });
assert(add.status === 200 && add.data.added === true && add.data.trackCount === 1, `add track answers like the desktop: ${JSON.stringify(add.data)}`);
assert((await call('PUT', '/api/library/tracks/NOPE/star', { token: phone })).status === 404, 'missing target 404');
assert((await call('POST', `/api/playlists/${pl.data.id}/tracks`, { token: phone, json: {} })).status === 400, 'bad body 400');
assert((await call('PUT', `/api/library/tracks/${desk.tracks[0]}/name`, { token: phone, json: { title: 'x' } })).data.error === 'needs_mac', 'rename needs the Mac');

// The desktop pulls, acknowledges, and status reflects it.
const pulled = await call('GET', '/api/cloud/v1/edits?after=0', { token: desktop });
assert(pulled.data.entries.length >= 3 && pulled.data.entries.every((e: { origin: string }) => e.origin === 'phone'), 'desktop pulls phone edits');
let status = await call('GET', '/api/cloud/v1/status', { token: phone });
assert(status.data.waitingForMac === pulled.data.entries.length, `waiting count: ${JSON.stringify(status.data)}`);
await call('POST', '/api/cloud/v1/edits/ack', { token: desktop, json: { through: pulled.data.latest } });
status = await call('GET', '/api/cloud/v1/status', { token: phone });
assert(status.data.waitingForMac === 0, 'nothing waiting after the ack');
assert((await call('GET', '/api/cloud/v1/edits?after=0', { token: phone })).status === 403, 'phones cannot pull the log');

// Art.
const check = await call('POST', '/api/cloud/v1/artwork/check', { token: desktop, json: { files: [{ name: 'a.jpg', size: 3, mtimeMs: 1 }] } });
assert(JSON.stringify(check.data.missing) === '["a.jpg"]', 'art missing');
await call('PUT', '/api/cloud/v1/artwork/a.jpg', { token: desktop, body: new Uint8Array([1, 2, 3]), headers: { 'booth-mtime': '1' } });
assert((await call('POST', '/api/cloud/v1/artwork/check', { token: desktop, json: { files: [{ name: 'a.jpg', size: 3, mtimeMs: 1 }] } })).data.missing.length === 0, 'art present after upload');
assert((await call('GET', '/api/artwork/a.jpg', { token: phone })).status === 200, 'art served');
assert((await call('PUT', '/api/cloud/v1/artwork/..%2Fx', { token: desktop, body: new Uint8Array([1]) })).status === 400, 'art name traversal refused');

cloud.close();
console.log('OK: Booth Cloud answers the phone like the desktop and keeps sync endpoints to the Mac');
```

- [ ] **Step 2: Run it to see it fail**

Run: `bun verify scripts/verify-cloud-server.ts`
Expected: FAIL, module not found.

- [ ] **Step 3: Write the phone edit endpoints**

Create `cloud/editRoutes.ts`. It turns the phone app's requests into edit bodies with ids chosen here (the cloud is the originating server for phone edits), mirroring the desktop routes' validation and response shapes, which you should read side by side (`src/routes/api/library/tracks/[id]/{star,note,bpm}`, `releases/[id]/{vet,genres}`, `genres/styles/[style]/color`, `playlists/**`, `attention/[id]`):

```ts
import type { Database } from 'bun:sqlite';
import { ulid } from 'ulid';
import { expandDrop } from '../src/lib/server/edits/playlists';
import { DECISION_SETTLES, type EditBody } from '../src/lib/server/edits/types';
import { listPlaylists, getPlaylist } from '../src/lib/server/library/playlists';
import { parseTarget } from '../src/lib/server/library/playlists';
import { validateRule } from '../src/lib/smartRule';

/**
 * The phone app's edit endpoints on the cloud, at the desktop's paths and with
 * its response shapes, so the same interface works against either. Each
 * request becomes one or more edit bodies (ids chosen here, as the desktop
 * route would), which the server logs and applies; `respond` shapes the reply
 * from the apply results the way the desktop route does.
 */

export type EditPlan =
  | { kind: 'edits'; bodies: EditBody[]; respond: (db: Database, results: { status: string; data?: unknown }[]) => { status: number; body: unknown } }
  | { kind: 'error'; status: number; body: unknown };

const err = (status: number, message: string): EditPlan => ({ kind: 'error', status, body: { message } });
const trackCount = (db: Database, playlistId: string) => listPlaylists(db).find((p) => p.id === playlistId)?.trackCount ?? 0;
const first = (results: { status: string; data?: unknown }[]) => results[0];
const plain = (status = 200) => (_db: Database, results: { status: string; data?: unknown }[]) => ({ status, body: first(results).data ?? null });
const noContent = () => ({ status: 204, body: null });

export function planEdit(db: Database, method: string, path: string, json: any): EditPlan | null {
  const m = (re: RegExp) => path.match(re);
  let g: RegExpMatchArray | null;

  if ((g = m(/^\/api\/library\/tracks\/([^/]+)\/star$/)) && (method === 'PUT' || method === 'DELETE'))
    return { kind: 'edits', bodies: [{ type: 'track.star', trackId: g[1], starred: method === 'PUT' }], respond: plain() };
  if ((g = m(/^\/api\/library\/tracks\/([^/]+)\/note$/)) && method === 'PUT') {
    if (json === null || (json.note !== null && typeof json.note !== 'string')) return err(400, 'note must be a string or null');
    return { kind: 'edits', bodies: [{ type: 'track.note', trackId: g[1], note: json.note ?? null }], respond: plain() };
  }
  if ((g = m(/^\/api\/library\/tracks\/([^/]+)\/bpm$/)) && method === 'PUT') {
    if (json === null || (json.bpm !== null && typeof json.bpm !== 'number')) return err(400, 'bpm must be a number or null');
    return { kind: 'edits', bodies: [{ type: 'track.bpm', trackId: g[1], bpm: json.bpm ?? null }], respond: plain() };
  }
  if ((g = m(/^\/api\/library\/releases\/([^/]+)\/vet$/)) && (method === 'PUT' || method === 'DELETE'))
    return { kind: 'edits', bodies: [{ type: 'release.vet', releaseId: g[1], vetted: method === 'PUT' }], respond: plain() };
  if ((g = m(/^\/api\/library\/releases\/([^/]+)\/genres$/))) {
    if (!db.prepare(`SELECT 1 FROM release WHERE id = ?`).get(g[1])) return { kind: 'error', status: 404, body: { error: 'not_found' } };
    if (method === 'DELETE') return { kind: 'edits', bodies: [{ type: 'release.tags', releaseId: g[1], tags: null }], respond: plain() };
    if (method === 'PUT') {
      if (!Array.isArray(json?.genres) || !Array.isArray(json?.styles)) return { kind: 'error', status: 400, body: { error: 'bad body' } };
      return { kind: 'edits', bodies: [{ type: 'release.tags', releaseId: g[1], tags: { genres: json.genres, styles: json.styles } }], respond: plain() };
    }
  }
  if ((g = m(/^\/api\/genres\/styles\/([^/]+)\/color$/)) && method === 'PUT') {
    const slot = typeof json?.slot === 'number' ? json.slot : NaN;
    return { kind: 'edits', bodies: [{ type: 'style.color', style: decodeURIComponent(g[1]).trim(), slot }], respond: () => ({ status: 200, body: { ok: true } }) };
  }

  if (path === '/api/playlists' && method === 'POST') {
    const name = typeof json?.name === 'string' ? json.name.trim() : '';
    if (!name) return err(400, 'name required');
    const target = parseTarget(json?.targetMinutes);
    if (target === 'invalid') return err(400, 'targetMinutes must be a positive integer or null');
    let rule = null;
    if (json?.rule !== undefined && json?.rule !== null) {
      rule = validateRule(json.rule);
      if (!rule) return err(400, 'invalid rule');
    }
    return { kind: 'edits', bodies: [{ type: 'playlist.create', playlistId: ulid(), unsortedId: ulid(), name, targetMinutes: target ?? null, rule }], respond: plain(201) };
  }

  if ((g = m(/^\/api\/playlists\/([^/]+)$/))) {
    const id = g[1];
    if (method === 'DELETE') return { kind: 'edits', bodies: [{ type: 'playlist.delete', playlistId: id }], respond: noContent };
    if (method === 'PATCH') {
      if (!getPlaylist(db, id)) return err(404, `playlist not found: ${id}`);
      const bodies: EditBody[] = [];
      const name = typeof json?.name === 'string' ? json.name.trim() : undefined;
      const target = parseTarget(json?.targetMinutes);
      if (target === 'invalid') return err(400, 'targetMinutes must be a positive integer or null');
      if (json?.vinylOnly !== undefined && typeof json.vinylOnly !== 'boolean') return err(400, 'vinylOnly must be a boolean');
      if (name === undefined && target === undefined && json?.vinylOnly === undefined) return err(400, 'name, targetMinutes or vinylOnly required');
      if (name !== undefined) {
        if (!name) return err(400, 'name required');
        bodies.push({ type: 'playlist.rename', playlistId: id, name });
      }
      if (target !== undefined) bodies.push({ type: 'playlist.target', playlistId: id, minutes: target });
      if (json?.vinylOnly !== undefined) bodies.push({ type: 'playlist.vinylOnly', playlistId: id, on: json.vinylOnly });
      return {
        kind: 'edits', bodies,
        respond: (d) => { const p = getPlaylist(d, id)!; return { status: 200, body: { id: p.id, name: p.name, targetMinutes: p.targetMinutes, vinylOnly: p.vinylOnly } }; },
      };
    }
  }
  if ((g = m(/^\/api\/playlists\/([^/]+)\/rule$/)) && method === 'PUT') {
    const rule = validateRule(json?.rule);
    if (!db.prepare(`SELECT 1 FROM playlist WHERE id = ?`).get(g[1])) return err(404, `playlist not found: ${g[1]}`);
    if (!rule) return err(400, 'invalid rule');
    return { kind: 'edits', bodies: [{ type: 'playlist.rule', playlistId: g[1], rule }], respond: plain() };
  }
  if ((g = m(/^\/api\/playlists\/([^/]+)\/sections$/))) {
    if (method === 'POST') {
      const name = typeof json?.name === 'string' ? json.name.trim() : '';
      if (!name) return err(400, 'name required');
      return { kind: 'edits', bodies: [{ type: 'section.add', playlistId: g[1], sectionId: ulid(), name }], respond: plain(201) };
    }
    if (method === 'PATCH') {
      const order = Array.isArray(json?.order) ? json.order.filter((x: unknown) => typeof x === 'string') : null;
      if (!order) return err(400, 'order array required');
      return { kind: 'edits', bodies: [{ type: 'section.order', playlistId: g[1], sectionIds: order }], respond: noContent };
    }
  }
  if ((g = m(/^\/api\/playlists\/([^/]+)\/sections\/([^/]+)$/))) {
    if (method === 'PATCH') {
      const name = typeof json?.name === 'string' ? json.name.trim() : '';
      if (!name) return err(400, 'name required');
      return { kind: 'edits', bodies: [{ type: 'section.rename', playlistId: g[1], sectionId: g[2], name }], respond: noContent };
    }
    if (method === 'DELETE') return { kind: 'edits', bodies: [{ type: 'section.delete', playlistId: g[1], sectionId: g[2] }], respond: noContent };
  }
  if ((g = m(/^\/api\/playlists\/([^/]+)\/tracks$/))) {
    const id = g[1];
    if (method === 'POST') {
      const trackId = typeof json?.trackId === 'string' ? json.trackId : '';
      if (!trackId) return err(400, 'trackId required');
      const sectionId = typeof json?.sectionId === 'string' ? json.sectionId : null;
      return {
        kind: 'edits', bodies: [{ type: 'entry.add', playlistId: id, entryId: ulid(), trackId, sectionId }],
        respond: (d, r) => { const data = first(r).data as { added: boolean; sectionName: string }; return { status: 200, body: { added: data.added, sectionName: data.sectionName, trackCount: trackCount(d, id) } }; },
      };
    }
    if (method === 'PATCH') {
      const order = Array.isArray(json?.order) ? json.order.filter((x: unknown) => typeof x === 'string') : null;
      if (!order) return err(400, 'order array required');
      return { kind: 'edits', bodies: [{ type: 'entry.order', playlistId: id, trackIds: order }], respond: noContent };
    }
  }
  if ((g = m(/^\/api\/playlists\/([^/]+)\/tracks\/([^/]+)$/)) && method === 'DELETE') {
    const row = db.prepare(`SELECT id FROM playlist_track WHERE playlist_id = ? AND track_id = ?`).get(g[1], g[2]) as { id: string } | null;
    const id = g[1];
    if (!row) return { kind: 'error', status: 200, body: { trackCount: trackCount(db, id) } };
    return { kind: 'edits', bodies: [{ type: 'entry.remove', playlistId: id, entryId: row.id }], respond: (d) => ({ status: 200, body: { trackCount: trackCount(d, id) } }) };
  }
  if ((g = m(/^\/api\/playlists\/([^/]+)\/entries\/([^/]+)$/))) {
    const id = g[1];
    if (method === 'PATCH') {
      const sectionId = typeof json?.sectionId === 'string' ? json.sectionId : '';
      const index = typeof json?.index === 'number' && Number.isInteger(json.index) ? json.index : -1;
      if (!sectionId || index < 0) return err(400, 'sectionId and a non-negative integer index required');
      return { kind: 'edits', bodies: [{ type: 'entry.move', playlistId: id, entryId: g[2], sectionId, index }], respond: noContent };
    }
    if (method === 'DELETE') return { kind: 'edits', bodies: [{ type: 'entry.remove', playlistId: id, entryId: g[2] }], respond: (d) => ({ status: 200, body: { trackCount: trackCount(d, id) } }) };
  }
  if ((g = m(/^\/api\/playlists\/([^/]+)\/crate$/)) && method === 'POST') {
    const id = g[1];
    const releaseId = typeof json?.releaseId === 'string' ? json.releaseId : '';
    if (!releaseId) return err(400, 'releaseId required');
    if (!getPlaylist(db, id)) return err(404, `playlist not found: ${id}`);
    if (json?.drop === true) {
      const bodies = expandDrop(db, id, releaseId);
      const crated = bodies.length === 1 && bodies[0].type === 'crate.add';
      return {
        kind: 'edits', bodies,
        respond: (_d, r) => crated
          ? { status: 200, body: { kind: 'crated', added: (first(r).data as { added: boolean }).added } }
          : { status: 200, body: { kind: 'tracks', added: r.filter((x) => (x.data as { added?: boolean } | undefined)?.added).length } },
      };
    }
    return { kind: 'edits', bodies: [{ type: 'crate.add', playlistId: id, releaseId }], respond: (_d, r) => ({ status: 200, body: { kind: 'crated', added: (first(r).data as { added: boolean }).added } }) };
  }
  if ((g = m(/^\/api\/playlists\/([^/]+)\/crate\/([^/]+)$/)) && method === 'DELETE') {
    const id = g[1];
    const row = getPlaylist(db, id)?.crate.find((c) => c.entryId === g![2]);
    if (!row) return err(404, `crate entry not found: ${g[2]}`);
    if (!row.releaseId) return { kind: 'error', status: 409, body: { error: 'needs_mac', message: 'This needs your Mac.' } };
    return {
      kind: 'edits', bodies: [{ type: 'crate.remove', playlistId: id, releaseId: row.releaseId }],
      respond: (d, r) => ({ status: 200, body: { removedTracks: (first(r).data as { removedTracks: number }).removedTracks, trackCount: trackCount(d, id) } }),
    };
  }
  if ((g = m(/^\/api\/attention\/([^/]+)$/)) && method === 'POST') {
    const action = json?.type;
    if (!(DECISION_SETTLES as readonly string[]).includes(action)) return { kind: 'error', status: 409, body: { error: 'needs_mac', message: 'This needs your Mac.' } };
    return { kind: 'edits', bodies: [{ type: 'finding.settle', findingId: g[1], action }], respond: () => ({ status: 200, body: { ok: true, synced: false, notTrashed: [] } }) };
  }
  return null;
}
```

Check while writing: the desktop's smart-playlist refusals happen inside `applyEdit` (409), so they come through the apply results. `parseTarget` is exported from `src/lib/server/library/playlists.ts` (verify; if not, export it). `expandDrop` lives in `src/lib/server/edits/playlists.ts` (cloud-safe). Merge the two imports from `library/playlists` into one.

- [ ] **Step 4: Write the server**

Create `cloud/server.ts`. Structure, with the parts that need care written out:

```ts
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync, utimesSync } from 'node:fs';
import { extname, join } from 'node:path';
import {
  readArtistDetail, readArtists, readAttention, readGenres, readMembership, readPlaylistDetail, readPlaylists,
  readReleaseDetail, readReleases, readSyncRuns, readTrackDetail, readTrackIds, readTracks, type ReadResult,
} from '../src/lib/server/api/reads';
import { planEdit } from './editRoutes';
import { openLibrary } from './library';
import { openStore, type Device } from './store';

/**
 * Booth Cloud. Holds the latest library snapshot from the Mac plus a log of
 * edits, answers the phone app at the desktop's own paths, and keeps the sync
 * endpoints to the Mac under /api/cloud/v1. Plain Bun; run with
 * `bun cloud/server.ts` (see cloud/README.md).
 */

const NEEDS_MAC = /^\/api\/(library\/(tracks|releases)\/[^/]+\/(name|cover)|playlists\/[^/]+\/(cover|copy)|takeover|handover|sources\/[^/]+\/sync|backup|recordings|stream|setup|folders|pick-folder|bandcamp|desktop|discogs)/;
const IMAGE_TYPES: Record<string, string> = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp' };
const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,200}$/;

export function createCloud(opts: { dataDir: string; migrationsDir: string; setupSecret?: string; publicDir?: string; now?: () => Date }) {
  mkdirSync(opts.dataDir, { recursive: true });
  const artDir = join(opts.dataDir, 'artwork');
  mkdirSync(artDir, { recursive: true });
  const now = opts.now ?? (() => new Date());
  const store = openStore(join(opts.dataDir, 'cloud.db'));
  const library = openLibrary({ dir: opts.dataDir, migrationsDir: opts.migrationsDir, store });
  const events = new EventTarget();
  const notify = (kind: 'edit' | 'snapshot', id?: number) => events.dispatchEvent(new CustomEvent('change', { detail: { kind, id } }));

  const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
    new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'booth-api': '1', ...headers } });
  const fromRead = (r: ReadResult) => json(r.status, r.body);

  function tokenOf(req: Request): string | null {
    const auth = req.headers.get('authorization');
    if (auth?.startsWith('Bearer ')) return auth.slice(7);
    const cookie = req.headers.get('cookie')?.match(/(?:^|;\s*)booth_token=([^;]+)/);
    return cookie ? decodeURIComponent(cookie[1]) : null;
  }

  async function body(req: Request): Promise<any> {
    try { return await req.json(); } catch { return null; }
  }

  async function handle(req: Request): Promise<Response> {
    const url = new URL(req.url);
    const path = url.pathname;
    const method = req.method;

    // No sign-in needed.
    if (path === '/api/cloud/v1/setup' && method === 'POST') {
      const b = await body(req);
      const r = store.setup(String(b?.secret ?? ''), opts.setupSecret, String(b?.deviceName ?? 'Mac'), now());
      return r.ok ? json(200, { token: r.token, recoveryCodes: r.recoveryCodes }) : json(r.status, { error: r.error });
    }
    if (path === '/api/cloud/v1/recover' && method === 'POST') {
      const b = await body(req);
      const r = store.recover(String(b?.code ?? ''), String(b?.deviceName ?? 'Mac'), now());
      return r ? json(200, r) : json(403, { error: 'that recovery code is not valid' });
    }
    if (path === '/api/cloud/v1/pair/claim' && method === 'POST') {
      const b = await body(req);
      const r = store.claimPairingCode(String(b?.code ?? ''), String(b?.deviceName ?? 'Phone'), now());
      if (!r) return json(403, { error: 'that code has expired or was already used' });
      const secure = url.protocol === 'https:' ? '; Secure' : '';
      return json(200, { token: r.token }, { 'set-cookie': `booth_token=${encodeURIComponent(r.token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=7776000${secure}` });
    }

    if (!path.startsWith('/api/')) return serveStatic(path);

    const token = tokenOf(req);
    const device = token ? store.authenticate(token, now()) : null;
    if (!device) return json(401, { error: 'signed_out' });
    const desktopOnly = () => (device.kind === 'desktop' ? null : json(403, { error: 'desktop_only' }));

    if (path.startsWith('/api/cloud/v1/')) return syncEndpoint(req, url, device, desktopOnly);

    if ((path.startsWith('/api/artwork/')) && method === 'GET') {
      const name = decodeURIComponent(path.slice('/api/artwork/'.length));
      if (!SAFE_NAME.test(name)) return json(400, { message: 'Invalid filename' });
      const file = join(artDir, name);
      if (!existsSync(file)) return json(404, { message: 'Not found' });
      return new Response(readFileSync(file), { headers: { 'content-type': IMAGE_TYPES[extname(name).toLowerCase()] ?? 'application/octet-stream', 'cache-control': 'private, max-age=31536000, immutable', 'booth-api': '1' } });
    }

    if (NEEDS_MAC.test(path) && method !== 'GET' || /^\/api\/(stream|recordings|takeover|handover|backup)/.test(path)) {
      return json(409, { error: 'needs_mac', message: 'This needs your Mac.' });
    }

    const db = library.db();
    if (!db) return json(503, { error: 'waiting_for_mac', message: 'Waiting for your Mac to send the library.' });

    if (method === 'GET') {
      const r = libraryRead(db, path, url);
      if (r) return fromRead(r);
    } else {
      const plan = planEdit(db, method, path, await body(req));
      if (plan?.kind === 'error') return json(plan.status, plan.body);
      if (plan?.kind === 'edits') {
        const results = library.applyIncoming(plan.bodies.map((b) => ({ at: now().toISOString(), body: b })), device);
        const firstBad = results.find((r) => r.status === 'invalid' || r.status === 'missing' || r.status === 'refused');
        if (firstBad?.status === 'invalid') return json(400, { message: firstBad.reason });
        if (firstBad?.status === 'missing') return json(404, { message: firstBad.reason });
        if (firstBad?.status === 'refused') return json((firstBad as { code?: number }).code ?? 400, { message: firstBad.reason });
        for (const r of results) if (r.id !== null) notify('edit', r.id);
        const out = plan.respond(db, results);
        return json(out.status, out.body);
      }
    }
    return json(404, { message: 'Not found' });
  }

  function libraryRead(db: import('bun:sqlite').Database, path: string, url: URL): ReadResult | null {
    let g: RegExpMatchArray | null;
    if (path === '/api/library/releases') return readReleases(db, url);
    if (path === '/api/library/tracks') return readTracks(db, url);
    if (path === '/api/library/artists') return readArtists(db, url);
    if (path === '/api/library/tracks/ids') return readTrackIds(db, url);
    if (path === '/api/library/membership') return readMembership(db, url);
    if ((g = path.match(/^\/api\/library\/releases\/([^/]+)$/))) return readReleaseDetail(db, g[1]);
    if ((g = path.match(/^\/api\/library\/tracks\/([^/]+)$/))) return readTrackDetail(db, g[1]);
    if ((g = path.match(/^\/api\/library\/artists\/([^/]+)$/))) return readArtistDetail(db, g[1]);
    if (path === '/api/attention') return readAttention(db, url);
    if (path === '/api/genres') return readGenres(db);
    if (path === '/api/playlists') return readPlaylists(db);
    if ((g = path.match(/^\/api\/playlists\/([^/]+)$/))) return readPlaylistDetail(db, g[1]);
    if ((g = path.match(/^\/api\/sources\/([^/]+)\/runs$/))) {
      const known = !!db.prepare(`SELECT 1 FROM source_state WHERE source = ? UNION SELECT 1 FROM sync_run WHERE source = ?`).get(g[1], g[1]);
      return readSyncRuns(db, g[1], url, known);
    }
    return null;
  }

  async function syncEndpoint(req: Request, url: URL, device: Device, desktopOnly: () => Response | null): Promise<Response> {
    const path = url.pathname.slice('/api/cloud/v1'.length);
    const method = req.method;
    let g: RegExpMatchArray | null;

    if (path === '/pair' && method === 'POST') return desktopOnly() ?? json(200, store.createPairingCode(now()));
    if (path === '/devices' && method === 'GET') return json(200, { devices: store.listDevices() });
    if ((g = path.match(/^\/devices\/([^/]+)$/)) && method === 'DELETE') return json(store.revokeDevice(g[1], now()) ? 200 : 404, { ok: true });
    if (path === '/status' && method === 'GET') {
      const info = library.snapshotInfo();
      const ack = store.desktopAck();
      const waiting = store.editsAfter(ack.id, 1_000_000).filter((e) => e.origin !== 'desktop').length;
      return json(200, { snapshotAt: info?.at ?? null, migration: info?.migration ?? null, editsThrough: info?.editsThrough ?? 0, latestEditId: store.latestEditId(), waitingForMac: waiting, desktopAckAt: ack.at });
    }
    if (path === '/snapshot' && method === 'PUT') {
      const denied = desktopOnly();
      if (denied) return denied;
      const migration = req.headers.get('booth-migration') ?? '';
      const through = Number(req.headers.get('booth-edits-through') ?? '0');
      const r = library.acceptSnapshot(new Uint8Array(await req.arrayBuffer()), migration, Number.isFinite(through) ? through : 0, now());
      if (r.ok) notify('snapshot');
      return r.ok ? json(200, r) : json(r.status, { error: r.error, ...(r.cloud ? { cloud: r.cloud } : {}) });
    }
    if (path === '/artwork/check' && method === 'POST') {
      const denied = desktopOnly();
      if (denied) return denied;
      const b = await body(req);
      const files: { name: string; size: number; mtimeMs: number }[] = Array.isArray(b?.files) ? b.files : [];
      const missing = files.filter((f) => {
        if (typeof f?.name !== 'string' || !SAFE_NAME.test(f.name)) return false;
        const p = join(artDir, f.name);
        if (!existsSync(p)) return true;
        const st = statSync(p);
        return st.size !== f.size || Math.floor(st.mtimeMs) !== Math.floor(f.mtimeMs);
      }).map((f) => f.name);
      return json(200, { missing });
    }
    if ((g = path.match(/^\/artwork\/([^/]+)$/)) && method === 'PUT') {
      const denied = desktopOnly();
      if (denied) return denied;
      const name = decodeURIComponent(g[1]);
      if (!SAFE_NAME.test(name)) return json(400, { error: 'bad name' });
      const p = join(artDir, name);
      writeFileSync(p, new Uint8Array(await req.arrayBuffer()));
      const mtime = Number(req.headers.get('booth-mtime'));
      if (Number.isFinite(mtime) && mtime > 0) utimesSync(p, new Date(mtime), new Date(mtime));
      return json(200, { ok: true });
    }
    if (path === '/edits' && method === 'POST') {
      const b = await body(req);
      const entries = Array.isArray(b?.entries) ? b.entries.slice(0, 500) : null;
      if (!entries) return json(400, { error: 'entries array required' });
      const results = library.applyIncoming(entries, device);
      for (const r of results) if (r.id !== null) notify('edit', r.id);
      return json(200, { results });
    }
    if (path === '/edits' && method === 'GET') {
      const denied = desktopOnly();
      if (denied) return denied;
      const after = Number(url.searchParams.get('after') ?? '0');
      return json(200, { entries: store.editsAfter(Number.isFinite(after) ? after : 0), latest: store.latestEditId() });
    }
    if (path === '/edits/ack' && method === 'POST') {
      const denied = desktopOnly();
      if (denied) return denied;
      const b = await body(req);
      if (typeof b?.through !== 'number') return json(400, { error: 'through required' });
      store.setDesktopAck(b.through, now());
      store.pruneEdits(new Date(now().getTime() - 30 * 86_400_000));
      return json(200, { ok: true });
    }
    if (path === '/events' && method === 'GET') return eventStream(req);
    return json(404, { error: 'not found' });
  }

  function eventStream(req: Request): Response {
    let ping: ReturnType<typeof setInterval>;
    let listener: (e: Event) => void;
    const stream = new ReadableStream({
      start(controller) {
        const enc = new TextEncoder();
        listener = (e) => controller.enqueue(enc.encode(`event: change\ndata: ${JSON.stringify((e as CustomEvent).detail)}\n\n`));
        events.addEventListener('change', listener);
        ping = setInterval(() => controller.enqueue(enc.encode(': ping\n\n')), 25_000);
        req.signal.addEventListener('abort', () => { clearInterval(ping); events.removeEventListener('change', listener); controller.close(); });
      },
      cancel() { clearInterval(ping); events.removeEventListener('change', listener); },
    });
    return new Response(stream, { headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', 'booth-api': '1' } });
  }

  function serveStatic(path: string): Response {
    if (!opts.publicDir) return new Response('Not found', { status: 404 });
    const clean = path.split('?')[0].replace(/\/+$/, '') || '/index.html';
    if (clean.includes('..')) return new Response('Bad path', { status: 400 });
    const file = join(opts.publicDir, clean);
    if (existsSync(file) && statSync(file).isFile()) return new Response(Bun.file(file));
    return new Response(Bun.file(join(opts.publicDir, 'index.html')));
  }

  return {
    fetch: (req: Request) => handle(req),
    events,
    close() { library.close(); store.close(); },
  };
}

if (import.meta.main) {
  const dataDir = process.env.BOOTH_CLOUD_DATA ?? join(process.cwd(), 'cloud-data');
  const cloud = createCloud({
    dataDir,
    migrationsDir: join(import.meta.dir, '..', 'src', 'lib', 'server', 'db', 'migrations'),
    setupSecret: process.env.BOOTH_CLOUD_SETUP_SECRET,
    publicDir: process.env.BOOTH_CLOUD_PUBLIC ?? join(import.meta.dir, 'public'),
  });
  const port = Number(process.env.PORT ?? 8787);
  Bun.serve({ port, fetch: cloud.fetch, idleTimeout: 0 });
  console.log(`[cloud] listening on :${port}, data in ${dataDir}`);
}
```

Fix the `NEEDS_MAC` check while implementing: the intent is "any non-GET to a desktop-only path, and any request at all to stream/recordings/takeover/handover/backup, answers 409 needs_mac". Write it as two clearly named checks rather than one combined condition. Also make sure the phone-edit path refuses (409 `needs_mac`) a desktop-only PUT that `planEdit` doesn't know (e.g. `/api/library/tracks/:id/name`), which the test covers.

- [ ] **Step 5: Extend the import guard to `cloud/`**

In `scripts/verify-cloud-safe-imports.ts`, after the `CLOUD_SAFE_MODULES` loop, add a walk over every `.ts` file under `cloud/` (non-recursive is enough today; make it recursive) and run `findForbidden` on each, with one difference: files under `cloud/` may import `node:fs`, `node:path` and `node:crypto` for the cloud's own data directory. Implement by passing an `allowExternal` set to `findForbidden` for the cloud entries, applied only to the entry file itself (`cloud/*.ts`), not to the shared modules it imports. Print `OK: … modules and N cloud files reach no disk code`.

- [ ] **Step 6: Run the tests and the type check**

Run: `bun verify scripts/verify-cloud-server.ts` → OK
Run: `bun verify scripts/verify-cloud-safe-imports.ts` → OK
Run: `bun verify scripts/verify-cloud-library.ts` and `verify-cloud-store.ts` → OK
Run: `bun check` → 0 errors

- [ ] **Step 7: Commit**

```bash
git add cloud/server.ts cloud/editRoutes.ts scripts/verify-cloud-server.ts scripts/verify-cloud-safe-imports.ts
git commit -m "feat(cloud): HTTP server for the phone and the Mac, plain Bun (BOO-120)"
```

---

### Task 6: The desktop outbox and cloud settings

**Files:**
- Create: `src/lib/server/db/migrations/029_cloud_sync.sql`
- Create: `src/lib/server/cloud/config.ts`
- Create: `src/lib/server/cloud/outbox.ts`
- Modify: `src/lib/server/edits/live.ts` (`applyLocal` enqueues when a cloud is configured)
- Test: `scripts/verify-cloud-outbox.ts`

**Interfaces:**
- Produces:
  - `cloudConfig(): { url: string; token: string } | null` from `config.ts` (reads `BOOTH_CLOUD_URL`, `BOOTH_CLOUD_TOKEN` via `$lib/server/env`).
  - From `outbox.ts` (pure DB, testable): `enqueue(db, entry: { at: string; body: EditBody }): void`, `peek(db, limit?): { seq: number; at: string; body: EditBody }[]`, `remove(db, throughSeq: number): void`, `outboxCount(db): number`, `getState(db, key): string | null`, `setState(db, key, value): void`.

- [ ] **Step 1: Write the failing test**

Create `scripts/verify-cloud-outbox.ts`:

```ts
/**
 * The desktop's queue of edits for the cloud. Load-bearing:
 *  - entries come out in the order they went in, with the time applyEdit applied;
 *  - removing through a seq removes only those;
 *  - state survives as plain key/values.
 * (applyLocal enqueueing only when a cloud is configured is checked end to end in Task 8.)
 *
 * Run: bun verify scripts/verify-cloud-outbox.ts
 */
import { enqueue, getState, outboxCount, peek, remove, setState } from '../src/lib/server/cloud/outbox';
import { makeFixture } from './edits-fixture';

function fail(msg: string): never { console.error(`FAIL: ${msg}`); process.exit(1); }
function assert(cond: unknown, msg: string): asserts cond { if (!cond) fail(msg); }

const { db, tracks, at } = makeFixture();
enqueue(db, { at: at(1), body: { type: 'track.star', trackId: tracks[0], starred: true } });
enqueue(db, { at: at(2), body: { type: 'track.note', trackId: tracks[0], note: 'x' } });
enqueue(db, { at: at(3), body: { type: 'track.note', trackId: tracks[1], note: 'y' } });
const items = peek(db);
assert(items.length === 3 && items[0].body.type === 'track.star' && items[2].at === at(3), 'in order with their times');
remove(db, items[1].seq);
assert(outboxCount(db) === 1 && peek(db)[0].seq === items[2].seq, 'removed through seq');
assert(getState(db, 'cursor') === null, 'no state yet');
setState(db, 'cursor', '42');
assert(getState(db, 'cursor') === '42', 'state kept');
console.log('OK: the desktop outbox keeps edits in order until the cloud has them');
```

- [ ] **Step 2: Run it to see it fail**

Run: `bun verify scripts/verify-cloud-outbox.ts` → FAIL, module not found.

- [ ] **Step 3: Migration, outbox, config, enqueue**

`src/lib/server/db/migrations/029_cloud_sync.sql` (use the next free number):

```sql
-- Booth Cloud (P-BOO-4): edits made on this Mac waiting to reach the cloud, in
-- order, and small sync state (the cursor into the cloud's edit log, what the
-- last snapshot covered). Rows exist only while a cloud is configured.
CREATE TABLE cloud_outbox (
  seq   INTEGER PRIMARY KEY AUTOINCREMENT,
  at    TEXT NOT NULL,
  body  TEXT NOT NULL
);
CREATE TABLE cloud_state (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
```

`src/lib/server/cloud/outbox.ts`:

```ts
import type { Database } from 'bun:sqlite';
import type { EditBody } from '$lib/server/edits/types';

/** Edits made here, in order, until the cloud confirms it has them. Pure DB so it can be tested in memory. */

export function enqueue(db: Database, entry: { at: string; body: EditBody }): void {
  db.prepare(`INSERT INTO cloud_outbox (at, body) VALUES (?, ?)`).run(entry.at, JSON.stringify(entry.body));
}

export function peek(db: Database, limit = 200): { seq: number; at: string; body: EditBody }[] {
  return (db.prepare(`SELECT seq, at, body FROM cloud_outbox ORDER BY seq LIMIT ?`).all(limit) as { seq: number; at: string; body: string }[])
    .map((r) => ({ seq: r.seq, at: r.at, body: JSON.parse(r.body) as EditBody }));
}

export function remove(db: Database, throughSeq: number): void {
  db.prepare(`DELETE FROM cloud_outbox WHERE seq <= ?`).run(throughSeq);
}

export function outboxCount(db: Database): number {
  return (db.prepare(`SELECT COUNT(*) AS n FROM cloud_outbox`).get() as { n: number }).n;
}

export function getState(db: Database, key: string): string | null {
  return (db.prepare(`SELECT value FROM cloud_state WHERE key = ?`).get(key) as { value: string } | null)?.value ?? null;
}

export function setState(db: Database, key: string, value: string): void {
  db.prepare(`INSERT INTO cloud_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(key, value);
}
```

`src/lib/server/cloud/config.ts`:

```ts
import { env } from '$lib/server/env';

/** Where this Mac's Booth Cloud is, if it has one. Saved to the settings file by the connect endpoint (Task 7). */
export function cloudConfig(): { url: string; token: string } | null {
  const url = env.BOOTH_CLOUD_URL?.replace(/\/+$/, '');
  const token = env.BOOTH_CLOUD_TOKEN;
  return url && token ? { url, token } : null;
}
```

In `src/lib/server/edits/live.ts`, after the `missing`/`refused` checks in `applyLocal`, enqueue applied edits when a cloud is configured:

```ts
  if (r.status === 'applied' && cloudConfig()) enqueue(db, { at: r.at ?? new Date().toISOString(), body });
```

importing `cloudConfig` and `enqueue`. A `discogs.changed` edit never comes through `applyLocal` (desktop Discogs changes reach the cloud by snapshot), so no filter is needed.

- [ ] **Step 4: Run tests and type check**

Run: `bun verify scripts/verify-cloud-outbox.ts` → OK; `bun verify scripts/verify-edit-annotations.ts` → OK (unchanged behaviour without a cloud); `bun check` → 0 errors.

- [ ] **Step 5: Commit**

```bash
git add src/lib/server/db/migrations/029_cloud_sync.sql src/lib/server/cloud/ src/lib/server/edits/live.ts scripts/verify-cloud-outbox.ts
git commit -m "feat(cloud): desktop outbox for edits waiting to reach the cloud (BOO-122)"
```

---

### Task 7: The desktop sync client

**Files:**
- Create: `src/lib/server/cloud/sync.ts` (the loop, with injected dependencies so it can be tested)
- Create: `src/lib/server/cloud/live.ts` (desktop wiring: real fetch, real DB, `liveDeps`, timers; started once)
- Create: `src/routes/api/cloud/connect/+server.ts` (POST connect, DELETE disconnect), `src/routes/api/cloud/status/+server.ts` (GET), `src/routes/api/cloud/pair/+server.ts` (POST → pairing code and the URL to put in the QR code)
- Modify: `src/hooks.server.ts` (start the loop when a cloud is configured)
- Test: `scripts/verify-cloud-sync.ts`

**Interfaces:**
- Consumes: outbox (Task 6); cloud endpoints (Task 5); `applyEdit`, `validateEditBody`.
- Produces from `sync.ts`:

```ts
export interface CloudSyncDeps {
  db: Database;
  config: { url: string; token: string };
  fetch: (req: Request) => Promise<Response>;
  /** Apply an edit from another device with the desktop's real dependencies. Must NOT enqueue it to the outbox. */
  applyRemote: (entry: EditEntry) => ApplyResult;
  /** A consistent gzip of the desktop database (VACUUM INTO + gzip). */
  snapshot: () => Uint8Array;
  migration: () => string;
  /** Cover art files to offer: name, size, mtime, and a reader. */
  artwork: () => { name: string; size: number; mtimeMs: number; read: () => Uint8Array }[];
  now: () => Date;
  log?: (msg: string) => void;
}
export function createCloudSync(deps: CloudSyncDeps): {
  pushEdits(): Promise<number>;          // sends the outbox in order; removes what the cloud logged; returns count sent
  pullAndApply(): Promise<number>;       // edits after the cursor, skipping origin 'desktop'; applies; acks; returns count applied
  pushSnapshot(): Promise<'sent' | 'unchanged' | 'refused'>; // only when something changed since the last push (or forced)
  pushArtwork(): Promise<number>;
  tick(): Promise<void>;                 // push edits → pull/apply → snapshot if applied or changed → art
  status(): { lastOkAt: string | null; lastError: string | null; outbox: number };
}
```

Change detection for `pushSnapshot`: keep `cloud_state.snapshot_marker` = `${total_changes()}|${MAX(sync_run.finished_at)}` at the last push; push when it differs or `force`. Because `pullAndApply` changes the database, a tick that applied phone edits always pushes, which is the spec's "after applying phone edits". The hourly safety net is the loop calling `pushSnapshot` with `force` when an hour has passed since the last push and the marker changed.

- [ ] **Step 1: Write the failing test**

Create `scripts/verify-cloud-sync.ts`. It wires a desktop fixture's database to an in-process cloud (`createCloud(...).fetch`), with `applyRemote` using the fixture's recording deps:

```ts
/**
 * The desktop's sync loop against an in-process cloud. Load-bearing (review focus 4–5):
 *  - outbox edits go up in order and leave the outbox only when the cloud logged them;
 *  - with the cloud unreachable, edits stay queued and nothing throws; they go up on the next tick;
 *  - phone edits are pulled after the cursor, applied once, acknowledged; the desktop's own edits are skipped;
 *  - a tick that applied phone edits pushes a snapshot, and the cloud's copy then matches;
 *  - a tick with nothing changed pushes nothing;
 *  - art missing on the cloud is uploaded once.
 *
 * Run: bun verify scripts/verify-cloud-sync.ts
 */
```

Write the body following that header, using `createCloud`, `makeFixture`, `enqueue`, `createCloudSync`. For the unreachable case, pass a `fetch` that throws `TypeError('fetch failed')` for one tick, then switch to the real one. For the snapshot, `snapshot: () => { db.exec(VACUUM INTO tmp); return Bun.gzipSync(readFileSync(tmp)); }` and `migration: () => expectedMigration(migrationsDir)`. Assert:
1. `pushEdits()` with 2 queued → cloud `latestEditId` 2, outbox 0, both logged with origin `desktop`.
2. Unreachable: `tick()` resolves, outbox keeps its row, `status().lastError` set; next tick with real fetch → outbox 0.
3. A phone (paired via the store API through `cloud.fetch`) stars a track through `PUT /api/library/tracks/:id/star` (needs a snapshot first: call `pushSnapshot()` once at the start); `pullAndApply()` → 1 applied, the fixture's track is starred, `deps.log.journal` has an entry with origin `phone`, cloud status `waitingForMac` 0.
4. `pullAndApply()` again → 0 (cursor moved; nothing re-applied).
5. After step 3's tick, `pushSnapshot()` returned `'sent'`; a second `pushSnapshot()` with no change returns `'unchanged'`.
6. `pushArtwork()` with one fake file → 1, second call → 0.

- [ ] **Step 2: Run it to see it fail**

Run: `bun verify scripts/verify-cloud-sync.ts` → FAIL, module not found.

- [ ] **Step 3: Write the loop**

Create `src/lib/server/cloud/sync.ts`:

```ts
import type { Database } from 'bun:sqlite';
import type { ApplyResult } from '$lib/server/edits/result';
import type { EditEntry } from '$lib/server/edits/types';
import { validateEditBody } from '$lib/server/edits/validate';
import { getState, outboxCount, peek, remove, setState } from './outbox';

/**
 * Keeps this Mac and its Booth Cloud in step. Each tick: send local edits in
 * order, pull other devices' edits after our cursor and apply them with the
 * real dependencies (so managed files get their tag writes), acknowledge them,
 * then send a snapshot if anything changed. Never throws: a cloud that can't be
 * reached leaves everything queued for the next tick.
 */

export interface CloudSyncDeps {
  db: Database;
  config: { url: string; token: string };
  fetch: (req: Request) => Promise<Response>;
  applyRemote: (entry: EditEntry) => ApplyResult;
  snapshot: () => Uint8Array;
  migration: () => string;
  artwork: () => { name: string; size: number; mtimeMs: number; read: () => Uint8Array }[];
  now: () => Date;
  log?: (msg: string) => void;
}

export function createCloudSync(deps: CloudSyncDeps) {
  let lastOkAt: string | null = null;
  let lastError: string | null = null;
  const log = deps.log ?? (() => {});

  async function call(method: string, path: string, init: { json?: unknown; body?: BodyInit; headers?: Record<string, string> } = {}) {
    const headers: Record<string, string> = { authorization: `Bearer ${deps.config.token}`, ...(init.headers ?? {}) };
    if (init.json !== undefined) headers['content-type'] = 'application/json';
    const res = await deps.fetch(new Request(`${deps.config.url}${path}`, { method, headers, body: init.json !== undefined ? JSON.stringify(init.json) : init.body }));
    if (!res.ok) throw new Error(`${method} ${path} → ${res.status} ${await res.text()}`);
    return res.json() as Promise<any>;
  }

  async function pushEdits(): Promise<number> {
    let sent = 0;
    for (;;) {
      const batch = peek(deps.db, 200);
      if (!batch.length) return sent;
      const r = await call('POST', '/api/cloud/v1/edits', { json: { entries: batch.map((e) => ({ at: e.at, body: e.body })) } });
      const results: { id: number | null; status: string; reason?: string }[] = r.results;
      // Everything the cloud logged, or refused as malformed (which retrying can't fix), leaves the queue.
      for (const [i, res] of results.entries()) if (res.status === 'invalid') log(`[cloud] dropped an edit the cloud refused: ${res.reason} (${batch[i].body.type})`);
      remove(deps.db, batch[batch.length - 1].seq);
      sent += batch.length;
    }
  }

  async function pullAndApply(): Promise<number> {
    let applied = 0;
    let cursor = Number(getState(deps.db, 'cursor') ?? '0');
    for (;;) {
      const r = await call('GET', `/api/cloud/v1/edits?after=${cursor}`);
      const entries: { id: number; at: string; origin: string; body: unknown }[] = r.entries;
      if (!entries.length) break;
      for (const e of entries) {
        cursor = e.id;
        if (e.origin === 'desktop') continue;
        const v = validateEditBody(e.body);
        if (!v.ok) { log(`[cloud] skipped a malformed edit ${e.id}: ${v.error}`); continue; }
        const res = deps.applyRemote({ id: String(e.id), at: e.at, origin: e.origin, body: v.body });
        if (res.status === 'applied') applied++;
        else if (res.status === 'missing' || res.status === 'refused') log(`[cloud] edit ${e.id} ${res.status}: ${res.reason}`);
      }
      setState(deps.db, 'cursor', String(cursor));
    }
    await call('POST', '/api/cloud/v1/edits/ack', { json: { through: cursor } });
    return applied;
  }

  function marker(): string {
    const changes = (deps.db.prepare(`SELECT total_changes() AS n`).get() as { n: number }).n;
    const lastRun = (deps.db.prepare(`SELECT MAX(finished_at) AS f FROM sync_run`).get() as { f: string | null }).f ?? '';
    return `${changes}|${lastRun}`;
  }

  async function pushSnapshot(force = false): Promise<'sent' | 'unchanged' | 'refused'> {
    const m = marker();
    if (!force && getState(deps.db, 'snapshot_marker') === m) return 'unchanged';
    const cursor = getState(deps.db, 'cursor') ?? '0';
    try {
      await call('PUT', '/api/cloud/v1/snapshot', { body: deps.snapshot(), headers: { 'booth-migration': deps.migration(), 'booth-edits-through': cursor } });
    } catch (e) {
      if (e instanceof Error && e.message.includes(' 409 ')) { lastError = 'Booth Cloud needs updating to match this version of Booth.'; return 'refused'; }
      throw e;
    }
    // total_changes moved while writing the state row; record the marker after that write.
    setState(deps.db, 'snapshot_pushed_at', deps.now().toISOString());
    setState(deps.db, 'snapshot_marker', marker());
    return 'sent';
  }

  async function pushArtwork(): Promise<number> {
    const files = deps.artwork();
    if (!files.length) return 0;
    const { missing } = await call('POST', '/api/cloud/v1/artwork/check', { json: { files: files.map(({ name, size, mtimeMs }) => ({ name, size, mtimeMs })) } });
    const wanted = new Set<string>(missing);
    let n = 0;
    for (const f of files) {
      if (!wanted.has(f.name)) continue;
      await call('PUT', `/api/cloud/v1/artwork/${encodeURIComponent(f.name)}`, { body: f.read(), headers: { 'booth-mtime': String(Math.floor(f.mtimeMs)) } });
      n++;
    }
    return n;
  }

  async function tick(): Promise<void> {
    try {
      await pushEdits();
      const applied = await pullAndApply();
      const hourly = Date.parse(getState(deps.db, 'snapshot_pushed_at') ?? '0') < deps.now().getTime() - 3_600_000;
      await pushSnapshot(applied > 0 && false);
      if (hourly) await pushSnapshot();
      await pushArtwork();
      lastOkAt = deps.now().toISOString();
      lastError = lastError?.startsWith('Booth Cloud needs updating') ? lastError : null;
    } catch (e) {
      lastError = e instanceof Error ? e.message : String(e);
      log(`[cloud] sync paused: ${lastError}`);
    }
  }

  return {
    pushEdits, pullAndApply, pushSnapshot, pushArtwork, tick,
    status: () => ({ lastOkAt, lastError, outbox: outboxCount(deps.db) }),
  };
}
```

Simplify `tick` while implementing: call `pushSnapshot()` once per tick (the marker already changes whenever phone edits were applied or a sync run finished); the hourly force is unnecessary because an unchanged marker means there's nothing to send. Remove the `hourly` lines and the `&& false`. The test pins `'unchanged'` for a no-change tick.

- [ ] **Step 4: Desktop wiring, routes and boot**

`src/lib/server/cloud/live.ts` (desktop only): builds `CloudSyncDeps` from `getDb()`, `cloudConfig()`, global `fetch`, `applyRemote: (e) => applyEdit(getDb(), e, liveDeps)` (no enqueue), `snapshot` via `VACUUM INTO` a temp file under `os.tmpdir()` then `Bun.gzipSync(readFileSync(...))` and delete the temp file, `migration` = last `.sql` name from the migrations directory (reuse the resolver logic from `src/lib/server/db/migrate.ts`; export a `latestMigration()` helper from there rather than duplicating), `artwork` = the files in `~/.booth/artwork` (same directory the artwork route serves). Exports `startCloudSyncOnce()`: on `globalThis` (like the other runners, so dev reloads don't stack loops), a 10-second interval that calls `tick()`; skips a tick if one is still running; if the wall clock jumped more than 30 seconds since the last tick (the Mac slept), runs a tick immediately. Exports `cloudSyncStatus()`.

`src/routes/api/cloud/connect/+server.ts`:
- `POST { url, setupSecret, deviceName? }`: `POST {url}/api/cloud/v1/setup`; on success `writeSetting('BOOTH_CLOUD_URL', url)` and `writeSetting('BOOTH_CLOUD_TOKEN', token)` (and `setEnv` both so the running server sees them), start the loop, return `{ recoveryCodes }`; pass through 403/409 errors as `{ error }` with the same status.
- `DELETE`: clear both settings (write empty values) and stop the loop; the outbox is kept (it's harmless and lets a reconnect continue).

`src/routes/api/cloud/status/+server.ts` `GET`: `{ configured, url, ...cloudSyncStatus(), cloud: <the cloud's /status, or null if unreachable> }`.

`src/routes/api/cloud/pair/+server.ts` `POST`: calls the cloud's `/api/cloud/v1/pair`, returns `{ code, expiresAt, pairUrl: `${url}/pair#${code}` }` (plan 3 renders it as a QR code and builds the `/pair` page).

In `src/hooks.server.ts`, after the existing boot work, `if (cloudConfig()) startCloudSyncOnce();`.

- [ ] **Step 5: Run tests and type check**

Run: `bun verify scripts/verify-cloud-sync.ts` → OK; `verify-cloud-server.ts`, `verify-cloud-outbox.ts`, `verify-edit-annotations.ts` → OK; `bun check` → 0 errors.

- [ ] **Step 6: Commit**

```bash
git add src/lib/server/cloud/ src/routes/api/cloud/ src/hooks.server.ts src/lib/server/db/migrate.ts scripts/verify-cloud-sync.ts
git commit -m "feat(cloud): desktop sync loop, connect, status and pairing endpoints (BOO-121, BOO-123)"
```

---

### Task 8: End-to-end: the spec's behaviours

**Files:**
- Test: `scripts/verify-cloud-e2e.ts`

- [ ] **Step 1: Write the test**

`scripts/verify-cloud-e2e.ts` runs a cloud in-process, a desktop fixture with a sync client (as in Task 7's test), and a phone driving the cloud's HTTP endpoints. It checks spec section 7's behaviours that don't need a browser:

1. Phone edits while the laptop is "closed" (no ticks): star a track, add it to a gig section, write a note. Then one tick: all three land in the desktop database, in `deps.log.journal` with origin `phone`, and `deps.log.ownedTracks` was asked to write the starred and noted track.
2. A laptop edit shows on the phone within one tick: `applyEdit` locally with origin `desktop`, `enqueue` it as `applyLocal` would (with the returned `at`), `tick()`, then `GET` the track on the cloud shows the change.
3. The same fact edited on both sides: phone note "phone" at T+10, laptop note "laptop" at T+20 (queued, not yet sent); tick; both the desktop and the cloud end with "laptop". Then the reverse timing (laptop older): both end with the phone's.
4. A snapshot swap loses no edit that arrived during the upload: interleave by calling the cloud's library `acceptSnapshot` with a marker lower than an edit the phone sent after the snapshot was taken; the phone's edit is present after the swap.
5. Applying the same entries twice changes nothing: `pullAndApply` with the cursor reset to 0 → database dump unchanged, no new journal entries.
6. A snapshot from another version is refused: `migration: () => '000_old.sql'` for one push → `'refused'`, `status().lastError` says the cloud needs updating; phone edits still pull and apply.
7. An edit for a target that went away is skipped and reported: the phone stars a track, the laptop deletes that track's row before the tick (via SQL in the fixture), the tick applies nothing for it, logs it, and deletes nothing else.
8. With no cloud configured the desktop behaves as before: `applyLocal` is not used in tests (it needs the real backups path), so instead assert at the module level that `cloudConfig()` returns null when the env vars are unset and that the outbox is empty after `applyEdit` calls made without enqueueing.

Also the "laptop asleep for days" case (review focus 4): 50 phone edits, then one tick applies all 50 in id order and pushes exactly one snapshot.

- [ ] **Step 2: Run it**

Run: `bun verify scripts/verify-cloud-e2e.ts`
Expected: `OK: Booth Cloud keeps the Mac and the phone in step (spec behaviours 1–8)`. A failure points at the task that owns the behaviour; fix it there.

- [ ] **Step 3: Commit**

```bash
git add scripts/verify-cloud-e2e.ts
git commit -m "test(cloud): end-to-end check of the phone, the cloud and the Mac (BOO-123)"
```

---

### Task 9: Run it locally, and the docs

**Files:**
- Create: `cloud/README.md`
- Create: `scripts/cloud-dev.ts`
- Modify: `docs/CONTEXT.md`, `.gitignore` (add `cloud-data/`)

- [ ] **Step 1: A local runner**

`scripts/cloud-dev.ts`: starts `cloud/server.ts`'s `createCloud` on port 8787 with data in a scratch directory under `os.tmpdir()` (printed), a random setup secret (printed once), and `publicDir` unset. It prints the three commands to try: connect the desktop (`curl -X POST localhost:5197/api/cloud/connect -d '{"url":"http://localhost:8787","setupSecret":"…"}'` against a throwaway desktop server), get a pairing code, and claim it.

- [ ] **Step 2: Try it by hand**

On a throwaway desktop server (scratch copy of the library made with `sqlite3 … ".backup …"`, port 5197, `BOOTH_SETTINGS_PATH` in scratch so connecting doesn't touch the real settings file), connect it to the local cloud, wait a tick, and check with curl: the cloud's `/api/cloud/v1/status` shows a snapshot; a phone token (from pair + claim) can list releases and star a track; within 10 seconds the throwaway desktop shows the star and its `backups/annotations.log` has an entry with `"origin":"phone"`. Stop both servers by PID. Record the outputs in the report.

- [ ] **Step 3: Docs**

`cloud/README.md`: what the cloud is, how to run it locally (`bun cloud/server.ts` with `BOOTH_CLOUD_DATA`, `BOOTH_CLOUD_SETUP_SECRET`, `PORT`), the endpoint list (from Task 5's Interfaces), the two databases, and the rule that it imports desktop code only through the cloud-safe modules (so it can move to a private repo, BOO-131).

`docs/CONTEXT.md`: a "Booth Cloud" section (next to the groundwork section): the server and why it's separate code; origin from tokens; the cloud is never local; snapshots and their marker; the version check; the outbox and the desktop's 10-second loop with sleep detection; change detection via `total_changes()`; art by manifest; 503 before the first snapshot; the setup secret; what's deferred to plan 3 (phone UI in cloud mode, passkeys, Discogs from the cloud, Fly). Add the new files to the file map.

- [ ] **Step 4: Verify and commit**

Run each verify script this plan added, one at a time, plus `verify-cloud-safe-imports`, `verify-edit-replay`, `verify-gigs`; `bun check`.

```bash
git add cloud/README.md scripts/cloud-dev.ts docs/CONTEXT.md .gitignore
git commit -m "docs(cloud): running Booth Cloud locally; CONTEXT (BOO-120)"
```
