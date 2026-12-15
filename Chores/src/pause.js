/*
 * pause.js - winter-break mode and trip pauses (overnight queue 2026-12-09).
 *
 * A kid is PAUSED on a day when it falls in a break a parent set (table `breaks`, everyone) or in the dates of a Trips trip the kid travels
 * on (read from Trips' /api/state on loopback, cached 5 minutes, kept stale if Trips is down; Trips down and nothing cached = not paused).
 * While paused: no due date counts as a miss (streaks neither grow from nothing nor break) and nothing is overdue. Pay is untouched: payday and
 * earnings read jobs, not days. Rotation is untouched too (use "away" for that).
 */
const { db } = require("./db");
const { today } = require("./time");
const S = require("./store");

const TRIPS_URL = process.env.TRIPS_URL || "http://127.0.0.1:8811/api/state";
const TTL_MS = 5 * 60 * 1000;
let cache = { at: 0, trips: [] };
let fetcher = null;   // tests inject one

const setFetcher = (fn) => { fetcher = fn; cache = { at: 0, trips: [] }; };
const setTrips = (trips) => { fetcher = null; cache = { at: Date.now() + 1e12, trips }; };   // tests: pin the trips

async function refresh() {
  if (Date.now() - cache.at < TTL_MS) return;
  try {
    const state = await (fetcher ? fetcher() : fetch(TRIPS_URL, { signal: AbortSignal.timeout(2000) }).then((r) => (r.ok ? r.json() : Promise.reject(new Error("trips " + r.status)))));
    const trips = ((state && state.trips) || []).filter((t) => t.start_on && t.end_on && t.status !== "cancelled")
      .map((t) => ({ name: String(t.name || "Trip"), start_on: t.start_on, end_on: t.end_on, travelers: Array.isArray(t.travelers) ? t.travelers : [] }));
    cache = { at: Date.now(), trips };
  } catch {
    cache = { at: Date.now() - TTL_MS + 30 * 1000, trips: cache.trips };   // fail soft: keep what we had, try again in 30 s
  }
}

const ISO = /^\d{4}-\d{2}-\d{2}$/;
function list() { return db.prepare("SELECT id, name, start_on, end_on FROM breaks ORDER BY start_on, id").all(); }
function add(actor, b) {
  const name = String((b && b.name) || "Winter break").replace(/[\u0000-\u001f<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, 40) || "Winter break";
  if (!ISO.test(String(b && b.start_on)) || !ISO.test(String(b && b.end_on))) throw new S.HttpError(400, "Pick the first and last day of the break.");
  if (b.end_on < b.start_on) throw new S.HttpError(400, "The last day is before the first day.");
  if ((Date.parse(b.end_on) - Date.parse(b.start_on)) / 86400000 > 100) throw new S.HttpError(400, "That is longer than 100 days.");
  const id = db.prepare("INSERT INTO breaks (name, start_on, end_on, set_by, set_at) VALUES (?,?,?,?,?)").run(name, b.start_on, b.end_on, actor, new Date().toISOString()).lastInsertRowid;
  S.log("break_set", { actor, note: `${name} ${b.start_on} to ${b.end_on}` });
  return id;
}
function remove(actor, id) {
  const r = db.prepare("SELECT * FROM breaks WHERE id=?").get(id);
  if (!r) throw new S.HttpError(404, "No such break.");
  db.prepare("DELETE FROM breaks WHERE id=?").run(id);
  S.log("break_cleared", { actor, note: r.name });
}

// Every pause range that applies to this kid: [{kind, name, start_on, end_on}]
function rangesFor(kid) {
  const out = list().map((b) => ({ kind: "break", name: b.name, start_on: b.start_on, end_on: b.end_on }));
  for (const t of cache.trips) if (t.travelers.includes(kid)) out.push({ kind: "trip", name: t.name, start_on: t.start_on, end_on: t.end_on });
  return out;
}
const pausedOn = (kid, day = today()) => rangesFor(kid).find((r) => day >= r.start_on && day <= r.end_on) || null;
// What the kid / parent page shows: the pause now, with the last day, or null.
function nowFor(kid, day = today()) {
  const r = pausedOn(kid, day);
  if (!r) return null;
  // extend over back-to-back ranges so "until" is the real end
  let until = r.end_on;
  for (let moved = true; moved;) {
    moved = false;
    for (const x of rangesFor(kid)) if (x.start_on <= nextDay(until) && x.end_on > until) { until = x.end_on; moved = true; }
  }
  return { kind: r.kind, name: r.name, until, text: r.kind === "trip" ? "On a trip, chores paused" : `On break until ${until}` };
}
const nextDay = (d) => new Date(Date.parse(d + "T12:00:00Z") + 86400000).toISOString().slice(0, 10);

module.exports = { refresh, list, add, remove, rangesFor, pausedOn, nowFor, setFetcher, setTrips };
