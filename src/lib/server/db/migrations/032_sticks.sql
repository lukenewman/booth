-- USB sticks Booth syncs (docs/superpowers/specs/2026-11-24-sync-to-stick-design.md).
-- id is the stick id in the record Booth keeps on the stick (PIONEER/booth/stick.json),
-- so a stick is recognised whatever its volume is called. Laptop-only: not edits.
CREATE TABLE stick (
  id                 TEXT PRIMARY KEY,
  name               TEXT NOT NULL,
  selection          TEXT NOT NULL DEFAULT '{"folderIds":[],"playlistIds":[]}',
  last_synced_at     TEXT,
  last_playlist_keys TEXT,
  last_result        TEXT,
  created_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
-- Drives the user said aren't DJ sticks, by volume UUID.
CREATE TABLE ignored_volume (
  volume_uuid TEXT PRIMARY KEY
);
