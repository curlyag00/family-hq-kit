// BB-8 Floor plan B (2026-12-03): House's room picker from Smart Home's floor plan, matching by name (any case), nothing rewritten,
// the "not placed" list, and the local route Smart Home's room panel reads.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");

process.env.HOUSE_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "house-planrooms-"));
let planRooms = [{ name: "Kitchen", floor: "down" }, { name: "Den", floor: "down" }, { name: "Patio", floor: "down", outdoor: true }, { name: "Primary Bedroom", floor: "up" }];
let smartUp = true;
const smart = http.createServer((req, res) => {
  if (!smartUp || req.url !== "/api/rooms") { res.writeHead(503); return res.end("{}"); }
  res.writeHead(200, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ rooms: planRooms }));
});

let base, srv, house, db;
test.before(async () => {
  smart.listen(0, "127.0.0.1"); await new Promise((r) => smart.once("listening", r));
  process.env.SMARTHOME_URL = `http://127.0.0.1:${smart.address().port}`;
  house = require("../src/server");
  db = require("../src/db").db;
  srv = house.app.listen(0, "127.0.0.1"); await new Promise((r) => srv.once("listening", r));
  base = `http://127.0.0.1:${srv.address().port}`;
});
test.after(() => { srv.close(); smart.close(); });
const call = async (url, { method = "GET", body, headers = {} } = {}) => {
  const r = await fetch(base + url, { method, headers: { "Content-Type": "application/json", ...headers }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json() };
};
const add = (name, room, retired = null) => Number(db.prepare("INSERT INTO items (name, room, retired_on) VALUES (?, ?, ?)").run(name, room, retired).lastInsertRowid);

test("no plan drawn yet (or Smart Home not read yet): nothing changes, nothing listed as not placed", async () => {
  const r = await call("/api/plan-rooms");
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.body.drawn, false);
  assert.deepStrictEqual(r.body.not_placed, []);
});

test("matching by name, any case; unmatched things are listed as not placed and keep their room exactly", async () => {
  db.prepare("DELETE FROM items").run();
  const fridge = add("Fridge", "kitchen");
  const furnace = add("Furnace", "Downstairs");
  const lamp = add("Lamp", null);
  const blank = add("Fan", "  ");
  const bed = add("Bed", "PRIMARY  bedroom");
  add("Old TV", "Den", "2020-01-01");
  const before = db.prepare("SELECT id, room FROM items ORDER BY id").all();
  const roomsBefore = db.prepare("SELECT name FROM rooms").pluck().all();

  assert.strictEqual(await house.planRooms.refresh(), true);
  const r = (await call("/api/plan-rooms")).body;
  assert.strictEqual(r.drawn, true);
  assert.deepStrictEqual(r.rooms.map((x) => [x.name, x.floor_label, x.things]),
    [["Kitchen", "Downstairs", 1], ["Den", "Downstairs", 0], ["Patio", "Downstairs", 0], ["Primary Bedroom", "Upstairs", 1]], "a retired thing does not count");
  assert.deepStrictEqual(r.not_placed.map((x) => x.id).sort(), [furnace, lamp, blank].sort());
  assert.deepStrictEqual(r.not_placed.find((x) => x.id === furnace).room, "Downstairs");
  assert.ok(!r.not_placed.some((x) => [fridge, bed].includes(x.id)));

  assert.deepStrictEqual(db.prepare("SELECT id, room FROM items ORDER BY id").all(), before, "no item's room was rewritten (not even the case)");
  // plan rooms missing from the inventory list are added (Den, Patio); existing ones are not duplicated or renamed; nothing is deleted
  const roomsAfter = db.prepare("SELECT name FROM rooms").pluck().all();
  for (const n of roomsBefore) assert.ok(roomsAfter.includes(n), `kept ${n}`);
  assert.deepStrictEqual(roomsAfter.filter((n) => !roomsBefore.includes(n)).sort(), ["Den", "Patio"]);
  assert.strictEqual(roomsAfter.filter((n) => n.toLowerCase() === "kitchen").length, 1);
  await house.planRooms.refresh();
  assert.strictEqual(db.prepare("SELECT COUNT(*) FROM rooms").pluck().get(), roomsAfter.length, "a second read adds nothing");

  // picking a plan room for a thing places it
  const put = await call(`/api/items/${furnace}`, { method: "PUT", body: { name: "Furnace", room: "Den" } });
  assert.strictEqual(put.status, 200);
  const r2 = (await call("/api/plan-rooms")).body;
  assert.strictEqual(r2.rooms.find((x) => x.name === "Den").things, 1);
  assert.ok(!r2.not_placed.some((x) => x.id === furnace));
});

test("the local room route for Smart Home: things in a room by name (any case), direct local callers only", async () => {
  const r = await call("/api/local/room-things?room=den");
  assert.strictEqual(r.status, 200);
  assert.deepStrictEqual(r.body.things.map((t) => t.name), ["Furnace"], "the retired Old TV is not listed");
  assert.deepStrictEqual(Object.keys(r.body.things[0]).sort(), ["brand", "category", "id", "model", "name", "room"], "no prices or serial numbers");
  assert.deepStrictEqual((await call("/api/local/room-things?room=KITCHEN")).body.things.map((t) => t.name), ["Fridge"]);
  assert.strictEqual((await call("/api/local/room-things")).status, 400);
  for (const h of [{ "X-Forwarded-Host": "apps" }, { "Cf-Access-Authenticated-User-Email": "alex@x.test" }]) {
    assert.strictEqual((await call("/api/local/room-things?room=den", { headers: h })).status, 403);
  }
});

test("Smart Home down: the last room list is kept; a room removed from the plan leaves its things alone", async () => {
  smartUp = false;
  assert.strictEqual(await house.planRooms.refresh(), false);
  assert.strictEqual((await call("/api/plan-rooms")).body.rooms.length, 4);
  smartUp = true;
  planRooms = planRooms.filter((r) => r.name !== "Den");
  await house.planRooms.refresh();
  const r = (await call("/api/plan-rooms")).body;
  assert.ok(r.not_placed.some((x) => x.name === "Furnace" && x.room === "Den"), "now not placed, still saying Den");
  assert.strictEqual(db.prepare("SELECT room FROM items WHERE name='Furnace'").pluck().get(), "Den");
  assert.ok(db.prepare("SELECT 1 FROM rooms WHERE name='Den'").get(), "the inventory room is not deleted");
});
