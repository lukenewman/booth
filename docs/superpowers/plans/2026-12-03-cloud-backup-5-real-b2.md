# Cloud backup, stage 5: real B2 — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans. Most steps here need Luke (accounts, secrets, `fly deploy`, his library); the agent prepares, checks and records. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The milestone's "done": Luke's real library backed up to a real B2 bucket through the deployed cloud, restored onto the sandbox as if it were a new Mac and found the same, and a retag that uploads no audio.

**Architecture:** No new features. A guarded script checks a bucket's settings and a round trip, the deploy runbook gains B2, a small sample run proves the real signing and lifecycle, then the real library goes up and comes back onto `~/.booth-sandbox`.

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

## Review Focus

1. **Presigned URLs against B2's real host** (virtual-host vs path style, region in the signature): the check script's round trip proves single, multipart and ranged GET on the real endpoint. Task 1.
2. **Deleted objects really disappear** (lifecycle set): an object deleted by housekeeping is gone from the bucket listing including hidden versions a day later. Task 3.
3. **A first backup over a home connection that sleeps overnight:** carries on in the morning without re-uploading. Task 4.
4. **The restore's checks on real-world files** (thousands of formats and taggers, not ffmpeg tones): zero fingerprint or sha mismatches; any `whole` fallbacks counted. Task 5.
5. **Cost surprise:** bytes uploaded on the second run (after a retag) are only tag objects; the run's byte count says so. Task 4.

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

### Task 2: Deploy the cloud with storage

- [ ] **Step 1:** Run the cloud's checks: `bun verify scripts/verify-cloud-backup-routes.ts && bun verify scripts/verify-cloud-storage.ts && bun run check:cloud`. Expected: all OK.
- [ ] **Step 2: Luke sets the five secrets** (`fly secrets set BOOTH_CLOUD_B2_ENDPOINT=… …`) and deploys with `scripts/deploy-cloud.sh --deploy`.
- [ ] **Step 3:** Check the deployed cloud answers `GET /api/cloud/v1/backup/state` with the Mac's token (200, `on: false`) and that its log shows the housekeeping timer started without errors (`fly logs`).

---

### Task 3: A sample run on the sandbox

- [ ] **Step 1:** `bun scripts/sandbox.ts reset fixture`, build and open the sandbox, connect it to a **second, throwaway cloud** (`bun scripts/cloud-dev.ts` with the B2 variables of a second bucket made the same way as the real one), not Luke's deployed cloud, so the sandbox's test can't touch his phone's copy or his backup.
- [ ] **Step 2:** Turn backup on, back up, retag two tracks in the sandbox, back up again. Record: objects by kind, bytes up on each run (the second must be tag objects only), time taken.
- [ ] **Step 3:** Stop a run mid-file, quit the sandbox, reopen, back up: no finished file re-uploaded (bytes up equals the remainder).
- [ ] **Step 4:** Restore missing files: delete two fixture files, "get them back", check they play. Verify backup: "Check everything" passes.
- [ ] **Step 5:** Set one object's clock back by editing the throwaway cloud's `cloud.db` (`unused_since` to 91 days ago), run housekeeping, see the object gone from the bucket and, after a day, from its hidden versions.
- [ ] **Step 6:** Write the counts and times into `docs/CONTEXT.md` under the cloud backup section; commit:

```bash
git add docs/CONTEXT.md
git commit -m "docs(context): cloud backup's first run against real B2, on the sandbox (BOO-125)"
```

---

### Task 4: Luke's library

- [ ] **Step 1:** Luke, in the real app connected to his deployed cloud: Your library → Backups → "Back up to Booth Cloud", save the eight codes somewhere safe, "Back up now". The agent does not start this.
- [ ] **Step 2:** While it runs (hours), note bytes per hour from the panel; after it finishes, record: files, distinct audio objects, tag objects, whole files and why (from the run log), total bytes, time, B2's bucket size.
- [ ] **Step 3:** Retag a few files (star or note on managed copies, so the tag writer runs), back up again: bytes uploaded are tag objects only.
- [ ] **Step 4:** Linear: comment on BOO-125 with the counts; move it to Done.

---

### Task 5: Restore onto the sandbox as a new Mac

- [ ] **Step 1:** `bun scripts/sandbox.ts reset fresh`, open it, "Restore from Booth Cloud", Luke enters his deployed cloud's address and one recovery code. Choose the newest snapshot; point every place into `~/.booth-sandbox/restored/`; start.
- [ ] **Step 2:** When done: track, release and playlist counts equal the real library's; the restore reported zero fingerprint or sha mismatches; the rebuild check passes on every managed release (Your library → Your files); a few files play; nothing queued for analysis.
- [ ] **Step 3:** Confirm the sandbox stayed detached: the real Mac still syncs with the phone, its panel shows its own last snapshot, and the codes screen shows 7 left (one spent). On the real Mac, replace the codes (the spent one is gone) and save the new set.
- [ ] **Step 4:** Reset the sandbox (`bun scripts/sandbox.ts reset fresh`) so the restored copy of the library doesn't linger; remove the sandbox's Keychain entry (the account names the sandbox's data folder).
- [ ] **Step 5:** `docs/CONTEXT.md`: the restore's counts and time; commit. Linear: comment on BOO-126 with the results, move it to Done; post the P-BOO-4 status update for milestone 2 (done, what's next: milestone 3, billing; risks found). Release note if not already added in stage 4.

```bash
git add docs/CONTEXT.md
git commit -m "docs(context): restoring the real library from Booth Cloud onto the sandbox (BOO-126)"
```
