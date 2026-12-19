# Anonymous Usage Numbers Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A copy of booth whose owner says yes sends one short, anonymous summary a week to a receiver Luke runs, and anyone can read the exact report first.

**Architecture:** One dependency-free module defines the report's fixed shape and checks it; the Mac and the receiver both use it. On the Mac, a collector builds the report from SQLite, and a small sharing module owns the answer, the id, the weekly clock and the one delete request. The receiver is a separate plain-Bun service in `usage/` with its own SQLite file.

**Tech Stack:** Bun, bun:sqlite, SvelteKit, Svelte 5, Fly. No new dependencies.

**Spec:** `docs/superpowers/specs/2026-12-18-usage-numbers-design.md`

## Global Constraints

- No names, titles, paths, error messages, Discogs usernames or free text of any kind in a report. Fields are a fixed list in code.
- Nothing is sent before a yes or after a no. Not answering counts as no. Asked once, never again.
- What "see what's sent" shows is the exact string that is sent: one function builds both.
- Only published releases send. Dev, sandbox and local builds build the report but never send it, except to a local test receiver.
- A failed send is silent and tried again the next day.
- The repo is public: the receiver's address, its Fly app name (which is its address), its admin token and its data never go in it. Tests use made-up values.
- The receiver stores no IP address and logs nothing a client sends.
- Tests use in-memory databases or scratch folders. Never `~/.booth`, never the live receiver.
- Work on `main`. Stage files by name, never `git add -A`. Don't push.
- Run a script with `bun run verify scripts/<name>.ts`; it passes when it exits 0 with no `FAIL`. Run `bun check` before every commit.
- Other sessions commit to `main` too: check `git status` before each task, and leave files someone else has changed until their work is committed. If migration `044` is taken, use the next free number.

## Review Focus

1. **Turned off while a report is on its way:** the delete goes out after that send has ended, and nothing is sent again. Task 3.
2. **Yes, then Continue straight away:** whichever request lands first, the answer stays yes. Tasks 3 and 5.
3. **A brand-new or nearly empty library:** the report still builds and passes its own check, with nulls and zeros. Task 2.
4. **The Mac's clock was wrong and is put right:** a next-send date far in the future doesn't stop reports for good. Task 3.
5. **The receiver got the report but its answer was lost:** the same week sent again replaces the first, not a second row. Task 4.

## Decisions the spec left open

- **The week** is the seven whole UTC days before today: `from` inclusive, `to` (today) exclusive. Weekly sends neither overlap nor leave gaps, and the preview holds still within a day apart from the totals.
- **The clock** is one saved date, the next day to send: the day after a yes (the first import has had time to land), seven days after a send, one day after a failure.
- **The id before a yes:** the preview uses a random id held in memory, and a yes adopts it, so the preview is exact.
- **Only completed runs are listed** for backups and sticks, and backup checks (verify) are left out, since a stopped run or a check would skew the times. At most the latest 50 of each.
- **Stick time** leaves out waiting for analysis and waiting for the person's picks.
- **Open attention items** use Settings' own counts, so the two agree.

## Files

- Create `src/lib/usageReport.ts`: the shape, rounding, buckets and checker. No imports.
- Create `src/lib/server/usage/collect.ts` (database → report), `sharing.ts` (answer, id, clock, sending; no `$lib` or env), `live.ts` (real settings, timer, address).
- Create `src/lib/server/db/migrations/044_usage_timings.sql`.
- Create `src/routes/api/usage/+server.ts`, `src/lib/stores/usage.svelte.ts`, `src/lib/components/usage/{UsageQuestion,UsageReportModal,UsageSetting}.svelte`.
- Create `usage/{server,store,page}.ts`, `usage/{Dockerfile,docker-entrypoint.sh,fly.toml,DEPLOY.md}`.
- Create `scripts/verify-usage-{report,sharing,receiver}.ts`.

---

### Task 1: Record how long analysis and stick syncs take

**Files:** Create the migration. Modify `analysis/worker.ts`, `analysis/queue.ts`, `analysis/store.ts`, `stick/jobs.ts`, `stick/sticks.ts` (all under `src/lib/server`). Extend `scripts/verify-analysis-queue.ts`, `scripts/verify-stick-jobs.ts`.

**Interfaces (produces):**

