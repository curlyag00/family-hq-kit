/* HB-6: the Agenda lays the same sources as Today out by day, as far ahead as apps' ?days= goes. */
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hubagenda-"));
process.env.HEALTH_FILE = path.join(tmp, "health.json");
process.env.MEDIA_FILE = path.join(tmp, "media.json");
process.env.CALENDAR_KEY_FILE = path.join(tmp, "no-key.json");
process.env.INBOX_DIR = path.join(tmp, "inbox");

const ALEX = { headers: { "Cf-Access-Authenticated-User-Email": "alex@example.com" } };
const KID = { headers: { "Cf-Access-Authenticated-User-Email": "zoe@example.com" } };
const iso = (n) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);   // close enough to the hub's Chicago "today" for +- a few days
const asked = [];
const fake = http.createServer((req, res) => {
  asked.push(req.url);
  const days = Number(new URL(req.url, "http://x").searchParams.get("days") || 7);
  const all = [[-3, "late"], [1, "soon"], [10, "ten"], [25, "twentyfive"], [50, "fifty"]];
  const items = all.filter(([d]) => d <= days).map(([d, t]) => ({ id: t, title: t, due: iso(d), tone: "", link: "#x", actions: [] }));
  res.writeHead(200, { "Content-Type": "application/json" }); res.end(JSON.stringify({ items }));
});
let hub, base;
test.before(async () => {
  await new Promise((r) => fake.listen(0, "127.0.0.1", r));
  const target = `http://127.0.0.1:${fake.address().port}`;
  const apps = require("../src/apps");
  apps.length = 0;
  apps.push({ key: "pub", name: "Pub", target, private: false, today: "/api/today" });
  apps.push({ key: "priv", name: "Priv", target, private: true, today: "/api/today" });
  const { app } = require("../src/server");
  hub = app.listen(0);
  await new Promise((r) => hub.once("listening", r));
  base = `http://127.0.0.1:${hub.address().port}`;
});
test.after(() => { hub.close(); fake.close(); });
const get = async (p, who = ALEX) => (await fetch(base + p, who)).json();

test("a two-week agenda has one entry per day and asks apps to look far enough ahead; later items are left out", async () => {
  asked.length = 0;
  const a = await get("/_hub/agenda?days=14");
  assert.strictEqual(a.days.length, 14);
  assert.strictEqual(a.days[0].date, a.today);
  const titles = a.days.flatMap((d) => d.items.map((i) => i.title));
  assert.ok(titles.includes("soon") && titles.includes("ten"));
  assert.ok(!titles.includes("twentyfive") && !titles.includes("fifty"), "beyond the window");
  assert.ok(asked.some((u) => /days=\d+/.test(u)), "the apps were asked with ?days=");
  assert.deepStrictEqual([...new Set(a.overdue.map((i) => i.title))], ["late"]);
  assert.match(a.days.flatMap((d) => d.items).find((i) => i.title === "soon" && i.app === "pub").link, /^\/pub\//, "links are hub paths");
});

test("a month asks apps for the whole span and lists far items on their day", async () => {
  asked.length = 0;
  const a = await get("/_hub/agenda?days=31");
  assert.strictEqual(a.days.length, 31);
  assert.ok(a.days.flatMap((d) => d.items).some((i) => i.title === "twentyfive"));
  assert.ok(Math.max(...asked.map((u) => Number(new URL(u, "http://x").searchParams.get("days") || 0))) >= 31);
});

test("from= starts later (no overdue bucket) and the length is clamped; a private app never reaches a kid", async () => {
  const a = await get(`/_hub/agenda?from=${iso(5)}&days=500`);
  assert.strictEqual(a.from, iso(5));
  assert.strictEqual(a.days.length, 62, "clamped to 62 days");
  assert.deepStrictEqual(a.overdue, [], "overdue only when the view starts today or earlier");
  const kid = await get("/_hub/agenda?days=14", KID);
  assert.ok(!kid.days.flatMap((d) => d.items).some((i) => i.app === "priv"));
  assert.ok(kid.days.flatMap((d) => d.items).some((i) => i.app === "pub"));
});
