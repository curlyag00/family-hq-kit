-- 2026-10-08: projects are ranked by cost ESTIMATE, not tracked as a budget with
-- paid / committed / quoted money (user's call). The kitchen remodel's $100,000
-- becomes its estimate so it sorts alongside the rest of the backlog.
-- The budget column and the expenses table stay (migrations are append-only) but
-- nothing reads or writes them any more.
UPDATE projects SET cost_low = 100000, cost_high = 100000, budget = NULL
 WHERE name = 'Kitchen remodel' AND cost_low IS NULL AND cost_high IS NULL;
