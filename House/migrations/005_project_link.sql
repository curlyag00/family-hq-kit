-- A project can point at its own app (relative, so it works inside the family hub).
ALTER TABLE projects ADD COLUMN link TEXT;
UPDATE projects SET link='../remodel/', status='active' WHERE name='Kitchen remodel';
