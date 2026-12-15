-- House part numbers (HS-7, 2026-12-02): the paperwork runner also looks up CONSUMABLE parts per thing (filters with their size, bulbs, batteries,
-- the vacuum / water-heater consumables the manual lists). What it finds is a pending suggestion (one row per thing per look-up, parts as JSON);
-- Add copies the parts into item_parts, which the thing's page and the "Parts for the store" list read. Undo removes what Add made.
CREATE TABLE part_finds (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id     INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  state       TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','applied','dismissed','none')),
  parts       TEXT NOT NULL DEFAULT '[]',
  source_url  TEXT,
  found_at    TEXT NOT NULL DEFAULT (datetime('now')),
  resolved_at TEXT,
  resolved_by TEXT
);
CREATE INDEX part_finds_item ON part_finds(item_id);

CREATE TABLE item_parts (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id  INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  find_id  INTEGER REFERENCES part_finds(id) ON DELETE SET NULL,
  kind     TEXT NOT NULL,
  name     TEXT NOT NULL,
  spec     TEXT,
  note     TEXT,
  added_at TEXT NOT NULL DEFAULT (datetime('now')),
  added_by TEXT
);
CREATE INDEX item_parts_item ON item_parts(item_id);

-- Which items of a run were also asked for parts (the rest were only asked for paperwork).
ALTER TABLE paperwork_runs ADD COLUMN parts_ids TEXT;
