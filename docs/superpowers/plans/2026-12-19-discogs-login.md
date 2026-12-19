# Log In With Discogs Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Connecting Discogs is one "Log in with Discogs" button and an approval on discogs.com; pasting a personal token is gone.

**Architecture:** A pure module signs requests and swaps tokens; a login engine with injected fetch, clock, browser and storage owns the one login in progress. Thin routes expose it, and a client store polls it so the wait survives closing the window it started in. The app's key and secret are compiled into server code at build time.

**Tech Stack:** Bun, SvelteKit, Svelte 5. No new dependencies.

**Spec:** `docs/superpowers/specs/2026-12-18-discogs-login-design.md`

## Global Constraints

- The consumer key and secret are never committed, logged, sent to the page or present in client code. Tests use obviously fake values.
- Token auth is removed from the desktop completely: no field, instructions, picture or fallback. Booth Cloud keeps its own server-side token and behaves as before.
- The approval page opens in the default browser, never inside Booth's window.
- Only letters and digits reach the settings file as a token or secret.
- Copy says "log in", never "token", "key" or "OAuth". Curly apostrophes, as in the rest of the first run.
- Tests never reach the real Discogs and never touch `~/.booth`. Never add to or remove from a real Discogs collection while checking.
- Work on `main`. Stage files by name, never `git add -A`. Don't push. Run `bun check` before every commit.
- Run a script with `bun run verify scripts/<name>.ts`; it passes when it exits 0 with no `FAIL`.

## Before Task 3: needs Luke

Register a Discogs application (discogs.com → Settings → Developers), then put `DISCOGS_CONSUMER_KEY` and `DISCOGS_CONSUMER_SECRET` in the repo's `.env`. From Task 3 on, `bun dev` can't use Discogs without them. Before the next release, add both as GitHub repo secrets under the same names. Don't cut a release between Tasks 3 and 5: the server and the screens don't match until then.

## Review Focus

1. **The approval arrives twice** (browser reload, or a tab restored later): the first one connects, later ones show the same "connected" page and change nothing. Task 2.
2. **Log in pressed again while an older approval tab is still open:** approving the old tab doesn't connect or break the newer login. Task 2.
3. **Cancelled in Booth, then approved on Discogs anyway, even mid-swap:** nothing is saved. Task 2.
4. **An old pasted token sits in `.env` or the settings file:** it's never sent to Discogs, "Log in to Discogs again" shows, and after Disconnect it doesn't come back. Task 3.
5. **The window is closed, reloaded or backed out of while waiting:** the login still finishes, and reopening the screen shows where it stands. Task 5.

## Decisions the spec left open

- **Signing is OAuth's PLAINTEXT method**, sent only over HTTPS. Discogs accepts it and it needs no request canonicalising. This comes from memory of Discogs's docs (their site refuses automated reading), as do the GET for the request token, the 15-minute expiry and `?denied=<token>` on refusal. Task 6 checks them live.
- **The server opens the browser** with macOS `open`. The page only learns the address after a round trip, too late for some browsers to allow a pop-up, and the server is always on the same Mac. The waiting screen also links to it.
- **The return address uses the host the page was opened on**, over `http://`. SvelteKit's own origin says `https` in production, so it can't be used. A host that isn't loopback becomes `localhost` on the same port.
- **The page polls** once a second, only while waiting.
- **Status codes stay** `no_token` and `invalid_token` on the wire: Booth Cloud shares them. An old pasted token with no login reads as `invalid_token`.
- **"Replace key" becomes "Disconnect".** Switching accounts is Disconnect, then log in. Records already in Booth stay.

## Files

- Create under `src/lib/server/sources/discogs/`: `oauth.ts` (signing, token calls), `login.ts` (engine; no env), `credentials.ts` (what's saved, the app's key), `login_live.ts` (the engine with real parts).
- Create `src/routes/api/setup/discogs/login/+server.ts`, `src/routes/api/setup/discogs/callback/+server.ts`, `src/lib/stores/discogsLogin.svelte.ts`.
- Create `scripts/verify-discogs-login.ts`, `scripts/verify-discogs-credentials.ts`, `scripts/verify-discogs-secret.ts`.

---

### Task 1: Sign requests

**Files:** Create `oauth.ts`, `scripts/verify-discogs-login.ts`. Modify `client.ts`, `api.ts`, `cloud/discogs.ts`, `scripts/verify-cloud-discogs.ts`.

**Interfaces (produces):**