```sql
ALTER TABLE file_analysis ADD COLUMN took_ms INTEGER; -- null: before this, or failed
CREATE TABLE stick_sync (
  id TEXT PRIMARY KEY,
  stick_id TEXT NOT NULL REFERENCES stick(id) ON DELETE CASCADE,
  started_at TEXT NOT NULL, finished_at TEXT,
  outcome TEXT,      -- 'done' or the problem's kind; null: booth quit partway. Never a message.
  took_ms INTEGER,   -- without time spent waiting for picks
  tracks INTEGER     -- songs copied; null unless done
);
```

```ts
// store.ts: one more optional argument
saveAnalysis(db, fileId, file, result, tmpWave?: string, tookMs?: number): void
// sticks.ts
export function startStickSync(db: Database, stickId: string): string; // row id
export function finishStickSync(db: Database, rowId: string, r: { outcome: string; tookMs: number; tracks: number | null }): void;
```

- [ ] **Step 1: Write the failing tests.** In the queue script, have the fake worker's success message carry `tookMs: 1234` beside `fileId`, and assert `took_ms` is 1234 for that file and null for one whose worker reported failure. In the jobs script:

```ts
const syncs = () => db.prepare(`SELECT outcome, took_ms, tracks, finished_at FROM stick_sync ORDER BY rowid`).all() as { outcome: string | null; took_ms: number; tracks: number | null; finished_at: string | null }[];
// after the first finished sync:
assert(syncs()[0].outcome === 'done' && syncs()[0].tracks === 1 && syncs()[0].finished_at !== null, 'a finished sync is recorded');
// after the unplugged one:
assert(syncs()[1].outcome === 'unplugged' && syncs()[1].tracks === null, 'a failed one keeps its kind, not its message');
// after the cancelled one:
assert(syncs()[2].outcome === 'cancelled', 'a stopped one says so');
// a choosing sync left at the choose screen for 300 ms, then answered:
assert(syncs().at(-1)!.took_ms < 200, 'waiting for picks is not counted');
```

- [ ] **Step 2:** Run both scripts. Expected: FAIL, no such column or table.
- [ ] **Step 3: Implement.** The worker times `analyzeFile` plus the waveform write with `performance.now()` and sends a rounded `tookMs`; the queue passes it on. In `startSync`, the row starts just before the sync itself (after the wait for analysis), and every ending after that finishes it. A history write that throws is logged and never fails the sync.
- [ ] **Step 4:** Run both again, plus `verify-analysis-store`, `verify-sticks` and `verify-sticks-api`. Expected: all pass.
- [ ] **Step 5:** Commit: `feat(usage): record analysis time and every stick sync (BOO-243)`.

---

### Task 2: The report

**Files:** Create `src/lib/usageReport.ts`, `src/lib/server/usage/collect.ts`, `scripts/verify-usage-report.ts`. Modify `src/lib/server/library/hub.ts`.

**Interfaces (produces):**

