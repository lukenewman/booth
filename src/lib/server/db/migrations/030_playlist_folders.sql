-- Playlist folders, and a record of what was imported from other apps
-- (docs/superpowers/specs/2026-11-22-playlist-import-design.md).
-- A folder nests under an optional parent; a playlist sits in one folder or
-- at the top level. Deleting a folder moves its contents up in code first.
CREATE TABLE playlist_folder (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  parent_id  TEXT REFERENCES playlist_folder(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_playlist_folder_parent ON playlist_folder(parent_id);
ALTER TABLE playlist ADD COLUMN folder_id TEXT REFERENCES playlist_folder(id);

-- What came from where: one row per imported playlist or folder, keyed by the
-- source app and its own id for it. Powers "imported on <date>" and folder reuse.
CREATE TABLE playlist_import (
  source      TEXT NOT NULL,
  source_id   TEXT NOT NULL,
  kind        TEXT NOT NULL CHECK (kind IN ('folder', 'playlist')),
  booth_id    TEXT NOT NULL,
  imported_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (source, source_id)
);
