-- The drive a stick was last seen on (diskutil's volume UUID), so a stick whose
-- record was deleted (e.g. its PIONEER folder thrown away) is still recognised
-- as the same stick rather than set up again as a second one (BOO-268).
ALTER TABLE stick ADD COLUMN volume_uuid TEXT;
