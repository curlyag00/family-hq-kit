-- Paperwork finder (2026-10-24): a nightly runner (as Alex, web search only) looks up the manual link and the maker's usual warranty for
-- items that have a brand and model but no manual or no warranty date. What it finds is a SUGGESTION here: nothing touches the item until
-- someone taps Add, and Add remembers the old values so it can be undone.
CREATE TABLE paperwork_finds (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id             INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  state               TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','applied','dismissed','none')),
  manual_url          TEXT,
  warranty_months     INTEGER,
  source_url          TEXT,
  note                TEXT,
  found_at            TEXT NOT NULL DEFAULT (datetime('now')),
  resolved_at         TEXT,
  resolved_by         TEXT,
  prev_manual_url     TEXT,
  prev_warranty_until TEXT
);
CREATE INDEX paperwork_finds_item ON paperwork_finds(item_id);

-- One row per look-up run. 'requested' = someone pressed "Look for paperwork" and the runner has not claimed it yet.
CREATE TABLE paperwork_runs (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  status      TEXT NOT NULL CHECK (status IN ('requested','running','done','failed')),
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  started_at  TEXT,
  finished_at TEXT,
  item_ids    TEXT,
  found       INTEGER,
  error       TEXT
);
