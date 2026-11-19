# Booth Cloud phone app and deploy (milestone 1, plan 3 of 3) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The phone app works against Booth Cloud: sign in with a passkey or by pairing from the Mac, browse and edit with the laptop closed, see when the library was last updated, find and add records on Discogs. The Mac gets a Booth Cloud panel to connect, pair phones and manage devices. Everything needed to deploy to Fly is written and checked locally. Nothing is deployed.

**Architecture:** The existing SvelteKit interface gets a second build target: `BOOTH_BUILD=cloud` builds a static single-page app (adapter-static, `index.html` fallback) into `cloud/public`, with a compile-time `CLOUD` flag that always mounts the mobile shell, installs a small fetch wrapper (sign-in on 401, "needs your Mac" on 409, "waiting for your Mac" on 503), shows a status line, listens to the cloud's event stream, and hides playback and desktop-only controls. Passkeys use `@simplewebauthn/server` and `@simplewebauthn/browser`. Discogs calls are refactored into a token-taking client the cloud can use. Fly deploy files (Dockerfile, fly.toml, a guarded deploy script, a runbook) are added and the image is built locally with Docker.

**Tech Stack:** SvelteKit 2 + Svelte 5, `@sveltejs/adapter-static`, `@simplewebauthn/server` and `@simplewebauthn/browser` (v13), `qrcode` (QR codes on the Mac), Bun, Docker (local build check only), Fly (files only).

**Spec:** `docs/superpowers/specs/2026-11-18-booth-cloud-phone-design.md` (sections 4, 5, 8). Plans 1 and 2 (`docs/superpowers/plans/2026-11-18-booth-cloud-desktop-groundwork.md`, `…-service-and-sync.md`) built everything this plan sits on; `cloud/README.md` and the "Booth Cloud" section of `docs/CONTEXT.md` describe the built system.

## Carried from plan 2's final review (must land here)

