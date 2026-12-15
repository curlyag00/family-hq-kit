-- HS-1 (2026-11-04): a completion can be a real one, a "skip this time" (moves the clock without pretending the work was done) or an estimate made when
-- starting a clock for a task that was never logged. Only 'done' counts as "times done" and in "what changed". Additive.
ALTER TABLE completions ADD COLUMN kind TEXT NOT NULL DEFAULT 'done' CHECK (kind IN ('done', 'skipped', 'estimate'));
