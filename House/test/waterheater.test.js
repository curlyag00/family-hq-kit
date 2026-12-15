// The water heater's burner recovery, House half (2026-12-13): "Flush water heater tank" and "Have the water heater burner looked at"
// go due now when Smart Home says so (no push), once; a feed that stops answering is dropped after 2 days. Smart Home is a fake local server.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");

process.env.HOUSE_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "house-wh-"));
process.env.HOUSE_STORMS = "off";
const wh = require("../src/waterheater");

let answer = { state: "learning", flush_due: false, burner_due: false, text_flush: null, text_burner: null };
const smart = http.createServer((req, res) => {
  if (req.url !== "/api/local/waterheater") { res.writeHead(404); return res.end("{}"); }
  res.writeHead(200, { "Content-Type": "application/json" });
  res.end(JSON.stringify(answer));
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
const call = async (url) => { const r = await fetch(base + url); return r.json(); };

test("reason(): only the matching task, only when due, any case", () => {
  const feed = { flush_due: true, burner_due: false, text_flush: "slow", text_burner: "jumped" };
  assert.strictEqual(wh.reason(feed, "flush WATER heater tank"), "slow");
  assert.strictEqual(wh.reason(feed, wh.BURNER_TITLE), null, "burner not due");
  assert.strictEqual(wh.reason({ ...feed, burner_due: true }, wh.BURNER_TITLE), "jumped");
  assert.strictEqual(wh.reason(null, wh.FLUSH_TITLE), null);
  assert.strictEqual(wh.reason(feed, "Clean dryer vent duct"), null);
});

test("the burner task is created once, by the migration (not due on a calendar)", () => {
  assert.strictEqual(db.prepare("SELECT COUNT(*) FROM tasks WHERE title = ?").pluck().get(wh.BURNER_TITLE), 1);
});

test("Today: nothing while learning; both tasks go due now with the reason when Smart Home says so; clears when it stops", async () => {
  const flush = db.prepare("SELECT id FROM tasks WHERE title = ?").pluck().get(wh.FLUSH_TITLE);
  const burner = db.prepare("SELECT id FROM tasks WHERE title = ?").pluck().get(wh.BURNER_TITLE);
  assert.ok(flush && burner);
  const items = async () => (await call("/api/today")).items;
  const find = async (id) => (await items()).find((i) => i.id === `task-${id}`);
  assert.strictEqual(await house.waterFeed.refresh(), true);
  assert.strictEqual(await find(flush), undefined); assert.strictEqual(await find(burner), undefined);

  answer = { state: "ok", flush_due: true, burner_due: true, text_flush: "The burner is taking 20% longer to recover.", text_burner: "The burner's recovery time jumped 35% this week." };
  assert.strictEqual(await house.waterFeed.refresh(), true);
  const f = await find(flush), b = await find(burner);
  assert.ok(f && b, "both due now");
  assert.match(f.detail, /20% longer/); assert.match(b.detail, /jumped 35%/);
  assert.strictEqual(f.tone, "warn");
  const tasks = await call("/api/tasks");
  assert.deepStrictEqual(["soon", 0], [tasks.find((t) => t.id === flush).status, tasks.find((t) => t.id === flush).days_left]);

  answer = { state: "ok", flush_due: false, burner_due: false, text_flush: null, text_burner: null };
  await house.waterFeed.refresh();
  assert.strictEqual(await find(flush), undefined); assert.strictEqual(await find(burner), undefined);
});

test("the feed keeps the last good answer when Smart Home stops answering, and drops it after 2 days", async () => {
  let clock = Date.parse("2026-12-12T12:00:00Z"), up = true;
  const feed = wh.createFeed({ url: "http://x", now: () => clock, fetchImpl: async () => (up ? { ok: true, json: async () => ({ state: "ok", flush_due: true, text_flush: "x" }) } : { ok: false, status: 503 }) });
  assert.strictEqual(await feed.refresh(), true); up = false;
  assert.strictEqual(await feed.refresh(), false);
  assert.strictEqual(feed.get().flush_due, true);
  clock += 2 * 86400e3 + 1;
  assert.strictEqual(feed.get(), null);
});
