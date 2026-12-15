-- HS-3 (2026-11-05): an optional season for a task. season_from / season_to are months 1-12 (a window may wrap the new year: 11 to 2 is Nov-Feb);
-- both NULL = year-round, which is what every existing task keeps. HS-4: an optional assignee (a name from access\people.json). HS-5: a flag for
-- outdoor tasks, so weather suggestions only mention those. Additive; nothing existing changes.
ALTER TABLE tasks ADD COLUMN season_from INTEGER CHECK (season_from BETWEEN 1 AND 12);
ALTER TABLE tasks ADD COLUMN season_to INTEGER CHECK (season_to BETWEEN 1 AND 12);
ALTER TABLE tasks ADD COLUMN assignee TEXT;
ALTER TABLE tasks ADD COLUMN outdoor INTEGER NOT NULL DEFAULT 0;