- The client-address and login-CSRF fixes landed in plan 2's fix wave; deploying behind Fly needs `BOOTH_CLOUD_BEHIND_FLY=1` (Task 7).
- Check the cloud's Content-Security-Policy against the real static build (Task 1).
- The throwaway-server recipe should also redirect the inbox and recordings folders, and `.env.example` should list `BOOTH_ARTWORK_PATH` (Task 8).
- Status line: name which side needs updating when the versions differ (Task 2), and surface skipped edits if cheap (optional).
- Edit validators may only add kinds or loosen fields (a tightened validator can wedge the Mac's pull on an old log entry): add this rule to CONTEXT (Task 8).
- Memory sizing and the snapshot cap for Fly (Task 7); measure snapshot cost on a copy of the real library and record it (Task 8).

## Decisions (rulings, recorded in the SDD ledger)

1. **The cloud build always uses the mobile shell**, on any screen size. Desktop-only features stay in the desktop app.
2. **One fetch wrapper in cloud mode** instead of editing every call site: 401 `signed_out` → sign-in screen; 409 `needs_mac` → toast "This needs your Mac."; 503 `waiting_for_mac` → a waiting screen. Controls that can only ever fail on the cloud (rename, cover upload, record, managed-file controls, sync/backup buttons, playback) are hidden with `{#if !CLOUD}`.
3. **Passkeys are bound to a device.** Registering adds a credential to the signed-in phone; signing in with it mints a fresh token for that same device (revoking the device revokes its passkeys). The relying party is pinned by `BOOTH_CLOUD_ORIGIN` in production (`https://<app>.fly.dev`); local development uses the request's origin.
4. **Discogs from the cloud uses its own token** (`BOOTH_CLOUD_DISCOGS_TOKEN`, a Fly secret). Adding or removing a record from the phone calls Discogs from the cloud, then logs a `discogs.changed` edit so the Mac runs a Discogs sync. Tests never call the real Discogs API: a fake fetch is injected.
5. **Nothing is deployed and nothing is pushed.** Task 7 builds the Docker image locally and runs it on a local port; `fly deploy` is left to Luke, with a runbook.

## Global Constraints

- Desktop behaviour with `BOOTH_BUILD` unset is unchanged: same adapter, same build output, same UI.
- The cloud server's import rule still holds (`scripts/verify-cloud-safe-imports.ts`): new modules the cloud imports must be cloud-safe and added to the list.
- **Never touch the real Discogs collection.** No test or manual check adds or removes a real Discogs record; Discogs is faked in tests, and manual checks use search/detail only (read-only) or a fake.
- Never touch `~/.booth/booth.db`, `~/.booth` settings, or the live dev server on :5173 for writes. Throwaway desktop servers use a `.backup` scratch copy and scratch `BOOTH_DB_PATH`, `BOOTH_BACKUP_PATH`, `BOOTH_SETTINGS_PATH`, `BOOTH_LIBRARY_PATH`, `BOOTH_ARTWORK_PATH`, `BOOTH_INBOX_PATH`, `BOOTH_RECORDINGS_PATH`, with `BOOTH_SYNC_INTERVAL_MINUTES=0`.
- UI checks use headless Chrome over raw CDP (see the "CDP harness" notes in each UI task), at 390×844 with `mobile: true`, against a local cloud on a scratch data dir. Clean up Chrome with `pkill -f "user-data-dir=<your scratch prefix>"` only.
- Secrets (setup secret, tokens, recovery codes, Discogs token, passkey challenges) never appear in logs or committed files.
- `bun check` and `bun run check:cloud` clean after every task; run only named verify scripts.
- Commits go straight to `main`, reference BOO-124 (or the ticket named), and end with a `Co-Authored-By:` trailer naming the model that did the work. Don't push. Don't run `fly deploy`.

## Review Focus

1. **A phone that's signed out mid-session** (token revoked or expired): the next request shows the sign-in screen, not a broken page. Pinned in Task 2.
2. **The cloud before the Mac's first snapshot**: the phone shows "Waiting for your Mac", not errors. Pinned in Task 2.
3. **A passkey ceremony replayed or from another origin**: refused. Pinned in Task 3.
4. **A Discogs failure from the cloud** (no token, rate limit, network): the phone gets a clear error and nothing is logged. Pinned in Task 6.
5. **The static build under the cloud's CSP**: no console violations on load and through the main flows. Pinned in Task 1 and Task 8.

---

### Task 1: The cloud build of the phone app

**Files:**
- Modify: `svelte.config.js` (adapter by `BOOTH_BUILD`), `vite.config.ts` (define the `CLOUD` flag), `package.json` (`build:cloud` script; `@sveltejs/adapter-static` devDependency)
- Create: `src/lib/cloudMode.ts`
- Modify: `src/routes/+page.svelte` (cloud mode always mounts the mobile shell and skips the Discogs setup probe)
- Modify: `cloud/server.ts` only if the CSP needs adjusting for the real build
- Modify: `.gitignore` (`cloud/public/`)
- Test: `scripts/verify-cloud-build.ts`

**Interfaces:**
- Produces: `export const CLOUD: boolean` from `src/lib/cloudMode.ts` (`import.meta.env.VITE_BOOTH_CLOUD === '1'`); `bun run build:cloud` writes `cloud/public/index.html` plus assets.

- [ ] **Step 1: Spike the static build.** Add `@sveltejs/adapter-static` (a version compatible with the installed `@sveltejs/kit` 2.x; check its peer range). In `svelte.config.js`:

```js
import adapterNode from '@sveltejs/adapter-node';
import adapterStatic from '@sveltejs/adapter-static';

const cloud = process.env.BOOTH_BUILD === 'cloud';

/** @type {import('@sveltejs/kit').Config} */
const config = {
	compilerOptions: { runes: ({ filename }) => (filename.split(/[/\\]/).includes('node_modules') ? undefined : true) },
	kit: {
		// adapter-node output is run under Bun (`bun start`), not Node: the DB
		// layer imports bun:sqlite, which only the Bun runtime provides.
		// BOOTH_BUILD=cloud builds the phone app as a static single-page app
		// for Booth Cloud to serve (cloud/public); the API routes aren't part of it.
		adapter: cloud
			? adapterStatic({ pages: 'cloud/public', assets: 'cloud/public', fallback: 'index.html', strict: false })
			: adapterNode(),
	},
};
export default config;
```

(Keep the existing `runes` comment and formatting.) In `vite.config.ts`, add `define: { 'import.meta.env.VITE_BOOTH_CLOUD': JSON.stringify(process.env.BOOTH_BUILD === 'cloud' ? '1' : '') }` alongside the existing config. Add `"build:cloud": "BOOTH_BUILD=cloud bunx --bun vite build"`. Run it. If adapter-static refuses because of server routes, read its error, and resolve within adapter-static's options (`strict: false`, `prerender` settings) — report what you found. If it can't be made to work, stop and report BLOCKED with the error.

- [ ] **Step 2: The cloud flag and shell choice.** `src/lib/cloudMode.ts`:

```ts
/**
 * True in the phone app Booth Cloud serves (BOOTH_BUILD=cloud). Compile-time,
 * so the desktop build carries none of the cloud-only paths.
 */
export const CLOUD: boolean = import.meta.env.VITE_BOOTH_CLOUD === '1';
```

In `src/routes/+page.svelte`: when `CLOUD`, `isMobile` is always true (ignore the media query) and the `/api/setup/discogs` probe is skipped.

- [ ] **Step 3: Test the build and the CSP.** `scripts/verify-cloud-build.ts`: runs `bun run build:cloud` (via `Bun.spawn`), asserts `cloud/public/index.html` exists and references built assets; starts `createCloud` in-process with `publicDir: cloud/public` and a scratch data dir; fetches `/` and a deep link (`/pair`) and asserts both return the index with the CSP header; extracts every inline `<script>` in the built index.html and asserts its sha256 is in the CSP's `script-src` (the cloud computes these; this checks they match the real build). Also asserts the desktop build config is unchanged when `BOOTH_BUILD` is unset (import `svelte.config.js` with the env var unset and check the adapter name is adapter-node's).

