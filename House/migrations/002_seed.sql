-- Starting data, from what C:\Apps\CLAUDE.md already knows about the house.
-- Models/serials/dates that were not known are left NULL to fill in, never
-- guessed.

INSERT INTO items (name, category, room, brand, model, notes) VALUES
 ('WashTower washer',      'Appliance', 'Laundry', 'LG', NULL, 'Upper/lower unit of the LG WashTower (ThinQ model code WTL_FXU_BDV_NA_01). In Home Assistant as laundry_washer_*.'),
 ('WashTower dryer',       'Appliance', 'Laundry', 'LG', NULL, 'In Home Assistant as laundry_dryer_*.'),
 ('Gas water heater',      'Plumbing',  NULL,      NULL, NULL, 'EcoNet-connected (a Rheem/Ruud unit). In Home Assistant as water_heater.*.'),
 ('Upstairs thermostat',   'HVAC',      'Upstairs','Trane', 'XL824', 'Nexia. Schedule is run by HA automation thermostat_schedule.'),
 ('Downstairs thermostat', 'HVAC',      'Downstairs','Trane', 'XL824', 'Nexia.'),
 ('HVAC system',           'HVAC',      NULL,      'Trane', NULL, 'Two zones. Add the outdoor unit and furnace model/serial from their nameplates.'),
 ('Robot vacuum',          'Appliance', NULL,      'Dreame', 'X40 Ultra', 'vacuum.sir_sucks_a_lot. Brush/filter/mop wear is tracked by Home Assistant, not here.'),
 ('Dishwasher',            'Appliance', 'Kitchen', NULL, NULL, 'Being replaced in the kitchen remodel?'),
 ('Range hood',            'Appliance', 'Kitchen', NULL, NULL, NULL),
 ('Refrigerator',          'Appliance', 'Kitchen', NULL, NULL, 'Current fridge. The LG LRYKC2606S replaces it after the remodel.'),
 ('Smoke & CO alarms',     'Safety',    NULL,      NULL, NULL, 'Note how many and where.');

INSERT INTO tasks (title, item_id, every_n, every_unit, how_to) VALUES
 ('Replace HVAC air filters',           (SELECT id FROM items WHERE name='HVAC system'), 3, 'month', 'Note the filter size here once you know it, e.g. 20x25x4.'),
 ('HVAC tune-up (pro)',                 (SELECT id FROM items WHERE name='HVAC system'), 1, 'year',  'Book in early spring, before cooling season.'),
 ('Flush AC condensate drain line',     (SELECT id FROM items WHERE name='HVAC system'), 6, 'month', 'A cup of white vinegar down the access tee. A clog here floods ceilings in Texas summers.'),
 ('Flush water heater tank',            (SELECT id FROM items WHERE name='Gas water heater'), 1, 'year', 'Gas off/vacation mode, drain until it runs clear. Texas water is hard: sediment kills tanks.'),
 ('Test water heater relief valve',     (SELECT id FROM items WHERE name='Gas water heater'), 1, 'year', 'Lift the T&P lever briefly; it should snap shut and stop dripping.'),
 ('Clean dryer vent duct',              (SELECT id FROM items WHERE name='WashTower dryer'), 1, 'year', 'Whole run to the outside flap, not just the lint screen.'),
 ('Run washer tub-clean cycle',         (SELECT id FROM items WHERE name='WashTower washer'), 1, 'month', NULL),
 ('Clean dishwasher filter',            (SELECT id FROM items WHERE name='Dishwasher'), 1, 'month', NULL),
 ('Clean range hood grease filters',    (SELECT id FROM items WHERE name='Range hood'), 3, 'month', 'Hot water + degreaser, or the dishwasher.'),
 ('Vacuum refrigerator coils',          (SELECT id FROM items WHERE name='Refrigerator'), 1, 'year', NULL),
 ('Test smoke & CO alarms',             (SELECT id FROM items WHERE name='Smoke & CO alarms'), 1, 'month', 'Press test on each one.'),
 ('Replace smoke & CO alarm batteries', (SELECT id FROM items WHERE name='Smoke & CO alarms'), 1, 'year', NULL),
 ('Test GFCI outlets',                  NULL, 6, 'month', 'Kitchen, baths, garage, outside: press TEST, confirm power cuts, press RESET.'),
 ('Clean gutters',                      NULL, 6, 'month', 'Late fall after leaf drop, and spring.'),
 ('Check fire extinguishers',           NULL, 1, 'year', 'Gauge in the green, pin and seal intact.'),
 ('Check exterior caulk & weatherstripping', NULL, 1, 'year', 'Windows, doors, siding penetrations. Before summer.');

INSERT INTO projects (name, status, notes) VALUES
 ('Kitchen remodel', 'planning', 'Set the budget, then log quotes as "quote", signed contracts as "committed", and payments as "paid".');

INSERT INTO project_todos (project_id, title, notes) VALUES
 ((SELECT id FROM projects WHERE name='Kitchen remodel'), 'Confirm the LG LRYKC2606S fridge', 'Joins the existing LG ThinQ integration in HA automatically.'),
 ((SELECT id FROM projects WHERE name='Kitchen remodel'), 'Whole-home energy meter while the electrician is in the panel', 'Shelly Pro 3EM or IoTaWatt (local, no cloud). Unlocks the HA Energy dashboard.'),
 ((SELECT id FROM projects WHERE name='Kitchen remodel'), 'Whole-home surge protector', NULL),
 ((SELECT id FROM projects WHERE name='Kitchen remodel'), 'Register every new appliance here (model, serial, receipt, warranty)', 'Do it the day they are delivered.');
