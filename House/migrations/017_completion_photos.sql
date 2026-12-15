-- BB-2 Photos everywhere (2026-12-03): photos on a task's "Done with details" entry (family-core/uploads.js, data/task-photos/, 10 per entry).
-- House's own `files` table (things, expenses, projects, decisions) is unchanged. A soft-deleted task keeps these rows in its "Recently
-- deleted" snapshot (they cascade with the completion); the files stay on disk until the snapshot is purged, then the sweep removes them.
-- Additive; rollback: ignore the table.
CREATE TABLE completion_photos (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  completion_id INTEGER NOT NULL REFERENCES completions(id) ON DELETE CASCADE,
  filename      TEXT NOT NULL,
  mime          TEXT NOT NULL,
  size          INTEGER NOT NULL,
  stored_name   TEXT NOT NULL,
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX completion_photos_completion ON completion_photos(completion_id);
