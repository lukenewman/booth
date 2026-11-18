-- Hand-over (migration step 7, BOO-102): each original moved into the kept
-- originals folder, so hand-back can put it back and sync can still read an
-- export that lists the old path. `state` is 'moving' from just before the
-- rename until it's done, so a crash in between can be resolved at start.
-- `music_id` is the Music.app persistent ID Booth repointed, if any.
CREATE TABLE handover_file (
  original_id    TEXT PRIMARY KEY REFERENCES audio_file(id) ON DELETE CASCADE,
  unit           TEXT NOT NULL,
  from_path      TEXT NOT NULL,
  kept_path      TEXT NOT NULL,
  music_id       TEXT,
  state          TEXT NOT NULL CHECK (state IN ('moving', 'kept')),
  handed_over_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX handover_file_unit ON handover_file(unit);
CREATE INDEX handover_file_from ON handover_file(from_path);
