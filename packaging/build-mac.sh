#!/bin/bash
# Builds the downloadable Mac zips: dist/booth-<version>-mac-<arch>.zip.
# Each one bundles the Bun runtime, so the person running it needs nothing
# installed. Usage: packaging/build-mac.sh [arm64|x64]...  (default: both)
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
packaging/require-discogs-key.sh

VERSION="${BOOTH_VERSION:-$(git describe --tags --always --dirty)}"
BUN_VERSION="$(bun --version)"
ARCHES=("$@"); [ ${#ARCHES[@]} -eq 0 ] && ARCHES=(arm64 x64)

# Booth Cloud is on in builds made here and off in release builds until billing is in (BOO-238).
# GitHub Actions sets CI; the release workflow also passes VITE_BOOTH_CLOUD_FEATURE=0 itself.
export VITE_BOOTH_CLOUD_FEATURE="${VITE_BOOTH_CLOUD_FEATURE:-$([ -n "${CI:-}" ] && echo 0 || echo 1)}"
bun run build

# Arch-independent part, staged once: built server, its runtime deps, migrations.
STAGE="$ROOT/dist/stage"
rm -rf "$STAGE" && mkdir -p "$STAGE/app"
cp -R build "$STAGE/app/build"
cp package.json bun.lock "$STAGE/app/"
cp -R src/lib/server/db/migrations "$STAGE/app/migrations"
cp desktop/settings.env.example "$STAGE/app/"
(cd "$STAGE/app" && bun install --production --frozen-lockfile --ignore-scripts)
rm "$STAGE/app/package.json" "$STAGE/app/bun.lock"
# The beat tracker's runtime is native and ships no Intel Mac build, so the zips
# leave it out: they get waveforms and the old tempo estimate, no beat grids
# (the Analysis panel says so). The Apple Silicon DMG carries it.
rm -rf "$STAGE/app/node_modules/onnxruntime-node" "$STAGE/app/node_modules/onnxruntime-common"
if find "$STAGE/app/node_modules" -name '*.node' | grep -q .; then
  echo "native module in node_modules — zips would not be arch-independent" >&2
  exit 1
fi
echo "$VERSION" > "$STAGE/app/VERSION"

for ARCH in "${ARCHES[@]}"; do
  case "$ARCH" in
    arm64) BUN_TARGET=bun-darwin-aarch64 ;;
    x64)   BUN_TARGET=bun-darwin-x64-baseline ;;  # runs on Intel Macs without AVX2
    *) echo "unknown arch: $ARCH" >&2; exit 1 ;;
  esac

  OUT="$ROOT/dist/$ARCH/booth"
  rm -rf "$ROOT/dist/$ARCH" && mkdir -p "$OUT"
  cp -R "$STAGE/app" "$OUT/app"
  cp packaging/booth.command packaging/README.txt "$OUT/"
  # Booth's own ffmpeg and ffprobe (BOO-248), built once per arch and reused.
  packaging/ffmpeg/build.sh "$ARCH"
  mkdir -p "$OUT/app/bin"
  cp "packaging/ffmpeg/out/$ARCH"/{ffmpeg,ffprobe,LICENSE-ffmpeg.txt} "$OUT/app/bin/"
  # Booth's reader for the Music app's library (BOO-259).
  packaging/music-library/build.sh "$ARCH"
  cp "packaging/music-library/out/$ARCH/booth-music-library" "$OUT/app/bin/"

  CACHE="$ROOT/dist/cache/$BUN_TARGET-$BUN_VERSION.zip"
  mkdir -p "$ROOT/dist/cache"
  [ -f "$CACHE" ] || curl -fL -o "$CACHE" \
    "https://github.com/oven-sh/bun/releases/download/bun-v$BUN_VERSION/$BUN_TARGET.zip"
  mkdir -p "$OUT/app/runtime"
  unzip -jq "$CACHE" "$BUN_TARGET/bun" -d "$OUT/app/runtime"

  ZIP="$ROOT/dist/booth-$VERSION-mac-$ARCH.zip"
  rm -f "$ZIP"
  (cd "$ROOT/dist/$ARCH" && ditto -c -k --keepParent booth "$ZIP")
  echo "→ $ZIP ($(du -h "$ZIP" | cut -f1))"
done
