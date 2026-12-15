// HS-3 (API side), HS-4 (assignee, costs, Today order) and HS-5 (weather suggestions). Own temp data and people file; weather is faked: no network.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "house-hs345-"));
process.env.HOUSE_DATA_DIR = path.join(tmp, "data");
process.env.PEOPLE_FILE = path.join(tmp, "people.json");
fs.writeFileSync(process.env.PEOPLE_FILE, JSON.stringify({ people: [
  { email: "alex@example.com", name: "Alex", level: "private" },
  { email: "zoe@example.com", name: "Zoe", level: "kid" },
] }));
const { app } = require("../src/server");
const { analyse } = require("../src/weather");
const sched = require("../src/schedule");

let base, srv;
test.before(async () => { srv = app.listen(0); await new Promise((r) => srv.once("listening", r)); base = `http://127.0.0.1:${srv.address().port}`; });
test.after(() => srv.close());
const j = async (url, opts = {}, as) => {
  const r = await fetch(base + url, { headers: { "Content-Type": "application/json", ...(as ? { "Cf-Access-Authenticated-User-Email": as } : {}) }, ...opts });
  return { status: r.status, body: await r.json() };
};
const post = (u, b, as) => j(u, { method: "POST", body: JSON.stringify(b) }, as);
const put = (u, b, as) => j(u, { method: "PUT", body: JSON.stringify(b) }, as);

test("HS-3: a task's season is saved, validated (both months or neither), and shown", async () => {
  const t = await post("/api/tasks", { title: "Clean gutters", every_n: 1, every_unit: "year", season_from: 11, season_to: 11 });
  assert.strictEqual(t.status, 201);
  assert.strictEqual((await post("/api/tasks", { title: "x", every_n: 1, every_unit: "year", season_from: 11 })).status, 400, "one month alone");
  assert.strictEqual((await post("/api/tasks", { title: "x", every_n: 1, every_unit: "year", season_from: 13, season_to: 2 })).status, 400);
  assert.strictEqual((await put(`/api/tasks/${t.body.id}`, { season_from: "", season_to: "" })).status, 200, "clearing both is fine");
  assert.strictEqual((await put(`/api/tasks/${t.body.id}`, { season_from: 4, season_to: 4 })).status, 200);
  await post(`/api/tasks/${t.body.id}/done`, { done_on: sched.addDays(sched.today(), -30) });
  const all = (await j("/api/tasks")).body;
  const row = all.find((x) => x.id === t.body.id);
  assert.strictEqual(row.season, "Apr");
  assert.ok(["waiting", "soon", "ok", "overdue"].includes(row.status));
  assert.ok(all.filter((x) => x.id !== t.body.id).every((x) => x.season == null), "the seeded tasks keep their year-round behaviour");
});

