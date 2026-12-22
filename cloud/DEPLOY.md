# Deploying Booth Cloud to Fly

Booth Cloud runs as one small Fly machine with a 1 GB volume for its data. The
repo carries the `Dockerfile`, `.dockerignore` and `fly.toml`; the guarded
`scripts/deploy-cloud.sh` runs the cloud checks before anything is deployed.

Deploy from the same commit the desktop app runs, so you need a desktop build
from that commit too: a release tag's app, or the dev server (`bun dev`) on
`main`. The cloud only accepts snapshots from a Mac on the same database
version (the latest migration), so a cloud ahead of or behind the Mac refuses
snapshots until the two match.

## First deploy

1. **Install flyctl and log in.**

   ```bash
   brew install flyctl
   fly auth login
   ```

2. **Choose the app name and region.** Edit `fly.toml`: replace
   `booth-cloud-CHANGE-ME` with a name of your own (it becomes
   `https://<app>.fly.dev`) and `primary_region` with the region nearest you
   (`fly platform regions` lists them). Commit the change: the deploy script
   only deploys a clean tree.

3. **Create the app without deploying it.**

   ```bash
   fly launch --no-deploy --copy-config
   ```

   (or `fly apps create <app>` if you'd rather not go through `launch`). If
   `launch` offers to add a database or tweak settings, say no. **Decline its
   offer to set up a GitHub Actions deploy** too: that workflow deploys on
   every push to `main`, skipping the cloud checks and the rule that the cloud
   runs the same commit as the Mac. The repo's own `cloud-deploy` workflow
   deploys from version tags instead (see Updating). If `launch` wrote a
   `fly-deploy.yml` anyway, delete it, and check `git status` before deploying:
   the deploy script refuses uncommitted changes.

4. **Check what `fly launch` did.** It can create more than you asked for:

   ```bash
   fly machines list   # none yet, or exactly one
   fly volumes list    # none yet, or one booth_cloud_data in your region (then skip step 5)
   fly secrets list    # nothing you didn't set
   ```

   Booth Cloud keeps its data on one volume attached to one machine: a second
   machine would have no volume of its own and answer with a different
   library. If there are two machines (here or after the first deploy), run
   `fly scale count 1`.

5. **Create the volume** in the same region:

   ```bash
   fly volumes create booth_cloud_data --size 1 --region <region>
   ```

6. **Set the secrets.** The setup secret is any 32+ random characters
   (`openssl rand -hex 24` makes one); keep it until step 8. The origin must be
   exactly `https://<app>.fly.dev` (or your own domain), with no trailing
   slash or path: behind Fly the server refuses to start without it, since
   passkeys and the cross-site check are pinned to it. The Discogs token is
   optional; with it the phone can search Discogs and add or remove records
   while the Mac is away.

   ```bash
   fly secrets set \
     BOOTH_CLOUD_SETUP_SECRET=<32+ random chars> \
     BOOTH_CLOUD_ORIGIN=https://<app>.fly.dev \
     BOOTH_CLOUD_DISCOGS_TOKEN=<token>
   ```

   Cloud backup's bucket is five more secrets, all or none. Leave them out
   until there's a bucket: without them backup routes answer `no_storage`
   and everything else works. Make the bucket and its key first and check
   them (see "The backup bucket" below), then:

   ```bash
   fly secrets set \
     BOOTH_CLOUD_B2_ENDPOINT=https://s3.<region>.backblazeb2.com \
     BOOTH_CLOUD_B2_REGION=<region> \
     BOOTH_CLOUD_B2_BUCKET=<bucket> \
     BOOTH_CLOUD_B2_KEY_ID=<key id> \
     BOOTH_CLOUD_B2_APP_KEY=<application key> \
     BOOTH_CLOUD_B2_PREFIX=<folder>
   ```

   The folder keeps this cloud's backup in its own corner of the bucket, so
   one bucket can serve many clouds. Use a meaningless id (`u/` plus
   `openssl rand -hex 4`), not a name. It's optional, but set it before the
   first backup: moving a backup into a folder later means copying every
   object. A folder that isn't plain letters, digits, `.`, `_` and `-`
   stops the cloud from starting, and the startup log names the folder in use.
   The startup log says "no backup storage configured" when they're missing.
   Backup's daily cleanup (deleting what's gone unused for 90 days) runs
   only while the machine is awake. The Mac's sync wakes it whenever the
   Mac is connected; a disconnected cloud may sleep through it.

