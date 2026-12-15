const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.HOUSE_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "house-rc-"));
const { app } = require("../src/server");
const { db } = require("../src/db");
const rc = require("../src/recalls");

let base, srv;
test.before(async () => { srv = app.listen(0); await new Promise((r) => srv.once("listening", r)); base = `http://127.0.0.1:${srv.address().port}`; });
test.after(() => srv.close());
const call = async (url, { method = "GET", body, headers = {} } = {}) => {
  const r = await fetch(base + url, { method, headers: { "Content-Type": "application/json", ...headers }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json() };
};

// CPSC records the way the API sends them (Products[].Model is always empty there).
const cpsc = (id, date, title, products, company, description) => ({
  RecallID: id, RecallNumber: `R${id}`, RecallDate: `${date}T00:00:00`, LastPublishDate: `${date}T00:00:00`, Title: title,
  URL: `https://www.cpsc.gov/Recalls/${id}`, Products: products.map(([Name, Type]) => ({ Name, Type, Model: "" })),
  Manufacturers: [{ Name: company }], Retailers: [{ Name: "Home Depot" }], Remedies: [{ Name: "Repair" }], Hazards: [{ Name: "Fire" }],
  Images: [{ URL: `https://www.cpsc.gov/s3fs-public/${id}.jpg` }], Description: description,
});
const FIXTURES = [
  cpsc(9001, "2024-05-01", "Acme Recalls Electric Dryers Due to Fire Hazard", [["Acme electric dryers", "Dryers"]], "Acme Appliance Co.",
    "This recall involves Acme dryers with model numbers DRX3400 and DRZ1100 printed on a label inside the door."),
  cpsc(9002, "2024-06-01", "Acme Recalls Televisions", [["Acme 55-inch televisions", "Televisions"]], "Acme Appliance Co.", "Model TV5500."),
  cpsc(9003, "2012-03-01", "Acme Recalls Clothes Dryers", [["Acme dryers", "Dryers"]], "Acme Appliance Co.", "Older dryers."),
  cpsc(9004, "2025-02-01", "Zenith Heaters Recalled", [["Space heaters", "Heaters"]], "Zenith", "Sold with the ACME-made control board, model QH2200."),
];
const index = rc.indexRecalls(FIXTURES.map(rc.toRow));
const hits = (item) => rc.matchItem(item, index).map((m) => `${m.recall_id}:${m.strength}`).sort();

test("toRow keeps https links, joins products, companies, remedies", () => {
  const r = rc.toRow(FIXTURES[0]);
  assert.deepStrictEqual([r.id, r.recall_date, r.remedy, r.hazard], [9001, "2024-05-01", "Repair", "Fire"]);
  assert.match(r.products, /Acme electric dryers\nDryers/);
  assert.match(r.companies, /Acme Appliance Co\.\nHome Depot/);
  assert.strictEqual(rc.toRow({ ...FIXTURES[0], URL: "javascript:alert(1)" }).url, null);
  assert.strictEqual(rc.toRow({ Title: "no id" }), null);
});

test("what a thing is: the last real word of its name, singular", () => {
  assert.strictEqual(rc.headNoun("Upstairs thermostat"), "thermostat");
  assert.strictEqual(rc.headNoun("LG WashTower dryers"), "dryer");
  assert.strictEqual(rc.headNoun("Kitchen batteries"), "battery");
  assert.strictEqual(rc.headNoun("Gas water heater"), "heater");
  assert.strictEqual(rc.headNoun("HVAC system"), "hvac");
});

test("a brand alone never matches; brand + what it is does; a model number is the strong match", () => {
  assert.deepStrictEqual(hits({ name: "Washer", brand: "Acme" }), [], "same brand, different thing");
  assert.deepStrictEqual(hits({ name: "Laundry dryer", brand: "Acme" }), ["9001:name", "9003:name"]);
  assert.deepStrictEqual(hits({ name: "Dryer", brand: "Acme", model: "DRX3400-W" }), ["9001:model", "9003:name"], "series prefix DRX3400 covers DRX3400W");
  assert.deepStrictEqual(hits({ name: "Dryer", brand: "Bosch" }), [], "no brand in the recall");
  assert.deepStrictEqual(hits({ name: "Dryer" }), [], "no brand and no model: nothing to check");
  assert.deepStrictEqual(hits({ name: "Dryer", model: "DR1" }), [], "a short model number is not usable");
  // Model named + what it is, brand unknown on our side: still a model match.
  assert.deepStrictEqual(hits({ name: "Space heater", model: "QH2200" }), ["9004:model"]);
  // A brand that is only among the companies / description (it sold or made a part of it) is not enough for a name match.
  assert.deepStrictEqual(hits({ name: "Space heater", brand: "Acme" }), [], "9004 mentions ACME only in its description");
  assert.deepStrictEqual(hits({ name: "Dryer", brand: "Home Depot" }), [], "a retailer is not the maker");
  // Brand as a whole word only: "Acmeline" is not Acme.
  assert.deepStrictEqual(hits({ name: "Dryer", brand: "Acmeline" }), []);
});

test("recalls from more than a year before the purchase are skipped", () => {
  assert.deepStrictEqual(hits({ name: "Dryer", brand: "Acme", purchased_on: "2023-01-15" }), ["9001:name"]);
  assert.deepStrictEqual(hits({ name: "Dryer", brand: "Acme", purchased_on: "2026-01-15" }), [], "bought after the recalls");
});

const addItem = (name, brand, model = null) => Number(db.prepare("INSERT INTO items (name, brand, model) VALUES (?,?,?)").run(name, brand, model).lastInsertRowid);
const matchesOf = (itemId) => db.prepare("SELECT recall_id, strength, state FROM recall_matches WHERE item_id=? ORDER BY recall_id").all(itemId);

test("sync: first run loads every year, later runs ask for what changed; matches wait as suggestions", async () => {
  const dryer = addItem("Dryer", "Acme", "DRX3400W");
  const washer = addItem("Washer", "Acme");
  const urls = [];
  const fetchFn = async (url) => {
    urls.push(url);
    const y = (url.match(/RecallDateStart=(\d{4})/) || [])[1];
    const list = y ? FIXTURES.filter((r) => r.RecallDate.startsWith(y)) : [];
    return { ok: true, status: 200, json: async () => list };
  };
  const r = await rc.sync(db, { fetchFn, now: new Date("2026-10-27T12:00:00Z") });
  assert.strictEqual(urls.length, 2026 - 2010 + 1, "one request a year");
  assert.match(urls[0], /RecallDateStart=2010-01-01&RecallDateEnd=2010-12-31/);
  assert.strictEqual(r.saved, FIXTURES.length);
  assert.deepStrictEqual(matchesOf(dryer), [{ recall_id: 9001, strength: "model", state: "pending" }, { recall_id: 9003, strength: "name", state: "pending" }]);
  assert.deepStrictEqual(matchesOf(washer), []);
  const s = db.prepare("SELECT * FROM recall_sync").get();
  assert.ok(s.last_ok && !s.error);

  // Second sync: only what was published since the last good one, minus the overlap.
  urls.length = 0;
  await rc.sync(db, { fetchFn });
  assert.strictEqual(urls.length, 1);
  assert.match(urls[0], /LastPublishDateStart=\d{4}-\d{2}-\d{2}$/);

  // A failure is kept for the page and thrown for the log; the copy is untouched.
  await assert.rejects(rc.sync(db, { fetchFn: async () => ({ ok: false, status: 503 }) }), /CPSC answered 503/);
  assert.strictEqual(db.prepare("SELECT error FROM recall_sync").pluck().get(), "CPSC answered 503");
  assert.strictEqual(db.prepare("SELECT COUNT(*) FROM recalls").pluck().get(), FIXTURES.length);
});

test("ours / not ours stick; editing a thing drops only undecided matches; undo puts it back", async () => {
  const id = addItem("Dryer", "Acme");
  rc.matchAll(db);
  const [old, newer] = db.prepare("SELECT id, recall_id FROM recall_matches WHERE item_id=? ORDER BY recall_id").all(id).reverse();
  assert.deepStrictEqual([old.recall_id, newer.recall_id], [9003, 9001]);
  // Through the API (as the hub's Today buttons call it), with a foreign Origin refused.
  assert.strictEqual((await call(`/api/recall-matches/${newer.id}/mine`, { method: "POST", headers: { Origin: "https://evil.example" } })).status, 403);
  assert.strictEqual((await call(`/api/recall-matches/${newer.id}/mine`, { method: "POST", headers: { "Cf-Access-Authenticated-User-Email": "sam@example.com" } })).status, 200);
  assert.strictEqual((await call(`/api/recall-matches/${old.id}/not-mine`, { method: "POST" })).status, 200);
  assert.strictEqual((await call("/api/recall-matches/99999/mine", { method: "POST" })).status, 404);
  const ours = db.prepare("SELECT state, decided_by FROM recall_matches WHERE id=?").get(newer.id);
  assert.deepStrictEqual(ours, { state: "mine", decided_by: "sam" });

  // Re-matching never brings back a "not ours"; the item sheet shows ours + pending only.
  rc.matchAll(db);
  assert.strictEqual(db.prepare("SELECT state FROM recall_matches WHERE id=?").pluck().get(old.id), "not_mine");
  const item = (await call(`/api/items/${id}`)).body;
  assert.deepStrictEqual(item.recalls.map((m) => [m.recall_id, m.state]), [[9001, "mine"]]);

  // A new thing that matches shows on Today with both buttons, and leaves when answered.
  const other = (await call("/api/items", { method: "POST", body: { name: "Basement dryer", brand: "Acme" } })).body.id;
  let today = (await call("/api/today")).body.items.filter((i) => i.id.startsWith("recall-"));
  const card = today.find((i) => i.title === "Possible recall: Basement dryer");
  assert.ok(card, "matched as soon as it was added");
  assert.deepStrictEqual(card.actions.map((a) => a.label), ["It's ours", "Not ours"]);
  const notOurs = card.actions[1];
  assert.strictEqual((await call(`/${notOurs.path}`, { method: notOurs.method, body: notOurs.body })).status, 200);
  today = (await call("/api/today")).body.items;
  assert.ok(!today.some((i) => i.id === card.id));
  assert.strictEqual((await call(`/${notOurs.undo.path}`, { method: "POST", body: {} })).status, 200);
  assert.ok((await call("/api/today")).body.items.some((i) => i.id === card.id), "undo puts it back");

  // Editing the brand away drops the undecided match at once.
  assert.strictEqual((await call(`/api/items/${other}`, { method: "PUT", body: { brand: "Bosch" } })).status, 200);
  assert.deepStrictEqual(matchesOf(other), []);

  const o = (await call("/api/recalls")).body;
  assert.ok(o.mine.some((m) => m.id === newer.id));
  assert.ok(o.not_mine >= 1);
  assert.strictEqual(o.status.recalls, FIXTURES.length);
  assert.ok(o.status.checked >= 1 && o.status.checked <= o.status.items);

  const ch = (await call("/api/changes?since=2020-01-01")).body.changes;
  assert.ok(ch.some((c) => c.what === "Recall applies to Dryer: Acme Recalls Electric Dryers Due to Fire Hazard" && c.who === "sam"));
});
