#!/bin/sh
# The receiver's container entrypoint, as Booth Cloud's does it. A fresh Fly
# volume (or a Docker bind mount) is owned by root, so as root: hand /data to
# the image's unprivileged `bun` user, then drop to it for the server itself.
set -eu
data="${BOOTH_USAGE_DATA:-/data}"
if [ "$(id -u)" = "0" ]; then
  mkdir -p "$data"
  [ "$(stat -c %u "$data")" = "$(id -u bun)" ] || chown -R bun:bun "$data"
  exec setpriv --reuid=bun --regid=bun --init-groups "$@"
fi
exec "$@"
