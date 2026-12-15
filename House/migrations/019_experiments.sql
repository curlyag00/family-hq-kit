-- House experiments (2026-12-12, overnight queue): a dated change to the house, judged by Energy 28 days later on same-weather days.
-- `source` ties a suggestion-made experiment to what suggested it ('project:<id>' / 'item:<id>'); NULL = marked by hand.
-- `result` = Energy's GET /api/before-after answer (JSON) once complete; `event_at` = when the hub event was posted (once).
ALTER TABLE projects ADD COLUMN done_on TEXT;    -- set when a project is saved as done (the date a suggestion offers)
CREATE TABLE experiments (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  changed_on TEXT NOT NULL,
  name       TEXT NOT NULL,
  note       TEXT,
  source     TEXT UNIQUE,
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  result     TEXT,
  judged_at  TEXT,
  event_at   TEXT
);
-- A suggestion someone said "not this one" to never comes back.
CREATE TABLE experiment_skips (
  source     TEXT PRIMARY KEY,
  skipped_at TEXT NOT NULL DEFAULT (datetime('now'))
);
INSERT INTO experiments (changed_on, name, note, created_by) VALUES
 ('2026-08-26', 'Upstairs AC compressor replaced', 'The upstairs outdoor unit''s compressor was swapped. Upstairs had been running warm in August.', 'seed');