- [ ] **Step 4: Load the real build in headless Chrome** (CDP harness: launch `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome --headless=new --remote-debugging-port=<port> --user-data-dir=<scratch>/chrome`, read `http://127.0.0.1:<port>/json`, pick the `type === 'page'` target, drive `Page.navigate`, `Runtime.evaluate`, `Emulation.setDeviceMetricsOverride` (390×844, mobile), `Log.enable`/`Runtime.consoleAPICalled` and `Log.entryAdded` to capture CSP violations, `Page.captureScreenshot`; close the socket and `process.exit()` explicitly; keep the script in the scratch dir). Serve the cloud on a local port (`bun cloud/server.ts` with `BOOTH_CLOUD_DATA` and `BOOTH_CLOUD_PUBLIC` set; any ≥32-char setup secret). Load `/`: expect the sign-in path to be reached (401 from status) once Task 2 exists — for now just no CSP violations and the app shell script ran. Record the console output in the report.

- [ ] **Step 5: Verify and commit.** `bun verify scripts/verify-cloud-build.ts`, `bun check`, `bun run check:cloud`, and `bun run build` (the desktop build still succeeds). Commit: `feat(cloud): the phone app builds as a static app for Booth Cloud (BOO-124)`.

---

### Task 2: The phone app in cloud mode

