-- CH2-4: a kid who is away (sick, travelling, new) counts as an automatic pass in the rotation until the date, so the others are not stuck
-- waiting on them. One row per kid; the row simply stops mattering after `until` (nothing to clean up).
CREATE TABLE away (
  kid    TEXT PRIMARY KEY,
  until  TEXT NOT NULL,        -- YYYY-MM-DD, the last day they are away
  set_by TEXT NOT NULL,
  set_at TEXT NOT NULL
);