```ts
// usageReport.ts
export const SYNCED = ['day', 'week', 'month', 'longer', 'never'] as const;          // ≤1, ≤7, ≤30 days
export const TOOK = ['<1m', '1-5m', '5-15m', '15-60m', '1-4h', '4h+'] as const;       // lower edge belongs to the bucket
export const MOVED = ['none', '<1GB', '1-10GB', '10-100GB', '100GB+'] as const;       // GB = 1e9 bytes
export const TRACKS = ['0', '1-10', '11-50', '51-200', '201-1000', '1000+'] as const; // '1000+' starts at 1001
export const ATTENTION = ['missing', 'duplicate', 'unsupported', 'takeover'] as const;
export const MAX_RUNS = 50;
// Synced, Took, Moved, Tracks and AttentionKind are exported as the union of each list above.
export interface UsageReport {
  v: 1;
  id: string;                                   // a random UUID
  booth: string; macos: string;                 // '0.9.0', '15.2'
  chip: 'apple' | 'intel';
  week: { from: string; to: string };           // YYYY-MM-DD
  library: { tracks: number; releases: number; playlists: number; withFile: number; managed: number; leftInPlace: number };
  sources: {                                    // null: not connected
    itunes: Synced | null; discogs: Synced | null; rekordbox: Synced | null; bandcamp: Synced | null;
    folders: { count: number; synced: Synced } | null;
  };
  attention: Record<AttentionKind, { open: number; raised: number; settled: number }>;
  analysis: {
    scope: 'requested' | 'library'; speed: 'normal' | 'fast'; fastOnBattery: boolean;
    files: number; typicalSeconds: number | null; slowestSeconds: number | null;
  };
  backups: { folders: number; runs: { kind: 'folder' | 'cloud'; took: Took; moved: Moved }[] };
  sticks: { count: number; syncs: { took: Took; tracks: Tracks }[] };
}
export function round2(n: number): number;      // two significant figures
export function tookBucket(ms: number): Took;
export function movedBucket(bytes: number): Moved;
export function tracksBucket(n: number): Tracks;
export function checkReport(x: unknown): UsageReport | null;
export function reportText(r: UsageReport): string; // JSON.stringify(r, null, 2)

// collect.ts
export interface CollectInput {
  id: string; now: Date; booth: string; macos: string; chip: 'apple' | 'intel';
  connected: { itunes: boolean; discogs: boolean; rekordbox: boolean; bandcamp: boolean };
  analysis: { scope: 'requested' | 'library'; mode: 'normal' | 'fast'; batteryOverride: boolean };
}
export function collectReport(db: Database, input: CollectInput): UsageReport;

// hub.ts, pulled out of libraryHub, which now calls it
export function openAttention(db: Database): Map<AttentionKind, number>;
```

Where each number comes from:

| Field | Source |
|---|---|
| `withFile` | distinct tracks with a `local` source link to a present audio file |
| `managed` | those whose file matches `BOOTHS` (`takeover/status.ts`); `leftInPlace` is the rest |
| `folders`, `itunes`, `bandcamp` synced | `source_state` for `local` (one sync reads all three) |
| `discogs`, `rekordbox` synced | `source_state` for `discogs`; `rekordboxImportedAt` from `hub.ts`, exported |
| `raised`, `settled` | findings with `raised_at` in the week, whatever their state now; state `settled` with `settled_at` in the week |
| `files`, seconds | `file_analysis` not failed, `analysed_at` in the week; median and largest `took_ms` |
| `backups.runs` | `backup_run` state `done`, `verify = 0`, finished in the week; `bytes_done` |
| `backups.folders` | active `folder` destinations |
| `sticks.syncs` | `stick_sync` outcome `done`, finished in the week |

Library counts, attention counts, `files` and seconds go through `round2`. Folder, destination and stick counts are exact.

- [ ] **Step 1: Write the failing test** `scripts/verify-usage-report.ts`:

```ts
eq([4180, 37, 0, 152, 12.34].map(round2), [4200, 37, 0, 150, 12], 'two significant figures');
eq([59_999, 60_000, 4 * 3_600_000].map(tookBucket), ['<1m', '1-5m', '4h+'], 'time edges');
eq([0, 1, 1e9, 1e11].map(movedBucket), ['none', '<1GB', '1-10GB', '100GB+'], 'size edges');
eq([0, 10, 11, 1000, 1001].map(tracksBucket), ['0', '1-10', '11-50', '201-1000', '1000+'], 'track edges');
```

Then, with `now` at `2026-12-19T15:00:00Z`:
  - **Empty database:** `checkReport(collectReport(...))` isn't null, the week is `2026-12-12` to `2026-12-19`, both seconds are null, and no source is connected.
  - **Filled database:** three analysed files in the week taking 1, 2 and 9 s give `typicalSeconds: 2, slowestSeconds: 9`. An item raised at `2026-12-12T00:00:00.000Z` counts; ones at `2026-12-11T23:59:59.999Z` and `2026-12-19T00:00:00.000Z` don't. One raised and since cleared still counts as raised. A failed backup and a verify run aren't listed. 60 finished backups list 50.
  - **Nothing private:** put `ZZPRIVATE` in every text column the test fills (track, release, artist, playlist, stick and folder names, file paths, finding details, backup paths and errors, analysis errors). `reportText` must not contain it.
  - **The checker** returns null for each of these changes to a good report: an extra field at the top or nested, a missing field, `v: 2`, `booth: 'my mac'`, an id that isn't a UUID, a negative, infinite or string count, an unknown bucket, 51 runs, `week.from: 'last week'`.