7. **Deploy.**

   ```bash
   scripts/deploy-cloud.sh --deploy
   ```

   It refuses unless you're on `main` with a clean tree, prints the commit and
   the latest migration, runs `bun run check:cloud` and each cloud verify
   script, then asks you to type `deploy` before it runs `fly deploy`. Without
   `--deploy` it runs the same checks and prints the command instead.
   Afterwards `fly machines list` should show exactly one machine
   (`fly scale count 1` if it shows two).

8. **Connect the Mac.** In Booth on the Mac: Sources → Booth Cloud, enter
   `https://<app>.fly.dev` and the setup secret. **Save the recovery codes it
   shows** (once only) somewhere safe, such as your password manager: they're
   the way back in if the Mac's token is lost.

9. **Remove the setup secret.** Setup is one-time; once the Mac is connected
   the secret has no further use and shouldn't sit around:

   ```bash
   fly secrets unset BOOTH_CLOUD_SETUP_SECRET
   ```

10. **Add a phone.** In the same Booth Cloud panel, add a phone and scan the
   code with it. On the phone, save a passkey when it offers.

## The backup bucket (Backblaze B2)

One private bucket per cloud, and an application key that can reach only it.
In the B2 web UI (or with the `b2` command-line tool):

1. **Create the bucket**: private, default encryption **on** (SSE-B2; it costs
   nothing and is independent of Booth's own encryption), object lock off.
   Note its region from the endpoint shown (`s3.<region>.backblazeb2.com`).
2. **Lifecycle: "Keep only the last version of the file"** (in the API,
   `daysFromHidingToDeleting: 1` on the whole bucket). B2 keeps every version
   by default and bills for hidden ones, so without this the cloud's deletes
   would free nothing.
3. **No CORS rules.** Only the Mac's Booth and the cloud use the bucket, never
   a browser page.
4. **Create an application key** limited to this bucket with exactly
   `listBuckets, listFiles, readFiles, writeFiles, deleteFiles` (the S3 API
   needs `listBuckets`). With the `b2` tool:

   ```bash
   b2 key create --bucket <bucket> --name-prefix <folder>/ booth-cloud listBuckets,listFiles,readFiles,writeFiles,deleteFiles
   ```

   With a folder (below), limit the key to it with `--name-prefix` (the
   folder with its trailing `/`), so this cloud can't reach another's. Making
   keys needs the `b2` tool signed in with the account's master key
   (`b2 account authorize`); the web UI's keys can't be limited this
   narrowly, and keys made by the tool may not show on the web UI's key page.
   B2 shows the application key once.
5. **Check it from the Mac** before it goes into Fly. Put the five variables in
   a file outside the repo that only you can read:

   ```bash
   touch ~/.booth/b2-check.env && chmod 600 ~/.booth/b2-check.env
   # BOOTH_CLOUD_B2_ENDPOINT=https://s3.<region>.backblazeb2.com
   # BOOTH_CLOUD_B2_REGION=<region>
   # BOOTH_CLOUD_B2_BUCKET=<bucket>
   # BOOTH_CLOUD_B2_KEY_ID=<key id>
   # BOOTH_CLOUD_B2_APP_KEY=<application key>
   # BOOTH_CLOUD_B2_PREFIX=<folder>
   bun scripts/check-b2.ts --env ~/.booth/b2-check.env
   ```

   It checks the settings above through B2's own API, then a round trip
   through presigned links under `check/` (a single upload, a ranged
   download, a two-part upload, an abandoned one aborted), and stops at the
   first failing step. It never prints the key or a link. `--fake` runs the
   round trip against the local stand-in instead.
6. **Set caps and alerts on the B2 account** (Caps & Alerts in the web UI).
   Each cloud limits its own downloads: in any 30 days it signs download
   links for at most 2.5× what it holds (or 5 GiB if that's more), and
   answers "allowance used up" past that, so restoring again and again
   can't run up a bill. A signed link can still be fetched more than once
   in its 15 minutes, which the cloud can't see, so cap the account too:
   a daily download-bandwidth cap of a few times the largest library's
   size, a daily class B transaction cap, and email alerts at 75%. B2
   downloads are free up to three times the data stored each month; the
   caps keep a misbehaving client from going past that.

## Usage numbers

Booth Cloud also takes the anonymous weekly reports from copies of booth whose
owners said yes. Turn it on with a token of its own; keep it in your password
manager, since Fly won't show it again:

```bash
openssl rand -hex 32
```

```bash
fly secrets set BOOTH_CLOUD_USAGE_TOKEN=<token>
```

Release builds send to the address in the `BOOTH_CLOUD_URL` GitHub secret (the
one under "Waking up"), with no path. Installed copies keep the address they
were built with, so **never delete or recreate the Fly app under another
name**. A custom domain can be added later: the `fly.dev` address keeps working
beside it, and releases built after `BOOTH_CLOUD_URL` changes use the new one.

Read the numbers at `https://<app>.fly.dev/usage`: any user name, and the token
as the password. Ten wrong tries in a minute and it stops answering you for a
minute. For anything deeper, copy the database somewhere outside the repo; it
has every report as JSON in `body`:

```bash
fly ssh sftp get /data/usage.db ~/Downloads/usage.db
```

```bash
sqlite3 ~/Downloads/usage.db "SELECT week_to, COUNT(*) AS copies, SUM(body ->> '$.library.tracks') AS tracks FROM report GROUP BY week_to"
```

The file stops growing at 512 MB, about 7,000 copies reporting for a year. To
keep more, raise the limit in `cloud/usage/store.ts` and extend the volume.

Turning sharing off deletes that copy's reports with one request. If someone
asks because that didn't get through, send it for them, with the whole id from
the database (the page shows its first 8 characters):

```bash
curl -i https://<app>.fly.dev/usage/v1/forget -H 'content-type: application/json' -d '{"id":"<id>"}'
```

Fly's own volume snapshots still hold a deleted report until they expire, after
a few days.

A new or changed field in the report is a new `v` in `src/lib/usageReport.ts`.
Copies update when they like, so deploy a cloud that accepts both before
releasing the app that sends it.

## Feedback

"Send feedback" in the app becomes a ticket in Linear. Set it up once:

1. In Linear, switch on Triage for the team (its settings → Triage) and make a
   label called Feedback.
2. Create an API key (Settings → Account → Security & Access) limited to that one team,
   with only "Create and update issues". Linear has nothing narrower: this key
   can also change existing tickets in the team, but reach nothing else.
3. Get the ids of the team and the label: open the team's page, then the label's,
   and on each press Cmd+K and choose "Copy model UUID".
4. Set all three; without them the cloud takes no feedback:

```bash
fly secrets set BOOTH_CLOUD_LINEAR_KEY=<key> BOOTH_CLOUD_LINEAR_TEAM=<team id> BOOTH_CLOUD_LINEAR_LABEL=<label id>
```

The app sends to the same address as the usage numbers. Deploy the cloud before
or with the release that has the dialog.

Then check it for real, once. Send this twice, with a restart in between so the
cloud has forgotten the first:

```bash
printf 'booth feedback 1\nid: %s\n\nWhat happened:\nTrying it out\n' "$(uuidgen | tr A-Z a-z)" > /tmp/feedback.txt
```

```bash
curl -i https://<app>.fly.dev/feedback/v1/message -H 'content-type: application/x-booth-feedback' --data-binary @/tmp/feedback.txt
```

```bash
fly apps restart <app>
```

The first must answer 204, with one ticket in Triage under the label. The second
must not make another. If it answers 502, the key can't look tickets up: harmless
(someone who retries across a restart is told it didn't send), but then add
"Read" to the key if you'd rather it knew.

When a message doesn't arrive, `fly logs` has a line starting `[cloud] feedback:`
with Linear's status, never the message.

## Updating

Pushing a version tag deploys the cloud: the `cloud-deploy` workflow runs the
same cloud checks as the deploy script on that tag's commit, then
`flyctl deploy`, alongside the desktop release the same tag ships. Set it up
once:

```bash
fly tokens create deploy -a booth-cloud    # an app-scoped deploy token
gh secret set FLY_API_TOKEN                # paste the token when asked
```

"Run workflow" on the Actions tab runs the checks only, unless you tick
"deploy" (a redeploy of `main`'s head; only do that when the Mac runs it too).

Deploying by hand still works, from the commit the Mac runs:

```bash
git checkout main && git pull   # the commit the Mac's build came from
scripts/deploy-cloud.sh --deploy
```

Until both sides match, the cloud refuses the Mac's snapshots and the Mac
reports that Booth Cloud needs updating. Edits on both sides wait in their
queues meanwhile and go through once the versions match.

## Waking up

The machine stops when nothing has talked to it for a few minutes (the Mac
asleep, the phone closed). The first time the phone opens after that, Fly
starts it again on the request: expect a few seconds' wait before the library
appears. The phone's live updates stream drops while the machine is stopped
and reconnects on its own once it's back; nothing needs reloading.

Backup's daily cleanup only runs while the machine is up, so the `cloud-wake`
workflow wakes it once a day (07:17 UTC) with a call that runs the cleanup if
it's due and answers when it's done. Set it up once, with the cloud's address
(a secret so it stays out of the public repo):

```bash
gh secret set BOOTH_CLOUD_URL              # e.g. https://<app>.fly.dev
gh workflow run cloud-wake                 # try it; the run's log says whether the cleanup ran
```

Without the secret the workflow warns and does nothing. GitHub pauses
scheduled workflows in a repo with no activity for 60 days; a failed wake
fails the run and GitHub emails about it.

## Running as a non-root user

The server runs as the image's unprivileged `bun` user. A fresh Fly volume is
owned by root, so the container starts as root only long enough for its
entrypoint (`cloud/docker-entrypoint.sh`) to hand `/data` to `bun`, then drops
to `bun` before starting the server.

## Memory

A snapshot is held in memory twice at once while it's taken in: the compressed
upload and its decompressed copy (which is then written to the volume and
checked there). Measured on 2026-11-19:

| | size |
|---|---|
| the library database (`~/.booth/booth.db`) | 44.0 MB (43,974,656 bytes) |
| a consistent copy of it | 42 MB |
| that copy gzipped | 9.0 MB (8,979,507 bytes) |

So a snapshot today peaks at roughly 9 + 42 ≈ 51 MB on top of the server's own
baseline (Bun plus the open library, well under 100 MB): around 150 MB in all.
1 GB leaves room for the library to grow several times over before the
machine needs resizing; 512 MB would likely do today, but the difference in
cost is small and a snapshot that runs out of memory would leave the phone on
a stale copy. If the library ever approaches a few hundred MB, raise `memory`
in `fly.toml` (the server's own caps, 1 GiB compressed and 2 GiB decompressed,
are far above what the machine could hold).

## Costs

Roughly $2–4 a month: one shared-CPU machine with 1 GB of memory, which stops
when nothing has talked to it for a while (`auto_stop_machines`) and starts
again on the next request, plus a 1 GB volume (cents a month). The Mac syncs
every ten seconds while it's awake, so the machine runs whenever the Mac is
awake or the phone is in use, and stops overnight. Check Fly's pricing page
for current rates.

## Backups

Fly takes daily snapshots of the volume and keeps them for a few days
(`fly volumes snapshots list <volume id>`; `fly volumes list` shows the id).
The Mac is the source of truth anyway: if the volume is lost, create a new
one, deploy, and connect the Mac again with a fresh setup secret. The only
things the cloud holds that the Mac doesn't are phone edits made since the
Mac's last pull, and the usage reports: losing the volume loses those.

## Trying the image locally

```bash
docker build -t booth-cloud-local .
docker run --rm -p 8788:8787 -v <scratch dir>:/data \
  -e BOOTH_CLOUD_SETUP_SECRET=<32+ chars> -e BOOTH_CLOUD_BEHIND_FLY=0 \
  booth-cloud-local
```

The image's own default is `BOOTH_CLOUD_BEHIND_FLY=1`, so run as-is without
`BOOTH_CLOUD_ORIGIN` it refuses to start, as it would on Fly. Remove the image
afterwards with `docker rmi booth-cloud-local`.