**Files:**
- Create: `src/lib/cloud/session.svelte.ts` (state: `signedOut`, `waiting`, `status`), `src/lib/cloud/fetch.ts` (`installCloudFetch()`), `src/lib/cloud/events.ts` (event-stream subscription)
- Create: `src/lib/components/cloud/SignIn.svelte`, `src/lib/components/cloud/Pair.svelte`, `src/lib/components/cloud/Waiting.svelte`, `src/lib/components/cloud/StatusLine.svelte`
- Modify: `src/routes/+page.svelte` (cloud gate), `src/lib/components/MobileShell.svelte` (status line; hide player and desktop-only controls), components that show desktop-only controls or play buttons (find them: rename/name editing, cover upload, record, takeover/managed controls, sources sync and backup buttons, playback)
- Test: `scripts/verify-cloud-ui.ts` (CDP-driven, against a local cloud) — or a scratch-dir CDP script whose run is recorded in the report if a committed CDP test is impractical; prefer committed, kept dependency-free (Bun's WebSocket), skipped with a clear message if Chrome isn't installed

**Behaviour:**
1. On load in cloud mode: if the path is `/pair`, show `Pair`. Otherwise `GET /api/cloud/v1/status`: 401 → `SignIn`; 200 → the app with `StatusLine`.
2. `installCloudFetch()` (installed once, cloud mode only) wraps `window.fetch`: a 401 with `{ error: 'signed_out' }` sets `signedOut` (the gate swaps to `SignIn`); a 409 with `{ error: 'needs_mac' }` shows the toast "This needs your Mac."; a 503 with `{ error: 'waiting_for_mac' }` sets `waiting` (the gate shows `Waiting`: "Waiting for your Mac to send your library. Open Booth on your Mac and connect it to Booth Cloud."). The wrapper returns the response unchanged so existing code keeps working.
3. `Pair`: reads the code from `location.hash`, `POST /api/cloud/v1/pair/claim` with `{ code, deviceName }` (a readable guess from the user agent, e.g. "iPhone"), then offers "Save a passkey for next time" (Task 4 wires it; until then a button that continues), then `history.replaceState` to `/` and loads the app. An invalid or expired code shows "That code has expired. Make a new one on your Mac." with nothing else.
4. `StatusLine` (top of the mobile shell): "Updated from your Mac 2 minutes ago" from `snapshotAt` (relative time, refreshed every 30 s), plus " · 3 edits waiting for your Mac" when `waitingForMac > 0`. Fetched on load, on each event, and every 60 s.
5. Events: `new EventSource('/api/cloud/v1/events')`; on `change`, refresh the status and reload what's on screen (use the explorer controller's reload hooks — `reloadAfterSync` and whatever reloads an open detail/playlist; read `src/lib/stores/explorerController.svelte.ts`). Reconnect with backoff on error; stop when signed out.
6. Hidden in cloud mode: the player and player bar, play buttons, rename/name editing, cover upload, record, managed/takeover/handover controls, sync and backup buttons, Music.app/rekordbox/folder setup. Everything else (stars, notes, tempo tap, vetting, genres, playlists, gigs, crates, needs-attention decisions, search, scanner) stays.