- [ ] **Step 2:** Run it. Expected: FAIL, module not found.
- [ ] **Step 3: Implement.** The checker compares exact key sets at every level. The only free strings are matched whole: UUID, `\d+\.\d+\.\d+` for `booth`, one to three dotted numbers for `macos`, and real calendar dates for the week.
- [ ] **Step 4:** Run it and `verify-library-hub`. Expected: both pass.
- [ ] **Step 5:** Commit: `feat(usage): build the weekly report (BOO-243)`.

---

### Task 3: The answer, the weekly clock and sending

**Files:** Create `sharing.ts`, `live.ts`, `src/routes/api/usage/+server.ts`, `scripts/verify-usage-sharing.ts`. Modify `src/hooks.server.ts`, `vite.config.ts`, `.github/workflows/release.yml`, `scripts/verify-cloud-feature.ts`.

**Interfaces:**
- Consumes: `collectReport`, `reportText`, `checkReport`, `UsageReport` (Task 2).
- Produces:

```ts
// sharing.ts
export type UsageKey = 'BOOTH_USAGE_SHARE' | 'BOOTH_USAGE_ID' | 'BOOTH_USAGE_NEXT'; // 'yes'|'no', UUID, YYYY-MM-DD
export interface SharingDeps {
  read(key: UsageKey): string | undefined;
  write(key: UsageKey, value: string): void;
  now(): Date;
  report(id: string): UsageReport;
  target: string | null;   // null: this build never sends
  fetch: typeof fetch;
}
export interface UsageView { choice: 'yes' | 'no' | null; sends: boolean; text: string }
export function createSharing(deps: SharingDeps): {
  view(): UsageView;
  answer(yes: boolean): void;
  tick(): Promise<'sent' | 'failed' | 'not-due' | 'off'>;
  settled(): Promise<void>; // any send or delete in flight has ended (tests)
};
export function usageTarget(o: { baked: string; test: string | undefined; sandbox: boolean }): string | null;

// live.ts
export function usageSharing(): ReturnType<typeof createSharing>; // one per process, on globalThis
export function startUsageOnce(): void;
```

- HTTP, Mac: `GET /api/usage` → `UsageView`. `POST /api/usage { share: boolean }` → the new `UsageView`; anything else is 400.
- HTTP, receiver: `POST <target>/v1/report` with the text as the body; `POST <target>/v1/forget { id }`.

- [ ] **Step 1: Write the failing test** `scripts/verify-usage-sharing.ts`, with a map for settings and a recording fake `fetch`:
  - Before any answer: `choice` null, `tick()` is `'off'`, nothing fetched.
  - The id in the preview before a yes is the id saved by the yes, and the id in the preview after it.
  - Yes on the 19th: `'not-due'` that day and `'sent'` on the 20th, with a body that equals `view().text` exactly. Next is the 27th.
  - A second yes keeps the id. No, then yes, makes a new one.
  - A 500, a thrown error and a redirect each give `'failed'`, with next set to tomorrow.
  - No: `BOOTH_USAGE_SHARE` is `no` and the id empty before anything is fetched, then exactly one forget with the old id. If it fails there is no second one. A second no, or a no with no yes before it, fetches nothing.
  - **No during a send (Review Focus 1):** hold the fake report request open and call `answer(false)`. The request's signal is aborted, the forget comes only after it ends, and `BOOTH_USAGE_NEXT` isn't moved by the dead send.
  - **Clock put right (Review Focus 4):** next is `2031-01-01`, today is `2026-12-19`: `'sent'`.
  - A report that fails `checkReport` is never fetched (`'failed'`).
  - `target: null`: `tick()` is `'off'` and a no fetches nothing, though the answer is saved and `text` is still there.
  - `usageTarget`: a baked `https://` address is used; `''` or `http://` gives null; `sandbox` gives null. A test address wins over both, but only on `http://localhost:<port>` or `http://127.0.0.1:<port>`; `http://localhost.example.com` is refused.

