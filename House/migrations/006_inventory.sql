-- Home inventory (2026-10-16, roadmap P.4): a room-by-room view of the SAME items table, so the
-- appliances already registered count without being retyped. For an insurance claim the number that
-- matters is the cost to replace today, so items gain replacement_cost (+ qty); price stays the
-- purchase price. Totals use replacement_cost, else price, times qty.
ALTER TABLE items ADD COLUMN replacement_cost REAL;
ALTER TABLE items ADD COLUMN qty INTEGER NOT NULL DEFAULT 1;

CREATE TABLE rooms (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT NOT NULL UNIQUE,
  sort       INTEGER NOT NULL DEFAULT 0,
  walked_on  TEXT,                 -- ISO date of the last walk-through: "everything in here is listed"
  notes      TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- The vacuum's 10 mapped rooms (with the house's own names) plus the rest of the house; the user
-- approved this list 2026-10-16. Rename or add in the app.
INSERT INTO rooms (name, sort) VALUES
  ('Living Room', 10), ('Kitchen', 20), ('Dining Room', 30), ('Foyer', 40), ('Hallway', 50),
  ('Study', 60), ('Primary Bedroom', 70), ('Primary Bathroom', 80), ('Primary Closet', 90),
  ('Guest Bath', 100), ('Laundry', 110), ('Lily''s Room', 120), ('Zoe''s Room', 130),
  ('Max''s Room', 140), ('Garage', 150), ('Attic / Storage', 160), ('Outside / Patio', 170);
