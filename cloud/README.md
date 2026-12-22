# Booth Cloud

A small always-on server that lets the phone use Booth while the Mac is asleep
or away. It holds a copy of the library (the latest snapshot the Mac sent, with
edits made since applied on top) and a log of edits. The phone reads and edits
against it at the same `/api/...` paths it uses on the Mac; the Mac syncs with
it every ten seconds while awake: it sends its own edits, pulls the phone's and
applies them, and sends a fresh snapshot and any new cover art when something
changed.

The cloud has no music files and never touches the library's files. It never
runs a library sync, an analysis or a file operation, and anything that needs
those answers `409 needs_mac`. The Mac is the source of truth: every snapshot
replaces the cloud's copy, and edits logged after what the snapshot covered are
applied again on top.

Plain Bun (`Bun.serve`, `bun:sqlite`), no framework.

## Running it locally

The quickest way, against a throwaway data directory and a random setup secret:

```bash
bun scripts/cloud-dev.ts
```

It listens on :8787, serves the phone app at `/` (build it first with
`bun run build:cloud`, which writes `cloud/public`), prints the data directory
and the setup secret, and prints the commands to connect a desktop server, get
a pairing code and claim it. Point it only at a throwaway desktop server, never
the one on :5173 or your real `~/.booth`:

```bash
sqlite3 ~/.booth/booth.db ".backup <scratch>/booth.db"   # never cp: the database is in WAL mode
BOOTH_DB_PATH=<scratch>/booth.db \
BOOTH_SETTINGS_PATH=<scratch>/settings.env \
BOOTH_BACKUP_PATH=<scratch>/backups \
BOOTH_LIBRARY_PATH=<scratch>/library \
BOOTH_ARTWORK_PATH=<scratch>/artwork \
BOOTH_INBOX_PATH=<scratch>/inbox \
BOOTH_RECORDINGS_PATH=<scratch>/recordings \
BOOTH_KEPT_ORIGINALS_PATH=<scratch>/kept \
BOOTH_SYNC_INTERVAL_MINUTES=0 \
BOOTH_VITE_CACHE_DIR=<scratch>/vite \
bunx --bun vite dev --port 5197
```

`BOOTH_VITE_CACHE_DIR` gives this second Vite its own dependency cache, so it
can't re-optimise the one `bun dev` on :5173 uses and reload it. Every path there is somewhere the server writes. The scratch settings file
keeps connecting from writing your real one; the scratch artwork folder keeps
cover uploads and fetched art out of `~/.booth/artwork` (copy the real folder
in first if you want covers to go up); the inbox, recordings and kept-originals
folders keep the drop folder, rips and hand-overs out of your real ones. Add
`BOOTH_NO_SYNC=1` to skip the boot sync too, so the copy never calls Discogs or
reads Music.app's export. Vite listens on `[::1]` only: open
`http://[::1]:5197`. Stop both servers by their own process ids.

Leave `BOOTH_CLOUD_DISCOGS_TOKEN` unset when trying it by hand: Discogs search
then answers "This needs your Mac." on the phone. With a token, adds and removes
change that account's real collection.

On the phone (or in a browser at phone width), open the address the Mac's
panel shows: Sources → Local → Booth Cloud → Add a phone gives a QR code for
`<cloud>/pair#<code>`. Passkeys need a secure context and a hostname, so use
`http://localhost:8787`, not `127.0.0.1`.

Or run the server directly:

```bash
BOOTH_CLOUD_DATA=/path/to/data \
BOOTH_CLOUD_SETUP_SECRET=<at least 32 characters> \
PORT=8787 \
bun cloud/server.ts
```