- [ ] **Step 2:** Run it. Expected: FAIL, module not found.
- [ ] **Step 3: Implement `sharing.ts`.** Due when next is today or earlier, or more than 7 days ahead. Requests time out after 20 s and use `redirect: 'error'`. A yes writes the id and next before the answer; a no writes the answer first. Only one send at a time.
- [ ] **Step 4: Implement `live.ts`, the route and the hook.**
  - macOS version from `sw_vers -productVersion`, read once, `'0'` if that fails. Chip from `process.arch`. Connected sources as `/api/first-run` works them out. Analysis settings from `analysisStatus()`.
  - Each settings write goes through `writeSetting` and `setEnv`.
  - `startUsageOnce` first ticks after a minute, then hourly, on an unref'd timer kept on `globalThis` like the sync timer. Call it from `handle` beside `startScheduledSync`, so `BOOTH_NO_SYNC=1` leaves it off. Errors are logged without the report or the address.
  - The test address is `BOOTH_USAGE_TEST_URL`.
- [ ] **Step 5: Bake in the address and version.** `vite.config.ts` defines `import.meta.env.VITE_BOOTH_USAGE_URL` from `BOOTH_USAGE_URL` **only when `CI` is set**, else `''`, and `import.meta.env.VITE_BOOTH_VERSION` from `BOOTH_VERSION` without its `v`, or `0.0.0` if it isn't three numbers. In `release.yml`, pass `BOOTH_USAGE_URL: ${{ secrets.BOOTH_USAGE_URL }}` to both build steps, with a `::warning::` when it's empty, as the signing certificate does.
- [ ] **Step 6: Test the build.** In `verify-cloud-feature.ts`, following how it already builds: with `CI=1 BOOTH_USAGE_URL=https://usage.example.test` the address is in the server output and not in the client's; with `CI` removed from the environment it's in neither.
- [ ] **Step 7:** Run `verify-usage-sharing`, `verify-cloud-feature`, `verify-settings` and `verify-build-inert`. Expected: all pass.
- [ ] **Step 8:** Commit: `feat(usage): ask, send weekly from releases only, and forget on no (BOO-243)`.

---

### Task 4: The receiver

**Files:** Create everything in `usage/` and `scripts/verify-usage-receiver.ts`. Modify `tsconfig.cloud.json` (include `usage/**/*.ts`).

**Interfaces:**
- Consumes: `checkReport`, `UsageReport` from `../src/lib/usageReport.ts`. Nothing else outside `usage/`, and no npm packages.
- Produces:

```ts
// store.ts — report(id, week_to, received_on, body), primary key (id, week_to); received_on is a date, not a time
export function openStore(path: string): {
  save(r: UsageReport, receivedOn: string): void; // replaces the same id and week
  forget(id: string): number;                     // rows removed
  latest(): { receivedOn: string; report: UsageReport }[]; // newest per id, newest first
  close(): void;
};
// page.ts
export function adminPage(rows: ReturnType<ReturnType<typeof openStore>['latest']>, today: string): string;
// server.ts
export function createReceiver(o: { dataDir: string; adminToken: string; behindFly?: boolean; now?: () => Date }): { fetch(req: Request, peer?: { requestIP(req: Request): { address: string } | null }): Promise<Response>; close(): void };
```

| Route | Answer |
|---|---|
| `POST /v1/report` | 204; 400 if `checkReport` refuses it; 413 over 32 KiB, declared or streamed |
| `POST /v1/forget { id }` | 204 whether or not the id was known; 400 if it isn't a UUID |
| `GET /` | the page, with the admin token as the Basic password (any user name); else 401 with `WWW-Authenticate` |
| `GET /health` | 200 `ok` |
| anything else | 404 |

- [ ] **Step 1: Write the failing test** `scripts/verify-usage-receiver.ts`, in-process on a scratch folder:
  - A good report answers 204 and is in `latest()`. Two weeks from one id keep two rows, and `latest()` gives the newer.
  - **Same id and week twice (Review Focus 5):** one row, holding the second.
  - Each refusal in the table, including a body with no `content-length` that streams past the cap.
  - Forget removes every row for that id and no other.
  - The 31st write in an hour from one address is 429 while another address still gets 204; an hour later the first works again. Past 600 writes a minute overall, everyone gets 429.
  - `fly-client-ip` is ignored unless `behindFly`.
  - Ten wrong admin passwords in a minute from one address give 429, even for the right one.
  - The page shows 2 copies and their track total for two ids. It is sent with `cache-control: no-store` and a policy of `default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'`.
  - **Keeps nothing extra:** with `console.*` captured, send good, bad and oversized requests carrying `ZZPRIVATE` in the body, path and headers from address `203.0.113.9`. Neither string is in the captured output or the database files' bytes.
  - A token under 32 characters makes `createReceiver` throw.
