-- Booth's own key for each analysed file (BOO-143), with how sure it is: the
-- correlation of the file's pitch-class profile with the winning key's (−1–1).
-- Spelled as rekordbox spells keys ("Am", "F#"). Null for files analysed before it.
ALTER TABLE file_analysis ADD COLUMN key TEXT;
ALTER TABLE file_analysis ADD COLUMN key_confidence REAL;
