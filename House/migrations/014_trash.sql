-- HS2-8 (2026-11-13): "Recently deleted". Deleting a thing, a project or a decision keeps a JSON snapshot of it, of everything that hung off it, and moves its
-- uploaded files into data/files-trash instead of deleting them; Restore puts it all back for 30 days. Additive; rollback: ignore the table.
CREATE TABLE row_trash (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  table_name TEXT NOT NULL,
  row_id     INTEGER NOT NULL,
  label      TEXT,
  snapshot   TEXT NOT NULL,
  deleted_by TEXT,
  deleted_at TEXT NOT NULL
);
