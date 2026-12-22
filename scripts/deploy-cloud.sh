#!/usr/bin/env bash
# Deploy Booth Cloud to Fly, guarded. See cloud/DEPLOY.md.
#
#   scripts/deploy-cloud.sh            checks, then prints the fly deploy command for you to run
#   scripts/deploy-cloud.sh --deploy   checks, asks you to type "deploy", then runs fly deploy
#
# Deploy the cloud from the same commit the desktop app runs: the cloud refuses
# snapshots from a Mac on a different database version until they match.
set -euo pipefail

cd "$(dirname "$0")/.."

deploy=0
case "${1:-}" in
  "") ;;
  --deploy) deploy=1 ;;
  *) echo "usage: scripts/deploy-cloud.sh [--deploy]" >&2; exit 2 ;;
esac

if grep -q 'CHANGE-ME' fly.toml; then
  echo "refusing: fly.toml still has CHANGE-ME placeholders; set the app name and region first (see cloud/DEPLOY.md)" >&2
  exit 1
fi

branch="$(git rev-parse --abbrev-ref HEAD)"
if [ "$branch" != "main" ]; then
  echo "refusing: on branch '$branch'; deploy from main" >&2
  exit 1
fi
if [ -n "$(git status --porcelain)" ]; then
  echo "refusing: the working tree has uncommitted changes; commit or stash them first" >&2
  git status --short >&2
  exit 1
fi

latest_migration="$(ls src/lib/server/db/migrations/*.sql | sort | tail -n 1 | xargs basename)"
echo "HEAD:             $(git log -1 --format='%h %s')"
echo "latest migration: ${latest_migration%.sql}"
echo
echo "Reminder: deploy the cloud from the same commit the desktop app runs, or"
echo "snapshots are refused until they match."
echo

run() {
  echo "==> $*"
  "$@"
  echo
}

run bun run check:cloud
run bun verify scripts/verify-cloud-safe-imports.ts
run bun verify scripts/verify-cloud-main.ts
run bun verify scripts/verify-cloud-store.ts
run bun verify scripts/verify-cloud-library.ts
run bun verify scripts/verify-cloud-server.ts
run bun verify scripts/verify-cloud-passkeys.ts
run bun verify scripts/verify-cloud-discogs.ts
run bun verify scripts/verify-cloud-outbox.ts
run bun verify scripts/verify-cloud-sync.ts
run bun verify scripts/verify-cloud-e2e.ts
run bun verify scripts/verify-cloud-panel.ts
run bun verify scripts/verify-cloud-build.ts
run bun verify scripts/verify-cloud-ui.ts
run bun verify scripts/verify-cloud-storage.ts
run bun verify scripts/verify-cloud-backup-store.ts
run bun verify scripts/verify-cloud-backup-routes.ts
run bun verify scripts/verify-cloud-backup-allowance.ts
run bun verify scripts/verify-cloud-usage.ts
run bun verify scripts/verify-cloud-feedback.ts

echo "All cloud checks passed for $(git rev-parse --short HEAD)."
echo

if [ "$deploy" -ne 1 ]; then
  echo "To deploy, run:"
  echo
  echo "  fly deploy"
  echo
  echo "(or scripts/deploy-cloud.sh --deploy to run it from here after a typed confirmation)"
  exit 0
fi

printf 'Type "deploy" to run fly deploy for %s: ' "$(git rev-parse --short HEAD)"
read -r answer
if [ "$answer" != "deploy" ]; then
  echo "not deploying" >&2
  exit 1
fi
fly deploy
