#!/bin/bash
# Repacks Electrobun's DMG with booth's download window (BOO-281): a background
# that says drag booth onto Applications, and what macOS asks on first launch.
# Electrobun's own DMG has a plain window, and opening booth from it fails.
#
#   desktop/dmg/build.sh <path/to/electrobun.dmg>   (replaces it in place)
#
# The booth.app inside is copied out untouched, so its signature holds; the
# update files beside the DMG aren't touched. Needs python3 (dmgbuild and Pillow
# go into a cached venv) and macOS's hdiutil.
set -euo pipefail

DMG="$1"
HERE="$(cd "$(dirname "$0")" && pwd)"
VENV="$HERE/.venv"
WORK="$(mktemp -d)"
MNT="$WORK/mnt"
trap 'hdiutil detach -quiet "$MNT" 2>/dev/null || true; rm -rf "$WORK"' EXIT

if [ ! -x "$VENV/bin/dmgbuild" ]; then
	python3 -m venv "$VENV"
	"$VENV/bin/pip" install --quiet --disable-pip-version-check dmgbuild==2.0.0 pillow==13.0.0
fi

hdiutil attach -quiet -nobrowse -readonly -mountpoint "$MNT" "$DMG"
APP="$(find "$MNT" -maxdepth 1 -name '*.app' | head -1)"
[ -n "$APP" ] || { echo "no .app in $DMG" >&2; exit 1; }
VOLUME="$(basename "$APP" .app)"
ditto "$APP" "$WORK/$(basename "$APP")"
hdiutil detach -quiet "$MNT"
codesign --verify --strict "$WORK/$(basename "$APP")"

"$VENV/bin/python" "$HERE/background.py" "$WORK/bg"
"$VENV/bin/dmgbuild" -s "$HERE/settings.py" \
	-D app="$WORK/$(basename "$APP")" -D background="$WORK/bg/background.png" \
	"$VOLUME" "$WORK/out.dmg"
mv "$WORK/out.dmg" "$DMG"
echo "download window added: $DMG"
