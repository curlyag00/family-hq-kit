/*
 * experiments.js - House experiments (2026-12-12, overnight queue; dream 2026-12-10-r2-02).
 *
 * A dated change to the house (a new compressor, the new kitchen, the homelab on the N150) is judged 28 days later by Energy's shared
 * before-and-after function (Energy GET /api/before-after on loopback): kWh a day on the same weather, a noise band, a confidence label.
 * Suggestions come from a project saved as done or a thing given a purchase / install date in the last 120 days; they are only offered,
 * never added. Trips inside either window (Trips' /api/state on loopback, as Chores reads it) are listed beside the verdict.
 * When a verdict lands, one hub event goes to Alex + Sam (never a push). Alex + Sam only: the server checks that.
 *
 * House alone (2026-12-12): a Trips trip (not cancelled, not an idea) with every household person (access\people.json `people`) on it and
 * 2+ full days between the leaving and the return day becomes a "House alone" experiment by itself (source trip:<id>, once). Its full days
 * are judged by the same Energy function (kind=alone) the day after the last one. Until judged it follows the trip (dates moved = moved,
 * someone dropped off or trip cancelled = removed); removed by hand = never back. Energy reads the judged ones (GET /api/house-alone).
 *
 * House alone, step 2 (2026-12-12): the meter finds past stretches of 2+ quiet days (Energy GET /api/away); each is asked ONCE (table away_asks):
 * "Was this a trip?" Yes (a Trips trip, or a name) = a House-alone experiment (source meter:<first day>), and a picked trip fills a BLANK "when" on
 * its state in Trips' Places been (never overwrites). No = never asked again and not counted.
 */