```ts
// oauth.ts
export interface Consumer { key: string; secret: string }
export interface Login { token: string; secret: string }
export function oauthHeader(c: Consumer, o?: { login?: Login; callback?: string; verifier?: string; now?: number; nonce?: string }): string;
export function requestToken(c: Consumer, callback: string, f?: typeof fetch): Promise<Login>;
export function accessToken(c: Consumer, request: Login, verifier: string, f?: typeof fetch): Promise<Login>;
export const authorizeUrl = (token: string): string; // https://www.discogs.com/oauth/authorize?oauth_token=…
// client.ts: replaces `token`; called for every request, since each needs a fresh nonce
createDiscogsClient(opts: { authorization: () => string; fetch?: typeof fetch; userAgent?: string })
```

- [ ] **Step 1: Failing tests** in `verify-discogs-login.ts`:

```ts
const C = { key: 'fake-key', secret: 'fake&secret' };
const h = oauthHeader(C, { login: { token: 'tok', secret: 'sec' }, now: 1_700_000_000_000, nonce: 'n1' });
assert(h === 'OAuth oauth_consumer_key="fake-key", oauth_nonce="n1", oauth_signature="fake%2526secret%26sec", oauth_signature_method="PLAINTEXT", oauth_timestamp="1700000000", oauth_version="1.0", oauth_token="tok"', h);
assert(oauthHeader(C, { nonce: 'n' }).includes('oauth_signature="fake%2526secret%26"'), 'no login: the signature ends in &');
assert(oauthHeader(C, { callback: 'http://localhost:4747/x' }).includes('oauth_callback="http%3A%2F%2Flocalhost%3A4747%2Fx"'), 'callback is encoded');
assert(oauthHeader(C) !== oauthHeader(C), 'a fresh nonce each time');
```

  Against a fake fetch: `requestToken` sends `GET https://api.discogs.com/oauth/request_token` and `accessToken` sends `POST https://api.discogs.com/oauth/access_token` with the verifier, both with Booth's user agent and a 30 s deadline; a form-encoded answer parses to `Login`; a 401 throws `DiscogsError` with status 401; an answer missing either value, or with anything but letters and digits (20 to 100 of them), throws.
- [ ] **Step 2: Run** `bun run verify scripts/verify-discogs-login.ts`. Expected: fails, no `oauth.ts`.
- [ ] **Step 3: Implement.** Encode with `encodeURIComponent` plus `!'()*`. In `client.ts` swap the header for `opts.authorization()`, reword the 401 message to `Discogs stopped accepting Booth’s login.`, and fix the doc comment. For this task only, `api.ts` passes `() => \`Discogs token=${token}\``, keeping behaviour; `cloud/discogs.ts` passes the same for good.
- [ ] **Step 4: Run** that script, `verify-cloud-discogs.ts` (its client now built with `authorization`) and `verify-cloud-safe-imports.ts`. Expected: all pass.
- [ ] **Step 5: Commit** `feat(discogs): sign requests with a Discogs login (BOO-339)`.

### Task 2: The login engine

**Files:** Create `login.ts`. Extend `scripts/verify-discogs-login.ts`.

**Interfaces (produces):**

```ts
export type LoginProblem = 'refused' | 'expired' | 'unreachable' | 'failed' | 'not_configured';
export type LoginStatus =
  | { state: 'idle' }
  | { state: 'waiting'; authorizeUrl: string }
  | { state: 'connected'; username: string }
  | { state: LoginProblem };
export type ReturnOutcome = 'connected' | 'refused' | 'stale' | 'unreachable' | 'failed';
export interface LoginDeps {
  consumer: () => Consumer | null;
  fetch: typeof fetch;
  open: (url: string) => void;
  save: (login: Login) => void;
  now: () => number;
}
export function createDiscogsLogin(d: LoginDeps): {
  start(callback: string): Promise<LoginStatus>;
  finish(params: URLSearchParams): Promise<ReturnOutcome>; // oauth_token + oauth_verifier, or denied
  cancel(): void;
  status(): LoginStatus;
};
/** http://<host>/api/setup/discogs/callback; a host that isn't localhost, 127.0.0.1 or [::1] becomes localhost. */
export function callbackUrl(host: string): string;
```