- [ ] **Step 2:** Run it. Expected: FAIL, module not found.
- [ ] **Step 3: Implement.** Copy the capped body reader and the proxy-address rule from `cloud/server.ts` rather than importing them: the services stay separate. Compare the token in constant time. Rate limits live in memory, and addresses with nothing recent are dropped. The page has totals (copies, copies heard from in 14 days, tracks, copies per source and per booth version), then a table of the latest report per copy with the first 8 characters of its id. Escape every value. An internal error logs the route's name only.
- [ ] **Step 4: Package it.**
  - `Dockerfile`: `oven/bun:1.2.21`, copying only `usage/` and `src/lib/usageReport.ts`. The entrypoint does what the cloud's does (hand `/data` to `bun`, drop root), reading `BOOTH_USAGE_DATA`.
  - `fly.toml`: like the cloud's, with port 8788, 256 MB, mount `booth_usage_data`, `BOOTH_USAGE_BEHIND_FLY=1`, and **no `app` line**, with a comment saying why.
  - `server.ts` run directly reads `BOOTH_USAGE_DATA`, `BOOTH_USAGE_ADMIN_TOKEN`, `BOOTH_USAGE_BEHIND_FLY` and `PORT`.
  - `DEPLOY.md`: create the app, volume and token; deploy from the repo root with `fly deploy -a <app> -c usage/fly.toml --dockerfile usage/Dockerfile`; keep it to one machine; save the address as the GitHub secret `BOOTH_USAGE_URL`; open the page; query the database; remove one copy by id with `/v1/forget`. When the report's shape changes, deploy a receiver that accepts both the old and new `v` before releasing the app. Placeholders only.
- [ ] **Step 5:** Run the test, `bun run check:cloud`, and `docker build -f usage/Dockerfile .` if Docker is there (say so if not). Expected: all pass.
- [ ] **Step 6:** Commit: `feat(usage): a small receiver for the weekly reports (BOO-243)`.

---

### Task 5: The question

**Files:** Create `usage.svelte.ts`, `UsageQuestion.svelte`, `UsageReportModal.svelte`. Modify `src/lib/firstRun.ts`, `src/lib/server/library/firstRun.ts`, `ComingIn.svelte`, `DesktopShell.svelte`, `src/lib/dev/fakeServer.ts`, `src/lib/dev/firstRunStates.ts`. Extend `scripts/verify-first-run.ts`.

**Interfaces:**
- Consumes: `GET`/`POST /api/usage` and `UsageView` (Task 3).
- Produces:

```ts
// firstRun.ts: FirstRunView gains
askUsage: boolean; // never answered, and past the source question
// usage.svelte.ts
export const usage: {
  view: UsageView | null;
  answered: boolean;                        // answered in this window
  failed: boolean;                          // the last answer didn't save
  load(): Promise<void>;
  answer(yes: boolean): Promise<boolean>;   // false: not saved
};
// UsageQuestion.svelte props: { place: 'first-run' | 'browse' }
// UsageReportModal.svelte props: { onClose: () => void }
```

- [ ] **Step 1: Write the failing tests** in `verify-first-run.ts` (its settings map may now hold `BOOTH_USAGE_SHARE`):
  - `askUsage` is false at `question`, and true at `coming-in`, `done` and `existing` while there's no answer. It is false once the answer is `yes` or `no`.
  - `finishFirstRun` with no answer writes `no`. With `yes` saved it leaves `yes` (Review Focus 2). When it refuses because Continue is closed, it writes nothing.
- [ ] **Step 2:** Run it. Expected: FAIL on `askUsage`.
- [ ] **Step 3: Implement the rules.** The late order in Review Focus 2 (Continue lands first, then the yes) already works, since an answer always overwrites. Add that case to `verify-usage-sharing.ts`: a saved `no`, then `answer(true)`, gives `yes` with a new id.
- [ ] **Step 4: Build the question.** Exact copy:

