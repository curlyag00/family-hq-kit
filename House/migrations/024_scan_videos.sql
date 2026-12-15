-- The house in 3D, step 2 (2026-12-14, src/scanvideos.js): walk-through VIDEOS uploaded in House are trained into splats on the desktop's
-- graphics card (the hub's GPU job runner, type house-3d). A trained scan stays hidden until Alex picks it over the phone scan, side by side.
CREATE TABLE IF NOT EXISTS scan_videos (
  id               INTEGER PRIMARY KEY,
  room             TEXT,                 -- NULL = one continuous walk through the whole house, trained as a single model
  year             INTEGER NOT NULL,
  filename         TEXT,
  stored           TEXT NOT NULL,        -- relative to the scans folder (HOUSE_SCANS_DIR)
  bytes            INTEGER NOT NULL,
  sha256           TEXT NOT NULL,
  uploaded_by      TEXT,
  uploaded_at      TEXT NOT NULL DEFAULT (datetime('now')),
  job_id           INTEGER,              -- the hub's GPU job (NULL = not handed over yet; the sync retries)
  status           TEXT NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'training', 'ready', 'failed', 'picked', 'kept')),
  error            TEXT,
  trained_scan_id  INTEGER REFERENCES scans(id),
  deleted_at       TEXT
);

-- Where a scan came from; a trained scan is hidden until picked, and a phone scan it replaced is hidden (replaced_by) until undone.
ALTER TABLE scans ADD COLUMN source TEXT NOT NULL DEFAULT 'phone';
ALTER TABLE scans ADD COLUMN video_id INTEGER;
ALTER TABLE scans ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0;
ALTER TABLE scans ADD COLUMN replaced_by INTEGER;