- [ ] **Step 1: Failing tests.** Fake Discogs hands out `REQ1`, `REQ2`… padded to 20 characters, and answers the identity call with `tester`.
  - start → `waiting`, browser opened once at the authorize address; finish with its verifier → `connected`, saved once, status `connected` with `tester`.
  - The same return again, and two returns at once: both `connected`, saved once, one swap sent.
  - start twice, then the first token's return → `stale`, status still `waiting` for the second, whose return connects.
  - cancel, then return → `stale`, nothing saved. Cancel while the swap is held open → nothing saved, status `idle`.
  - `denied=<token>` → `refused`. `denied` for an unknown token → `stale` and still `waiting`.
  - A return with the right token and no verifier → `refused`.
  - 15 minutes on → status `expired`; its return → `stale`.
  - Network down at start → `unreachable`; at the swap or the identity call → `unreachable`, nothing saved.
  - 401 at start or swap → `failed`. `save` throwing → `failed`.
  - No consumer → `not_configured`, nothing fetched or opened.
  - `callbackUrl('127.0.0.1:4748')`, `callbackUrl('localhost:5173')`, `callbackUrl('[::1]:4747')` keep their host; `callbackUrl('evil.example:4747')` → `http://localhost:4747/api/setup/discogs/callback`.
- [ ] **Step 2: Run.** Expected: fails, no `login.ts`.
- [ ] **Step 3: Implement.** One `attempt` object (request login, started at, the finishing promise). `finish` shares that promise between callers, gets the username with the new login before saving, and checks the attempt is still the current one right before `save`. Remember the last connected request token so a late reload answers `connected`. The username call goes through `createDiscogsClient`.
- [ ] **Step 4: Run.** Expected: pass.
- [ ] **Step 5: Commit** `feat(discogs): the login flow behind Log in with Discogs (BOO-339)`.

### Task 3: Switch the server over

**Files:** Create `credentials.ts`, `login_live.ts`, the two routes, `scripts/verify-discogs-credentials.ts`. Modify `api.ts`, `username.ts`, `src/routes/api/setup/discogs/+server.ts`, `src/routes/api/{first-run,library/hub}/+server.ts`, `src/hooks.server.ts`, `src/lib/server/library/hub.ts` and its two verify scripts (`discogsToken` → `discogs`), `vite.config.ts`, `.env.example`, `desktop/settings.env.example`.

**Interfaces (produces):**

```ts
// credentials.ts. Settings: DISCOGS_ACCESS_TOKEN, DISCOGS_ACCESS_SECRET
export function consumer(): Consumer | null;      // runtime env, else the value compiled in
export function savedLogin(): Login | null;       // null unless both are there
export function hasOldToken(): boolean;           // DISCOGS_TOKEN set and no saved login
export function saveLogin(l: Login): void;        // throws unless both are 20–100 letters and digits
export function forgetLogin(): void;
// login_live.ts
export const discogsLogin: ReturnType<typeof createDiscogsLogin>;
```

Routes:

| Request | Answer |
|---|---|
| `GET /api/setup/discogs` | as today: `ok` + username, `no_token`, `invalid_token` (refused, or `hasOldToken()`), `unreachable` |
| `DELETE /api/setup/discogs` | cancels any login, forgets it, `{ ok: true }` |
| `POST /api/setup/discogs/login` | `start(callbackUrl(url.host))`, the `LoginStatus` |
| `GET /api/setup/discogs/login` | `status()` |
| `DELETE /api/setup/discogs/login` | `cancel()`, `{ ok: true }` |
| `GET /api/setup/discogs/callback` | a small HTML page for the `ReturnOutcome` |

- [ ] **Step 1: Failing tests** in `verify-discogs-credentials.ts` (the preload gives it a throwaway settings file):
  - `saveLogin` writes both lines; a secret containing a newline, `=` or a space throws and leaves the file untouched.
  - With `DISCOGS_TOKEN` set: `hasOldToken()` is true, `savedLogin()` is null, and a `discogsFetch` throws `invalid_token` with status 401 before any fetch. With nothing set it throws `no_token`.
  - `saveLogin`, then `forgetLogin`: the file has all three keys empty, and after `loadSettingsFile()` with `process.env.DISCOGS_TOKEN` set again as `.env` would, `savedLogin()` is null and `hasOldToken()` is false.
  - With a login saved, `discogsFetch` sends an `OAuth ` header holding the saved token.