> Help shape booth: send an anonymous summary of your library's numbers once a week. No names, titles or file paths, ever. **See exactly what's sent**
> [Yes] [No thanks]

  - Both buttons look the same and neither is pre-chosen. "See exactly what's sent" is a button that opens the modal.
  - In the first run it sits between the sources and the Continue bar. Once answered it becomes one quiet line, "Thanks. You can change this in Settings." after a yes or "Okay. Nothing will be sent." after a no, and stays until they continue.
  - In Browse (`isBrowse`, step `done`) it's a strip at the top of the list, styled like `FirstVisitNote`, with a × labelled "Dismiss" that counts as no. It goes as soon as it's answered. It stops Enter, Space and Tab from reaching the app's shortcuts, as that note does.
  - If the answer doesn't save, the question stays and says "Booth didn't answer. Try again."
  - The modal uses `Modal` titled "What booth sends". It loads afresh each time and shows `view.text` unchanged in a scrolling, selectable `<pre>`. Above it: "This is the next report, exactly as it would go out." When `sends` is false, add "This copy of booth never sends it."
- [ ] **Step 5: Galleries.** The fake server answers both `/api/usage` calls with a made-up report. Add two first-run states: "coming in: the question" and "coming in: answered".
- [ ] **Step 6: Look at it** on a scratch library on port 5197, with `BOOTH_SETTINGS_PATH` and every data path in a scratch folder: first run answered yes; first run continued without answering (nothing in Browse after); an `existing` library (strip shows, × removes it, still gone after a reload); the modal by keyboard alone, with Esc giving focus back. Stop only the server you started.
- [ ] **Step 7:** Run `verify-first-run`, `verify-usage-sharing` and `verify-cloud-feature`. Expected: all pass.
- [ ] **Step 8:** Commit: `feat(usage): ask once, at the end of the first run or in Browse (BOO-243)`.

---

### Task 6: Settings, the README and the docs

**Files:** Create `UsageSetting.svelte`. Modify `src/lib/components/hub/LibraryHub.svelte`, `README.md`, `docs/CONTEXT.md`, and `~/.booth-release-notes.md` (outside the repo).

**Interfaces:** Consumes `usage` and `UsageReportModal` (Task 5), `HubToggle`.

- [ ] **Step 1: The switch.** Under the cards in Settings, with no card of its own: `HubToggle` reading "Send anonymous usage numbers", with a "See what's sent" button beside it, outside the switch's own button. On means `choice === 'yes'`. If a change doesn't save, the switch goes back and a toast says "Booth didn't answer. Try again."
- [ ] **Step 2: README.** Replace "There are no accounts and nothing leaves your computer except Discogs API calls." with:

> There are no accounts. Nothing about your library leaves your computer except Discogs API calls and, only if you say yes, an anonymous weekly summary of its numbers: sizes, which kinds of source are connected, and how long slow jobs take. No names, titles or file paths, and Settings shows exactly what's sent.

- [ ] **Step 3: CONTEXT.md.** A short section: why our own receiver, the fixed shape shared by both ends, the week and the clock, who sends and why, what turning off does, `stick_sync` and `took_ms`, the settings keys, `BOOTH_USAGE_TEST_URL`, that the receiver's address must stay out of the repo, and that a new field means a new `v` with the receiver deployed first.
- [ ] **Step 4: Try the whole thing locally.** Run the receiver on port 8788 with a made-up token and a scratch folder, and booth on 5197 with `BOOTH_USAGE_TEST_URL=http://localhost:8788`. Switch on, set `BOOTH_USAGE_NEXT` in the scratch settings file to today, restart, and wait a minute. Expected: the stored body is identical to what "See what's sent" shows, and switching off empties the table. Stop both.
- [ ] **Step 5:** Add a release-note line naming BOO-243. Scan the commits for an address, a token or library data.
- [ ] **Step 6:** Commit: `feat(usage): a switch in Settings, and the README says what's sent (BOO-243)`.

---

## After the code: needs Luke

File these as one ticket. BOO-243 closes when the first real report arrives.

1. Create the Fly app and volume and set the admin token, following `usage/DEPLOY.md`.
2. Add the `BOOTH_USAGE_URL` secret to GitHub **before** the next version tag. Without it, that release asks the question but never sends.
3. After the release, say yes on a real copy and check that its first report shows up the next day.
