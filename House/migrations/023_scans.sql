-- The house in 3D, step 1 (2026-12-14, src/scans.js): room scans (Gaussian splats from the phone, .spz / .ply) placed on Smart Home's floor
-- plan, one scan week a year. The files live on the pool (HOUSE_SCANS_DIR, default M:\House\scans), never in data\ or git; a row keeps the
-- path relative to that folder. Rooms are matched by NAME to the plan, like items.room.
CREATE TABLE IF NOT EXISTS scans (
  id           INTEGER PRIMARY KEY,
  room         TEXT NOT NULL,
  year         INTEGER NOT NULL,
  format       TEXT NOT NULL CHECK (format IN ('spz', 'ply')),
  filename     TEXT,                 -- as uploaded, for the page only
  stored       TEXT NOT NULL,        -- relative to the scans folder
  bytes        INTEGER NOT NULL,
  sha256       TEXT NOT NULL,
  uploaded_by  TEXT,
  uploaded_at  TEXT NOT NULL DEFAULT (datetime('now')),
  scale_m      REAL,                 -- metres per scan unit, from the 20 cm card (NULL = not set)
  scale_a      TEXT,                 -- JSON [x, y, z]: the card's two ends as tapped
  scale_b      TEXT,
  deleted_at   TEXT
);
CREATE INDEX IF NOT EXISTS scans_room_year ON scans (room, year) WHERE deleted_at IS NULL;

-- Pins placed by hand in a scan: open a House thing (items.id) or a Binder entry (adults only, as Binder is).
CREATE TABLE IF NOT EXISTS scan_pins (
  id          INTEGER PRIMARY KEY,
  scan_id     INTEGER NOT NULL REFERENCES scans(id) ON DELETE CASCADE,
  x           REAL NOT NULL,
  y           REAL NOT NULL,
  z           REAL NOT NULL,
  label       TEXT NOT NULL,
  link_kind   TEXT NOT NULL CHECK (link_kind IN ('item', 'binder')),
  link_ref    INTEGER NOT NULL,
  created_by  TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS scan_pins_scan ON scan_pins (scan_id);
