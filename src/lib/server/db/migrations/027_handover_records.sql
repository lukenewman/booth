-- Hand-over records that survive every failure (review of BOO-102 step 7):
-- one row per track for as long as anything about it differs from before
-- hand-over. `place` is where the original is ('home', 'moving', 'kept');
-- `music_on_copy` is 1 from just before Music.app is told to play Booth's
-- copy until it has been pointed back; `complete` is 1 once every original of
-- the release has moved, so a crash mid hand-over is told apart from a
-- finished one and rolled back as a whole at start.
CREATE TABLE handover_file_new (
  original_id    TEXT PRIMARY KEY REFERENCES audio_file(id) ON DELETE CASCADE,
  unit           TEXT NOT NULL,
  from_path      TEXT NOT NULL,
  kept_path      TEXT NOT NULL,
  music_id       TEXT,
  place          TEXT NOT NULL CHECK (place IN ('home', 'moving', 'kept')),
  music_on_copy  INTEGER NOT NULL DEFAULT 0,
  complete       INTEGER NOT NULL DEFAULT 0,
  handed_over_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
INSERT INTO handover_file_new (original_id, unit, from_path, kept_path, music_id, place, music_on_copy, complete, handed_over_at)
  SELECT original_id, unit, from_path, kept_path, music_id, state, CASE WHEN music_id IS NULL THEN 0 ELSE 1 END, 1, handed_over_at FROM handover_file;
DROP TABLE handover_file;
ALTER TABLE handover_file_new RENAME TO handover_file;
CREATE INDEX handover_file_unit ON handover_file(unit);
CREATE INDEX handover_file_from ON handover_file(from_path);
