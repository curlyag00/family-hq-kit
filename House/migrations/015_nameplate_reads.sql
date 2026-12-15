-- HS2-4 (2026-11-13): "Read this photo". A person taps a photo already attached to a thing; the Assistant runner (as Alex, Claude with only the Read tool on that one
-- picture) reads brand / model / serial off the nameplate and the result waits here as a SUGGESTION. Nothing changes on the thing until someone taps Fill in blanks,
-- and only blank fields are ever filled. Additive; rollback: ignore the table.
CREATE TABLE nameplate_reads (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id      INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  file_id      INTEGER NOT NULL,
  state        TEXT NOT NULL DEFAULT 'requested' CHECK (state IN ('requested','running','done','failed','applied','dismissed')),
  brand        TEXT,
  model        TEXT,
  serial       TEXT,
  made_on      TEXT,
  note         TEXT,
  error        TEXT,
  requested_by TEXT,
  created_at   TEXT NOT NULL DEFAULT (datetime('now')),
  started_at   TEXT,
  finished_at  TEXT
);
CREATE INDEX nameplate_reads_item ON nameplate_reads(item_id, id);
