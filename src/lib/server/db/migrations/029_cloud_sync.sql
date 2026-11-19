-- Booth Cloud (P-BOO-4): edits made on this Mac waiting to reach the cloud, in
-- order, and small sync state (the cursor into the cloud's edit log, what the
-- last snapshot covered). Rows exist only while a cloud is configured.
CREATE TABLE cloud_outbox (
  seq   INTEGER PRIMARY KEY AUTOINCREMENT,
  at    TEXT NOT NULL,
  body  TEXT NOT NULL
);
CREATE TABLE cloud_state (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
