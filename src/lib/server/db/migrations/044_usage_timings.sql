-- How long the slow jobs take (BOO-243): each file's analysis, and every stick
-- sync. Booth kept only each stick's last sync before this.
ALTER TABLE file_analysis ADD COLUMN took_ms INTEGER; -- null: analysed before this, or failed

CREATE TABLE stick_sync (
  id          TEXT PRIMARY KEY,
  stick_id    TEXT NOT NULL REFERENCES stick(id) ON DELETE CASCADE,
  started_at  TEXT NOT NULL,
  finished_at TEXT,
  outcome     TEXT,    -- 'done' or the problem's kind; null: booth quit partway. Never a message.
  took_ms     INTEGER, -- without time spent waiting for picks
  tracks      INTEGER  -- songs copied; null unless done
);
