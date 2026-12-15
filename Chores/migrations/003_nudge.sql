-- CH-1: one gentle reminder per job that a kid has had for 3+ days without finishing it.
ALTER TABLE jobs ADD COLUMN nudged_at TEXT;
