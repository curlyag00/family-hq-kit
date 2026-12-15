-- CH2-6 (2026-11-12): one family-wide monthly target (jobs finished by all the kids together) and its reward. Badges are worked out from
-- the history, nothing stored. Rollback: ignore the table.
CREATE TABLE family_target (
  id           INTEGER PRIMARY KEY CHECK (id = 1),
  monthly_jobs INTEGER NOT NULL,
  reward       TEXT NOT NULL,
  set_by       TEXT,
  set_at       TEXT
);
