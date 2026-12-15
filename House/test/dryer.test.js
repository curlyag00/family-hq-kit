// The dryer breathing test, House half (2026-12-12): the baseline (first full month, or the month after the last vent cleaning), the
// drift rule, and "Clean dryer vent duct" going due now on Today, then resetting once it is logged. Smart Home is a fake local server.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");

process.env.HOUSE_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "house-dryer-"));
process.env.HOUSE_STORMS = "off";
const dryer = require("../src/dryer");
const sched = require("../src/schedule");

let answer = { first_log: null, min_loads: 5, loads: [] };
const smart = http.createServer((req, res) => {
  if (req.url !== "/api/local/dryer") { res.writeHead(404); return res.end("{}"); }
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
const call = async (url, { method = "GET", body } = {}) => {
  const r = await fetch(base + url, { method, headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json() };
};

// A load on a household date, 18:00 UTC (noon at home)
const at = (day) => `${day}T18:00:00.000Z`;
const loadsOn = (days, over) => days.map((d, i) => ({ start: at(d), over_min: Array.isArray(over) ? over[i] : over }));

test("drift: baseline = first full month of the log; current = the last 30 days; due only when 10+ min above", () => {
  const feed = { first_log: "2026-09-14T03:00:00Z", min_loads: 5, loads: [
    ...loadsOn(["2026-09-20", "2026-09-25"], 40),                                          // before the first full month: ignored
    ...loadsOn(["2026-10-02", "2026-10-06", "2026-10-11", "2026-10-19", "2026-10-28"], [3, 5, 4, 6, 9]),   // baseline 5
    ...loadsOn(["2026-11-20", "2026-11-25", "2026-12-01", "2026-12-05", "2026-12-09"], [14, 16, 15, 17, 30]),  // current 16
  ] };
  let d = dryer.drift(feed, null, "2026-12-12");
  assert.deepStrictEqual([d.baseline_from, d.baseline, d.baseline_loads, d.current, d.current_loads, d.over_by, d.due, d.state],
    ["2026-10-01", 5, 5, 16, 5, 11, true, "drift"]);
  assert.match(dryer.sentence(d), /11 min longer per load .*median of 5 loads in the last 30 days/);
  // exactly 10 above is not "more than 10"
  feed.loads = feed.loads.map((l) => (l.start === at("2026-12-09") ? { ...l, over_min: 15 } : l));
  feed.loads = feed.loads.map((l) => (l.start === at("2026-12-05") ? { ...l, over_min: 15 } : l));
  d = dryer.drift(feed, null, "2026-12-12");
  assert.deepStrictEqual([d.current, d.over_by, d.due, d.state], [15, 10, false, "ok"]);
});

test("drift: needs 5 loads on both sides; a quiet baseline month runs on until it has 5", () => {
  const feed = { first_log: "2026-10-01T12:00:00Z", min_loads: 5, loads: loadsOn(["2026-10-03", "2026-10-15", "2026-10-30"], 2) };
  assert.deepStrictEqual([dryer.drift(feed, null, "2026-12-12").state, dryer.drift(feed, null, "2026-12-12").baseline_loads], ["learning", 3], "the log started on the 1st: October counts");
  feed.loads.push(...loadsOn(["2026-11-04", "2026-11-08"], 6));   // the window runs on into November for loads 4 and 5
  let d = dryer.drift(feed, null, "2026-12-12");
  assert.deepStrictEqual([d.baseline, d.baseline_loads, d.state, d.current_loads], [2, 5, "learning", 0]);
  feed.loads.push(...loadsOn(["2026-11-20", "2026-11-22", "2026-11-28", "2026-12-02"], 20));
  assert.strictEqual(dryer.drift(feed, null, "2026-12-12").current_loads, 4, "the baseline's own loads never count as current");
  feed.loads.push(...loadsOn(["2026-12-10"], 20));
  d = dryer.drift(feed, null, "2026-12-12");
  assert.deepStrictEqual([d.current, d.due], [20, true]);
  assert.deepStrictEqual(dryer.drift(null, null, "2026-12-12").state, "no data", "Smart Home not read yet");
  assert.deepStrictEqual(dryer.drift({ first_log: null, loads: [] }, null, "2026-12-12").state, "no data", "no dryer row yet");
});

test("drift: a vent cleaning starts a new baseline month (loads before it no longer count)", () => {
  const feed = { first_log: "2026-06-01T12:00:00Z", min_loads: 5, loads: [
    ...loadsOn(["2026-06-02", "2026-06-05", "2026-06-09", "2026-06-12", "2026-06-20"], 2),
    ...loadsOn(["2026-10-01", "2026-10-03", "2026-10-06", "2026-10-09", "2026-10-12"], 25),
    ...loadsOn(["2026-11-25", "2026-11-28", "2026-12-01", "2026-12-04", "2026-12-08"], 26),
  ] };
  assert.strictEqual(dryer.drift(feed, null, "2026-12-12").due, true, "against June's baseline");
  const d = dryer.drift(feed, "2026-09-30", "2026-12-12");
  assert.deepStrictEqual([d.baseline_from, d.baseline, d.current, d.due], ["2026-09-30", 25, 26, false]);
  assert.strictEqual(dryer.plusMonth("2026-01-31"), "2026-02-28");
  assert.strictEqual(dryer.plusMonth("2026-12-15"), "2027-01-15");
});

test("Today: the vent task goes due now on drift (no push), with the reason; logging it resets the baseline and clears it", async () => {
  const t = sched.today();
  const vent = db.prepare("SELECT id FROM tasks WHERE title = ?").pluck().get(dryer.TASK_TITLE);
  assert.ok(vent, "the seeded task");
  const ventItem = async () => (await call("/api/today")).body.items.find((i) => i.id === `task-${vent}`);
  assert.strictEqual(await ventItem(), undefined, "never logged and Smart Home not read: not on Today");

  const day = (n) => sched.addDays(t, n);
  const first = day(-150);
  const fullMonth = first.slice(8) === "01" ? first : sched.addMonths(first.slice(0, 8) + "01", 1);
  answer = { first_log: at(first), min_loads: 5, loads: [
    ...loadsOn([0, 3, 7, 12, 20].map((n) => sched.addDays(fullMonth, n)), [4, 5, 6, 5, 3]),   // baseline 5
    ...loadsOn([-25, -18, -11, -6, -2].map(day), [17, 19, 18, 22, 16]),                     // last 30 days: 18
  ] };
  assert.strictEqual(await house.dryerFeed.refresh(), true, "read from the local route");
  let item = await ventItem();
  assert.ok(item, "due now");
  assert.strictEqual(item.due, t);
  assert.strictEqual(item.tone, "warn");
  assert.match(item.detail, /13 min longer per load/);
  const task = (await call("/api/tasks")).body.find((x) => x.id === vent);
  assert.deepStrictEqual([task.status, task.days_left, task.dryer_test.state], ["soon", 0, "drift"]);

  const done = await call(`/api/tasks/${vent}/done`, { method: "POST", body: {} });
  assert.strictEqual(done.status, 201);
  assert.strictEqual(await ventItem(), undefined, "logged today: a new baseline month starts, nothing due");
  const after = (await call("/api/tasks")).body.find((x) => x.id === vent);
  assert.deepStrictEqual([after.dryer_test.state, after.dryer_test.baseline_from, after.breathing], ["learning", t, undefined]);

  // a skip is not a cleaning: the drift comes back against the old baseline
  await call(`/api/completions/${done.body.id}`, { method: "DELETE" });
  await call(`/api/tasks/${vent}/skip`, { method: "POST", body: {} });
  assert.ok(await ventItem(), "skipped is not cleaned");
});

test("the feed keeps the last good answer when Smart Home stops answering, and drops it after 2 days", async () => {
  let clock = Date.parse("2026-12-12T12:00:00Z"), up = true;
  const feed = dryer.createFeed({ url: "http://x", now: () => clock, fetchImpl: async () => (up ? { ok: true, json: async () => ({ first_log: null, min_loads: 5, loads: [] }) } : { ok: false, status: 503 }) });
  assert.strictEqual(feed.get(), null);
  assert.strictEqual(await feed.refresh(), true);
  up = false;
  assert.strictEqual(await feed.refresh(), false);
  assert.deepStrictEqual(feed.get().loads, []);
  clock += 2 * 86400e3 + 1;
  assert.strictEqual(feed.get(), null);
});
