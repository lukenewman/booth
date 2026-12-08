# Cloud backup, stage 5: real B2 — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans. Most steps here need Luke (accounts, secrets, `fly deploy`, his library); the agent prepares, checks and records. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The milestone's "done": Luke's real library backed up to a real B2 bucket through the deployed cloud, restored onto the sandbox as if it were a new Mac and found the same, and a retag that uploads no audio.

**Architecture:** One guard (a download allowance, Task 2), otherwise no new features. A guarded script checks a bucket's settings and a round trip, the deploy runbook gains B2, a small sample run proves the real signing and lifecycle, then the real library goes up and comes back onto `~/.booth-sandbox`.

**Tech Stack:** Backblaze B2 (S3-compatible API), Fly secrets, the sandbox app (`bun scripts/sandbox.ts`), stages 1–4.

**Spec:** `docs/superpowers/specs/2026-12-03-booth-cloud-backup-design.md` ("Done means", section 7's manual run, build order step 5). Stage 5 of 5.

## Global Constraints

All earlier Global Constraints apply. In addition:

- Real B2 credentials never enter the repo, a commit message, a Linear comment or a log. They live in Fly secrets and, for the check script, in `~/.booth/b2-check.env` (outside the repo, `chmod 600`), read only when the script is given `--env`.
- The sample run uses the sandbox (`~/.booth-sandbox`), never `~/.booth`. Only the final run backs up the real library, from the real app, started by Luke.
- Results go in docs and Linear as counts, sizes and times, never names.

## Decisions this stage makes

- **One private bucket, application key restricted to it**, with capabilities `listBuckets, listFiles, readFiles, writeFiles, deleteFiles` (B2 needs `listBuckets` for the S3 API).
- **Lifecycle "keep only the last version"** (B2's `daysFromHidingToDeleting: 1`), so the cloud's deletes actually free space instead of leaving hidden versions that are billed.
- **No CORS rules:** only the Mac's Booth (server-side fetch) and the cloud use the bucket, never a browser page.
- **Bucket encryption at rest (SSE-B2) on.** It costs nothing and is independent of Booth's own encryption.
- **A download allowance per cloud, in bytes, not a count of restores** (added 2026-12-08). Restoring over and over would run up B2's download bill and break near-cost pricing. B2 gives free downloads up to three times the data an account stores each month and charges $0.01/GB beyond, so each cloud may download at most 2.5× what it holds (or 5 GiB, whichever is larger) in any 30 days. Every path that downloads (new-Mac restore, "get missing files back", verify's sample and "check everything", snapshot checks) goes through the cloud's download-link route, which charges the bytes of each object it signs before signing it, so the allowance counts what was actually asked for, however it's split into runs. Counting "restore attempts" instead would let one attempt download everything many times (stop, carry on) and would charge a legitimate restore that took three sittings three times. 2.5× fits a full restore, a "check everything" and a month of weekly samples (about 0.35×) with room left, and keeps the whole service's downloads under B2's free 3× even if every cloud spent its whole allowance. When it's spent, the route answers 429 with the date enough frees up; the Mac stops the run with that date instead of failing every file.
- **A folder per cloud in the bucket** (added 2026-12-08, before the real backup): `BOOTH_CLOUD_B2_PREFIX`, with the key limited to it, so the real backup doesn't need moving when many clouds share one bucket (BOO-230).
- **Backstop: B2's account caps.** A signed link can be fetched more than once in its 15 minutes, which the allowance can't see. B2's Caps & Alerts (daily download bandwidth and class B transaction caps, with email alerts) bound that for the whole account.

## Review Focus

1. **The download allowance can't be dodged:** batching names, asking for links to objects not held, or concurrent requests all charge correctly; the allowance check and the charge happen together. Task 2.
2. **Presigned URLs against B2's real host** (virtual-host vs path style, region in the signature): the check script's round trip proves single, multipart and ranged GET on the real endpoint. Task 1.
3. **Deleted objects really disappear** (lifecycle set): an object deleted by housekeeping is gone from the bucket listing including hidden versions a day later. Task 4.
4. **A first backup over a home connection that sleeps overnight:** carries on in the morning without re-uploading. Task 5.
5. **The restore's checks on real-world files** (thousands of formats and taggers, not ffmpeg tones): zero fingerprint or sha mismatches; any `whole` fallbacks counted. Task 6.
6. **Cost surprise:** bytes uploaded on the second run (after a retag) are only tag objects; the run's byte count says so. Task 5.

---

### Task 1: A guarded bucket check

**Files:**
- Create: `scripts/check-b2.ts`
- Modify: `cloud/DEPLOY.md` (creating the bucket and key, lifecycle, the five secrets, running the check)

**Interfaces:**
- Consumes: `createStorage`, `storageConfigFromEnv` (stage 2).
- Produces: `bun scripts/check-b2.ts --env ~/.booth/b2-check.env` prints, for the configured bucket: list works; presigned single PUT, HEAD, ranged GET, DELETE of a random 1 MiB object under `check/`; a two-part multipart upload completed and deleted; an abandoned multipart started and aborted; exits non-zero naming the first failing step. Never prints the key or a URL.

- [ ] **Step 1: Write the script**, refusing to run without `--env` and refusing an env file readable by others.
- [ ] **Step 2: Run it against the fake S3** (`scripts/fake-s3.ts` started by a `--fake` flag) to see every step pass. Run: `bun scripts/check-b2.ts --fake` — Expected: all steps OK.
- [ ] **Step 3: Luke creates the bucket and key** per the new `cloud/DEPLOY.md` section and fills `~/.booth/b2-check.env`.
- [ ] **Step 4: Run it for real.** Run: `bun scripts/check-b2.ts --env ~/.booth/b2-check.env` — Expected: all steps OK. Fix signing differences here, in `cloud/storage.ts`, with a fake-S3 test that reproduces them.
- [ ] **Step 5: Commit**

```bash
git add scripts/check-b2.ts cloud/DEPLOY.md
git commit -m "chore(cloud): check a B2 bucket's settings and round trip before using it (BOO-125)"
```

---

### Task 2: A download allowance

**Files:**
- Modify: `cloud/store.ts` (a `backup_download` table of bytes per UTC day; `heldSizes(names)`, `heldBytes()`, `chargeDownload(bytes, now, allowance)`)
- Modify: `cloud/backupRoutes.ts` (`/backup/download` charges before signing; constants `DOWNLOAD_WINDOW_DAYS = 30`, `DOWNLOAD_MULTIPLE = 2.5`, `DOWNLOAD_FLOOR = 5 GiB`)
- Modify: `src/lib/server/cloudBackup/client.ts` (429 `download_allowance` → `CloudBackupError` code `allowance`, message naming the date)
- Modify: `src/lib/server/cloudBackup/restore.ts`, `verify.ts`, `newMac.ts` (an `allowance` error ends the run at once, like a lost connection, instead of failing file after file)
- Create: `scripts/verify-cloud-backup-allowance.ts`
- Modify: `cloud/DEPLOY.md` (B2 Caps & Alerts), `docs/CONTEXT.md`

**Interfaces:**
- Produces: `POST /backup/download` answers `429 { error: 'download_allowance', until: <ISO date> | null }` when the held objects named would take the last 30 days' downloads past `max(DOWNLOAD_FLOOR, DOWNLOAD_MULTIPLE × held bytes)`; otherwise charges their sizes to today and signs as before. Names not held cost nothing. `until` is the first day the request would fit, or null if it never would.
- Consumes: nothing new.

- [ ] **Step 1: Write the failing test** `scripts/verify-cloud-backup-allowance.ts`: a cloud on the fake S3 with a moving clock; object records with large sizes written straight into `cloud.db` (the route only signs, so no bytes need to exist). Cases: links within the allowance; names not held cost nothing; a request that would cross it is refused whole with the right `until`; the floor applies to a small library; days falling out of the 30-day window free the allowance; a detached Mac's downloads count against the same allowance; the client maps the 429 to `allowance`; a restore run stops at once with that error and places nothing more; verify ends with it.
- [ ] **Step 2: Run it to see it fail.** Run: `bun verify scripts/verify-cloud-backup-allowance.ts` — Expected: FAIL (no allowance yet).
- [ ] **Step 3: Implement** the store table and methods, the route, the client error and the runners' handling.
- [ ] **Step 4: Run it and the neighbours.** Run: `bun verify scripts/verify-cloud-backup-allowance.ts && bun verify scripts/verify-cloud-backup-routes.ts && bun verify scripts/verify-cloud-backup-restore.ts && bun verify scripts/verify-cloud-backup-recover.ts && bun run check:cloud && bun check` — Expected: all OK.
- [ ] **Step 5: Commit**

```bash
git add cloud/store.ts cloud/backupRoutes.ts cloud/DEPLOY.md src/lib/server/cloudBackup/client.ts src/lib/server/cloudBackup/restore.ts src/lib/server/cloudBackup/verify.ts src/lib/server/cloudBackup/newMac.ts scripts/verify-cloud-backup-allowance.ts docs/CONTEXT.md docs/superpowers/plans/2026-12-03-cloud-backup-5-real-b2.md
git commit -m "feat(cloud-backup): a monthly download allowance so repeated restores can't run up the storage bill (BOO-126)"
```

---

### Task 3: Deploy the cloud with storage

- [ ] **Step 1:** Run the cloud's checks: `bun verify scripts/verify-cloud-backup-routes.ts && bun verify scripts/verify-cloud-storage.ts && bun run check:cloud`. Expected: all OK.
- [ ] **Step 2: Luke sets the five secrets** (`fly secrets set BOOTH_CLOUD_B2_ENDPOINT=… …`) and deploys with `scripts/deploy-cloud.sh --deploy`.
- [ ] **Step 3:** Check the deployed cloud answers `GET /api/cloud/v1/backup/state` with the Mac's token (200, `on: false`) and that its log shows the housekeeping timer started without errors (`fly logs`).

---

### Task 4: A sample run on the sandbox

- [x] **Step 1:** `bun scripts/sandbox.ts reset fixture`, build and open the sandbox, connect it to a **second, throwaway cloud** (`bun scripts/cloud-dev.ts` with the B2 variables of a second bucket made the same way as the real one), not Luke's deployed cloud, so the sandbox's test can't touch his phone's copy or his backup.
- [x] **Step 2:** Turn backup on, back up, retag two tracks in the sandbox, back up again. Record: objects by kind, bytes up on each run (the second must be tag objects only), time taken.
- [x] **Step 3:** Stop a run mid-file, quit the sandbox, reopen, back up: no finished file re-uploaded (bytes up equals the remainder).
- [x] **Step 4:** Restore missing files: delete two fixture files, "get them back", check they play. Verify backup: "Check everything" passes.
- [x] **Step 5:** Set one object's clock back by editing the throwaway cloud's `cloud.db` (`unused_since` to 91 days ago), run housekeeping, see the object gone from the bucket and, after a day, from its hidden versions.
- [x] **Step 6:** Write the counts and times into `docs/CONTEXT.md` under the cloud backup section; commit:

```bash
git add docs/CONTEXT.md
git commit -m "docs(context): cloud backup's first run against real B2, on the sandbox (BOO-125)"
```

---

### Task 5: Luke's library

- [ ] **Step 1:** Luke, in the real app connected to his deployed cloud: Your library → Backups → "Back up to Booth Cloud", save the eight codes somewhere safe, "Back up now". The agent does not start this.
- [ ] **Step 2:** While it runs (hours), note bytes per hour from the panel; after it finishes, record: files, distinct audio objects, tag objects, whole files and why (from the run log), total bytes, time, B2's bucket size.
- [ ] **Step 3:** Retag a few files (star or note on managed copies, so the tag writer runs), back up again: bytes uploaded are tag objects only.
- [ ] **Step 4:** Linear: comment on BOO-125 with the counts; move it to Done.

---

### Task 6: Restore onto the sandbox as a new Mac

- [ ] **Step 1:** `bun scripts/sandbox.ts reset fresh`, open it, "Restore from Booth Cloud", Luke enters his deployed cloud's address and one recovery code. Choose the newest snapshot; point every place into `~/.booth-sandbox/restored/`; start.
- [ ] **Step 2:** When done: track, release and playlist counts equal the real library's; the restore reported zero fingerprint or sha mismatches; the rebuild check passes on every managed release (Your library → Your files); a few files play; nothing queued for analysis.
- [ ] **Step 3:** Confirm the sandbox stayed detached: the real Mac still syncs with the phone, its panel shows its own last snapshot, and the codes screen shows 7 left (one spent). On the real Mac, replace the codes (the spent one is gone) and save the new set.
- [ ] **Step 4:** Reset the sandbox (`bun scripts/sandbox.ts reset fresh`) so the restored copy of the library doesn't linger; remove the sandbox's Keychain entry (the account names the sandbox's data folder).
- [ ] **Step 5:** `docs/CONTEXT.md`: the restore's counts and time; commit. Linear: comment on BOO-126 with the results, move it to Done; post the P-BOO-4 status update for milestone 2 (done, what's next: milestone 3, billing; risks found). Release note if not already added in stage 4.

```bash
git add docs/CONTEXT.md
git commit -m "docs(context): restoring the real library from Booth Cloud onto the sandbox (BOO-126)"
```
