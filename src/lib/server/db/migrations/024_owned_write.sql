-- Edits waiting to be written into managed copies (BOO-112). One row per
-- track, whatever the number of edits: the write always takes the latest
-- state, so a burst of edits is one rewrite. Rows survive a restart.
CREATE TABLE owned_write (
  track_id   TEXT PRIMARY KEY,
  queued_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  attempts   INTEGER NOT NULL DEFAULT 0,
  last_error TEXT
);
