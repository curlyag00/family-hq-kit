/* The extended family (people.json "extended", 2026-11-23): known by name, but they see ONLY the apps marked extended: true
   (Games, Family Tree, Message Grammy): tiles, top bar, proxy, Today, What's new. The household is unchanged. */
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hubext-"));
process.env.HEALTH_FILE = path.join(tmp, "health.json");
process.env.MEDIA_FILE = path.join(tmp, "media.json");
process.env.CALENDAR_KEY_FILE = path.join(tmp, "no-key.json");
process.env.INBOX_DIR = path.join(tmp, "inbox");
process.env.PEOPLE_FILE = path.join(tmp, "people.json");
fs.writeFileSync(process.env.PEOPLE_FILE, JSON.stringify({
  people: [{ email: "alex@x.example", name: "Alex", level: "private" }, { email: "kid@x.example", name: "Kid", level: "kid" }],
  extended: [{ email: "bro@y.example", name: "Theo" }],
}));

const seen = [];
const fake = http.createServer((req, res) => {
  seen.push({ url: req.url, email: req.headers["cf-access-authenticated-user-email"] || null });
  res.writeHead(200, { "Content-Type": "application/json" });
  res.end(req.url.includes("today") ? JSON.stringify({ items: [{ id: "x", title: `item from ${req.url}`, due: new Date().toISOString().slice(0, 10) }] }) : "{}");
});
let hub, base;
test.before(async () => {
  await new Promise((r) => fake.listen(0, "127.0.0.1", r));
  const target = `http://127.0.0.1:${fake.address().port}`;
  const apps = require("../src/apps");
  apps.length = 0;
  apps.push(
    { key: "house", name: "House", target, private: false, today: "/api/today" },
    { key: "games", name: "Games", target, private: false, extended: true, today: "/api/today" },
    { key: "ledger", name: "Ledger", target, private: false, adults: true },
    { key: "picks", name: "Picks", target, private: true },
    { key: "grammymsg", name: "Message Grammy", target, basePath: "/family", private: false, extended: true },
  );
  const { app } = require("../src/server");
  hub = app.listen(0);
  await new Promise((r) => hub.once("listening", r));
  base = `http://127.0.0.1:${hub.address().port}`;
});
test.after(() => { hub.close(); fake.close(); });
const get = (p, email) => fetch(`${base}${p}`, { headers: email ? { "Cf-Access-Authenticated-User-Email": email } : {} });
const json = async (p, email) => (await get(p, email)).json();

test("the hub knows them by name, flags them extended and lists only their apps for the top bar", async () => {
  const me = await json("/_hub/me", "Bro@Y.example");
  assert.strictEqual(me.name, "Theo");
  assert.strictEqual(me.extended, true);
  assert.strictEqual(me.private, false);
  assert.strictEqual(me.adults, false);
  assert.deepStrictEqual(me.extended_apps, ["games", "grammymsg"]);
  const kid = await json("/_hub/me", "kid@x.example");
  assert.strictEqual(kid.extended, undefined, "household viewers are unchanged");
  assert.strictEqual(kid.extended_apps, undefined);
  const stranger = await json("/_hub/me", "stranger@z.example");
  assert.strictEqual(stranger.name, null);
  assert.strictEqual(stranger.extended, undefined);
});

test("tiles and the proxy: only Games and Message Grammy; House, Ledger and Picks are refused", async () => {
  assert.deepStrictEqual((await json("/_hub/apps", "bro@y.example")).map((a) => a.key), ["games", "grammymsg"]);
  assert.deepStrictEqual((await json("/_hub/apps", "kid@x.example")).map((a) => a.key), ["house", "games", "grammymsg"]);
  for (const p of ["/house/", "/ledger/", "/picks/"]) assert.strictEqual((await get(p, "bro@y.example")).status, 403, p);
  seen.length = 0;
  assert.strictEqual((await get("/games/", "bro@y.example")).status, 200);
  assert.deepStrictEqual(seen[0], { url: "/", email: "bro@y.example" }, "the app gets their email, so it can name them");
  assert.strictEqual((await get("/grammymsg/", "bro@y.example")).status, 200);
  assert.strictEqual((await get("/house/", "kid@x.example")).status, 200, "the kids still open House");
});

test("Today carries only their apps' items; the assistant is closed to them", async () => {
  const t = await json("/_hub/today", "bro@y.example");
  const titles = [...t.overdue, ...t.today, ...t.week].map((i) => i.title).join(" | ");
  assert.match(titles, /item from/);
  assert.ok(!/house/i.test(JSON.stringify([...t.overdue, ...t.today, ...t.week].map((i) => i.app))), "no House items");
  assert.strictEqual((await get("/_hub/ask/quota", "bro@y.example")).status, 403);
});

test("What's new: only entries that link into an app they can open", async () => {
  const all = (await json("/_hub/whatsnew/all", "bro@y.example")).items;
  assert.ok(all.every((e) => /^\/(games|grammymsg)\//.test(e.link || "")), JSON.stringify(all.slice(0, 3)));
  const kid = (await json("/_hub/whatsnew/all", "kid@x.example")).items;
  assert.ok(kid.length > all.length, "the household sees the rest");
});
