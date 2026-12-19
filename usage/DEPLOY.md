# Deploying the usage-numbers receiver

One small Fly machine that takes the anonymous weekly reports from copies of
booth whose owners said yes, and shows them on one page. It's separate from
Booth Cloud: one receiver for everyone.

**Never commit its address, its Fly app name (which is its address), its admin
token or anything it has stored.** This repo is public. Below, `<app>` stands
for the name; pick one that doesn't give itself away as booth's.

## First deploy

Run everything from the repo's root.

1. Create the app and its volume:

   ```bash
   fly apps create <app>
   fly volumes create booth_usage_data -a <app> --size 1 --region ewr
   ```

2. Make an admin token, keep it in your password manager (Fly won't show it
   again), and set it. The receiver refuses to start with fewer than 32
   characters:

   ```bash
   openssl rand -hex 32
   ```

   ```bash
   fly secrets set -a <app> BOOTH_USAGE_ADMIN_TOKEN=<token>
   ```

3. Deploy, and keep it to one machine (the data is on one volume):

   ```bash
   fly deploy -a <app> -c usage/fly.toml --dockerfile usage/Dockerfile --ha=false
   fly scale count 1 -a <app>
   ```

4. Check it: `https://<app>.fly.dev/health` says `ok`.

5. Tell release builds where it is, **before** the next version tag. The address
   has no trailing slash:

   ```bash
   gh secret set BOOTH_USAGE_URL
   ```

   and paste `https://<app>.fly.dev` when it asks. A release built without it
   asks the question but never sends anything, and its build logs a warning.

## Reading the numbers

Open `https://<app>.fly.dev/` and sign in with any user name and the admin
token as the password. Ten wrong tries in a minute and it stops answering you
for a minute.

For anything deeper, the database has one row per copy and week, with the whole
report as JSON in `body`. Copy it somewhere outside the repo and query that:

```bash
fly ssh sftp get /data/usage.db ~/Downloads/usage.db -a <app>
```

```bash
sqlite3 ~/Downloads/usage.db "SELECT week_to, COUNT(*) AS copies, SUM(body ->> '$.library.tracks') AS tracks FROM report GROUP BY week_to"
```

## Removing one copy by hand

Turning sharing off asks the receiver to delete that copy's reports, once. If
someone asks for it because that didn't get through, send the same request with
their id (the `id` in "See what's sent", which is gone once it's turned off; the
page shows the first 8 characters, and the database the whole id):

```bash
curl -i https://<app>.fly.dev/v1/forget -H 'content-type: application/json' -d '{"id":"<id>"}'
```

It answers 204 whether or not it knew the id.

## When the report changes

A new or changed field is a new `v` in `src/lib/usageReport.ts`. Copies update
when they like, so first deploy a receiver that accepts both the old `v` and the
new one, and only then release the app that sends it.
