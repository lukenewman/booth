-- Your fix to a file's beat grid (BOO-145 milestone 2). The whole grid, not a
-- delta, so re-analysis can't move it: tempo in hundredths of a BPM (what a
-- stick carries), the first beat at or after zero and its place in the bar.
-- Times are on the decoded-audio clock (what ffmpeg and the browser decode,
-- encoder delay dropped), never rekordbox's: the shift to rekordbox's clock is
-- added only when writing a stick, so correcting that shift never moves an edit.
-- No foreign key: when Booth takes over a file its copy is a new row, and the
-- edit is found again by fingerprint after the original row goes.
-- kind: edited, or confirmed ("Grid looks right": the grid as it was, pinned).
-- base: whose grid was showing when the edit began. Laptop-only: not edits in
-- the cloud edit log.
CREATE TABLE grid_edit (
  file_id           TEXT PRIMARY KEY,
  fingerprint       TEXT,
  tempo_centi       INTEGER NOT NULL CHECK (tempo_centi BETWEEN 2000 AND 40000),
  first_beat_ms     REAL NOT NULL,
  first_beat_in_bar INTEGER NOT NULL CHECK (first_beat_in_bar BETWEEN 1 AND 4),
  kind              TEXT NOT NULL CHECK (kind IN ('edited', 'confirmed')),
  base              TEXT NOT NULL CHECK (base IN ('booth', 'rekordbox', 'none')),
  edited_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX grid_edit_fingerprint ON grid_edit(fingerprint);

-- The file's encoder delay as ffprobe reports it (its start time), so the shift
-- to rekordbox's clock is worked out when needed and a corrected format
-- adjustment needs no re-analysis. And how well the tracker's beats fit the grid.
ALTER TABLE file_analysis ADD COLUMN start_ms REAL;
ALTER TABLE file_analysis ADD COLUMN grid_confidence REAL;
