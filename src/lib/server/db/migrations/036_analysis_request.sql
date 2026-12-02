-- Files someone asked Booth to analyse (BOO-181): a track, a release or a
-- playlist's files. Analysis no longer runs over the whole library on its own;
-- the queue takes these, files already analysed (kept current), files headed
-- to a stick and the deck's open track, or everything when that's switched on.
-- No foreign key, like file_analysis: a file a sync drops just stops matching.
CREATE TABLE analysis_request (
  file_id      TEXT PRIMARY KEY,
  requested_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
