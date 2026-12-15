-- Winter-break mode (2026-12-09): a parent sets break dates ("Winter break", first and last day). During a break no due date counts, no day is
-- a miss and streaks are frozen. Trips pause a kid separately (read from Trips, nothing stored). Rollback: ignore the table.
CREATE TABLE breaks (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  name     TEXT NOT NULL,
  start_on TEXT NOT NULL,     -- YYYY-MM-DD, first day
  end_on   TEXT NOT NULL,     -- YYYY-MM-DD, last day
  set_by   TEXT NOT NULL,
  set_at   TEXT NOT NULL
);
