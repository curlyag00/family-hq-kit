// Usage order (2026-11-05): the hub counts which apps each person opens and orders their top bar by it.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { createUsage } = require("../src/usage");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hubusage-"));
const KNOWN = new Set(["house", "games", "todo", "ledger"]);
const H = 3600 * 1000, D = 24 * H;

test("a visit counts once per 30 quiet minutes, per person and app; nothing without an email", () => {
  let t = Date.parse("2026-11-05T12:00:00Z");
  const u = createUsage({ file: path.join(tmp, "a.json"), now: () => t });
  assert.strictEqual(u.record("a@x", "house"), true);
  t += 10 * 60000; assert.strictEqual(u.record("a@x", "house"), false, "clicking around inside the app is the same visit");
  assert.strictEqual(u.record("b@x", "house"), true, "another person is counted on their own");
  assert.strictEqual(u.record("a@x", "games"), true);
  t += 31 * 60000; assert.strictEqual(u.record("A@X", "house"), true, "30 quiet minutes later is a new visit (email case ignored)");
  assert.strictEqual(u.record(null, "house"), false);
  assert.strictEqual(u.record("", "house"), false);
});

test("rank: most opened first, per person, only known apps, nothing until there is enough history", () => {
  let t = Date.parse("2026-11-05T12:00:00Z");
  const u = createUsage({ file: path.join(tmp, "b.json"), now: () => t });
  const visit = (e, k, n) => { for (let i = 0; i < n; i++) { u.record(e, k); t += 40 * 60000; } };
  visit("alex@x", "house", 2); visit("alex@x", "ledger", 4); visit("alex@x", "games", 3); visit("kid@x", "games", 9);
  assert.deepStrictEqual(u.rank("alex@x", KNOWN), ["ledger", "games", "house"]);
  assert.deepStrictEqual(u.rank("alex@x", new Set(["games", "house"])), ["games", "house"], "an app they may not see is never ranked");
  assert.deepStrictEqual(u.rank("kid@x", KNOWN), ["games"], "each person has their own order");
  visit("new@x", "todo", 2);
  assert.deepStrictEqual(u.rank("new@x", KNOWN), [], "two visits is not enough to reorder anything");
  assert.deepStrictEqual(u.rank(null, KNOWN), []);
  assert.deepStrictEqual(u.rank("nobody@x", KNOWN), []);
});

test("rank: only the last 30 days count, and the file survives a restart", () => {
  let t = Date.parse("2026-09-01T12:00:00Z");
  const file = path.join(tmp, "c.json");
  const u = createUsage({ file, now: () => t });
  for (let i = 0; i < 8; i++) { u.record("alex@x", "ledger"); t += 40 * 60000; }          // a month and a half ago
  t = Date.parse("2026-11-05T12:00:00Z");
  for (let i = 0; i < 5; i++) { u.record("alex@x", "todo"); t += 40 * 60000; }
  assert.deepStrictEqual(u.rank("alex@x", KNOWN), ["todo"], "old visits no longer count");
  u.flush();
  assert.ok(!("ledger" in JSON.parse(fs.readFileSync(file, "utf8"))["alex@x"]), "and are dropped when saving");
  assert.deepStrictEqual(createUsage({ file, now: () => t }).rank("alex@x", KNOWN), ["todo"], "a new process reads it back");
  fs.writeFileSync(path.join(tmp, "bad.json"), "{nope");
  assert.deepStrictEqual(createUsage({ file: path.join(tmp, "bad.json") }).rank("alex@x", KNOWN), [], "a broken file is just no history");
});

test("through the hub: opening an app's page is recorded for a signed-in person; API calls, other methods and anonymous requests are not", async () => {
  process.env.TILE_PREFS_FILE = path.join(tmp, "tp.json");
  process.env.USAGE_FILE = path.join(tmp, "hub-usage.json");
  const apps = require("../src/apps");
  apps.length = 0;
  apps.push({ key: "house", name: "House", target: "http://127.0.0.1:1", private: false });
  const seen = [];
  const { usage } = require("../src/usage");
  const orig = usage.record;
  usage.record = (e, k) => { seen.push([e, k]); return true; };
  const { app } = require("../src/server");
  const srv = app.listen(0); await new Promise((r) => srv.once("listening", r));
  const url = `http://127.0.0.1:${srv.address().port}/house/`;
  try {
    const as = { "Cf-Access-Authenticated-User-Email": "mom@example.com" };
    await fetch(url, { headers: { ...as, Accept: "text/html" } });            // app is down (502 page) - still a page open
    await fetch(url + "api/x", { headers: { ...as, Accept: "application/json" } });
    await fetch(url, { method: "POST", headers: { ...as, Accept: "text/html" } });
    await fetch(url, { headers: { Accept: "text/html" } });
    assert.deepStrictEqual(seen, [["mom@example.com", "house"]]);
  } finally { usage.record = orig; srv.close(); }
});
