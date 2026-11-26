-- Booth's own analysis of each audio file (docs/superpowers/specs/2026-11-24-sync-to-stick-design.md):
-- tempo and beat grid here, waveforms as files under BOOTH_ANALYSIS_PATH. Keyed by
-- the file, not the track, so a moved or re-keyed file keeps its analysis.
-- status: ok (grid and tempo), no_pulse (no steady beat; waveform only),
-- no_grid (this machine can't run the beat tracker; waveform only), failed (decode error).
CREATE TABLE file_analysis (
  file_id        TEXT PRIMARY KEY REFERENCES audio_file(id) ON DELETE CASCADE,
  version        INTEGER NOT NULL,
  status         TEXT NOT NULL CHECK (status IN ('ok', 'no_pulse', 'no_grid', 'failed')),
  file_size      INTEGER,
  file_mtime_ms  INTEGER,
  duration_ms    INTEGER,
  bpm            REAL,
  grid_period_ms REAL,
  grid_offset_ms REAL,
  grid_bar_phase INTEGER,
  grid_shift_ms  REAL,
  has_waveform   INTEGER NOT NULL DEFAULT 0,
  error          TEXT,
  attempts       INTEGER NOT NULL DEFAULT 0,
  analysed_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
