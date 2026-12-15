-- 005 (2026-11-12, batch B27): checklist templates (TD2-3), a picture per task (TD2-4), per-person due time and morning list push (TD2-5),
-- the family goal (TD2-6). Rollback: ignore the new tables and the icon column.
ALTER TABLE tasks ADD COLUMN icon TEXT;

CREATE TABLE templates (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  name        TEXT NOT NULL,
  items       TEXT NOT NULL,            -- JSON array of strings
  created_by  TEXT NOT NULL,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE person_settings (
  email       TEXT PRIMARY KEY,
  due_time    TEXT,                     -- HH:MM for a task with a date and no time; NULL = 18:00
  list_push   INTEGER NOT NULL DEFAULT 0,
  list_time   TEXT NOT NULL DEFAULT '07:00',
  updated_by  TEXT,
  updated_at  TEXT
);

CREATE TABLE family_goal (
  id          INTEGER PRIMARY KEY CHECK (id = 1),
  per_kid     INTEGER NOT NULL,
  reward      TEXT NOT NULL,
  set_by      TEXT,
  set_at      TEXT
);