- `BOOTH_CLOUD_DATA`: where its databases and the uploaded art live (default `./cloud-data`, git-ignored).
- `BOOTH_CLOUD_SETUP_SECRET`: needed once, by the Mac, to claim a fresh server. Without it, setup is refused. Shorter than 32 characters and the server won't start.
- `PORT`: default 8787.
- `BOOTH_CLOUD_PUBLIC`: the folder of phone pages to serve at `/` (default `cloud/public`, which `bun run build:cloud` writes; the Docker image builds it).
- `BOOTH_CLOUD_BEHIND_FLY=1`: only when it runs behind Fly's proxy. Then the rate limiter counts attempts by the `Fly-Client-IP` header, which Fly sets; otherwise by the connection's own address, since any client can send that header. `X-Forwarded-For` is never trusted.
- `BOOTH_CLOUD_ORIGIN`: the public address, e.g. `https://booth.example`. Passkeys are bound to its hostname and accepted only from it exactly; behind Fly (`BOOTH_CLOUD_BEHIND_FLY=1`) the server refuses to start without it. Without it, each request's own origin is used (with `X-Forwarded-Proto` counting only behind Fly). A value with a path refuses to start.
- `BOOTH_CLOUD_B2_ENDPOINT`, `BOOTH_CLOUD_B2_REGION`, `BOOTH_CLOUD_B2_BUCKET`, `BOOTH_CLOUD_B2_KEY_ID`, `BOOTH_CLOUD_B2_APP_KEY`: the private bucket cloud backup stores into (Backblaze B2's S3-compatible endpoint, e.g. `https://s3.us-west-004.backblazeb2.com`). All five or none: without them every `/backup/*` route answers 503 `{ error: 'no_storage' }` and everything else works as before. Never logged.
- `BOOTH_CLOUD_DISCOGS_TOKEN`: a Discogs personal access token, so the phone can search Discogs, open a release's Discogs detail, photos and videos, and add or remove records without the Mac. Adds and removes go straight to Discogs and are logged as a `discogs.changed` edit, so the Mac runs a Discogs sync on its next pull and the change reaches the cloud's copy with the next snapshot (until then the phone's "in your collection" mark reverts on a reload). Without it, every Discogs route answers 409 `needs_mac`; on the phone, searching or adding says "This needs your Mac." and a release's photos and videos (loaded in the background) say quietly that they aren't available. Never logged.

- `BOOTH_CLOUD_USAGE_TOKEN`: at least 32 characters. Turns on taking anonymous usage numbers, and opens the page that shows them (see "Usage numbers" below). Without it, everything under `/usage` is a 404.
- `BOOTH_CLOUD_LINEAR_KEY`, `BOOTH_CLOUD_LINEAR_TEAM`, `BOOTH_CLOUD_LINEAR_LABEL`: a Linear API key, and the ids of the team and label its tickets get. All three turn on taking feedback (see "Feedback" below); without them everything under `/feedback` is a 404. Never logged.

Deploying it to Fly: see [DEPLOY.md](DEPLOY.md).

Type-check it with `bun run check:cloud` (`bun check` doesn't cover `cloud/`).
Its tests run it in-process, with no ports: `bun verify scripts/verify-cloud-server.ts`,
`verify-cloud-store`, `verify-cloud-library`, `verify-cloud-sync`, `verify-cloud-e2e`;
`verify-cloud-main` starts `bun cloud/server.ts` itself to check the origin guard.
The phone app against it, in headless Chrome (builds the cloud app first; skips
without Chrome): `bun verify scripts/verify-cloud-ui.ts`.

## Signing in

There is one account per server. Every device has its own token, sent as
`Authorization: Bearer <token>` or the `booth_token` cookie. Tokens are stored
only as SHA-256 hashes.

1. **The Mac claims the server** with the setup secret (`POST /api/cloud/v1/setup`, done for you by the desktop's `POST /api/cloud/connect`). It gets the desktop token and eight recovery codes, shown once.
2. **A phone pairs**: the Mac asks for a one-time code (`POST /api/cloud/v1/pair`, via the desktop's `POST /api/cloud/pair`, which also returns the address for a QR code). The phone claims it and gets its own token as an HttpOnly cookie, out of reach of page scripts; a native app with no cookie jar sends `returnToken: true` to get it in the body as well.
3. **A lost Mac recovers** with a recovery code (`POST /api/cloud/v1/recover`), which makes a new desktop token. Once cloud backup is on, the codes are made on the Mac: it sends each code's *proof* (a slow stretch of the code; the cloud stores its hash) with a copy of the library key locked by that code, so recovering also hands back the key copy. The cloud alone can't unlock it.
4. **A recovered Mac starts detached.** It may only read (status, devices, which backup objects exist, download links, snapshots, backup state, codes left) until it confirms "This is my Mac now" (`POST /api/cloud/v1/this-mac`), which signs every other desktop out. Anything else answers 409 `{ error: 'detached' }`, so a test restore can't push its snapshot over the phone's copy, take phone edits, move the deletion clock or touch the codes.

Whose edit it is comes from the token, never from the request: a phone can't
claim to be the Mac.

The sign-in routes are rate limited (10 failed attempts a minute from one
address; overall, 120 a minute for claiming a pairing code and 30 for setup and
recovery, including spending a code for its key copy; then 429). Requests from another site (by `Sec-Fetch-Site` or
`Origin`) are refused with 403 `cross_site` on the sign-in routes, so a page
elsewhere can't sign this browser in to a cloud of its choosing, and on
cookie-signed writes; bearer requests are exempt from the latter. Static pages
carry a Content-Security-Policy (the page's inline bootstrap script allowed by
its hash, computed when the file is first served), `X-Content-Type-Options:
nosniff` and `Referrer-Policy: same-origin`. Bodies are capped (JSON
1 MiB, art 20 MiB, snapshot 1 GiB; over that, 413). Nothing a client sends
(bodies, tokens, codes) is ever logged.

## Endpoints

Every response carries `Booth-Api: 1`, and every answer under `/api/cloud/v1/`
to a signed-in device carries `Booth-Migration` (the database version the
cloud runs). Requests under `/api/` without a valid token get 401
`{ error: 'signed_out' }`, except the sign-in routes (setup, recover, claiming
a pairing code, signing in with a passkey), which need none; static files need
none either. The sign-in routes refuse cross-site requests and are rate limited.
Passkeys are bound to `BOOTH_CLOUD_ORIGIN` (e.g. `https://booth.example`: its
hostname is the RP ID and it is the only accepted origin); set it in production.
Without it each request's own origin is used, for development.

Sync and account, under `/api/cloud/v1/`:

| Endpoint | Who | What |
| --- | --- | --- |
| `POST /setup` `{ secret, deviceName }` | anyone | → `{ token, recoveryCodes }`; 403 wrong secret, 409 already set up |
| `POST /recover` `{ code \| proof, deviceName }` | anyone | → `{ token, keyCopy }`: a new desktop token, detached; `keyCopy` is the locked library key for a Mac-made code (`proof`, 64 hex), null for the cloud's own codes; 403 |
| `POST /pair/claim` `{ code, deviceName, returnToken? }` | anyone | → the `booth_token` cookie (90 days; `Secure` over https) and `{ ok: true }`, or `{ token }` with `returnToken: true`; 403 |
| `POST /passkey/login/options` | anyone | → `{ challengeId, options }` (authentication options for a discoverable passkey; the challenge lasts 5 minutes, once). Every call counts against the sign-in rate limit |
| `POST /passkey/login/verify` `{ challengeId, credential, returnToken? }` | anyone | → a new token for the passkey's device, as `/pair/claim` gives it (cookie, or `{ token }` with `returnToken: true`); the device's other tokens stay valid; 403 |
| `POST /passkey/register/options` | phone | → registration options (rp "Booth", user = the device id, resident key required); the challenge lasts 5 minutes, once |
| `POST /passkey/register/verify` `{ credential }` | phone | → `{ ok }`; stores the passkey for the asking device (revoking the device revokes it); 403, 409 already registered |
| `POST /pair` | Mac | → `{ code, expiresAt }`; a new code replaces any unused one |
| `GET /devices` | any device | → `{ devices }` |
| `DELETE /devices/:id` | Mac | revoke a device; its open event streams close |
| `GET /status` | any device | → `{ snapshotAt, migration, editsThrough, latestEditId, waitingForMac, desktopAckAt, deviceId }` (`deviceId`: the asking device's own) |
| `GET /events` | any device | server-sent events: `event: change` with `{ kind: 'edit' \| 'snapshot', id?, device? }` (`device`: whose edit it was, so a device can skip its own echo) |
| `PUT /snapshot` (gzip body; `Booth-Migration`, `Booth-Edits-Through`) | Mac | → `{ ok, reapplied }`; 400 bad file, 409 `{ error: 'version_mismatch', cloud }` |
| `POST /artwork/check` `{ files: [{ name, size, mtimeMs }] }` | Mac | → `{ missing }` |
| `PUT /artwork/:name` (bytes; `Booth-Mtime`) | Mac | → `{ ok }` |
| `POST /edits` `{ entries: [{ at, body }] }` | Mac | → `{ results }`, one per entry (at most 500) |
| `GET /edits?after=N` | Mac | → `{ entries: [{ id, at, origin, body }], latest }`. The Mac stops before an edit it can't read (it is older than the cloud) and pauses pulling while `Booth-Migration` differs from its own, so nothing is acknowledged past what it applied |
| `POST /edits/ack` `{ through }` | Mac | → `{ ok }`; acknowledged edits older than 30 days are pruned |
| `GET /recovery` | Mac | → `{ left, withKey }`: unused codes, and how many of them lock a key copy |
| `PUT /recovery` `{ codes: [{ proof, keyCopy }] × 8 }` | Mac | → `{ ok }`; replaces every code at once (proof 64 hex, keyCopy base64url) |
| `POST /recovery/key` `{ proof }` | Mac | → `{ keyCopy }` for a Mac that lost its Keychain; spends the code; 403. Counts against the recovery rate limit |
| `POST /this-mac` | detached Mac | → `{ ok, signedOut }`: signs the other desktops out (ending their event streams) and attaches this one; 409 when not detached |

Cloud backup, under `/api/cloud/v1/backup/`, Mac only (`cloud/backupRoutes.ts`). The cloud never sees audio: it hands out links to the bucket that last 15 minutes, and keeps a record per object (name, size, when uploaded, since when unused). Names must match the object-name rules (`src/lib/cloudBackupProtocol.ts`), else 400; name lists hold at most 1,000. Without storage: 503 `no_storage`.

| Endpoint | What |
| --- | --- |
| `POST /exists` `{ names }` | → `{ held }` |
| `POST /upload` `{ name, size }` | → `{ held: true }`, or `{ url, expiresAt }` (one PUT, up to 16 MiB encrypted), or `{ uploadId, partSize }` (in parts: part *n* carries pieces `[(n−1)×32, n×32)`, part 1 also the 32-byte header) |
| `POST /upload/parts` `{ name, uploadId, parts }` | → `{ urls: { [part]: url }, expiresAt }`, up to 32 parts at a time; ask again for a link that expired |
| `POST /upload/status` `{ name, uploadId }` | → `{ parts: [{ part, etag, size }] }` (what's already up, to resume); 404 `unknown_upload` |
| `POST /upload/complete` `{ name, size, uploadId?, parts? }` | → `{ ok }`; the only way an object gets a record. The cloud checks the stored size: 409 `size_mismatch` (and deletes it), 409 `missing`. Completing again is fine, even after B2 completed it and the answer was lost; a different size for a held object is 409 and leaves it alone. After a snapshot, only the newest 10 are kept, with their logs |
| `POST /upload/abort` `{ name, uploadId }` | → `{ ok }`; aborts the part upload in storage and ends its record (the file changed mid-upload, or a resume must start over). An unknown or already-ended upload is `{ ok }` too. Not open to a detached Mac |
| `POST /download` `{ names }` | → `{ urls, expiresAt }` for the held ones |
| `POST /used/start` · `/used/add` `{ listId, names ≤ 5000 }` · `/used/finish` `{ listId }` | the names the library uses, in pages; `finish` → `{ nowUnused, backInUse }`: audio, tag, whole and file objects not listed start a 90-day clock, listed ones lose it. An unfinished list changes nothing |
| `GET /snapshots` | → `{ snapshots: [{ name, size, uploadedAt, logs }] }`, newest first |
| `POST /audit` | → `{ checked, missing }`: drops records whose object is gone from the bucket or a different size (each confirmed first), so it's uploaded again; 503 `storage_empty` when the bucket lists nothing but records exist |
| `GET /state` · `POST /on` `{ keyCheck }` · `POST /off` | backup on or off; `on` with a different key while objects remain is 409 `other_key`; `off` starts every object's clock |

The phone app's own paths, the same as on the Mac:

- **Library reads** (releases, tracks, artists and their details, track ids, membership, attention, genres, playlists, sources, sync runs) answer like the Mac, through the read handlers the desktop routes use. Before the first snapshot they answer 503 `{ error: 'waiting_for_mac' }`.
- **Edits** (stars, notes, tempo, vetting, genres, colours, playlists, sections, entries, crate rows, settling findings) answer with the Mac's response shapes. Each is logged with the device's origin and applied as "the person did this here, now", so it wins on the cloud and when the Mac replays it. Before the first snapshot they answer 503 `{ error: 'waiting_for_mac' }` and are not logged: there is nothing to apply them to or answer from. (The Mac's own edits, sent to `POST /api/cloud/v1/edits`, are logged even then and applied once the snapshot arrives.)
- **Discogs** (`GET /api/discogs/search`, `GET /api/discogs/releases/:id`, `GET /api/sources/discogs/releases/:id/media`, `POST /api/discogs/collection/add` `{ releaseId }`, `DELETE /api/discogs/collection/remove` `{ releaseId, instanceId? }`) is answered by the cloud itself with `BOOTH_CLOUD_DISCOGS_TOKEN`, in the desktop's shapes (`cloud/discogs.ts`). An add or remove calls Discogs first, then logs `discogs.changed` from the asking device; a Discogs failure (rate limit, network, a bad id) is passed on as a clear error and nothing is logged. Release and instance ids must be positive whole numbers. Without the token: 409 `needs_mac`.
- **What needs the Mac** (playback streams, recordings, takeover, hand-over, backups, renames, cover uploads, smart-playlist copies, syncs, settings, folders, Bandcamp, settling a finding in a way that touches files) answers 409 `{ error: 'needs_mac', message: 'This needs your Mac.' }`.
- `GET /api/artwork/:name` serves the uploaded cover.
- Anything else under `/api/` is 404. Other paths are static files from the public folder with an `index.html` fallback (404 with none).

## Usage numbers

Every copy of booth whose owner said yes sends one anonymous report a week
(`cloud/usage/`; the shape is `src/lib/usageReport.ts`). They belong to the
service, not to an account: nobody signs in to send one, a report is never
matched to an account, and they sit in `usage.db`, apart from everything else.

- `POST /usage/v1/report`: one report, kept only if it has exactly the agreed shape. 204; 400 if it doesn't; 413 over 32 KB; 429 past a limit, and the Mac tries again the next day.
- `POST /usage/v1/forget` `{ id }`: deletes everything that copy sent. 204 whether or not it knew the id.
- `GET /usage`: the page for whoever runs the service. Any user name, with `BOOTH_CLOUD_USAGE_TOKEN` as the password; no account opens it.

No address is stored and nothing a client sends is logged. Anyone can post, so
there are limits of their own: writes per address (per /64 for IPv6) and in
all, new copies a day, and 512 MB for the file.

## Feedback

"Send feedback" in the app posts here, and each message becomes a ticket in
Linear (`cloud/feedback/`; the format is `src/lib/feedback.ts`). Like the usage
numbers it belongs to the service: no sign-in, and never matched to an account.

- `POST /feedback/v1/message`, plain text as `application/x-booth-feedback`: 204 once the ticket exists; 400 if it isn't a message; 403 from a web page; 413 over 128 KB; 429 past a limit; 502 if Linear made no ticket. The message carries a random id, which becomes the ticket's, so sending it again never makes a second.

No copy is kept, and nothing in a message is logged. Limits: 5 messages an hour
per network and 50 a day in all.

## The phone app

`bun run build:cloud` builds the desktop's own interface as a static
single-page app into `cloud/public` with the `CLOUD` flag on: always the mobile
shell, no player, nothing that can only fail here, a sign-in screen,
`/pair#<code>`, a waiting screen and a status line, and one fetch wrapper that
turns 401 `signed_out`, 409 `needs_mac` and 503 `waiting_for_mac` into the
sign-in screen, a "This needs your Mac." toast and the waiting screen. It
follows `GET /api/cloud/v1/events` and reloads what's on screen in place when
another device changes something. See "Booth Cloud on the phone" in
`docs/CONTEXT.md`.

## The Mac's side

The desktop server talks to the cloud for the Mac's panel (Sources → Local →
Booth Cloud) through its own routes, which never return the Mac's token:

| Endpoint | What |
| --- | --- |
| `POST /api/cloud/connect` `{ url, setupSecret }` | claims the cloud, saves its address and token to the settings file, starts syncing; returns the recovery codes once. `DELETE` disconnects |
| `GET /api/cloud/status` | this Mac's sync state, the cloud's status and both sides' migrations |
| `POST /api/cloud/pair` | a pairing code, its expiry and `pairUrl` (`<cloud>/pair#<code>`) for the QR code |
| `GET /api/cloud/devices` | the cloud's devices, with this Mac marked |
| `DELETE /api/cloud/devices?id=` | signs a phone out (its token, its passkeys and its open event streams); the Mac can't be removed |

## The library's two databases

- **`cloud.db`** (`cloud/store.ts`): the account, devices and token hashes (and whether a desktop is detached), pairing and recovery codes (with locked key copies), the edit log with each edit's origin, and cloud backup's records: stored objects, open part uploads, used-lists being sent, and whether backup is on. The Mac's cursor into the log and its last acknowledgement live here.
- **`library.db`** (`cloud/library.ts`): the latest snapshot, with `library.json` beside it naming its migration, when it arrived and which logged edits it already includes. A new snapshot is checked (integrity, migration, no triggers or views, size) beside the old one and swapped in only when good; logged edits after its marker are then applied again. `library.json` is written beside and renamed into place; without it, or with one that can't be read, the file is treated as no snapshot (the server still starts). Temp files left by a swap or an art upload cut short are swept at startup.

## What it may import

The server imports desktop code only through the cloud-safe modules (the read
queries, the edit applier, the shared read handlers and the edit-body
validator), plus its own files, `bun:sqlite`, `ulid`, `@simplewebauthn/server`, `aws4fetch`
(signing for the backup bucket) and Node/Bun built-ins.
`scripts/verify-cloud-safe-imports.ts` walks every file here and fails on
anything else. That keeps disk-touching desktop code out of a process with no
music files, and keeps `cloud/` movable to its own private repo (BOO-131).
