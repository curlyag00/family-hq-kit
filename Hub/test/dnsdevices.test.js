/* DNS per device (2026-12-13): aggregation, the three findings on fixture rows, a broken watched list keeping the last good copy,
   the local-only post and Alex-only read. */
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const D = require("../src/dnsdevices");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hubdns-"));
process.env.HEALTH_FILE = path.join(tmp, "data", "health.json");
process.env.MEDIA_FILE = path.join(tmp, "media.json");
process.env.CALENDAR_KEY_FILE = path.join(tmp, "no-key.json");
process.env.INBOX_DIR = path.join(tmp, "inbox");
process.env.PROBLEM_LOG_FILE = path.join(tmp, "data", "problem-log.json");

const NOW = Date.parse("2026-12-13T18:00:00Z");
const DAY = 864e5;
const dayStr = (back) => D.dayOf(NOW - back * DAY);
const mkdir = () => fs.mkdtempSync(path.join(tmp, "s-"));

test("registrable domain", () => {
  assert.strictEqual(D.registrable("api.samsungcloud.com."), "samsungcloud.com");
  assert.strictEqual(D.registrable("x.y.bbc.co.uk"), "bbc.co.uk");
  assert.strictEqual(D.registrable("10.20.1.1"), "10.20.1.1");
});

test("aggregate counts per day, client and domain; junk rows skipped", () => {
  const a = D.aggregate([
    { timestamp: "2026-12-13T15:00:00Z", clientIpAddress: "10.20.4.70", qname: "a.example.com" },
    { timestamp: "2026-12-13T16:00:00Z", clientIpAddress: "10.20.4.70", qname: "b.example.com" },
    { timestamp: "nope", clientIpAddress: "10.20.4.70", qname: "x.com" },
    { timestamp: "2026-12-13T16:00:00Z", clientIpAddress: "<script>", qname: "x.com" },
  ]);
  assert.deepStrictEqual(a.days["2026-12-13"]["10.20.4.70"], { "example.com": 2 });
  assert.strictEqual(a.last["10.20.4.70"], "2026-12-13T16:00:00.000Z");
});

function seeded(dir, { quietH = 2, newDomain = true } = {}) {
  fs.writeFileSync(path.join(dir, "dns-watched.json"), JSON.stringify({ devices: [{ name: "WashTower", ip: "10.20.4.70" }, { name: "Fridge", ip: "10.20.4.71" }] }));
  const st = D.makeStore({ dir });
  const days = {};
  for (let b = 12; b >= 0; b--) days[dayStr(b)] = { "10.20.4.70": { "lg.com": 20 }, "10.20.4.99": { "chatty.example": 500 } };
  if (newDomain) days[dayStr(0)]["10.20.4.70"]["firmware.lg.com"] = 3;
  days[dayStr(10)]["10.20.4.71"] = { "fridge.com": 5 };
  st.ingest({ days, last: { "10.20.4.70": new Date(NOW - quietH * 3600e3).toISOString(), "10.20.4.71": new Date(NOW - 30 * 3600e3).toISOString() } }, NOW);
  return st;
}

test("chattiest, new domains, quiet devices", () => {
  const r = seeded(mkdir()).report(NOW);
  assert.strictEqual(r.chatty[0].ip, "10.20.4.99");
  const wash = r.devices.find((d) => d.name === "WashTower");
  assert.deepStrictEqual(wash.new_domains.map((n) => n.domain), ["firmware.lg.com"]);
  assert.strictEqual(wash.quiet, false);
  const fridge = r.devices.find((d) => d.name === "Fridge");
  assert.strictEqual(fridge.quiet, true);
  assert.ok(fridge.learning);
});

test("Today item only for a quiet watched device; stale store never claims quiet", () => {
  const st = seeded(mkdir());
  const items = st.todayItems("2026-12-13", NOW);
  assert.deepStrictEqual(items.map((i) => i.title), ["Fridge has gone quiet"]);
  assert.strictEqual(st.todayItems("2026-12-13", NOW + 3 * DAY).length, 0);
});

test("a broken watched list keeps the last good copy", () => {
  const dir = mkdir();
  const st = seeded(dir);
  assert.strictEqual(st.watched().devices.length, 2);
  fs.writeFileSync(path.join(dir, "dns-watched.json"), "{ not json");
  const w = st.watched();
  assert.strictEqual(w.broken, true);
  assert.strictEqual(w.devices.length, 2);
  const fresh = D.makeStore({ dir });   // after a restart the .good file serves
  assert.strictEqual(fresh.watched().devices.length, 2);
  assert.strictEqual(fresh.report(NOW).watched_broken, true);
});

test("partial day never overwrites a fuller one; 90-day prune; bad body refused", () => {
  const dir = mkdir();
  const st = D.makeStore({ dir });
  const d = dayStr(1);
  st.ingest({ days: { [d]: { "10.20.4.1": { "a.com": 10 } } } }, NOW);
  st.ingest({ days: { [d]: { "10.20.4.1": { "a.com": 2 } } }, partial: [d] }, NOW);
  assert.strictEqual(JSON.parse(fs.readFileSync(st.file, "utf8")).days[d]["10.20.4.1"]["a.com"], 10);
  st.ingest({ days: { "2026-01-01": { "10.20.4.1": { "a.com": 1 } } } }, NOW);
  assert.strictEqual(JSON.parse(fs.readFileSync(st.file, "utf8")).days["2026-01-01"], undefined);
  assert.strictEqual(st.ingest({}, NOW).status, 400);
});

test("routes: local post only, Alex reads, Today carries the item", async () => {
  const { app } = require("../src/server");
  const dir = path.dirname(process.env.HEALTH_FILE);
  fs.mkdirSync(dir, { recursive: true });
  const srv = app.listen(0);
  await new Promise((r) => srv.once("listening", r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const ALEX = { "Cf-Access-Authenticated-User-Email": "alex@example.com" };
  const KID = { "Cf-Access-Authenticated-User-Email": "kid@example.com" };
  const post = (h) => fetch(base + "/_hub/dns/ingest", { method: "POST", headers: { "Content-Type": "application/json", ...h }, body: JSON.stringify({ days: { [dayStr(0)]: { "10.20.4.5": { "a.com": 4 } } }, last: { "10.20.4.5": new Date().toISOString() } }) });
  try {
    assert.strictEqual((await post({ "Cf-Ray": "abc" })).status, 403);
    assert.strictEqual((await post({ "X-Forwarded-For": "1.2.3.4" })).status, 403);
    assert.strictEqual((await post({})).status, 200);
    assert.strictEqual((await fetch(base + "/_hub/dns", { headers: KID })).status, 403);
    const j = await (await fetch(base + "/_hub/dns", { headers: ALEX })).json();
    assert.strictEqual(j.chatty[0].ip, "10.20.4.5");
    const page = await (await fetch(base + "/tech/", { headers: ALEX })).text();
    assert.ok(page.includes("DNS per device"));
  } finally { srv.close(); }
});
