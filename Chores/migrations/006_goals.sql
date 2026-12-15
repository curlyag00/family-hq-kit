-- CH-2 (kids loop, 2026-12-02): each kid's own savings goal. One row per kid; only the kid sets, changes or deletes it (Alex: "Kids set it"),
-- parents see it read-only. Progress = what the kid earned (approved or paid jobs) for work finished on or after `set_at`'s day.
-- Rollback: ignore the table.
CREATE TABLE goals (
  kid        TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  cents      INTEGER NOT NULL CHECK (cents > 0 AND cents <= 1000000),
  set_at     TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
