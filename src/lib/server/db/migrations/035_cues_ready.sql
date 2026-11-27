-- Booth's cues for an audio file (BOO-145 milestone 3): the whole set as JSON,
-- [{ num: 0-7 hot A-H or -1 memory, ms, name, rgb: [r,g,b] | null }]. Times on
-- the decoded-audio clock, like grid_edit; the stick writer adds the shift.
-- An empty set is a real state (every cue deleted): rekordbox's don't come back.
-- No foreign key: found by fingerprint after a takeover, like grid_edit.
CREATE TABLE cue_set (
  file_id     TEXT PRIMARY KEY,
  fingerprint TEXT,
  cues        TEXT NOT NULL,
  edited_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX cue_set_fingerprint ON cue_set(fingerprint);

-- "Mark ready": you say this file is gig-ready whatever Booth thinks. Cleared
-- when the file changes on disk.
CREATE TABLE ready_mark (
  file_id     TEXT PRIMARY KEY,
  fingerprint TEXT,
  edited_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX ready_mark_fingerprint ON ready_mark(fingerprint);
