-- Pets (2026-10-30): who they are, what is coming up (vaccines, medication, checkups, grooming) and what was done.
-- A reminder repeats (every_months) or is one-off; marking it done writes a pet_log row and moves the due date on, and deleting
-- that row puts the date back (same idea as Vehicles' renewal_log). Vet emails can create reminders through the hub's inbox scan.
CREATE TABLE pets (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT NOT NULL,
  species    TEXT NOT NULL DEFAULT 'Dog',
  breed      TEXT,
  birthday   TEXT,
  weight_lb  REAL,
  vet        TEXT,
  vet_phone  TEXT,
  notes      TEXT,
  passed_on  TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE pet_reminders (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  pet_id       INTEGER NOT NULL REFERENCES pets(id) ON DELETE CASCADE,
  title        TEXT NOT NULL,
  kind         TEXT NOT NULL DEFAULT 'other' CHECK (kind IN ('vaccine','medication','visit','grooming','other')),
  due_on       TEXT,
  every_months INTEGER,
  cost         REAL,
  notes        TEXT
);
CREATE INDEX pet_reminders_pet ON pet_reminders(pet_id);

CREATE TABLE pet_log (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  pet_id      INTEGER NOT NULL REFERENCES pets(id) ON DELETE CASCADE,
  reminder_id INTEGER REFERENCES pet_reminders(id) ON DELETE SET NULL,
  title       TEXT NOT NULL,
  kind        TEXT NOT NULL DEFAULT 'other',
  done_on     TEXT NOT NULL,
  cost        REAL,
  notes       TEXT,
  due_was     TEXT,
  due_now     TEXT,
  done_by     TEXT
);
CREATE INDEX pet_log_pet ON pet_log(pet_id, done_on);
