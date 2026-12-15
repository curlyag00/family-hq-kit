-- House alone (2026-12-12, overnight queue; dream 2026-12-10-r2-03): when a Trips trip takes all five household people away for 2+ full days,
-- House adds a "House alone" experiment by itself. kind = 'alone'; changed_on = the first full empty day, ends_on = the last;
-- source = 'trip:<id>' (UNIQUE, so never twice). guess_kwh = someone's guess before it (the card shows guess vs actual).
ALTER TABLE experiments ADD COLUMN kind TEXT NOT NULL DEFAULT 'change';
ALTER TABLE experiments ADD COLUMN ends_on TEXT;
ALTER TABLE experiments ADD COLUMN guess_kwh REAL;
