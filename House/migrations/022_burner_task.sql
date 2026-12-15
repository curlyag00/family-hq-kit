-- The water heater's burner log (2026-12-13, SmartHome src/waterheater.js): this task is never due on a calendar. It goes due now only when
-- Smart Home says the burner's recovery time jumped 30%+ in a week (src/waterheater.js here). Created once, here.
INSERT INTO tasks (title, item_id, every_n, every_unit, how_to)
SELECT 'Have the water heater burner looked at', (SELECT id FROM items WHERE name = 'Gas water heater'), 10, 'year',
       'Call a plumber or the gas company: the burner is taking much longer to heat the tank than last week. Check the gas valve, the pilot / igniter and the flue.'
WHERE NOT EXISTS (SELECT 1 FROM tasks WHERE title = 'Have the water heater burner looked at');
