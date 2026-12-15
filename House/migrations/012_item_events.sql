-- HS2-2 (2026-11-12): one-off repairs and service visits on a thing, outside the recurring upkeep tasks
-- (completions need a task). Additive. Receipts for a repair go in the thing's own files.
CREATE TABLE item_events (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id     INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL DEFAULT 'repair' CHECK (kind IN ('repair', 'service', 'part', 'other')),
  happened_on TEXT NOT NULL,
  cost        REAL,
  vendor      TEXT,
  notes       TEXT,
  done_by     TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX item_events_item ON item_events(item_id, happened_on);
