#!/bin/bash
# The app's Discogs key is compiled into builds (BOO-339); without it "Log in with
# Discogs" can't work. A release must not ship like that, so on CI a missing key
# stops the build. Elsewhere it's only a warning. Never prints a value.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
for name in DISCOGS_CONSUMER_KEY DISCOGS_CONSUMER_SECRET; do
	[ -n "${!name:-}" ] && continue
	if [ -n "${CI:-}" ]; then
		echo "$name is not set: add it to the repo's GitHub secrets" >&2
		exit 1
	fi
	# Bun reads .env itself when it builds.
	grep -qE "^$name=.+" "$ROOT/.env" 2>/dev/null || echo "warning: $name is not set, so this build can't log in to Discogs" >&2
done
