# Booth Cloud, milestone 1: the phone with the lid closed — design

> **Status:** approved in conversation 2026-11-18, written spec awaiting review.
> Linear: project *Booth Cloud* (P-BOO-4), milestone "1. Phone with the lid closed": BOO-119 to BOO-124 (BOO-118 already shipped).
> Follows `2026-08-18-remote-access-and-mobile-design.md` (phone over Tailscale while the laptop is awake) and builds on the history logs from the backups work and the managed files from `2026-11-02-migration-and-sources-design.md`.

## Goal

Browse and edit the library from the phone while the laptop is closed. Edits made on the phone land on the laptop when it wakes. Edits made on the laptop show on the phone within seconds.

**Audience for this milestone:** Luke only. One account. Other users, accounts for them, billing and cloud backup of audio are later milestones.

**Done means:** close the laptop, star tracks and edit a gig crate on the phone, open the laptop, and those changes are in Booth and in the managed files' tags. Edit a note on the laptop and it's on the phone a few seconds later. No change from either side is lost.

## Decisions

| Question | Decision |
|---|---|
| Where the truth lives | **The desktop database, with the files behind it.** The cloud holds a copy plus a log of edits. |
| What the phone talks to | **Always the cloud.** Phone streaming over Tailscale to the awake laptop goes away; it was barely used. |
| Shape of the cloud service | **A small separate server**, not the desktop server built differently. Disk scanning, sync, analysis and file writing are absent from it by construction. |
| What an edit is | **A statement of fact with an origin**, in the same shape as Booth's existing history logs. |
| Which edits go through the log | **Edits from every device**, laptop included. Snapshots carry only what isn't an edit. |
| Conflicts | **Newest change wins, per fact**, compared by when the change happened. |
| Keeping it private | **A simple sign-in**: passkey on the phone, long-lived revocable tokens, phones paired from the desktop by QR code. |
| Hosting | **Fly.io**: one machine with one disk volume, about $2–4/month. |
| Future native app | The cloud API is a **defined, versioned contract** with token sign-in, so a native app is a new client, not a new backend. |

## What already exists

- **History logs.** Booth already records every hand-made change as a dated statement of fact. The annotations log covers stars, vetting, notes, tapped tempo, genres, covers and style colours. The playlist log covers playlists, sections, crates and gigs, including reorders. A reorder is recorded as "this section's order is now A, B, C", which is itself a fact. Both logs have replay code used for restores. Parked edits reuse these shapes and that replay logic.
- **Edits reaching files.** Edits to a managed release are queued and written into its files, wait for an unplugged drive, and are saved when it's back (BOO-112, BOO-118). The cloud only has to get an edit as far as the laptop's database.
- **The phone app is a pure browser app.** Server rendering is off and all data comes from Booth's API, so the same interface can be built as static files and pointed at another server.

## 1. The pieces

**Cloud service.** A small Bun server on one Fly machine with one disk volume. It:
- holds the latest snapshot of the library database and the edit log;
- answers the versioned API: library reads, edits, sign-in, snapshot upload, and edit-log sync;
- serves the phone app as static files;
- calls Discogs directly for search, release detail, and adding or removing records, with Luke's token.

It contains no disk scanning, sync, analysis or file-writing code, so it cannot conclude that a library has vanished.

**Shared read queries (BOO-119).** The library read queries move into a module that imports nothing that touches disk. That covers lists, detail, search, membership, playlists, gigs, genres, needs attention and sync history. The desktop and the cloud both use it, so search and lists behave identically in both places.

**Phone app.** The existing mobile interface, built as a static app pointed at the cloud. Additions:
- a sign-in screen;
- a status line;
- desktop-only actions hidden or labelled "needs your Mac";
- playback hidden.

The desktop app keeps its own interface unchanged.

**Desktop sync client.** New code in the desktop app. It sends the laptop's edits, pushes snapshots and cover art, and pulls and applies phone edits, holding a long-lived token. With no cloud configured it does nothing, so Booth without a cloud account behaves exactly as today.

## 2. Edits

**An edit entry** has:
- a **body**: for stars, notes, tempo, vetting, genres and colours, the same shape as a history-log entry. For playlists, an operation keyed by ids the originating device chose ("add track T to playlist P as entry E"); crate rows are addressed by (playlist, release). The playlist log records consequences with locally generated ids, so replaying it on another device would skip or duplicate side effects;
- an **id** assigned by the cloud on arrival, which sorts by arrival order;
- **at**: when the change was made, by the device's clock;
- **origin**: `phone`, `web` or `desktop`, later a device name.

Two new kinds join the existing ones:
- **Settling a needs-attention finding** that only records a decision: keep both, not the same record, acknowledge. Settling actions that touch disk stay desktop-only.
- **A Discogs add or remove.** The cloud makes the Discogs call first, then records the entry, so the laptop's database reflects it before its next Discogs sync.

