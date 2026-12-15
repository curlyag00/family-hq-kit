-- 002_tasks.sql: the real tables. Each OCCURRENCE of a repeating task is its own row (series_id groups them).
DROP TABLE IF EXISTS items;

CREATE TABLE tasks (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  series_id   INTEGER NOT NULL,
  title       TEXT NOT NULL,
  notes       TEXT NOT NULL DEFAULT '',
  assignee    TEXT NOT NULL,          -- an email from access\people.json
  created_by  TEXT NOT NULL,
  due_date    TEXT,                   -- YYYY-MM-DD, America/Chicago
  due_time    TEXT,                   -- HH:MM
  remind_at   TEXT,                   -- HH:MM on the due day
  repeat      TEXT,                   -- JSON rule (src/repeat.js) or NULL
  important   INTEGER NOT NULL DEFAULT 0,
  done_at     TEXT,                   -- ISO UTC
  done_by     TEXT,
  skipped     INTEGER NOT NULL DEFAULT 0,
  spawned_id  INTEGER,                -- the next occurrence made when this one was finished (removed again on Undo)
  deleted_at  TEXT,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX tasks_assignee ON tasks (assignee, done_at, deleted_at);
CREATE INDEX tasks_due ON tasks (due_date);

CREATE TABLE checklist (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id  INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  pos      INTEGER NOT NULL DEFAULT 0,
  text     TEXT NOT NULL,
  done     INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX checklist_task ON checklist (task_id);

CREATE TABLE activity (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id  INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  who      TEXT,                      -- email, or NULL for the app itself
  kind     TEXT NOT NULL,             -- created assigned edited note done reopened skipped deleted pushed
  text     TEXT NOT NULL DEFAULT ''
);
CREATE INDEX activity_task ON activity (task_id, id);

-- One row per push attempt. UNIQUE claims a push BEFORE it is sent, so a restart or a second timer tick can never send it twice.
CREATE TABLE pushes (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id  INTEGER NOT NULL,
  occ_date TEXT,
  kind     TEXT NOT NULL,             -- remind | due | done
  to_email TEXT NOT NULL,
  at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  result   TEXT,
  UNIQUE (task_id, kind, to_email)
);
