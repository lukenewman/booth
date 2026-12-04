-- rekordbox is imported when you ask, with two choices (BOO-146).

-- What you chose at the last import: rekordbox's beat grids for every track it
-- analysed; its cues and loops; and, under cues, rekordbox's grid on the tracks
-- it gave cues. One row; none until the first import asks. In the database, not
-- the settings file, so Booth Cloud resolves tempo and readiness the same way.
CREATE TABLE rekordbox_choice (
  id        INTEGER PRIMARY KEY CHECK (id = 1),
  grids     INTEGER NOT NULL,
  cues      INTEGER NOT NULL,
  cues_grid INTEGER NOT NULL,
  chosen_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- Where a cue set came from: mine (you saved it, even an empty one) or imported
-- from rekordbox's export, in which case import_key says which export content it
-- came from so an unchanged export isn't re-imported. Existing sets are mine.
-- No CHECK on origin: cues read back from a player will add a value, and SQLite
-- can only change a CHECK by rebuilding the table. The writer validates it.
ALTER TABLE cue_set ADD COLUMN origin TEXT NOT NULL DEFAULT 'mine';
ALTER TABLE cue_set ADD COLUMN import_key TEXT;

-- How rekordbox's grid for a track compares with Booth's, kept per track so the
-- compare view and the import summary need no re-analysis. analysed_at and
-- rekordbox_key say what it was worked out from; a stale row is recomputed.
-- diff is the biggest way they differ (agree when they don't); aligned is the
-- share of the slower grid's beats within 25 ms. has_cues: rekordbox gives the
-- track at least one cue. No foreign key, like grid_edit.
CREATE TABLE grid_compare (
  track_id      TEXT PRIMARY KEY,
  file_id       TEXT NOT NULL,
  analysed_at   TEXT NOT NULL,
  rekordbox_key TEXT NOT NULL,
  diff          TEXT NOT NULL CHECK (diff IN ('agree', 'bar1', 'tempo', 'drift', 'half_beat', 'offset', 'variable')),
  aligned       REAL,
  booth_bpm     REAL,
  rekordbox_bpm REAL,
  has_cues      INTEGER NOT NULL
);

-- Dev only: whose grid was right on a track where they differ, to test the
-- claim behind "Import beat grids" being off by default. Never leaves the Mac:
-- the Booth Cloud snapshot deletes it.
CREATE TABLE grid_verdict (
  track_id TEXT PRIMARY KEY,
  file_id  TEXT NOT NULL,
  diff     TEXT NOT NULL,
  verdict  TEXT NOT NULL CHECK (verdict IN ('booth', 'rekordbox', 'both_wrong', 'cant_tell')),
  at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