**Steps:** write the CDP check first against the behaviours above (it fails: no cloud UI yet), implement, make it pass. The check runs a local cloud with a scratch data dir: (a) no token → sign-in screen; (b) pair via a code created with the desktop token (`POST /api/cloud/v1/pair` with bearer) by navigating to `/pair#<code>` → app loads, cookie set, but before a snapshot the waiting screen shows; (c) upload a snapshot of a fixture library (reuse the e2e script's snapshot approach) → library list renders, status line shows "Updated from your Mac"; (d) star a track in the UI → the cloud's log has a phone edit; (e) post an edit as the "Mac" (raw desktop edit) → the event stream makes the UI show it without a reload; (f) revoke the phone's device with the desktop token → the next action shows the sign-in screen; (g) no play buttons or player bar visible; (h) no CSP violations in the console throughout. Take screenshots of (a), (c) and the status line for the report.

Commit: `feat(cloud): the phone app signs in, pairs, waits for the Mac and stays live (BOO-124)`.

---

### Task 3: Passkeys on the cloud

**Files:**
- Modify: `package.json` (`@simplewebauthn/server` dependency)
- Modify: `cloud/store.ts` (passkey table and methods), `cloud/server.ts` (four endpoints)
- Test: `scripts/verify-cloud-passkeys.ts`

**Interfaces:**
- Store: `addPasskey(deviceId, cred: { id: string; publicKey: Uint8Array; counter: number; transports?: string[] })`, `passkeyById(id): { deviceId; publicKey; counter; transports } | null` (null if its device is revoked), `updatePasskeyCounter(id, counter)`, `mintToken(deviceId): string | null` (a new token for an existing, unrevoked device).
- Endpoints:
  - `POST /api/cloud/v1/passkey/register/options` (signed-in phone) → registration options (rpName "Booth", rpID from the origin, user = the device id, excludeCredentials = the device's existing passkeys, residentKey "required", userVerification "preferred"). The challenge is kept in memory for 5 minutes, keyed by device.
  - `POST /api/cloud/v1/passkey/register/verify` (signed-in phone, same device) → verifies and stores the credential.
  - `POST /api/cloud/v1/passkey/login/options` (no auth; rate-limited like pair/claim; cross-site check) → authentication options (empty allowCredentials: discoverable credentials), challenge kept 5 minutes keyed by a random id returned to the client.
  - `POST /api/cloud/v1/passkey/login/verify` (no auth; rate-limited; cross-site check) → verifies against the stored credential and counter, updates the counter, mints a token for its device, sets the same HttpOnly cookie as pair/claim (token in the body only when `returnToken: true`).
- Origin and RP ID: `BOOTH_CLOUD_ORIGIN` when set (rpID = its hostname, expectedOrigin = it exactly); otherwise the request's origin (development). Passed into `createCloud` as an option.

- [ ] Write the failing test first. It drives the ceremonies with a software authenticator: generate a P-256 key with `crypto.subtle`, build `clientDataJSON` and `authenticatorData` and a `none`-attestation `attestationObject` (CBOR) by hand, sign assertions with the key. Keep the helper in the test file (or `scripts/fake-authenticator.ts`), no new dependencies. Assert: register then login works and sets the cookie; a replayed assertion (same signature/counter) is refused; a wrong origin in clientDataJSON is refused; an expired or reused challenge is refused; a passkey of a revoked device can't sign in; login endpoints are rate-limited and cross-site-checked; nothing logs challenges or tokens.
- [ ] Implement with `@simplewebauthn/server` (`generateRegistrationOptions`, `verifyRegistrationResponse`, `generateAuthenticationOptions`, `verifyAuthenticationResponse`). Store public keys as BLOBs.
- [ ] Add the new endpoints to cloud/README.md's endpoint list. Verify: the new script, `verify-cloud-server.ts`, `verify-cloud-store.ts`, `check:cloud`. Commit: `feat(cloud): passkeys for phones (BOO-124)`.

---

### Task 4: Passkeys in the phone app

**Files:**
- Modify: `package.json` (`@simplewebauthn/browser`)
- Modify: `src/lib/components/cloud/SignIn.svelte`, `src/lib/components/cloud/Pair.svelte`
- Create: `src/lib/cloud/passkeys.ts` (thin wrappers: `savePasskey()`, `signInWithPasskey()`)

**Behaviour:** after pairing, "Save a passkey for next time" runs the registration ceremony (`startRegistration`) and says "Saved. Next time, sign in with your passkey." or, if the browser can't, "This browser can't save a passkey; you can pair again from your Mac." Sign-in shows "Sign in with your passkey" (`startAuthentication`); on success the app loads. On failure: "That didn't work. Try again, or pair this phone from Booth on your Mac." Both screens always show the pairing fallback text: "On your Mac: Booth → Sources → Booth Cloud → Add a phone."

**Verification:** headless Chrome supports a virtual authenticator over CDP (`WebAuthn.enable`, `WebAuthn.addVirtualAuthenticator` with `protocol: 'ctap2'`, `hasResidentKey: true`, `hasUserVerification: true`, `isUserVerified: true`). Extend the Task 2 CDP check: pair → save passkey → clear cookies → sign in with the passkey → app loads. Screenshots for the report. Commit: `feat(cloud): save and use a passkey on the phone (BOO-124)`.

---

### Task 5: The Mac's Booth Cloud panel

**Files:**
- Modify: `package.json` (`qrcode` dependency and its types if separate)
- Create: `src/lib/components/CloudPanel.svelte`
- Create: `src/routes/api/cloud/devices/+server.ts` (GET → the cloud's device list; DELETE `?id=` → revoke, both with the desktop token)
- Modify: the Sources panel component that hosts the other source panels (find where `BackupPanel`/`FolderSourcesPanel` mount) to add a "Booth Cloud" section; hidden in cloud mode
- Modify: `src/routes/api/cloud/status/+server.ts` only if the panel needs a field it lacks

**Behaviour:**
- Not connected: "Booth Cloud lets you use your library from your phone while this Mac is closed." A form: address (`https://…`), setup secret, Connect. On success, show the recovery codes once, grouped `XXXX-XXXX-XXXX-XXXX`, with "Keep these somewhere safe. Each one gets you back in if you lose this Mac." and a "I've saved them" button that hides them. If connect returns a warning (settings couldn't be saved), show it.
- Connected: the address; "Last synced 10 seconds ago" (from the desktop status), "3 edits waiting to send" when the outbox isn't empty, the last error in plain words when set (including "Booth Cloud needs updating" vs "Booth needs updating" — name the side that's behind, using the migrations both report); "Last snapshot: 2 minutes ago".
- "Add a phone": calls `POST /api/cloud/pair`, shows a QR code of `pairUrl` (SVG via `qrcode`'s `toString(…, { type: 'svg' })`), the code in text, and "Scan this with your phone's camera within 5 minutes." with a countdown; a new code replaces the old.
- Devices: list from `/api/cloud/devices` (name, phone or Mac, last seen); "Remove" on phones (confirm inline, no `confirm()` dialogs), not on this Mac.
- Disconnect: inline confirm; clears the connection (the outbox is kept).

**Verification:** CDP check at `--window-size=1400,900` against a throwaway desktop server (scratch recipe from the Global Constraints, port 5197) and a local cloud: connect → codes shown once → status updates → Add a phone shows a QR whose decoded text is the pair URL (decode by reading the `pairUrl` the panel requested; checking the SVG renders is enough) → device list shows the Mac and, after claiming the code with a fetch, the phone → remove the phone → gone. Stop servers by PID. Commit: `feat(cloud): Booth Cloud panel on the Mac: connect, add a phone, devices (BOO-124)`.

---

### Task 6: Discogs from the cloud

**Files:**
- Create: `src/lib/server/sources/discogs/client.ts` (cloud-safe: `createDiscogsClient({ token, fetch?, userAgent })` with `get(path)`, `post(path, body)`, `del(path)`, `rateRemaining()`, the 30-second timeout, `DiscogsError`)
- Modify: `src/lib/server/sources/discogs/api.ts` (keeps its exports; delegates to a client built from `env.DISCOGS_TOKEN`)
- Create: `src/lib/server/api/discogs.ts` (cloud-safe shared handlers: `discogsSearch(client, url)`, `discogsRelease(client, id)`, `discogsReleaseMedia(client, id)` — moved from the desktop routes, which then delegate the way the read routes do)
- Create: `cloud/discogs.ts` (add/remove from the cloud: username via `/oauth/identity` cached; add → POST to the collection folder; remove → find the instance id in the cloud's library copy the same way the desktop route does, then DELETE; both then log a `discogs.changed` edit from the phone's device)
- Modify: `cloud/server.ts` (route `/api/discogs/search`, `/api/discogs/releases/:id`, `/api/sources/discogs/releases/:id/media`, `/api/discogs/collection/add`, `/api/discogs/collection/remove` to the above; take them out of the needs-Mac list; Discogs token from `BOOTH_CLOUD_DISCOGS_TOKEN` via a `createCloud` option, a fake fetch injectable for tests)
- Modify: `scripts/verify-cloud-safe-imports.ts` (add the new cloud-safe modules)
- Test: `scripts/verify-cloud-discogs.ts`

**Behaviour:** the phone's Search tab, scanner and add/remove work against the cloud with the same request and response shapes as the desktop routes (read them side by side). With no Discogs token configured, these answer 409 `{ error: 'needs_mac', message: 'Discogs isn't set up on Booth Cloud yet.' }`. Discogs errors pass through with the desktop's status codes and shapes; a rate limit answers 429 with Retry-After. After a successful add or remove, the cloud logs `{ type: 'discogs.changed', discogsReleaseId, change }` with the phone's origin, so the Mac's next pull runs a Discogs sync; nothing is logged when Discogs fails.

**Tests:** inject a fake fetch that records requests and answers canned Discogs JSON. Assert request paths, auth header and user agent; response shapes against the desktop route output for the same canned data (run the desktop shared handler and the cloud route against the same fake); 409 without a token; error pass-through; `discogs.changed` logged only on success; the desktop routes still answer as before (re-run `verify-api-reads.ts` and any Discogs verify scripts that exist: `ls scripts | grep -i discogs`). **Never call the real Discogs API.**

Commit: `feat(cloud): Discogs search and add/remove from the phone (BOO-124)`.

---

### Task 7: Fly deploy files, built and run locally

**Files:**
- Create: `Dockerfile`, `.dockerignore`, `fly.toml`, `scripts/deploy-cloud.sh`, `cloud/DEPLOY.md`

**Dockerfile** (single stage is fine; pin the Bun image to the version in use, `bun --version` → currently 1.2.21):

```dockerfile
FROM oven/bun:1.2.21
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile
COPY . .
# The cloud imports shared modules through $lib, which resolves via the
# tsconfig SvelteKit generates; the phone app is built into cloud/public.
RUN bunx svelte-kit sync && bun run build:cloud && bun run check:cloud
ENV BOOTH_CLOUD_DATA=/data PORT=8787 BOOTH_CLOUD_BEHIND_FLY=1
EXPOSE 8787
CMD ["bun", "cloud/server.ts"]
```

Check the lockfile name (`bun.lock` or `bun.lockb`) and adjust. `.dockerignore`: `node_modules`, `.svelte-kit`, `build`, `cloud-data`, `cloud/public`, `.superpowers`, `.git`, `*.db`, `.env*`, `.booth-settings.env`, recordings and any local data folders.

**fly.toml:**

```toml
# Booth Cloud on Fly. See cloud/DEPLOY.md. The app name and region are Luke's to choose.
app = "booth-cloud-CHANGE-ME"
primary_region = "CHANGE-ME"   # e.g. "lhr", "ewr", "sjc": pick the one nearest you

[build]

[env]
  BOOTH_CLOUD_DATA = "/data"
  BOOTH_CLOUD_BEHIND_FLY = "1"
  PORT = "8787"

[[mounts]]
  source = "booth_cloud_data"
  destination = "/data"

[http_service]
  internal_port = 8787
  force_https = true
  auto_stop_machines = "stop"
  auto_start_machines = true
  min_machines_running = 0

[[vm]]
  memory = "1gb"
  cpu_kind = "shared"
  cpus = 1
```

Size `memory` against the real database: a snapshot holds the compressed upload and the decompressed copy in memory at once. Measure the real library's gzip size and record the reasoning in DEPLOY.md (≈ 44 MB database today → 1 GB is ample).

**scripts/deploy-cloud.sh:** refuses unless on `main` with a clean tree; prints HEAD and the latest migration; runs `bun run check:cloud` and the cloud verify scripts (named, one at a time); then prints the `fly deploy` command for Luke to run (it does not run it itself unless passed `--deploy`, and even then asks for a typed confirmation). It reminds: deploy the cloud from the same commit the desktop app runs, or snapshots are refused until they match.

**cloud/DEPLOY.md** (runbook, plain steps): install flyctl and log in; `fly launch --no-deploy --copy-config` (or `fly apps create`); `fly volumes create booth_cloud_data --size 1 --region <region>`; `fly secrets set BOOTH_CLOUD_SETUP_SECRET=<32+ random chars> BOOTH_CLOUD_ORIGIN=https://<app>.fly.dev BOOTH_CLOUD_DISCOGS_TOKEN=<token>`; `scripts/deploy-cloud.sh --deploy`; connect from Booth on the Mac (Sources → Booth Cloud) with the address and setup secret; save the recovery codes; then `fly secrets unset BOOTH_CLOUD_SETUP_SECRET` (setup is one-time); add a phone. Costs (≈ $2–4/month). How to update (deploy again from the commit the Mac runs). How to back up the volume (Fly's daily snapshots; the Mac is the source of truth anyway).

- [ ] **Local check:** `docker build -t booth-cloud-local .`; run it with a scratch volume and a test setup secret on a local port (`docker run --rm -p 8788:8787 -v <scratch>:/data -e BOOTH_CLOUD_SETUP_SECRET=<32+ chars> -e BOOTH_CLOUD_BEHIND_FLY=0 booth-cloud-local`); `curl` the status (401), the index (200 with CSP), setup with the secret (200), then stop the container. Record outputs (secrets redacted). Remove the image afterwards (`docker rmi booth-cloud-local`). If Docker isn't running, start it is NOT allowed without Luke — report that the check was skipped and why.
- [ ] Commit: `chore(cloud): Fly deploy files, checked with a local Docker build (BOO-124)`.

---

### Task 8: End-to-end on the phone, measurements, and docs

**Files:**
- Modify: `docs/CONTEXT.md`, `cloud/README.md`, `.env.example`, `docs/superpowers/specs/2026-11-18-booth-cloud-phone-design.md` (only to record decisions that changed)

- [ ] **Phone run-through** (CDP at 390×844 against a throwaway desktop on 5197 connected to a local cloud built with `build:cloud`, all on scratch copies per the Global Constraints): pair from the Mac panel's code, save a passkey (virtual authenticator), star a track, write a note, add a track to a gig crate, settle a "keep both" finding if one exists in the scratch copy, search Discogs (read-only: with a fake or no Discogs token, expect the friendly 409 message; never add/remove for real); then on the desktop confirm all of these landed (and the history log has origin "phone"), make a desktop edit and watch it appear on the phone without a reload; revoke the phone from the Mac panel and confirm the phone shows the sign-in screen. Capture the console (no CSP violations) and screenshots of each screen. Stop all servers by PID; clean up Chrome by its user-data-dir.
- [ ] **Measure snapshot cost** on a `.backup` copy of the real library: time `VACUUM INTO` and the async gzip, and the gzipped size; record in CONTEXT.md with what it means for the 60 s pacing.
- [ ] **Docs:** CONTEXT.md — the cloud build target and the `CLOUD` flag; the fetch wrapper; passkeys bound to devices and `BOOTH_CLOUD_ORIGIN`; Discogs from the cloud; deploy files; the rule that edit validators may only add kinds or loosen fields; the full throwaway-server recipe (with `BOOTH_ARTWORK_PATH`, `BOOTH_INBOX_PATH`, `BOOTH_RECORDINGS_PATH`); the snapshot measurement. `.env.example`: `BOOTH_ARTWORK_PATH`. cloud/README.md: new endpoints and env vars (`BOOTH_CLOUD_ORIGIN`, `BOOTH_CLOUD_DISCOGS_TOKEN`, `BOOTH_CLOUD_PUBLIC`, `BOOTH_CLOUD_BEHIND_FLY`).
- [ ] Verify: every verify script this plan added, plus `verify-cloud-e2e`, `verify-cloud-safe-imports`, `bun check`, `check:cloud`, `bun run build`, `bun run build:cloud`. Commit: `docs(cloud): phone run-through, snapshot cost, and Booth Cloud in CONTEXT (BOO-124)`.
