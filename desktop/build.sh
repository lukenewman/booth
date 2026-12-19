#!/bin/bash
# Builds booth.app for this Mac's architecture (Hutch builds for the host only).
# Needs Bun and Hutch on PATH; see "Desktop app" in docs/CONTEXT.md.
#
#   desktop/build.sh            stable build → desktop/artifacts/ (DMG + update files)
#   desktop/build.sh dev        quick unpackaged build → desktop/build/dev-*/booth-dev.app
set -euo pipefail

ENV="${1:-stable}"
DESKTOP="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(dirname "$DESKTOP")"
"$ROOT/packaging/require-discogs-key.sh"

# Booth Cloud is on in builds made here and off in release builds until billing is in (BOO-238).
# GitHub Actions sets CI; the release workflow also passes VITE_BOOTH_CLOUD_FEATURE=0 itself.
export VITE_BOOTH_CLOUD_FEATURE="${VITE_BOOTH_CLOUD_FEATURE:-$([ -n "${CI:-}" ] && echo 0 || echo 1)}"
# 1. Booth's production server, with only its runtime dependencies.
(cd "$ROOT" && bun run build)
STAGE="$DESKTOP/booth"
rm -rf "$STAGE" && mkdir -p "$STAGE"
cp -R "$ROOT/build" "$STAGE/build"
cp -R "$ROOT/src/lib/server/db/migrations" "$STAGE/migrations"
cp "$DESKTOP/settings.env.example" "$STAGE/"
cp "$ROOT/package.json" "$ROOT/bun.lock" "$STAGE/"
(cd "$STAGE" && bun install --production --frozen-lockfile --ignore-scripts)
rm "$STAGE/package.json" "$STAGE/bun.lock"
# The beat tracker's runtime carries Linux and Windows binaries too (~200 MB); the Mac app needs only its own.
rm -rf "$STAGE"/node_modules/onnxruntime-node/bin/napi-v*/{linux,win32}

# Booth's own ffmpeg and ffprobe (BOO-248): nobody should need Homebrew. Built once and reused.
ARCH="$([ "$(uname -m)" = arm64 ] && echo arm64 || echo x64)"
"$ROOT/packaging/ffmpeg/build.sh" "$ARCH"
mkdir -p "$STAGE/bin"
cp "$ROOT/packaging/ffmpeg/out/$ARCH"/{ffmpeg,ffprobe,LICENSE-ffmpeg.txt} "$STAGE/bin/"
# Booth's reader for the Music app's library (BOO-259).
"$ROOT/packaging/music-library/build.sh" "$ARCH"
cp "$ROOT/packaging/music-library/out/$ARCH/booth-music-library" "$STAGE/bin/"

# 2. Dock icon, drawn by the same script as the web icons.
rm -rf "$DESKTOP/icon.iconset"
bun "$ROOT/scripts/gen-icons.ts" --mac "$DESKTOP/icon.iconset"

# 3. The app.
cd "$DESKTOP"
hutch install --frozen-lockfile
rm -rf artifacts
hutch electrobun build --env="$ENV"

# 4. The download window: drag booth onto Applications (BOO-281). Electrobun's DMG has a plain one.
if [ "$ENV" = stable ]; then
	for dmg in artifacts/*.dmg; do "$DESKTOP/dmg/build.sh" "$dmg"; done
fi
