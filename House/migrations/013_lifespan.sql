-- HS2-3 (2026-11-12): how many years a thing is expected to last, when the usual figure for its kind (src/lifespan.js) is wrong for it.
-- NULL = use the usual figure. Additive.
ALTER TABLE items ADD COLUMN life_years INTEGER;