**From the phone.** The cloud stores the entry, applies it to its copy of the database, and answers with the updated data. If the cloud is unreachable, the phone refuses the edit with a clear message. Offline phone edits are out of scope here and belong to a native app.

**From the laptop.** Every local edit is already written to the laptop's history logs. The same entry, with origin `desktop`, goes to the cloud a second or two later; bursts are batched. If the cloud is unreachable, the laptop queues them durably and sends them on reconnect.

**The laptop applies phone edits** on wake, after a sync, and when the cloud signals new edits while the laptop is connected:
1. It asks for every entry after the last one it handled.
2. It skips entries whose origin is itself.
3. It applies each through the **same code path a local edit uses**, never by writing to the database directly. Managed copies get their usual queued tag writes. The entry lands in the laptop's history log with its origin.
4. **Newest wins, per fact.** An entry applies only if its `at` is newer than the laptop's latest change to that same fact: this track's star, this release's vetting, this section's order. Otherwise it is skipped and the skip recorded.
   Edits made on the laptop itself always apply there, even when a phone edit with a later clock time exists for that fact (a phone clock running fast). The laptop's edit is stamped just after the latest known change to that fact, so it is the newer one on the cloud too and wins on both sides.
5. An entry whose target no longer exists (a forgotten track, a deleted playlist) is skipped and reported, never retried.
6. It records the id of the last entry it handled.

**The cloud applies the same rule** to entries from the laptop, so both copies converge on the same answer regardless of arrival order.

**Applying an entry twice changes nothing.** Every entry states a resulting value rather than a change ("starred at T", "order is A, B, C"), so replays are harmless.

**What applying may remove.** Removing a track from a playlist, removing a crate record, deleting a playlist. Only removals Booth's history logs can already undo. Applying an edit never deletes a track, a release, or a file.

## 3. Snapshots

**A snapshot carries what isn't an edit:** new and changed tracks from syncs, analysis results, imports, managed-file changes, needs-attention findings.

**Making one.** The laptop copies the database with SQLite's own backup (never a file copy), compresses it, and uploads it with a header carrying:
- the **database migration version** it was made with;
- the id of the last edit entry reflected in it.

Cover art the cloud doesn't have yet goes up alongside. Art files are named by content, so only new ones are sent.

**When.** After a sync or analysis run finishes, after applying phone edits, and hourly as a safety net if anything changed.

**Swapping it in.** The cloud swaps in a snapshot only when it arrived whole and passes SQLite's integrity check; otherwise it keeps the previous one. After the swap it re-applies every edit entry newer than the snapshot's marker, whatever its origin, so nothing that arrived during the upload is lost.

**Version check.** The cloud refuses a snapshot whose migration version differs from the one it was built with. The laptop shows "Booth Cloud needs updating". Edit entries keep flowing both ways in the meantime, since their shapes are stable across migrations.

## 4. The phone experience

**Read:** everything the mobile app shows today: library, search, release, track and artist detail, playlists, gig crates, genres, needs attention, sync history. Cover art comes from the cloud.

**Edit:**
- stars, notes, tapped tempo, vetting, genres;
- playlist, section, crate and gig edits, including reordering;
- settling findings that only record a decision;
- Discogs search, the barcode scanner, and adding or removing records.

**Says "needs your Mac":** renames, letting Booth manage a release, undo and cutover, deleting originals, trashing duplicate copies, pointing at a missing file, starting a sync or backup, recording, covers, copying a smart playlist.
Cover edits carry an image file, which needs the artwork transfer built in plan 2 of this milestone; until then they stay on the Mac.

**Hidden:** playback and the player bar. BOO-69 (now-playing screen) is not part of this milestone.

**Status line.** "Updated from your Mac 2 minutes ago", plus "3 edits waiting for your Mac" when any are pending. Facts that depend on the laptop (drive attached, backup status, missing files) are shown as of that time.

**Live updates.** While the app is open it holds a connection to the cloud and refreshes the affected list or detail when an edit or snapshot lands. Returning to the foreground re-checks.

## 5. Signing in

- **Setup starts on the desktop:** "Connect to Booth Cloud" in settings creates the account, gives the desktop its token, and shows one-time recovery codes.
- **Adding a phone:** the desktop shows a QR code. Scanning it signs the phone in and offers to save a passkey, which signs the phone in from then on.
- **Lost phone:** pair a new one from the desktop and revoke the old one from the list of signed-in devices.
- **Lost laptop:** a recovery code gets back into the account.
- **Tokens:** the desktop's never expires but can be revoked. A phone's stays valid while it's used at least every 90 days. Tokens are sent as bearer tokens, so they suit the desktop and a future native app, not only a browser.
- **No email service** is needed for any of this.

