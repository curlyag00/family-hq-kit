// House alone (2026-12-12, src/experiments.js): a Trips trip with all five household people away for 2+ full days becomes a
// "House alone" experiment by itself, judged on its full days by Energy (kind=alone); Energy reads the judged ones from /api/house-alone.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.HOUSE_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "house-alone-"));
process.env.PEOPLE_FILE = path.join(process.env.HOUSE_DATA_DIR, "people.json");
process.env.TRIPS_URL = "http://127.0.0.1:9/api/state";   // the server's own instance must never read the live Trips / Energy
process.env.ENERGY_URL = "http://127.0.0.1:9";
fs.writeFileSync(process.env.PEOPLE_FILE, JSON.stringify({ people: [
  { email: "alex@example.com", name: "Alex", level: "private" }, { email: "sam@example.com", name: "Sam", level: "adult" },
  { email: "a@example.com", name: "Lily", level: "kid" }, { email: "r@example.com", name: "Zoe", level: "kid" },
  { email: "j@example.com", name: "Max", level: "kid" },
] }));
const { app } = require("../src/server");
const { db } = require("../src/db");
const EXP = require("../src/experiments");

let base, srv;
test.before(async () => { srv = app.listen(0); await new Promise((r) => srv.once("listening", r)); base = `http://127.0.0.1:${srv.address().port}`; });
test.after(() => srv.close());
const as = (email) => ({ "Cf-Access-Authenticated-User-Email": email });
const call = async (url, { method = "GET", body, headers = {} } = {}) => {
  const r = await fetch(base + url, { method, headers: { "Content-Type": "application/json", ...headers }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json().catch(() => null) };
};

const FIVE = ["Alex", "Sam", "Lily", "Zoe", "Max"];
const SKI = { id: 1, name: "Ski trip", status: "planning", start_on: "2026-12-19", end_on: "2026-12-23", travelers: FIVE };
const ALONE_VERDICT = { complete: true, kind: "alone", days: 3, compared: 3,
  verdict: { kwh_per_day: -24, band: 8, beyond: true, confidence: "low", usual_kwh: 52, actual_kwh: 28, expected_kwh: 52, text: "−24 kWh a day on the same weather, beyond the noise (±8)" } };
function fake(state, calls = []) {
  return async (url) => {
    calls.push(String(url));
    if (/before-after/.test(url)) return { ok: true, json: async () => ALONE_VERDICT };
    if (state.tripsDown) throw new Error("ECONNREFUSED");
    return { ok: true, json: async () => ({ trips: state.trips }) };
  };
}
const aloneRows = () => db.prepare("SELECT * FROM experiments WHERE kind = 'alone' ORDER BY id").all();

test("aloneWindow: all five, only the full days, 2+ of them; someone home, an idea or a cancelled trip = none", () => {
  assert.deepStrictEqual(EXP.aloneWindow(SKI, FIVE), { from: "2026-12-20", to: "2026-12-22", n: 3 });
  assert.strictEqual(EXP.aloneWindow({ ...SKI, travelers: FIVE.slice(0, 4) }, FIVE), null, "Max home");
  assert.strictEqual(EXP.aloneWindow({ ...SKI, travelers: FIVE.map((p) => p.toLowerCase()) }, FIVE).n, 3, "names match in any case");
  assert.strictEqual(EXP.aloneWindow({ ...SKI, end_on: "2026-12-21" }, FIVE), null, "one full day only");
  assert.strictEqual(EXP.aloneWindow({ ...SKI, end_on: "2026-12-22" }, FIVE).n, 2, "two full days is enough");
  assert.strictEqual(EXP.aloneWindow({ ...SKI, status: "idea" }, FIVE), null);
  assert.strictEqual(EXP.aloneWindow({ ...SKI, status: "cancelled" }, FIVE), null);
  assert.strictEqual(EXP.aloneWindow(SKI, []), null, "no household known = never");
});

test("the ski trip becomes one House-alone experiment with Alex's guess; never twice; other trips none", async () => {
  const state = { trips: [SKI, { id: 3, name: "Boston", status: "planning", start_on: "2027-02-18", end_on: "2027-02-21", travelers: ["Alex", "Lily"] }] };
  const E = EXP.make(db, { fetchImpl: fake(state), household: () => FIVE });
  assert.deepStrictEqual(await E.syncAlone(), { added: 1, moved: 0, removed: 0 });
  const [e] = aloneRows();
  assert.strictEqual(e.changed_on, "2026-12-20"); assert.strictEqual(e.ends_on, "2026-12-22");
  assert.strictEqual(e.source, "trip:1"); assert.strictEqual(e.guess_kwh, 30); assert.strictEqual(e.name, "House alone: Ski trip");
  E._resetTrips();
  assert.deepStrictEqual(await E.syncAlone(), { added: 0, moved: 0, removed: 0 });
  assert.strictEqual(aloneRows().length, 1, "never added twice");
  // Through the API it shows with kind, days and guess; no trips listed beside it.
  const r = await call("/api/experiments", { headers: as("sam@example.com") });
  const shown = r.body.experiments.find((x) => x.kind === "alone");
  assert.ok(shown, JSON.stringify(r.body));
  assert.strictEqual(shown.ready_on, "2026-12-23");
  assert.deepStrictEqual(shown.trips, []);
});

test("before the verdict it follows the trip: dates move, someone staying home removes it; Trips down changes nothing", async () => {
  const state = { trips: [{ ...SKI, end_on: "2026-12-24" }] };
  const E = EXP.make(db, { fetchImpl: fake(state), household: () => FIVE });
  assert.deepStrictEqual(await E.syncAlone(), { added: 0, moved: 1, removed: 0 });
  assert.strictEqual(aloneRows()[0].ends_on, "2026-12-23");
  state.tripsDown = true; E._resetTrips();
  assert.deepStrictEqual(await E.syncAlone(), { added: 0, moved: 0, removed: 0 });
  assert.strictEqual(aloneRows().length, 1);
  state.tripsDown = false; state.trips = [{ ...SKI, travelers: FIVE.slice(0, 4) }]; E._resetTrips();
  assert.deepStrictEqual(await E.syncAlone(), { added: 0, moved: 0, removed: 1 });
  assert.strictEqual(aloneRows().length, 0);
  state.trips = [SKI]; E._resetTrips();
  await E.syncAlone();
  assert.strictEqual(aloneRows().length, 1, "back when everyone goes again");
});

test("a guess: Alex + Sam only, House-alone only, a number; removed by hand = never back", async () => {
  const id = aloneRows()[0].id;
  assert.strictEqual((await call(`/api/experiments/${id}/guess`, { method: "PUT", headers: as("a@example.com"), body: { guess_kwh: 20 } })).status, 403);
  assert.strictEqual((await call(`/api/experiments/${id}/guess`, { method: "PUT", headers: as("alex@example.com"), body: { guess_kwh: "lots" } })).status, 400);
  assert.strictEqual((await call(`/api/experiments/${id}/guess`, { method: "PUT", headers: as("alex@example.com"), body: { guess_kwh: 32 } })).status, 200);
  assert.strictEqual(aloneRows()[0].guess_kwh, 32);
  const seeded = db.prepare("SELECT id FROM experiments WHERE kind = 'change' LIMIT 1").pluck().get();
  assert.strictEqual((await call(`/api/experiments/${seeded}/guess`, { method: "PUT", headers: as("alex@example.com"), body: { guess_kwh: 3 } })).status, 400);
  // Remove, sync again: stays gone.
  assert.strictEqual((await call(`/api/experiments/${id}`, { method: "DELETE", headers: as("alex@example.com") })).status, 200);
  const E = EXP.make(db, { fetchImpl: fake({ trips: [SKI] }), household: () => FIVE });
  await E.syncAlone();
  assert.strictEqual(aloneRows().length, 0, "never back after a remove");
  db.prepare("DELETE FROM experiment_skips WHERE source = 'trip:1'").run();
  E._resetTrips(); await E.syncAlone();
  assert.strictEqual(aloneRows().length, 1);
});

test("judged the day after the last empty day on exactly those days (kind=alone), one event with guess vs actual; Energy's feed", async () => {
  const calls = [], events = [];
  const E = EXP.make(db, { fetchImpl: fake({ trips: [SKI] }, calls), household: () => FIVE, event: async (b) => { events.push(b); return { ok: true }; } });
  db.prepare("UPDATE experiments SET judged_at = datetime('now'), event_at = datetime('now') WHERE kind = 'change'").run();   // only the alone one here
  await E.judge("2026-12-22");
  assert.ok(!calls.some((u) => /before-after/.test(u)), "not before the last empty day is over");
  await E.judge("2026-12-23");
  const asked = calls.find((u) => /before-after/.test(u));
  assert.match(asked, /date=2026-12-19&days=3&kind=alone/);
  assert.strictEqual(events.length, 1);
  assert.match(events[0].what, /House alone: Ski trip: the empty house used about 28 kWh a day \(guess 30\); the five of you add about 24/);
  // Judged = it never follows the trip any more.
  E._resetTrips();
  const E2 = EXP.make(db, { fetchImpl: fake({ trips: [] }), household: () => FIVE });
  assert.deepStrictEqual(await E2.syncAlone(), { added: 0, moved: 0, removed: 0 });
  assert.strictEqual(aloneRows().length, 1);
  // The guess is locked now.
  assert.strictEqual((await call(`/api/experiments/${aloneRows()[0].id}/guess`, { method: "PUT", headers: as("alex@example.com"), body: { guess_kwh: 1 } })).status, 409);
  // Energy's loopback read (no proxy header) gets it; through the hub only Alex + Sam.
  const feed = await call("/api/house-alone");
  assert.strictEqual(feed.status, 200);
  assert.deepStrictEqual(feed.body.judged.map((j) => [j.from, j.to, j.compared, j.verdict.actual_kwh, j.verdict.expected_kwh]), [["2026-12-20", "2026-12-22", 3, 28, 52]]);
  assert.strictEqual((await call("/api/house-alone", { headers: { "X-Forwarded-Prefix": "/house", ...as("a@example.com") } })).status, 403);
  assert.strictEqual((await call("/api/house-alone", { headers: { "X-Forwarded-Prefix": "/house", ...as("sam@example.com") } })).status, 200);
});
