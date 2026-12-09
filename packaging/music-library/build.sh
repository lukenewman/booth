#!/bin/bash
# Builds Booth's reader for the Music app's library (BOO-259), which ships
# inside booth.app and the Intel zip beside ffmpeg.
#
#   packaging/music-library/build.sh arm64|x64   → packaging/music-library/out/<arch>/booth-music-library
#
# Needs the Swift compiler from Xcode's command-line tools. A finished build is
# kept until main.swift or this script changes.
set -euo pipefail

ARCH="${1:?usage: build.sh arm64|x64}"
case "$ARCH" in
	arm64) TARGET=arm64-apple-macos11 ;;
	x64) TARGET=x86_64-apple-macos11 ;;
	*) echo "build.sh: arch must be arm64 or x64" >&2; exit 1 ;;
esac

HERE="$(cd "$(dirname "$0")" && pwd)"
OUT="$HERE/out/$ARCH"
STAMP="$(cat "$HERE/main.swift" "$HERE/build.sh" | shasum -a 256 | cut -c1-16)"
if [ -x "$OUT/booth-music-library" ] && [ "$(cat "$OUT/.stamp" 2>/dev/null)" = "$STAMP" ]; then
	exit 0
fi
mkdir -p "$OUT"
xcrun swiftc -O -target "$TARGET" "$HERE/main.swift" -o "$OUT/booth-music-library.tmp"
mv "$OUT/booth-music-library.tmp" "$OUT/booth-music-library"
echo "$STAMP" > "$OUT/.stamp"
