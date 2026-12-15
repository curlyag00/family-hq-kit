// HS2-1 (deep links), HS2-2 (repairs and service per thing), HS2-3 (expected life and replacement forecast), 2026-11-12.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "house-hs2-"));
process.env.HOUSE_DATA_DIR = path.join(tmp, "data");
process.env.PEOPLE_FILE = path.join(tmp, "people.json");
fs.writeFileSync(process.env.PEOPLE_FILE, JSON.stringify({ people: [{ email: "alex@example.com", name: "Alex", level: "private" }] }));
const { app } = require("../src/server");
const sched = require("../src/schedule");
const LIFE = require("../src/lifespan");

let base, srv;
test.before(async () => { srv = app.listen(0); await new Promise((r) => srv.once("listening", r)); base = `http://127.0.0.1:${srv.address().port}`; });
test.after(() => srv.close());
const j = async (url, opts = {}) => {
  const r = await fetch(base + url, { headers: { "Content-Type": "application/json", "Cf-Access-Authenticated-User-Email": "alex@example.com" }, ...opts });
  return { status: r.status, body: await r.json() };
};
const post = (u, b) => j(u, { method: "POST", body: JSON.stringify(b) });
const put = (u, b) => j(u, { method: "PUT", body: JSON.stringify(b) });

test("HS2-1: hub search links straight to the thing, pet and project", async () => {
  const thing = (await post("/api/items", { name: "Garage freezer", category: "Appliance" })).body.id;
  const pet = (await post("/api/pets", { name: "Biscuit", species: "dog" })).body.id;
  const proj = (await post("/api/projects", { name: "Biscuit run fence" })).body.id;
  const links = (q) => j(`/api/search?q=${q}`).then((r) => r.body.results.map((x) => x.link));
  assert.ok((await links("freezer")).includes(`#things/${thing}`));
  const b = await links("biscuit");
  assert.ok(b.includes(`#pets/${pet}`) && b.includes(`#projects/${proj}`), JSON.stringify(b));
});

test("HS2-2: repairs and service on a thing: logged, validated, totalled against the cost to replace, in the costs, removable", async () => {
  const id = (await post("/api/items", { name: "Kitchen dishwasher", category: "Appliance", replacement_cost: 900 })).body.id;
  assert.strictEqual((await post(`/api/items/${id}/events`, { kind: "magic" })).status, 400);
  assert.strictEqual((await post(`/api/items/${id}/events`, { happened_on: "2999-01-01" })).status, 400, "future");
  assert.strictEqual((await post(`/api/items/${id}/events`, { cost: -5 })).status, 400);
  assert.strictEqual((await post(`/api/items/999999/events`, {})).status, 404);
  const year = sched.today().slice(0, 4);
  const a = await post(`/api/items/${id}/events`, { kind: "repair", cost: 250, vendor: "Appliance guy", notes: "Drain pump" });
  assert.strictEqual(a.status, 201);
  await post(`/api/items/${id}/events`, { kind: "service", cost: 260.5, happened_on: `${year}-01-02` });
  const item = (await j(`/api/items/${id}`)).body;
  assert.deepStrictEqual([item.events.length, item.events[0].kind, !!item.events[0].done_by, item.repairs_total], [2, "repair", true, 510.5]);
  const costs = (await j("/api/costs")).body.years.find((y) => y.year === year);
  assert.ok(costs.items.some((x) => x.item_id === id && x.total === 510.5 && x.n === 2), JSON.stringify(costs));
  assert.strictEqual((await j(`/api/item-events/${a.body.id}`, { method: "DELETE" })).status, 200);
  assert.strictEqual((await j(`/api/items/${id}`)).body.repairs_total, 260.5);
  assert.strictEqual((await j(`/api/items/${id}`, { method: "DELETE" })).status, 200, "a thing with history can still be deleted (its events go with it)");
});

test("HS2-3: the usual life by kind, a thing's own figure wins, and the forecast says when, how much a year, and what is missing", async () => {
  assert.deepStrictEqual(["Gas water heater", "WashTower dryer", "WashTower washer", "Range hood", "Robot vacuum", "Smoke & CO alarms", "HVAC system", "Downstairs thermostat"]
    .map((name) => LIFE.usual({ name })), [11, 13, 11, 14, 5, 10, 16, 10]);
  assert.strictEqual(LIFE.usual({ name: "Mystery box", category: "HVAC" }), 16, "falls back to the category");
  const y = Number(sched.today().slice(0, 4));
  const heater = (await post("/api/items", { name: "Water heater", purchased_on: `${y - 10}-03-01`, replacement_cost: 1800 })).body.id;
  const fridge = (await post("/api/items", { name: "Fridge", purchased_on: `${y - 20}-03-01`, price: 1300 })).body.id;
  const odd = (await post("/api/items", { name: "Old washer", purchased_on: `${y - 2}-01-01`, replacement_cost: 1000, life_years: 3 })).body.id;
  await post("/api/items", { name: "Dryer" });   // no date, no cost
  const h = (await j(`/api/items/${heater}`)).body.life;
  assert.deepStrictEqual([h.life_years, h.life_source, h.replace_year, h.years_left], [11, "usual", y + 1, 1]);
  assert.deepStrictEqual((await j(`/api/items/${odd}`)).body.life.life_source, "own");
  const f = (await j("/api/replacements")).body;
  const inYear = (yr) => (f.years.find((x) => x.year === yr) || { items: [] }).items.map((x) => x.id);
  assert.ok(inYear(y).includes(fridge) && f.years.find((x) => x.year === y).items.find((x) => x.id === fridge).overdue, "past its life counts this year");
  assert.ok(inYear(y + 1).includes(heater) && inYear(y + 1).includes(odd));
  assert.ok(f.fund_per_year >= Math.round(1800 / 11 + 1300 / 13 + 1000 / 3) - 1);
  assert.ok(f.missing.purchase_date.some((x) => x.name === "Dryer") && f.missing.cost.some((x) => x.name === "Dryer"));
  assert.strictEqual((await put(`/api/items/${odd}`, { life_years: "" })).status, 200, "clearing it goes back to the usual");
  assert.strictEqual((await j(`/api/items/${odd}`)).body.life.life_source, "usual");
});
