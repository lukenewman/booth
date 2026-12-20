-- What rekordbox's import brings in (BOO-341), beside its cue and grid choices.
ALTER TABLE rekordbox_choice ADD COLUMN bring TEXT;      -- library | playlists | none; NULL: never asked
ALTER TABLE rekordbox_choice ADD COLUMN picked TEXT;     -- JSON [{id, name}]: the export has no playlist ids
ALTER TABLE rekordbox_choice ADD COLUMN unfinished TEXT; -- JSON of the request while an import runs
