-- 018_warranty_walks.sql (2026-12-11, overnight queue "House: a warranty walk before every warranty ends").
-- 60 days before a thing's warranty ends, House adds a "Warranty walk" (one per week of end dates, src/walks.js): try every feature while
-- repairs are still free. warranty_until is the end date the walk was made for, so a later change of the date moves the thing (if not done).
CREATE TABLE warranty_walks (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  week       TEXT NOT NULL,               -- Monday of the week the warranties end
  due_on     TEXT NOT NULL,               -- 60 days before the earliest end date in the walk
  done_on    TEXT,
  done_by    TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE warranty_walk_items (
  walk_id        INTEGER NOT NULL REFERENCES warranty_walks(id) ON DELETE CASCADE,
  item_id        INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  warranty_until TEXT NOT NULL,
  PRIMARY KEY (walk_id, item_id)
);
CREATE INDEX warranty_walk_items_item ON warranty_walk_items(item_id);

-- The "test every feature" checklist on each thing: drafted once by the night paperwork look-up, editable, never overwritten once edited.
ALTER TABLE items ADD COLUMN feature_checklist TEXT;                         -- one step per line
ALTER TABLE items ADD COLUMN checklist_edited INTEGER NOT NULL DEFAULT 0;    -- 1 once a person saved it: the look-up never touches it again
ALTER TABLE items ADD COLUMN checklist_asked_at TEXT;                        -- when the look-up was asked for it (asked once per thing)
ALTER TABLE paperwork_runs ADD COLUMN checklist_ids TEXT;                    -- JSON ids the run was asked to draft a checklist for
