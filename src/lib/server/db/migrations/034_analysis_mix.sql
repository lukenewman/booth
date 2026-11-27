-- DJ mixes (files over half an hour) are skipped before decoding: decoding a
-- multi-hour mix whole ran the analysis worker out of memory, and a mix has no
-- one grid anyway. status gains 'mix' (length recorded, no waveform or grid).
-- The out-of-memory failures are cleared so they're picked up again, as mixes
-- or, for tracks that failed beside one, analysed properly.
CREATE TABLE file_analysis_new (
  file_id         TEXT PRIMARY KEY REFERENCES audio_file(id) ON DELETE CASCADE,
  version         INTEGER NOT NULL,
  status          TEXT NOT NULL CHECK (status IN ('ok', 'no_pulse', 'no_grid', 'mix', 'failed')),
  file_size       INTEGER,
  file_mtime_ms   INTEGER,
  duration_ms     INTEGER,
  bpm             REAL,
  grid_period_ms  REAL,
  grid_offset_ms  REAL,
  grid_bar_phase  INTEGER,
  grid_shift_ms   REAL,
  has_waveform    INTEGER NOT NULL DEFAULT 0,
  error           TEXT,
  attempts        INTEGER NOT NULL DEFAULT 0,
  analysed_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  start_ms        REAL,
  grid_confidence REAL
);
INSERT INTO file_analysis_new (file_id, version, status, file_size, file_mtime_ms, duration_ms, bpm, grid_period_ms, grid_offset_ms,
  grid_bar_phase, grid_shift_ms, has_waveform, error, attempts, analysed_at, start_ms, grid_confidence)
SELECT file_id, version, status, file_size, file_mtime_ms, duration_ms, bpm, grid_period_ms, grid_offset_ms,
  grid_bar_phase, grid_shift_ms, has_waveform, error, attempts, analysed_at, start_ms, grid_confidence
FROM file_analysis WHERE NOT (status = 'failed' AND error = 'Out of memory');
DROP TABLE file_analysis;
ALTER TABLE file_analysis_new RENAME TO file_analysis;
