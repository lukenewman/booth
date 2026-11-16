-- What a catalog (Music.app) calls each file it lists (BOO-112): title,
-- artist, album, album artist, year, track number, as JSON. Going back from
-- a managed copy shows these names again, so comparing a copy's names with
-- them is what tells which renames would be lost.
ALTER TABLE catalog_entry ADD COLUMN names TEXT;
