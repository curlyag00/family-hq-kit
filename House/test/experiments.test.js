// House experiments (2026-12-12, src/experiments.js): Alex + Sam only, mark a change, suggestions (never added by themselves),
// the verdict from Energy 28 days later with trips beside it, and one hub event.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.HOUSE_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "house-exp-"));
process.env.PEOPLE_FILE = path.join(process.env.HOUSE_DATA_DIR, "people.json");
fs.writeFileSync(process.env.PEOPLE_FILE, JSON.stringify({ people: [
  { email: "alex@example.com", name: "Alex", level: "private" }, { email: "sam@example.com", name: "Sam", level: "adult" },
  { email: "kid@example.com", name: "Kid", level: "kid" },
], extended: [{ email: "bro@example.com", name: "Bro" }] }));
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

// A fake Energy + Trips: the before-after answer for any date, and one trip.
const VERDICT = { complete: true, compared: 26, verdict: { kwh_per_day: 7, band: 5.5, beyond: true, confidence: "medium", text: "+7 kWh a day on the same weather, beyond the noise (±5.5)" } };
function fakeFetch(calls, { energyDown = false, complete = true } = {}) {
  return async (url) => {
    calls.push(String(url));
    if (/before-after/.test(url)) {
      if (energyDown) throw new Error("ECONNREFUSED");
      return { ok: true, json: async () => ({ ...VERDICT, complete }) };
    }
    return { ok: true, json: async () => ({ trips: [{ name: "Beach week", start_on: "2026-09-01", end_on: "2026-09-07", status: "planning" },
      { name: "Cancelled", start_on: "2026-09-02", end_on: "2026-09-03", status: "cancelled" }, { name: "Far away", start_on: "2027-03-01", end_on: "2027-03-05" }] }) };
  };
}

test("kids and extended get 403 on every experiments call; Alex and Sam see the seeded compressor swap", async () => {
  for (const who of ["kid@example.com", "bro@example.com", "nobody@example.com"]) {
    assert.strictEqual((await call("/api/experiments", { headers: as(who) })).status, 403, who);
    assert.strictEqual((await call("/api/experiments", { method: "POST", headers: as(who), body: { changed_on: "2026-12-01", name: "x" } })).status, 403, who);
    assert.strictEqual((await call("/api/experiments/1", { method: "DELETE", headers: as(who) })).status, 403, who);
    assert.strictEqual((await call("/api/experiment-suggestions/skip", { method: "POST", headers: as(who), body: { source: "item:1" } })).status, 403, who);
  }
  assert.strictEqual((await call("/api/experiments")).status, 403, "no sign-in");
  const seeded = db.prepare("SELECT * FROM experiments WHERE changed_on = '2026-08-26'").get();
  assert.strictEqual(seeded.name, "Upstairs AC compressor replaced");
  assert.strictEqual((await call("/api/me", { headers: as("sam@example.com") })).body.adult, true);
  assert.strictEqual((await call("/api/me", { headers: as("kid@example.com") })).body.adult, false);
});

test("mark a change by hand (date and name required), delete it", async () => {
  assert.strictEqual((await call("/api/experiments", { method: "POST", headers: as("alex@example.com"), body: { name: "Kitchen" } })).status, 400);
  assert.strictEqual((await call("/api/experiments", { method: "POST", headers: as("alex@example.com"), body: { changed_on: "2026-12-20" } })).status, 400);
  const r = await call("/api/experiments", { method: "POST", headers: as("sam@example.com"), body: { changed_on: "2026-12-20", name: "New kitchen", note: "Induction range" } });
  assert.strictEqual(r.status, 201);
  const row = db.prepare("SELECT * FROM experiments WHERE id = ?").get(r.body.id);
  assert.strictEqual(row.created_by, "sam");
  assert.strictEqual((await call(`/api/experiments/${r.body.id}`, { method: "DELETE", headers: as("alex@example.com") })).status, 200);
  assert.strictEqual(db.prepare("SELECT COUNT(*) n FROM experiments WHERE id = ?").get(r.body.id).n, 0);
});

