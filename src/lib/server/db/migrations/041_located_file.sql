-- A missing file the user pointed Booth at (BOO-262). A catalog's export can
-- keep listing the old path until it's exported again (Music.app's export is
-- written by hand), so while a catalog still lists `from_path`, it is read as
-- `to_path`. Kept after, so history keyed by the old place still finds it.
CREATE TABLE located_file (
  from_path  TEXT PRIMARY KEY,
  to_path    TEXT NOT NULL,
  file_id    TEXT NOT NULL REFERENCES audio_file(id) ON DELETE CASCADE,
  located_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
