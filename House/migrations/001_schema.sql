-- Things the house owns: appliances, systems, devices. One row each.
CREATE TABLE items (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  name           TEXT NOT NULL,
  category       TEXT NOT NULL DEFAULT 'Other',
  room           TEXT,
  brand          TEXT,
  model          TEXT,
  serial         TEXT,
  purchased_on   TEXT,              -- ISO date
  price          REAL,
  vendor         TEXT,
  warranty_until TEXT,              -- ISO date
  manual_url     TEXT,
  notes          TEXT,
  retired_on     TEXT,              -- set when replaced/removed; kept for history
  created_at     TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Recurring upkeep. next due = last completion + interval; a task that has
-- never been done has no due date and shows as "not started" instead of
-- pretending to be overdue.
CREATE TABLE tasks (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  title       TEXT NOT NULL,
  item_id     INTEGER REFERENCES items(id) ON DELETE SET NULL,
  every_n     INTEGER NOT NULL CHECK (every_n > 0),
  every_unit  TEXT NOT NULL CHECK (every_unit IN ('day','week','month','year')),
  how_to      TEXT,
  active      INTEGER NOT NULL DEFAULT 1,
  snooze_until TEXT,                -- ISO date; hides from due lists until then
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE completions (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id  INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  done_on  TEXT NOT NULL,           -- ISO date
  done_by  TEXT,
  cost     REAL,
  notes    TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX completions_task ON completions(task_id, done_on);

-- Projects (the kitchen remodel, and whatever comes after it).
CREATE TABLE projects (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT NOT NULL,
  status     TEXT NOT NULL DEFAULT 'planning' CHECK (status IN ('planning','active','done','shelved')),
  budget     REAL,
  started_on TEXT,
  target_on  TEXT,
  notes      TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Money on a project. status separates what is only quoted from what is
-- committed (signed / ordered) and what has actually been paid.
CREATE TABLE expenses (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id  INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  description TEXT NOT NULL,
  vendor      TEXT,
  category    TEXT,
  amount      REAL NOT NULL,
  status      TEXT NOT NULL DEFAULT 'paid' CHECK (status IN ('quote','committed','paid')),
  dated       TEXT,                 -- ISO date
  notes       TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Decisions and to-dos on a project.
CREATE TABLE project_todos (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  title      TEXT NOT NULL,
  due_on     TEXT,
  done_on    TEXT,
  notes      TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Receipts, manuals, photos, quotes. Bytes live in data/files/<stored_name>.
CREATE TABLE files (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_type  TEXT NOT NULL CHECK (owner_type IN ('item','expense','project')),
  owner_id    INTEGER NOT NULL,
  filename    TEXT NOT NULL,
  mime        TEXT NOT NULL,
  size        INTEGER NOT NULL,
  stored_name TEXT NOT NULL UNIQUE,
  uploaded_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX files_owner ON files(owner_type, owner_id);