const JUDGE_DAYS = 28, BEFORE_DAYS = 42, SUGGEST_DAYS = 120;
const ENERGY_URL = () => process.env.ENERGY_URL || "http://127.0.0.1:8832";
const TRIPS_URL = () => process.env.TRIPS_URL || "http://127.0.0.1:8811/api/state";
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const MIN_ALONE_DAYS = 2;
// Guesses made before the House-alone experiment existed, by its first empty day: Alex, 2026-12-10, for the Angel Fire ski trip.
const GUESSES = { "2026-12-20": 30 };
const addDays = (d, n) => new Date(Date.parse(d + "T00:00:00Z") + n * 864e5).toISOString().slice(0, 10);
const clean = (s, max) => String(s ?? "").replace(/[\u0000-\u001f<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);

const getJson = async (url, fetchImpl) => {
  const r = await fetchImpl(url, { signal: AbortSignal.timeout(4000) });
  if (!r.ok) throw new Error(`${url} ${r.status}`);
  return r.json();
};

// Pure: the full empty days of a trip when every household person is on it (the leaving and return days are not full), else null.
function aloneWindow(trip, household) {
  if (!trip || !ISO.test(trip.start_on || "") || !ISO.test(trip.end_on || "") || ["cancelled", "idea"].includes(trip.status)) return null;
  const on = new Set((trip.travelers || []).map((p) => String(p).trim().toLowerCase()));
  if (!household.length || !household.every((p) => on.has(String(p).trim().toLowerCase()))) return null;
  const from = addDays(trip.start_on, 1), to = addDays(trip.end_on, -1);
  const n = Math.round((Date.parse(to) - Date.parse(from)) / 864e5) + 1;
  return n >= MIN_ALONE_DAYS ? { from, to, n } : null;
}

const defaultHousehold = () => require("../../access/people").people().map((p) => p.name);

function make(db, { fetchImpl = (...a) => fetch(...a), event = null, household = defaultHousehold } = {}) {
  let trips = { at: 0, list: [], ok: false };
  async function loadTrips() {
    if (Date.now() - trips.at < 5 * 60e3) return trips.list;
    try {
      const s = await getJson(TRIPS_URL(), fetchImpl);
      const list = ((s && s.trips) || []).filter((t) => t.start_on && t.end_on && t.status !== "cancelled")
        .map((t) => ({ id: t.id, name: String(t.name || "Trip"), start_on: t.start_on, end_on: t.end_on, status: t.status, travelers: Array.isArray(t.travelers) ? t.travelers : [] }));
      trips = { at: Date.now(), list, ok: true };
    } catch { trips = { at: Date.now() - 4.5 * 60e3, list: trips.list, ok: false }; }   // Trips down: keep what we had, try again in 30 s
    return trips.list;
  }

  // House alone: add / move / drop the automatic experiments to match Trips. Only on a fresh, good Trips answer; a judged one never changes.
  async function syncAlone() {
    const list = await loadTrips();
    if (!trips.ok) return { added: 0, moved: 0, removed: 0 };
    const people = household();
    const skipped = new Set(db.prepare("SELECT source FROM experiment_skips WHERE source LIKE 'trip:%'").pluck().all());
    const want = new Map();
    for (const t of list) {
      if (!Number.isInteger(Number(t.id))) continue;
      const w = aloneWindow(t, people);
      if (w) want.set(`trip:${Number(t.id)}`, { ...w, name: `House alone: ${clean(t.name, 60)}` });
    }
    let added = 0, moved = 0, removed = 0;
    for (const e of db.prepare("SELECT * FROM experiments WHERE kind = 'alone' AND judged_at IS NULL AND source LIKE 'trip:%'").all()) {
      const w = want.get(e.source);
      if (!w) { db.prepare("DELETE FROM experiments WHERE id = ?").run(e.id); removed++; continue; }
      if (w.from !== e.changed_on || w.to !== e.ends_on || w.name !== e.name) {
        db.prepare("UPDATE experiments SET changed_on = ?, ends_on = ?, name = ? WHERE id = ?").run(w.from, w.to, w.name, e.id); moved++;
      }
    }
    const have = new Set(db.prepare("SELECT source FROM experiments WHERE source LIKE 'trip:%'").pluck().all());
    for (const [source, w] of want) {
      if (have.has(source) || skipped.has(source)) continue;
      db.prepare("INSERT INTO experiments (changed_on, ends_on, name, note, source, created_by, kind, guess_kwh) VALUES (?,?,?,?,?,?,?,?)")
        .run(w.from, w.to, w.name, `All five away: ${w.n} full days with nobody home.`, source, "house", "alone", GUESSES[w.from] ?? null);
      added++;
    }
    return { added, moved, removed };
  }
  // House alone, step 2: ask Energy for the stretches the meter says nobody was home; each new one becomes ONE question for Alex + Sam
  // (away_asks.from_on is unique). A stretch a Trips trip already covers (an alone experiment overlaps it) is not asked about.
  async function syncAway() {
    const r = await getJson(`${ENERGY_URL()}/api/away`, fetchImpl);
    let added = 0;
    for (const x of (r && r.stretches) || []) {
      if (!ISO.test(x.from || "") || !ISO.test(x.to || "")) continue;
      if (db.prepare("SELECT 1 FROM away_asks WHERE from_on = ?").get(x.from)) continue;
      if (db.prepare("SELECT 1 FROM experiments WHERE kind = 'alone' AND changed_on <= ? AND ends_on >= ?").get(x.to, x.from)) continue;
      db.prepare("INSERT INTO away_asks (from_on, to_on, days, avg_kwh, normal_kwh) VALUES (?,?,?,?,?)").run(x.from, x.to, Number(x.days) || 0, x.avg_kwh ?? null, x.normal_kwh ?? null);
      added++;
    }
    return added;
  }
  const askRow = (a) => ({ id: a.id, from_on: a.from_on, to_on: a.to_on, days: a.days, avg_kwh: a.avg_kwh, normal_kwh: a.normal_kwh, status: a.status, trip_name: a.trip_name || null });
  const pendingAsks = () => db.prepare("SELECT * FROM away_asks WHERE status = 'ask' ORDER BY from_on DESC").all().map(askRow);
  // Trips to pick from: those that touch the stretch (give or take 3 days) first, then the rest, newest first.
  async function tripChoices(a) {
    const list = await loadTrips();
    const near = (t) => t.end_on >= addDays(a.from_on, -3) && t.start_on <= addDays(a.to_on, 3);
    return [...list].filter((t) => t.status !== "idea").sort((x, y) => (near(y) - near(x)) || (x.start_on < y.start_on ? 1 : -1)).slice(0, 40)
      .map((t) => ({ id: t.id, name: t.name, start_on: t.start_on, end_on: t.end_on, near: near(t) }));
  }
  // Yes (a Trips trip or a name) makes it a House-alone experiment judged like the others; the trip fills a BLANK "when" on its state in Places been.
  async function answerAway(id, body, who) {
    const a = db.prepare("SELECT * FROM away_asks WHERE id = ?").get(id);
    if (!a) return { status: 404, error: "not found" };
    if (a.status !== "ask") return { status: 409, error: "Already answered." };
    if (!body || !body.answer || !["yes", "no"].includes(body.answer)) return { status: 400, error: "Say yes or no." };
    if (body.answer === "no") {
      db.prepare("UPDATE away_asks SET status = 'no', answered_by = ?, answered_at = datetime('now') WHERE id = ?").run(who || null, id);
      return { ok: true };
    }
    let trip = null;
    if (body.trip_id != null && body.trip_id !== "") {
      trip = (await loadTrips()).find((t) => t.id === Number(body.trip_id));
      if (!trip) return { status: 400, error: "No such trip." };
    }
    const name = trip ? trip.name : clean(body.name, 60);
    if (!name) return { status: 400, error: "Pick the trip or name it." };
    const src = `meter:${a.from_on}`;
    const eid = Number(db.prepare("INSERT OR IGNORE INTO experiments (changed_on, ends_on, name, note, source, created_by, kind) VALUES (?,?,?,?,?,?,?)")
      .run(a.from_on, a.to_on, `House alone: ${name}`, `The meter said nobody was home; ${who || "someone"} said it was a trip.`, src, who || null, "alone").lastInsertRowid);
    db.prepare("UPDATE away_asks SET status = 'yes', trip_id = ?, trip_name = ?, answered_by = ?, answered_at = datetime('now') WHERE id = ?").run(trip ? trip.id : null, name, who || null, id);
    let places = [];
    if (trip) { try { places = await fillPlaces(trip.id); } catch (e) { console.error("places fill:", e.message); } }
    return { ok: true, experiment: eid || null, places };
  }
  async function fillPlaces(tripId) {
    const base = TRIPS_URL().replace(/\/api\/state$/, "");
    const r = await fetchImpl(`${base}/api/places/fill-when`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ trip_id: tripId }), signal: AbortSignal.timeout(4000) });
    if (!r.ok) throw new Error(`Trips ${r.status}`);
    return ((await r.json()).filled || []);
  }
  function undoAway(id) {
    const a = db.prepare("SELECT * FROM away_asks WHERE id = ?").get(id);
    if (!a) return { status: 404, error: "not found" };
    db.prepare("DELETE FROM experiments WHERE source = ?").run(`meter:${a.from_on}`);
    db.prepare("UPDATE away_asks SET status = 'ask', trip_id = NULL, trip_name = NULL, answered_by = NULL, answered_at = NULL WHERE id = ?").run(id);
    return { ok: true };
  }
  const tripsNear = (list, e) => {
    const from = addDays(e.changed_on, -BEFORE_DAYS), to = addDays(e.changed_on, JUDGE_DAYS);
    return list.filter((t) => t.end_on >= from && t.start_on <= to);
  };

  const row = (r) => {
    const result = r.result ? JSON.parse(r.result) : null;
    const alone = r.kind === "alone";
    return { id: r.id, kind: r.kind || "change", changed_on: r.changed_on, ends_on: r.ends_on || null, guess_kwh: r.guess_kwh ?? null,
      name: r.name, note: r.note, source: r.source, created_by: r.created_by,
      ready_on: alone ? addDays(r.ends_on, 1) : addDays(r.changed_on, JUDGE_DAYS + 1), judged: !!r.judged_at, result,
      verdict: result && result.verdict ? result.verdict : null, reason: result && !result.verdict ? result.reason : null };
  };

  // Every experiment still waiting whose 28 days are over: ask Energy; keep the answer once Energy says it is complete. Event once.
  async function judge(today) {
    try { await syncAlone(); } catch (e) { console.error("house alone sync:", e.message); }
    try { await syncAway(); } catch (e) { console.error("house alone meter:", e.message); }
    const due = db.prepare(`SELECT * FROM experiments WHERE judged_at IS NULL AND ((kind = 'alone' AND ends_on < ?) OR (kind <> 'alone' AND changed_on <= ?))
      ORDER BY changed_on`).all(today, addDays(today, -(JUDGE_DAYS + 1)));
    let judged = 0;
    for (const e of due) {
      let r;
      // House alone: the leaving day is the "change" (not counted), then exactly the full empty days.
      const q = e.kind === "alone"
        ? `date=${addDays(e.changed_on, -1)}&days=${Math.round((Date.parse(e.ends_on) - Date.parse(e.changed_on)) / 864e5) + 1}&kind=alone`
        : `date=${e.changed_on}&days=${JUDGE_DAYS}`;
      try { r = await getJson(`${ENERGY_URL()}/api/before-after?${q}`, fetchImpl); } catch { break; }   // Energy down: next time
      if (!r || !r.complete) continue;
      db.prepare("UPDATE experiments SET result = ?, judged_at = datetime('now') WHERE id = ? AND judged_at IS NULL").run(JSON.stringify(r), e.id);
      judged++;
    }
    if (event) {
      for (const e of db.prepare("SELECT * FROM experiments WHERE judged_at IS NOT NULL AND event_at IS NULL").all()) {
        const x = row(e);
        const what = x.kind === "alone" && x.verdict
          ? `${x.name}: the empty house used about ${Math.round(x.verdict.actual_kwh)} kWh a day${x.guess_kwh != null ? ` (guess ${x.guess_kwh})` : ""}; the five of you add about ${Math.round(x.verdict.expected_kwh - x.verdict.actual_kwh)} (${x.verdict.confidence} confidence)`
          : x.verdict ? `Experiment verdict, ${x.name}: ${x.verdict.text} (${x.verdict.confidence} confidence)` : `Experiment, ${x.name}: no verdict (${x.reason})`;
        const r = await event({ app: "house", what, audience: "adults", link: "/house/#experiments", key: `house-experiment-${e.id}` });
        if (r && r.ok) db.prepare("UPDATE experiments SET event_at = datetime('now') WHERE id = ?").run(e.id);
      }
    }
    return judged;
  }

  function suggestions(today) {
    const since = addDays(today, -SUGGEST_DAYS);
    const taken = new Set([...db.prepare("SELECT source FROM experiments WHERE source IS NOT NULL").pluck().all(),
      ...db.prepare("SELECT source FROM experiment_skips").pluck().all()]);
    const out = [];
    for (const p of db.prepare("SELECT id, name, done_on FROM projects WHERE status = 'done' AND done_on >= ? AND done_on <= ? ORDER BY done_on DESC").all(since, today))
      out.push({ source: `project:${p.id}`, changed_on: p.done_on, name: p.name, why: "Project finished" });
    for (const i of db.prepare("SELECT id, name, purchased_on FROM items WHERE retired_on IS NULL AND purchased_on >= ? AND purchased_on <= ? ORDER BY purchased_on DESC").all(since, today))
      out.push({ source: `item:${i.id}`, changed_on: i.purchased_on, name: `${i.name} installed`, why: "New thing" });
    return out.filter((s) => !taken.has(s.source));
  }

  async function list(today) {
    try { await judge(today); } catch (e) { console.error("experiments judge:", e.message); }
    const tl = await loadTrips();
    const experiments = db.prepare("SELECT * FROM experiments ORDER BY changed_on DESC, id DESC").all().map((r) => ({ ...row(r), trips: r.kind === "alone" ? [] : tripsNear(tl, r) }));
    return { experiments, suggestions: suggestions(today), today, away: pendingAsks() };
  }

  function add(body, who) {
    const changed_on = String((body && body.changed_on) || "");
    if (!ISO.test(changed_on)) return { status: 400, error: "Pick the date of the change." };
    const name = clean(body.name, 80);
    if (!name) return { status: 400, error: "Name the change." };
    const source = body.source == null || body.source === "" ? null : String(body.source);
    if (source && !/^(project|item):\d+$/.test(source)) return { status: 400, error: "bad source" };   // trip:<id> = House alone, never by hand
    if (source && db.prepare("SELECT 1 FROM experiments WHERE source = ?").get(source)) return { status: 409, error: "That one is already an experiment." };
    const id = Number(db.prepare("INSERT INTO experiments (changed_on, name, note, source, created_by) VALUES (?,?,?,?,?)")
      .run(changed_on, name, clean(body.note, 400) || null, source, who || null).lastInsertRowid);
    return { status: 201, id };
  }
  function remove(id) {
    const e = db.prepare("SELECT source FROM experiments WHERE id = ?").get(id);
    if (!e) return { status: 404, error: "not found" };
    db.prepare("DELETE FROM experiments WHERE id = ?").run(id);
    if (e.source && e.source.startsWith("meter:")) db.prepare("UPDATE away_asks SET status = 'no' WHERE from_on = ?").run(e.source.slice(6));   // taken off by hand: not asked again
    if (e.source && e.source.startsWith("trip:")) db.prepare("INSERT OR IGNORE INTO experiment_skips (source) VALUES (?)").run(e.source);   // removed by hand: never back
    return { ok: true };
  }
  // A guess before the verdict (kWh a day for the empty house), shown beside the actual. Blank clears it. Locked once judged.
  function setGuess(id, value) {
    const e = db.prepare("SELECT kind, judged_at FROM experiments WHERE id = ?").get(id);
    if (!e) return { status: 404, error: "not found" };
    if (e.kind !== "alone") return { status: 400, error: "Only a House-alone experiment takes a guess." };
    if (e.judged_at) return { status: 409, error: "Too late: the verdict is in." };
    const v = value === "" || value == null ? null : Number(value);
    if (v != null && !(Number.isFinite(v) && v >= 0 && v <= 500)) return { status: 400, error: "A guess is kWh a day, 0 to 500." };
    db.prepare("UPDATE experiments SET guess_kwh = ? WHERE id = ?").run(v, id);
    return { ok: true };
  }
  // For Energy's "on its own" line (loopback): the judged House-alone experiments with a verdict, and the ones still waiting.
  function aloneFeed() {
    const all = db.prepare("SELECT * FROM experiments WHERE kind = 'alone' ORDER BY changed_on").all().map(row);
    return {
      judged: all.filter((e) => e.verdict).map((e) => ({ name: e.name, from: e.changed_on, to: e.ends_on, compared: e.result.compared, verdict: e.verdict })),
      waiting: all.filter((e) => !e.judged).map((e) => ({ name: e.name, from: e.changed_on, to: e.ends_on, ready_on: e.ready_on })),
    };
  }
  function skip(source) {
    if (!/^(project|item):\d+$/.test(String(source || ""))) return { status: 400, error: "bad source" };
    db.prepare("INSERT OR IGNORE INTO experiment_skips (source) VALUES (?)").run(source);
    return { ok: true };
  }
  function unskip(source) { db.prepare("DELETE FROM experiment_skips WHERE source = ?").run(String(source || "")); return { ok: true }; }

  // The schedule (live service only): a minute after start, then every hour.
  function start(todayFn) {
    const run = () => judge(todayFn()).catch((e) => console.error("experiments judge:", e.message));
    setTimeout(run, 60e3).unref(); setInterval(run, 3600e3).unref();
  }
  return { list, judge, syncAlone, syncAway, pendingAsks, tripChoices, answerAway, undoAway, suggestions, add, remove, setGuess, aloneFeed, skip, unskip, start, _resetTrips: () => { trips = { at: 0, list: [], ok: false }; } };
}

module.exports = { make, aloneWindow, JUDGE_DAYS };
