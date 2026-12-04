-- Backing up to Booth Cloud (BOO-125). A cloud destination is a
-- backup_destination of kind 'cloud' whose path is the cloud's address; its
-- backup_item rows name the audio object (dest_path) and the whole file's
-- sha256, so status and "releases not backed up" work unchanged.
--
-- backup_destination is rebuilt to widen its kind check. Dropping it with
-- foreign keys on would delete every run and item through ON DELETE CASCADE,
-- so its two child tables are rebuilt alongside and dropped first. Renaming a
-- table rewrites the references to it, so the children end up pointing at
-- backup_destination again.
CREATE TABLE backup_destination_new (
  id        TEXT PRIMARY KEY,
  kind      TEXT NOT NULL DEFAULT 'folder' CHECK (kind IN ('folder', 'cloud')),
  path      TEXT NOT NULL,
  active    INTEGER NOT NULL DEFAULT 1,
  same_disk INTEGER NOT NULL DEFAULT 0,
  added_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
INSERT INTO backup_destination_new (id, kind, path, active, same_disk, added_at)
  SELECT id, kind, path, active, same_disk, added_at FROM backup_destination;

CREATE TABLE backup_run_new (
  id             TEXT PRIMARY KEY,
  destination_id TEXT NOT NULL REFERENCES backup_destination_new(id) ON DELETE CASCADE,
  started_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  finished_at    TEXT,
  state          TEXT NOT NULL DEFAULT 'running' CHECK (state IN ('running', 'done', 'failed', 'stopped')),
  files_total    INTEGER NOT NULL DEFAULT 0,
  files_done     INTEGER NOT NULL DEFAULT 0,
  bytes_total    INTEGER NOT NULL DEFAULT 0,
  bytes_done     INTEGER NOT NULL DEFAULT 0,
  failed         TEXT,
  error          TEXT,
  files_copied   INTEGER NOT NULL DEFAULT 0,
  files_moved    INTEGER NOT NULL DEFAULT 0,
  files_checked  INTEGER NOT NULL DEFAULT 0,
  verify         INTEGER NOT NULL DEFAULT 0
);
INSERT INTO backup_run_new (id, destination_id, started_at, finished_at, state, files_total, files_done, bytes_total, bytes_done,
                            failed, error, files_copied, files_moved, files_checked, verify)
  SELECT id, destination_id, started_at, finished_at, state, files_total, files_done, bytes_total, bytes_done,
         failed, error, files_copied, files_moved, files_checked, verify FROM backup_run;

CREATE TABLE backup_item_new (
  destination_id TEXT NOT NULL REFERENCES backup_destination_new(id) ON DELETE CASCADE,
  file_id        TEXT NOT NULL,
  fingerprint    TEXT,
  sha256         TEXT,
  size           INTEGER NOT NULL,
  mtime_ms       INTEGER NOT NULL,
  dest_path      TEXT NOT NULL,
  backed_at      TEXT NOT NULL,
  PRIMARY KEY (destination_id, file_id)
);
INSERT INTO backup_item_new SELECT destination_id, file_id, fingerprint, sha256, size, mtime_ms, dest_path, backed_at FROM backup_item;

DROP TABLE backup_item;
DROP TABLE backup_run;
DROP TABLE backup_destination;
ALTER TABLE backup_destination_new RENAME TO backup_destination;
ALTER TABLE backup_run_new RENAME TO backup_run;
ALTER TABLE backup_item_new RENAME TO backup_item;
CREATE INDEX backup_run_started ON backup_run(destination_id, started_at DESC);

-- What Booth Cloud holds for each library file: the audio (or whole-file)
-- object, the tag object, and the file as it was when backed up. Forgetting
-- the audio_file forgets this row, which is what drops its names from the
-- used-list.
CREATE TABLE cloud_file (
  file_id      TEXT PRIMARY KEY REFERENCES audio_file(id) ON DELETE CASCADE,
  audio_name   TEXT NOT NULL,
  tags_name    TEXT,
  whole        INTEGER NOT NULL,
  audio_sha256 TEXT NOT NULL,
  file_sha256  TEXT NOT NULL,
  fingerprint  TEXT,
  size         INTEGER NOT NULL,
  mtime_ms     INTEGER NOT NULL,
  backed_at    TEXT NOT NULL
);

-- Booth-made files (cover art, analysis) backed up, by root and relative path.
CREATE TABLE cloud_extra (
  root     TEXT NOT NULL CHECK (root IN ('artwork', 'analysis')),
  rel_path TEXT NOT NULL,
  name     TEXT NOT NULL,
  size     INTEGER NOT NULL,
  mtime_ms INTEGER NOT NULL,
  PRIMARY KEY (root, rel_path)
);

-- A part upload in progress, so the next run resumes it. source is JSON
-- { path, start, length }; the salt is reused only after the span is re-read
-- and re-hashed (see cloudBackup/run.ts).
CREATE TABLE cloud_upload (
  name       TEXT PRIMARY KEY,
  upload_id  TEXT NOT NULL,
  salt       BLOB NOT NULL,
  size       INTEGER NOT NULL,
  source     TEXT NOT NULL,
  started_at TEXT NOT NULL
);

-- The places music lived in as of the last cloud run, so a restore on a new
-- Mac knows where Booth's folder and each folder source were.
CREATE TABLE backup_place (
  name TEXT PRIMARY KEY,
  path TEXT NOT NULL
);
