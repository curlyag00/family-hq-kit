-- 004_time_requests.sql: TD-2, a kid asks a parent for more time on a task the parent gave them. The kid never edits the date:
-- an adult approves (the date moves) or declines. One PENDING request per task (the partial unique index).
CREATE TABLE time_requests (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id       INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  requested_by  TEXT NOT NULL,
  new_date      TEXT NOT NULL,        -- YYYY-MM-DD
  new_time      TEXT,                 -- HH:MM or NULL (keep the task's time)
  note          TEXT NOT NULL DEFAULT '',
  status        TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','declined','withdrawn')),
  decided_by    TEXT,
  decided_at    TEXT,
  decision_note TEXT NOT NULL DEFAULT '',
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE UNIQUE INDEX time_requests_one_pending ON time_requests (task_id) WHERE status = 'pending';
CREATE INDEX time_requests_status ON time_requests (status, task_id);
