-- Product recalls (2026-10-27, roadmap F.1). A copy of the CPSC recall list (saferproducts.gov, public, no key), refreshed nightly,
-- matched against the things in House by brand + model / brand + what it is. A match is only a SUGGESTION: someone marks it
-- "mine" or "not mine" and it never comes back. Never pushed.
CREATE TABLE recalls (
  id           INTEGER PRIMARY KEY,          -- CPSC RecallID
  number       TEXT,
  recall_date  TEXT,                         -- YYYY-MM-DD
  published    TEXT,                         -- LastPublishDate, YYYY-MM-DD
  title        TEXT NOT NULL,
  url          TEXT,
  products     TEXT,                         -- product names and types, one per line
  companies    TEXT,                         -- manufacturers, importers, distributors, retailers, one per line
  description  TEXT,
  remedy       TEXT,
  hazard       TEXT,
  image        TEXT,
  fetched_at   TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX recalls_date ON recalls(recall_date);

CREATE TABLE recall_matches (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id     INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  recall_id   INTEGER NOT NULL REFERENCES recalls(id) ON DELETE CASCADE,
  strength    TEXT NOT NULL CHECK (strength IN ('model','name')),
  reason      TEXT,
  state       TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','mine','not_mine')),
  found_at    TEXT NOT NULL DEFAULT (datetime('now')),
  decided_at  TEXT,
  decided_by  TEXT,
  UNIQUE (item_id, recall_id)
);

CREATE TABLE recall_sync (
  id        INTEGER PRIMARY KEY CHECK (id = 1),
  last_try  TEXT,
  last_ok   TEXT,
  error     TEXT
);
INSERT INTO recall_sync (id) VALUES (1);

-- Decision notebook (2026-10-27, roadmap X.2): one page per purchase or project decision. Must-haves pass or fail, nice-to-haves
-- are scored 0-5 with a weight, each option has an installed price, and the pick is kept with WHY.
CREATE TABLE decisions (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  title            TEXT NOT NULL,
  problem          TEXT,
  constraints      TEXT,                     -- measurements, limits ("fits 30 in. opening", "under $2,000 installed")
  status           TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','decided','dropped')),
  tax_rate         REAL NOT NULL DEFAULT 8.25, -- percent, on price + accessories (Keller, TX)
  picked_option_id INTEGER,
  why              TEXT,
  change_mind      TEXT,                     -- "what would change my mind"
  watch_query      TEXT,                     -- words for a Deals watch
  watch_target     REAL,                     -- target price for it
  project_id       INTEGER REFERENCES projects(id) ON DELETE SET NULL,
  item_id          INTEGER REFERENCES items(id) ON DELETE SET NULL,
  created_by       TEXT,
  created_at       TEXT NOT NULL DEFAULT (datetime('now')),
  decided_on       TEXT
);

CREATE TABLE decision_criteria (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  decision_id  INTEGER NOT NULL REFERENCES decisions(id) ON DELETE CASCADE,
  name         TEXT NOT NULL,
  kind         TEXT NOT NULL DEFAULT 'nice' CHECK (kind IN ('must','nice')),
  weight       INTEGER NOT NULL DEFAULT 3 CHECK (weight BETWEEN 1 AND 5),
  sort         INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE decision_options (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  decision_id  INTEGER NOT NULL REFERENCES decisions(id) ON DELETE CASCADE,
  name         TEXT NOT NULL,
  url          TEXT,
  price        REAL,
  accessories  REAL,
  install      REAL,
  notes        TEXT,
  sort         INTEGER NOT NULL DEFAULT 0
);

-- must: 1 = meets it, 0 = doesn't. nice: 0-5. No row = not scored yet.
CREATE TABLE decision_scores (
  option_id    INTEGER NOT NULL REFERENCES decision_options(id) ON DELETE CASCADE,
  criterion_id INTEGER NOT NULL REFERENCES decision_criteria(id) ON DELETE CASCADE,
  score        INTEGER NOT NULL CHECK (score BETWEEN 0 AND 5),
  PRIMARY KEY (option_id, criterion_id)
);

-- Files can now belong to a decision (quotes, photos, spec sheets). SQLite cannot change a CHECK, so the table is rebuilt.
CREATE TABLE files_new (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_type  TEXT NOT NULL CHECK (owner_type IN ('item','expense','project','decision')),
  owner_id    INTEGER NOT NULL,
  filename    TEXT NOT NULL,
  mime        TEXT NOT NULL,
  size        INTEGER NOT NULL,
  stored_name TEXT NOT NULL UNIQUE,
  uploaded_at TEXT NOT NULL DEFAULT (datetime('now'))
);
INSERT INTO files_new (id, owner_type, owner_id, filename, mime, size, stored_name, uploaded_at)
  SELECT id, owner_type, owner_id, filename, mime, size, stored_name, uploaded_at FROM files;
DROP TABLE files;
ALTER TABLE files_new RENAME TO files;
CREATE INDEX files_owner ON files(owner_type, owner_id);
