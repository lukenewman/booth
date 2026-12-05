-- Restores from Booth Cloud (BOO-126): files the library can't find brought
-- back where they were ('missing'), or a whole library onto a new Mac
-- ('new_mac'). Shaped like backup_run so the panel can show them the same way.
CREATE TABLE restore_run (
  id          TEXT PRIMARY KEY,
  kind        TEXT NOT NULL CHECK (kind IN ('missing', 'new_mac')),
  started_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  finished_at TEXT,
  state       TEXT NOT NULL DEFAULT 'running' CHECK (state IN ('running', 'done', 'failed', 'stopped')),
  files_total INTEGER NOT NULL DEFAULT 0,
  files_done  INTEGER NOT NULL DEFAULT 0,
  bytes_total INTEGER NOT NULL DEFAULT 0,
  bytes_done  INTEGER NOT NULL DEFAULT 0,
  restored    INTEGER NOT NULL DEFAULT 0,
  failed      TEXT,
  error       TEXT
);
CREATE INDEX restore_run_started ON restore_run(started_at DESC);