- [ ] **Step 2: Run.** Expected: fails, no `credentials.ts`.
- [ ] **Step 3: Implement.**
  - `saveLogin` also blanks `DISCOGS_TOKEN`. Both `saveLogin` and `forgetLogin` write the file, call `setEnv` and reset the cached username.
  - `consumer()` falls back to `import.meta.env.BOOTH_DISCOGS_KEY` / `BOOTH_DISCOGS_SECRET`, which `vite.config.ts` defines from `DISCOGS_CONSUMER_KEY` / `DISCOGS_CONSUMER_SECRET` (empty when `BOOTH_BUILD=cloud`). Only `credentials.ts` reads them.
  - `api.ts` keeps one client per login. Delete `identifyToken`, and the `POST` on `/api/setup/discogs`.
  - `login_live.ts` keeps the engine on `globalThis`, as the sync timer is, so a dev reload mid-login doesn't lose it. `open` is `spawn('open', [url])` with an ignored error handler, as `/api/reveal` does.
  - "Connected" everywhere (boot sync, first run, hub) means `savedLogin() !== null`.
  - The callback page is static per outcome with no values from the request in it, `Cache-Control: no-store` and `Referrer-Policy: no-referrer`:

    | Outcome | Heading | Line |
    |---|---|---|
    | connected | Booth is connected to Discogs | You can close this tab and go back to Booth. |
    | refused | Booth wasn’t connected | Discogs didn’t give Booth access. To try again, go back to Booth. |
    | stale | This login is out of date | Go back to Booth and log in again. |
    | unreachable | Booth couldn’t reach Discogs | Check your internet connection, then go back to Booth and try again. |
    | failed | Something went wrong | Go back to Booth and log in again. |

  - `.env.example`: replace the token with the two consumer lines and "Register your own app at https://www.discogs.com/settings/developers; released copies of Booth have these built in." `desktop/settings.env.example`: drop the Discogs block.
- [ ] **Step 4: Run** the new script, `verify-discogs-login.ts`, `verify-library-hub.ts`, `verify-hub-drop.ts`, `verify-first-run.ts`, `verify-settings.ts`. Expected: pass.
- [ ] **Step 5: Commit** `feat(discogs): Booth uses a Discogs login instead of a token (BOO-339)`.

### Task 4: Build the app's key into releases

**Files:** Modify `desktop/build.sh`, `packaging/build-mac.sh`, `.github/workflows/release.yml`. Create `scripts/verify-discogs-secret.ts`.

- [ ] **Step 1: Failing test.** Build with `DISCOGS_CONSUMER_KEY=fakekeyforbuildcheck` and `DISCOGS_CONSUMER_SECRET=fakesecretforbuildcheck` and scratch `BOOTH_*` paths (as `verify-build-inert.ts`): both values are somewhere in `build/server`, neither is anywhere in `build/client`. Both packaging scripts run with `CI=1` and no key exit non-zero before building and name the missing variable. Both build steps in the release workflow pass both secrets.
- [ ] **Step 2: Run.** Expected: fails on the packaging scripts.
- [ ] **Step 3: Implement.** At the top of both scripts, when `CI` is set, require both variables, so a release can't ship with a dead button. Off CI, warn and carry on. Add `${{ secrets.DISCOGS_CONSUMER_KEY }}` and `${{ secrets.DISCOGS_CONSUMER_SECRET }}` to the `env` of both build steps only.
- [ ] **Step 4: Run** it and `verify-build-inert.ts`. Expected: pass.
- [ ] **Step 5: Commit** `build: put the Discogs app key into releases from GitHub secrets (BOO-339)`.

### Task 5: The screens

**Files:** Create `src/lib/stores/discogsLogin.svelte.ts`. Rewrite `DiscogsConnect.svelte`. Modify `ConnectPicture.svelte` (drop `discogs-token` and its styles), `SourceModal.svelte`, `SourcesCard.svelte`, `DiscogsBlock.svelte`, `hub.svelte.ts`, `src/lib/dev/{fakeServer,firstRunStates,hubStates}.ts`, `src/lib/dev/{FirstRunFrame,FirstRunTry}.svelte`, the hub gallery frame, `scripts/verify-fake-server.ts`.

**Interfaces (produces):**

```ts
class DiscogsLoginStore {
  status: LoginStatus;          // type-only import from login.ts
  starting: boolean;
  start(): Promise<void>;
  cancel(): Promise<void>;
  resume(): Promise<void>;      // on mount: picks up a login that's waiting, otherwise shows idle
}
export const discogsLogin: DiscogsLoginStore;
// hub.svelte.ts
discogsUsername: string | null; // set by checkDiscogs
disconnectDiscogs(): Promise<void>;
```

