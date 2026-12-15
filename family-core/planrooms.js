// planrooms.js - the household room list (BB-8, Floor plan B, 2026-12-03).
//
// The rooms Alex and Sam draw on Smart Home's floor plan (SH-4) are the house's room list. Smart Home serves just their names and
// floors on 127.0.0.1:8819/api/rooms to DIRECT local callers only (no hub, no tunnel, so no browser). House reads it with this module
// for its room picker; Smart Home reads House's things and Remodel's open work per room the same way (directLocal below).
//
//   const plan = require("../../family-core/planrooms").make();
//   plan.start();                      // only in the live service (tests call `await plan.refresh()` with a mock fetch)
//   plan.list()        -> { drawn, rooms: [{ name, floor, floor_label, outdoor, x?, y?, w?, h? }], last_ok }   (x..h: the rectangle on Smart Home's grid)
//   plan.match("kitchen ") -> "Kitchen" | null      (case- and space-insensitive; never rewrites anything)
//
// directLocal(req): true only for a caller on this machine that came straight here (the hub always adds x-forwarded-*, the tunnel cf-*).

const DEFAULT_URL = process.env.SMARTHOME_URL || "http://127.0.0.1:8819";
const norm = (s) => String(s == null ? "" : s).replace(/\s+/g, " ").trim().toLowerCase();

function directLocal(req) {
  const ip = String((req.socket && req.socket.remoteAddress) || "");
  if (!["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(ip)) return false;
  return !Object.keys(req.headers || {}).some((h) => h.startsWith("x-forwarded-") || h.startsWith("cf-") || h === "forwarded" || h === "x-real-ip");
}

function cleanRooms(list) {
  const out = [], seen = new Set();
  for (const r of Array.isArray(list) ? list : []) {
    if (!r || typeof r.name !== "string") continue;
    const name = r.name.replace(/[\u0000-\u001f\u007f<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, 30);
    if (!name || seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    const room = { name, floor: r.floor === "up" ? "up" : "down", floor_label: r.floor === "up" ? "Upstairs" : "Downstairs", outdoor: !!r.outdoor };
    // House 3D (2026-12-14): the room's rectangle on Smart Home's plan grid, when Smart Home sends one (whole cells, 0-200)
    const cell = (v) => Number.isInteger(v) && v >= 0 && v <= 200;
    if (cell(r.x) && cell(r.y) && cell(r.w) && cell(r.h) && r.w > 0 && r.h > 0) Object.assign(room, { x: r.x, y: r.y, w: r.w, h: r.h });
    out.push(room);
  }
  return out;
}

// Match a free-text room (House's items.room) to a plan room name, or null. Exported for callers that hold their own list.
function matchIn(rooms, name) {
  const n = norm(name);
  if (!n) return null;
  const r = rooms.find((x) => norm(x.name) === n);
  return r ? r.name : null;
}

function make({ fetch: fetchImpl, url = DEFAULT_URL, intervalMs = 60e3, timeoutMs = 4000 } = {}) {
  let rooms = [], known = false, timer = null, lastOk = null, lastError = null;
  const listeners = [];
  async function refresh() {
    const f = fetchImpl || (typeof fetch === "function" ? fetch : null);
    if (!f) return false;
    try {
      const r = await f(`${url}/api/rooms`, { signal: AbortSignal.timeout(timeoutMs) });
      if (!r.ok) throw new Error(`Smart Home answered ${r.status}`);
      const body = await r.json();
      rooms = cleanRooms(body && body.rooms);
      known = true; lastOk = Date.now(); lastError = null;
      for (const fn of listeners) { try { fn(rooms); } catch { /* a listener's problem is its own */ } }
      return true;
    } catch (e) {
      // keep the last good list: Smart Home restarting must not empty House's room picker
      lastError = String((e && e.message) || e).slice(0, 120);
      return false;
    }
  }
  const list = () => ({ drawn: rooms.length > 0, known, rooms: rooms.slice(), last_ok: lastOk ? new Date(lastOk).toISOString() : null });
  const match = (name) => matchIn(rooms, name);
  const onChange = (fn) => listeners.push(fn);
  function start() {
    if (timer) return;
    setTimeout(() => refresh().catch(() => {}), 3e3).unref();
    timer = setInterval(() => refresh().catch(() => {}), intervalMs);
    timer.unref();
  }
  function stop() { if (timer) clearInterval(timer); timer = null; }
  const health = () => ({ last_ok: lastOk ? new Date(lastOk).toISOString() : null, error: lastError });
  return { refresh, list, match, onChange, start, stop, health };
}

module.exports = { make, matchIn, cleanRooms, directLocal, norm };
