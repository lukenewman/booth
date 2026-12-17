-- What a drive already held when it was set up (playlist folders and rekordbox
-- playlists, and which of Booth's playlists they match), as JSON; and whether
-- its first sync clears out the matched folders. Both only matter until that
-- first sync completes (BOO-269).
ALTER TABLE stick ADD COLUMN found TEXT;
ALTER TABLE stick ADD COLUMN clear_folders INTEGER NOT NULL DEFAULT 0;