- [ ] **Step 1: Failing tests** in `verify-fake-server.ts`. `discogs()` becomes: `POST /api/setup/discogs/login`, then `GET` until it isn't `waiting`, then the sync. The fake answers `waiting` at first and `connected` as `example_dj` 2 s later; `blocked` answers `unreachable` at once. `DELETE` while waiting goes back to `idle` and adds no source. The existing Discogs expectations hold once the helper waits those 2 s.
- [ ] **Step 2: Run.** Expected: fails.
- [ ] **Step 3: Implement the store.** It polls every second while `waiting`, also after the component is gone; one failed poll is ignored. On `connected` it posts the Discogs sync, clears `hub.discogsProblem`, sets the username, reloads the hub and calls `hub.sourcesChanged()` and `firstRun.load()`, exactly once per login. `DiscogsConnect` calls `resume()` on mount and `onConnected` when a login finishes while it's open.
- [ ] **Step 4: Implement the screens.** `DiscogsConnect` copy:

  | State | Words |
  |---|---|
  | Heading / lede | Connect your Discogs collection / Booth lets you browse and edit your Discogs collection alongside your local files. |
  | Idle | button **Log in with Discogs**; under it: Opens Discogs in your web browser, where you approve Booth. |
  | `invalid_token`, idle | heading **Log in to Discogs again**; Discogs isn’t accepting the login Booth has saved. Your library is still here; log in again to keep it in step. |
  | Waiting | **Approve Booth on Discogs, then come back here.** Links: *Open Discogs again* (the authorize address, new tab), *Cancel* |
  | Connected | Connected as **name**. Your collection is syncing now. |
  | refused | Discogs didn’t give Booth access. Log in again if you meant to approve it. |
  | expired | That took too long, so Discogs closed the request. Log in again. |
  | unreachable | Couldn’t reach Discogs. Check your internet connection and try again. |
  | failed | Discogs didn’t accept the login. Try again. |
  | not_configured | This copy of Booth can’t log in to Discogs. Download the latest version and try again. |

  A problem keeps the button beneath it. Settings, connected: "Connected as **name**. Booth keeps your library in step with your Discogs collection.", then **Disconnect** with "Records already in Booth stay." `SourcesCard`: small "log in again", button "Log in". `DiscogsBlock`: "Log in to Discogs again to search it".
- [ ] **Step 5: Swap the dev states.** First run: before, waiting, refused, took too long, offline, failed, connected. Drop the token driver from `FirstRunFrame` and `FirstRunState`; states use `press: ['Log in with Discogs']` and fixed answers. Hub: "Discogs stopped accepting the login". `FirstRunTry`: "Nothing here is real: logging in to Discogs finishes by itself."
- [ ] **Step 6: Run** `verify-fake-server.ts` and `bun check`, then look at every Discogs state in both galleries and the pretend first run in a browser, light on the real server: the galleries answer everything themselves. In the pretend run, press Back while waiting and come back; the screen still says waiting, then moves on.
- [ ] **Step 7: Commit** `feat(discogs): Log in with Discogs replaces pasting a token (BOO-339)`.

### Task 6: Docs and a real login

- [ ] **Step 1: Docs.** `docs/CONTEXT.md`: the overview line, the env block, "Connecting Discogs", the file tree, the setup snippet. Include why the server opens the browser and why the return address is built by hand. Also `packaging/README.txt`, the comments in `packaging/booth.command` and `desktop/src/main.ts`, the sandbox script's header, and the site's Connect Discogs step: "Click <b>Log in with Discogs</b> and approve booth in your browser. Your collection starts loading straight away."
- [ ] **Step 2: Nothing left behind.** `grep -rniE "personal access|discogs token|discogs-token|settings/developers" src desktop/src desktop/*.example packaging site scripts .env.example` finds only `.env.example`'s registration link and Booth Cloud's own token.
- [ ] **Step 3: Real login, with Luke**, in the sandbox app (`bun scripts/sandbox.ts build`, `reset fresh`, `open`). Luke signs in and approves. Check: approve connects and syncs; a search works; deny, and note what Discogs sends back; cancel; quit and reopen stays connected; revoking Booth on discogs.com brings up "Log in to Discogs again", and that button recovers; Disconnect. Fix any assumption from "Decisions" that turns out wrong, with a test.
- [ ] **Step 4: Commit**, add the release note ("Connecting Discogs is now a Log in with Discogs button: approve Booth in your browser and you’re done. If you connected with a token before, Booth asks you to log in once. (BOO-339)"), move BOO-339 to Done with a short comment, and update the First run + onboarding project status. If the GitHub secrets aren't in yet, file that as a ticket that blocks the next release.