## 6. When things go wrong

| Situation | Behaviour |
|---|---|
| Cloud unreachable from the laptop | Laptop edits queue and go up on reconnect. Booth works exactly as today; it never needs the cloud. |
| Cloud unreachable from the phone | The phone says so, shows nothing stale as live, and refuses edits with a clear message. |
| Snapshot from another database version | Refused; the laptop shows "Booth Cloud needs updating". Edits keep flowing. |
| Upload interrupted | The partial snapshot is discarded; the previous one stays. |
| Cloud disk lost | The laptop pushes a fresh snapshot. Only phone edits the laptop hadn't applied are at risk, covered by Fly's daily volume snapshots. |
| Token revoked | That device is signed out on its next request. |
| Phone and laptop clocks disagree | Newest-wins uses device clocks. A few minutes of skew only matters if the same fact is edited on both within that window; accepted for one user. |

## 7. Verification

Following the project's pattern: a verify script per behaviour against an in-memory database, then an end-to-end run with a local copy of the cloud service and a throwaway desktop server on a backup copy of the database (made with SQLite's own backup). **Nothing points at the real library or the live dev server.**

Behaviours to prove:
1. A phone edit made while the laptop is closed lands in the laptop's database, in its history log with origin `phone`, and in the managed file's tags, including when the drive is plugged in later.
2. A laptop edit shows on the phone within a few seconds.
3. The same fact edited on both sides: the newer one wins on both, whichever arrives first.
4. A snapshot swap loses no edit that arrived during the upload.
5. Applying the same entries twice changes nothing.
6. A snapshot from another database version is refused, and edits keep flowing.
7. An entry for a target that no longer exists is skipped and reported, and nothing is deleted.
8. With no cloud configured, the desktop behaves exactly as today.

UI checks use the CDP harness at phone width against the local cloud copy.

## 8. Running it

- One Fly machine and one disk volume, in a region near Luke.
- Deployed from the repo by a command that refuses a commit the desktop app isn't built from, so the cloud's migration version always matches.
- Expected cost about $2–4/month. Cover art is the largest thing on the disk, about 150 MB, plus the database and the edit log.
- The edit log is pruned only of entries every connected device has handled and that are older than 30 days. The laptop's history logs remain the permanent record.

## Build order

1. **BOO-119:** shared read queries. No visible change.
2. **Edit entries:** origin on history-log entries; the two new kinds; the newest-wins check per fact; applying an entry through the local edit path. Verified without any cloud.
3. **BOO-120:** the cloud service: sign-in, snapshot upload and swap, reads through the shared queries, the edit log. Runs locally first.
4. **BOO-121:** the desktop pushes snapshots and cover art.
5. **BOO-122 and BOO-123:** edits flow both ways; the laptop applies phone edits; the cloud applies laptop edits; live updates to the phone.
6. **BOO-124:** the phone app against the cloud: sign-in and pairing, status line, "needs your Mac", playback hidden.
7. Deploy to Fly.

## Non-goals

- Streaming or playback from the cloud.
- Offline edits on the phone (a native app's job; the edit log already supports it).
- Accounts for anyone but Luke, billing.
- Cloud backup of audio (milestone 2).
- Sync across more than one desktop (BOO-130).
- Running library sync, analysis or file operations in the cloud.

## Changed while building (plan 3, 2026-11-19)

What was built differs from the sections above in these places; `docs/CONTEXT.md` ("Booth Cloud on the phone") has the detail.

- **The phone app is always the mobile shell**, whatever the screen size, and desktop-only features stay in the desktop app (section 4).
- **Passkeys belong to a device.** Saving one adds it to the signed-in phone; signing in with it gives that same phone a fresh token, and revoking the phone revokes its passkeys. They are bound to the cloud's public address (`BOOTH_CLOUD_ORIGIN`), and the server won't start on Fly without it (section 5).
- **Discogs from the cloud uses Booth Cloud's own token** (a Fly secret). An add or remove calls Discogs, then logs an edit that makes the laptop run a Discogs sync; the cloud writes no library rows itself, so the change shows in the cloud's copy with the laptop's next snapshot, not at once (sections 1 and 2). Without the token, Discogs needs the Mac.
- **No needs-attention screen on the phone yet.** The cloud reads findings and accepts settling one by a decision, but the phone has no view that offers it (sections 4 and 2).
- **Deploying is guarded, not automatic.** `scripts/deploy-cloud.sh` runs the cloud checks on a clean `main` and then prints the deploy command (or runs it after a typed confirmation); it reminds rather than refuses when the laptop runs a different commit, and the cloud's own migration check refuses mismatched snapshots (section 8). Nothing was deployed as part of building it.
