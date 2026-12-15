-- 002_chores.sql: the real schema. Replaces the scaffold's example table.
DROP TABLE IF EXISTS items;

-- A standing job and its pay. Prices are set by Alex / Sam in the admin page; a chore with no price stays switched off.
CREATE TABLE chores (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  name         TEXT NOT NULL UNIQUE COLLATE NOCASE,
  pay_cents    INTEGER NOT NULL DEFAULT 0 CHECK (pay_cents >= 0 AND pay_cents <= 100000),
  repeat_days  INTEGER CHECK (repeat_days IS NULL OR (repeat_days >= 1 AND repeat_days <= 365)), -- NULL: an adult puts it up by hand
  auto_approve INTEGER NOT NULL DEFAULT 0,
  active       INTEGER NOT NULL DEFAULT 0,
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- One occurrence of a chore. open -> claimed -> done -> approved -> paid (or cancelled).
-- done_seq is the events.id of the moment it was marked done: the rotation compares passes against it. NULL again if sent back.
CREATE TABLE jobs (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  chore_id    INTEGER NOT NULL REFERENCES chores(id),
  state       TEXT NOT NULL DEFAULT 'open' CHECK (state IN ('open','claimed','done','approved','paid','cancelled')),
  pay_cents   INTEGER NOT NULL CHECK (pay_cents >= 0 AND pay_cents <= 100000),
  posted_at   TEXT NOT NULL,
  due         TEXT,
  claimed_by  TEXT,
  claimed_at  TEXT,
  done_at     TEXT,
  done_seq    INTEGER,
  approved_by TEXT,
  approved_at TEXT,
  payout_id   INTEGER REFERENCES payouts(id),
  note        TEXT
);
CREATE INDEX jobs_state ON jobs(state);
CREATE INDEX jobs_chore ON jobs(chore_id, claimed_by);

-- Everything that happens, in order. A pass (or a handed-back job) is what lets the kid who did a chore take it again.
CREATE TABLE events (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  at       TEXT NOT NULL,
  kind     TEXT NOT NULL,
  chore_id INTEGER,
  job_id   INTEGER,
  kid      TEXT,
  actor    TEXT,
  note     TEXT
);
CREATE INDEX events_chore ON events(chore_id, kind, kid);
CREATE INDEX events_job ON events(job_id);

CREATE TABLE payouts (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  kid         TEXT NOT NULL,
  total_cents INTEGER NOT NULL,
  jobs_count  INTEGER NOT NULL,
  paid_at     TEXT NOT NULL,
  paid_by     TEXT,
  note        TEXT
);

-- The starting list (Alex, 2026-10-30). Only mowing has a price; the rest switch on when a price is set in the admin page.
INSERT INTO chores (name, pay_cents, active) VALUES ('Mow front', 1000, 1), ('Mow back', 1500, 1);
INSERT INTO chores (name) VALUES
  ('Edging and weed-eating'), ('Blow the driveway and walks'), ('Rake leaves'), ('Pull weeds in the beds'), ('Storm yard cleanup'),
  ('Put out holiday lights'), ('Wash a car'), ('Vacuum the cars'), ('Clean the garage'), ('Hot tub water test'),
  ('Aquarium water change'), ('Pet care'), ('Clean the patio'), ('Wipe down the fridge'), ('Clean the bathrooms'),
  ('Mop the floors'), ('Extra dishwasher load'), ('Fold the family laundry'), ('Organize the pantry'), ('Remodel cleanup help');
