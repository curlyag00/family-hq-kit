-- 001_schema.sql: the example table the scaffold ships with. Replace it with your own (add new migrations as 002_..., never edit one that has run).
CREATE TABLE items (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  text       TEXT NOT NULL,
  added_by   TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