test("suggestions: a project saved as done and a thing with a recent install date are offered, never added; a skip or an experiment hides them", async () => {
  const today = "2026-12-12";
  const pid = (await call("/api/projects", { method: "POST", headers: as("alex@example.com"), body: { name: "Attic insulation" } })).body.id;
  const E = EXP.make(db, { fetchImpl: fakeFetch([]) });
  assert.ok(!E.suggestions(today).some((s) => s.source === `project:${pid}`), "not done yet");
  await call(`/api/projects/${pid}`, { method: "PUT", headers: as("alex@example.com"), body: { status: "done" } });
  const done = db.prepare("SELECT done_on FROM projects WHERE id = ?").get(pid).done_on;
  assert.match(done, /^\d{4}-\d{2}-\d{2}$/);
  const iid = Number(db.prepare("INSERT INTO items (name, purchased_on) VALUES ('Heat pump water heater', '2026-11-30')").run().lastInsertRowid);
  db.prepare("INSERT INTO items (name, purchased_on) VALUES ('Old fridge', '2020-01-01')").run();
  const before = db.prepare("SELECT COUNT(*) n FROM experiments").get().n;
  const s = E.suggestions(done > today ? done : today);
  assert.deepStrictEqual(s.map((x) => x.source).sort(), [`item:${iid}`, `project:${pid}`].sort());
  assert.strictEqual(s.find((x) => x.source === `item:${iid}`).changed_on, "2026-11-30");
  assert.strictEqual(db.prepare("SELECT COUNT(*) n FROM experiments").get().n, before, "never added automatically");
  // Accept one (one tap = a POST with its source), skip the other: both gone; the same source twice = 409.
  assert.strictEqual((await call("/api/experiments", { method: "POST", headers: as("alex@example.com"), body: { changed_on: "2026-11-30", name: "Heat pump water heater installed", source: `item:${iid}` } })).status, 201);
  assert.strictEqual((await call("/api/experiments", { method: "POST", headers: as("alex@example.com"), body: { changed_on: "2026-11-30", name: "again", source: `item:${iid}` } })).status, 409);
  assert.strictEqual((await call("/api/experiment-suggestions/skip", { method: "POST", headers: as("alex@example.com"), body: { source: `project:${pid}` } })).status, 200);
  assert.deepStrictEqual(E.suggestions(today), []);
  // Back to planning clears the date.
  await call(`/api/projects/${pid}`, { method: "PUT", headers: as("alex@example.com"), body: { status: "planning" } });
  assert.strictEqual(db.prepare("SELECT done_on FROM projects WHERE id = ?").get(pid).done_on, null);
});

test("the verdict: asked of Energy only after 28 days, kept once complete, trips in either window beside it, one hub event", async () => {
  const calls = [], events = [];
  const E = EXP.make(db, { fetchImpl: fakeFetch(calls), event: async (b) => { events.push(b); return { ok: true, stored: 1 }; } });
  db.prepare("DELETE FROM experiments WHERE changed_on <> '2026-08-26'").run();
  const young = Number(db.prepare("INSERT INTO experiments (changed_on, name) VALUES ('2026-12-01', 'Homelab on the N150')").run().lastInsertRowid);
  const out = await E.list("2026-12-12");
  assert.ok(!calls.some((u) => u.includes("2026-12-01")), "not asked before its 28 days are over");
  const comp = out.experiments.find((e) => e.changed_on === "2026-08-26");
  assert.ok(calls.some((u) => u.includes("date=2026-08-26&days=28")));
  assert.strictEqual(comp.verdict.kwh_per_day, 7);
  assert.strictEqual(comp.verdict.confidence, "medium");
  assert.deepStrictEqual(comp.trips.map((t) => t.name), ["Beach week"], "inside the windows, not cancelled");
  const y = out.experiments.find((e) => e.id === young);
  assert.strictEqual(y.verdict, null);
  assert.strictEqual(y.ready_on, "2026-12-30");
  assert.strictEqual(events.length, 1);
  assert.strictEqual(events[0].audience, "adults");
  assert.match(events[0].what, /Upstairs AC compressor replaced: \+7 kWh a day/);
  // Again: no second Energy call for it, no second event.
  const n = calls.filter((u) => u.includes("2026-08-26")).length;
  await E.list("2026-12-13");
  assert.strictEqual(calls.filter((u) => u.includes("2026-08-26")).length, n);
  assert.strictEqual(events.length, 1);
});

test("Energy down or not complete yet: nothing kept, asked again next time", async () => {
  db.prepare("UPDATE experiments SET result = NULL, judged_at = NULL, event_at = NULL").run();
  const down = EXP.make(db, { fetchImpl: fakeFetch([], { energyDown: true }) });
  await down.list("2026-12-12");
  assert.strictEqual(db.prepare("SELECT COUNT(*) n FROM experiments WHERE judged_at IS NOT NULL").get().n, 0);
  const notYet = EXP.make(db, { fetchImpl: fakeFetch([], { complete: false }) });
  await notYet.list("2026-12-12");
  assert.strictEqual(db.prepare("SELECT COUNT(*) n FROM experiments WHERE judged_at IS NOT NULL").get().n, 0);
  const failedEvent = EXP.make(db, { fetchImpl: fakeFetch([]), event: async () => ({ ok: false }) });
  await failedEvent.list("2026-12-12");
  assert.strictEqual(db.prepare("SELECT COUNT(*) n FROM experiments WHERE judged_at IS NOT NULL AND event_at IS NULL").get().n, 1, "event retried later");
});
