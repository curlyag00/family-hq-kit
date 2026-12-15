-- House alone, step 2 (2026-12-12, overnight queue; dream 2026-12-10-r5-01): the meter finds stretches when nobody seemed to be home
-- (Energy GET /api/away) and Alex + Sam are asked ONCE each: "Was this a trip?". status: ask -> yes (becomes an experiment, source
-- 'meter:<from_on>') or no. from_on is UNIQUE so a stretch is never asked twice, whatever the answer.
CREATE TABLE away_asks (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  from_on     TEXT NOT NULL UNIQUE,
  to_on       TEXT NOT NULL,
  days        INTEGER NOT NULL,
  avg_kwh     REAL,
  normal_kwh  REAL,
  status      TEXT NOT NULL DEFAULT 'ask' CHECK (status IN ('ask','yes','no')),
  trip_id     INTEGER,
  trip_name   TEXT,
  answered_by TEXT,
  answered_at TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
