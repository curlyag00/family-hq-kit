// House alone, step 2 (src/experiments.js syncAway / answerAway): the meter's stretches are asked ONCE each; Yes = a House-alone experiment
// (source meter:<first day>), a picked trip fills a blank "when" on its state in Trips; No = never again and not counted.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.HOUSE_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "house-away-"));
process.env.PEOPLE_FILE = path.join(process.env.HOUSE_DATA_DIR, "people.json");
process.env.TRIPS_URL = "http://127.0.0.1:9/api/state";
process.env.ENERGY_URL = "http://127.0.0.1:9";
fs.writeFileSync(process.env.PEOPLE_FILE, JSON.stringify({ people: [
  { email: "alex@example.com", name: "Alex", level: "private" }, { email: "sam@example.com", name: "Sam", level: "adult" },
  { email: "a@example.com", name: "Lily", level: "kid" },
] }));
const { app } = require("../src/server");
const { db } = require("../src/db");
const EXP = require("../src/experiments");

let base, srv;
test.before(async () => { srv = app.listen(0); await new Promise((r) => srv.once("listening", r)); base = `http://127.0.0.1:${srv.address().port}`; });
test.after(() => srv.close());
const as = (email) => ({ "Cf-Access-Authenticated-User-Email": email });
const call = async (url, { method = "GET", body, headers = {} } = {}) => {
  const r = await fetch(base + url, { method, headers: { "Content-Type": "application/json", Origin: base, ...headers }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json().catch(() => null) };
};
const STRETCH = { from: "2025-12-19", to: "2025-12-22", days: 4, avg_kwh: 21.7, normal_kwh: 53.7 };
const TRIP = { id: 7, name: "Grandma's Christmas", status: "done", start_on: "2025-12-18", end_on: "2025-12-23", travelers: ["Alex"] };
function fake(state, calls = []) {
  return async (url, opts) => {
    calls.push(`${(opts && opts.method) || "GET"} ${url}`);
    if (/\/api\/away/.test(url)) return { ok: true, json: async () => ({ stretches: state.stretches }) };
    if (/fill-when/.test(url)) return { ok: true, json: async () => ({ filled: state.filled || [] }) };
    if (/before-after/.test(url)) return { ok: true, json: async () => ({ complete: true, kind: "alone", days: 4, compared: 4, verdict: { actual_kwh: 22, expected_kwh: 54, confidence: "medium" } }) };
    return { ok: true, json: async () => ({ trips: state.trips || [] }) };
  };
}
const asks = () => db.prepare("SELECT * FROM away_asks ORDER BY from_on").all();
const exps = () => db.prepare("SELECT * FROM experiments WHERE source LIKE 'meter:%'").all();

test("a stretch is asked once, whatever happens later; one a trip already covers is not asked", async () => {
  const state = { stretches: [STRETCH, { ...STRETCH, from: "2026-12-20", to: "2026-12-22", days: 3 }] };
  db.prepare("INSERT INTO experiments (changed_on, ends_on, name, source, kind) VALUES ('2026-12-20','2026-12-22','House alone: Ski trip','trip:1','alone')").run();
  const E = EXP.make(db, { fetchImpl: fake(state), household: () => ["Alex"] });
  assert.strictEqual(await E.syncAway(), 1, "the ski stretch is covered by its trip experiment");
  assert.strictEqual(await E.syncAway(), 0, "asked once");
  assert.deepStrictEqual(asks().map((a) => [a.from_on, a.status]), [["2025-12-19", "ask"]]);
});

test("Alex + Sam only: the list shows the question, the kids get 403, Today carries it for adults only", async () => {
  const r = await call("/api/experiments", { headers: as("sam@example.com") });
  assert.strictEqual(r.status, 200); assert.strictEqual(r.body.away.length, 1);
  assert.strictEqual((await call("/api/experiments", { headers: as("a@example.com") })).status, 403);
  assert.strictEqual((await call("/api/away/1/answer", { method: "POST", headers: as("a@example.com"), body: { answer: "no" } })).status, 403);
  const today = (email) => call("/api/today", { headers: as(email) });
  const mine = (await today("alex@example.com")).body.items.find((i) => i.id === "away-1");
  assert.ok(mine, "on Alex's Today");
  assert.match(mine.title, /Dec 19-22, 2025\. Was this a trip\?/);
  assert.deepStrictEqual(mine.actions.map((a) => a.label), ["No"]);
  assert.ok(!(await today("a@example.com")).body.items.some((i) => String(i.id).startsWith("away-")), "kids never see it");
});

test("Yes with a trip: a House-alone experiment on those days, judged on them, places filled; a name alone needs no trip", async () => {
  const calls = [], state = { stretches: [STRETCH], trips: [TRIP], filled: ["New Mexico"] };
  const E = EXP.make(db, { fetchImpl: fake(state, calls), household: () => ["Alex"] });
  assert.strictEqual((await E.answerAway(1, { answer: "yes" }, "Alex")).status, 400, "pick or name it");
  assert.strictEqual((await E.answerAway(1, { answer: "yes", trip_id: 99 }, "Alex")).status, 400, "no such trip");
  const r = await E.answerAway(1, { answer: "yes", trip_id: 7 }, "Alex");
  assert.deepStrictEqual(r.places, ["New Mexico"]);
  assert.ok(calls.some((c) => /^POST .*127\.0\.0\.1:9\/api\/places\/fill-when/.test(c)));
  const [e] = exps();
  assert.deepStrictEqual([e.kind, e.changed_on, e.ends_on, e.name, e.source], ["alone", "2025-12-19", "2025-12-22", "House alone: Grandma's Christmas", "meter:2025-12-19"]);
  assert.strictEqual((await E.answerAway(1, { answer: "no" }, "Alex")).status, 409, "answered once");
  // Judged like the others, the same day (it is long past): date = the day before, 4 days.
  await E.judge("2026-12-24");
  assert.ok(calls.some((u) => /before-after\?date=2025-12-18&days=4&kind=alone/.test(u)), calls.join("\n"));
  assert.strictEqual(E.aloneFeed().judged.find((j) => j.from === "2025-12-19").verdict.actual_kwh, 22);
  // The trip sync leaves a meter experiment alone (it only follows trip:<id> ones).
  await E.syncAlone();
  assert.strictEqual(exps().length, 1);
  // Undo takes the experiment away and asks again.
  assert.deepStrictEqual(E.undoAway(1), { ok: true });
  assert.strictEqual(exps().length, 0); assert.strictEqual(asks()[0].status, "ask");
  const r2 = await E.answerAway(1, { answer: "yes", name: "Visit to Fort Worth" }, "Sam");
  assert.strictEqual(r2.ok, true); assert.deepStrictEqual(r2.places, []);
  assert.strictEqual(exps()[0].name, "House alone: Visit to Fort Worth");
});

test("No: never asked again and never counted; taking a meter experiment off by hand means No", async () => {
  db.prepare("DELETE FROM experiments WHERE source LIKE 'meter:%'").run();
  db.prepare("UPDATE away_asks SET status = 'ask', trip_name = NULL").run();
  const E = EXP.make(db, { fetchImpl: fake({ stretches: [STRETCH] }), household: () => ["Alex"] });
  assert.deepStrictEqual(await E.answerAway(1, { answer: "no" }, "Alex"), { ok: true });
  assert.strictEqual(await E.syncAway(), 0);
  assert.strictEqual(exps().length, 0); assert.strictEqual(E.pendingAsks().length, 0);
  E.undoAway(1);
  await E.answerAway(1, { answer: "yes", name: "Trip" }, "Alex");
  const id = exps()[0].id;
  assert.strictEqual((await call(`/api/experiments/${id}`, { method: "DELETE", headers: as("alex@example.com") })).status, 200);
  assert.strictEqual(asks()[0].status, "no");
});

test("Energy down: nothing changes (the error is the caller's to log)", async () => {
  const E = EXP.make(db, { fetchImpl: async () => { throw new Error("ECONNREFUSED"); }, household: () => ["Alex"] });
  await assert.rejects(E.syncAway());
  assert.strictEqual(asks().length, 1);
});