test("HS-4: assignee must be someone in people.json; Today puts the viewer's own tasks first and says whose they are", async () => {
  assert.strictEqual((await post("/api/tasks", { title: "x", every_n: 1, every_unit: "week", assignee: "Nobody" })).status, 400);
  const mk = async (title, assignee) => (await post("/api/tasks", { title, every_n: 1, every_unit: "week", assignee })).body.id;
  const a = await mk("Zeta chore (Alex)", "Alex"), b = await mk("Alpha chore (Zoe)", "Zoe");
  for (const id of [a, b]) await post(`/api/tasks/${id}/done`, { done_on: sched.addDays(sched.today(), -20) });
  const forZoe = (await j("/api/today", {}, "zoe@example.com")).body.items.filter((i) => /chore \(/.test(i.title));
  assert.strictEqual(forZoe[0].title, "Alpha chore (Zoe)");
  assert.match(forZoe[0].detail, /yours/);
  assert.match(forZoe[1].detail, /for Alex/);
  const forAlex = (await j("/api/today", {}, "alex@example.com")).body.items.filter((i) => /chore \(/.test(i.title));
  assert.strictEqual(forAlex[0].title, "Zeta chore (Alex)");
  const me = (await j("/api/me", {}, "zoe@example.com")).body;
  assert.strictEqual(me.name, "Zoe");
  assert.ok(me.people.includes("Alex"));
});

test("HS-4: cost roll-up per year and per thing counts only real costs", async () => {
  const item = (await post("/api/items", { name: "Furnace" })).body.id;
  const t1 = (await post("/api/tasks", { title: "Furnace service", every_n: 1, every_unit: "year", item_id: item })).body.id;
  const t2 = (await post("/api/tasks", { title: "General job", every_n: 1, every_unit: "year" })).body.id;
  await post(`/api/tasks/${t1}/done`, { done_on: "2025-03-01", cost: 120.5 });
  await post(`/api/tasks/${t1}/done`, { done_on: "2025-09-01", cost: 80 });
  await post(`/api/tasks/${t2}/done`, { done_on: "2025-04-01", cost: 20 });
  await post(`/api/tasks/${t2}/done`, { done_on: "2025-05-01" });          // no cost: not counted
  await post(`/api/tasks/${t2}/skip`, {});                                   // skipped: not counted
  const y = (await j("/api/costs")).body.years.find((x) => x.year === "2025");
  assert.strictEqual(y.total, 220.5);
  assert.deepStrictEqual(y.items.map((i) => [i.name, i.total, i.n]), [["Furnace", 200.5, 2], ["General upkeep", 20, 1]]);
});

const period = (name, startH, temp, pop, text) => ({
  name, startTime: new Date(Date.UTC(2026, 10, 5, 12) + startH * 3600000).toISOString(),
  endTime: new Date(Date.UTC(2026, 10, 5, 12) + (startH + 12) * 3600000).toISOString(),
  temperature: temp, temperatureUnit: "F", probabilityOfPrecipitation: { value: pop }, shortForecast: text, detailedForecast: text,
});

test("HS-5: analyse finds a freeze and heavy rain inside 48 hours only", () => {
  const now = Date.UTC(2026, 10, 5, 12);
  const r = analyse([period("Tonight", 6, 31, 0, "Clear"), period("Friday", 30, 60, 80, "Heavy rain"), period("Later", 60, 20, 90, "Heavy rain")], now);
  assert.strictEqual(r.freeze.low, 31);
  assert.strictEqual(r.rain.pop, 80);
  assert.strictEqual(analyse([period("Tonight", 6, 33, 20, "Cloudy")], now).freeze, null, "33 F is not a freeze");
  assert.strictEqual(analyse([period("Later", 60, 20, 90, "Heavy rain")], now).freeze, null, "beyond 48 h");
  assert.strictEqual(analyse([period("Tonight", 6, 50, 70, "Sunny")], now).rain, null, "chance without rain words");
  assert.deepStrictEqual(analyse(null, now), { freeze: null, rain: null });
});

test("HS-5: Today suggests holding outdoor jobs on heavy rain (only if one is due); a freeze suggests nothing (Alex, 2026-12-12); no weather = nothing", async () => {
  const none = (await j("/api/today", {}, "alex@example.com")).body.items.filter((i) => i.id.startsWith("wx-"));
  assert.strictEqual(none.length, 0, "no weather yet, no suggestion");
  const day = new Date().toISOString();
  app.locals.weather = { current: () => ({ freeze: { low: 28, at: day, name: "Tonight" }, rain: { pop: 90, at: day, text: "Heavy rain", heavy: true } }) };
  let items = (await j("/api/today", {}, "alex@example.com")).body.items.filter((i) => i.id.startsWith("wx-"));
  assert.deepStrictEqual(items, [], "a freeze alone says nothing; the rain suggestion needs an outdoor job due");
  const t = (await post("/api/tasks", { title: "Mow & edge", every_n: 1, every_unit: "week", outdoor: 1 })).body.id;
  await post(`/api/tasks/${t}/done`, { done_on: sched.addDays(sched.today(), -10) });
  items = (await j("/api/today", {}, "alex@example.com")).body.items.filter((i) => i.id.startsWith("wx-"));
  assert.deepStrictEqual(items.map((i) => i.id.split("-")[1]), ["rain"]);
  assert.match(items.find((i) => i.id.includes("rain")).detail, /Mow & edge/);
  assert.ok(items.every((i) => !i.actions), "suggestions only: nothing to tap, no date changed");
  assert.strictEqual((await put(`/api/tasks/${t}`, { outdoor: "maybe" })).status, 400);
});
