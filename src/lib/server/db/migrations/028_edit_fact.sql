-- Booth Cloud (P-BOO-4): when each hand-made fact last changed and on which
-- device, so an edit arriving from another device applies only if it is newer.
-- Newest wins, per fact: "this track's star", "this section's order". A fact
-- never changed through an edit has no row, and any edit wins over it.
CREATE TABLE edit_fact (
  fact_key  TEXT PRIMARY KEY,
  at        TEXT NOT NULL,
  origin    TEXT NOT NULL
);
