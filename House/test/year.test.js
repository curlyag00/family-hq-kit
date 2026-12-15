// "Your 2026" (2026-12-10): GET /api/year for Family HQ's year in review. Own logged jobs, the family total, no costs, skipped
// and estimate rows never count, an empty year is empty, the LAN feed does not answer it.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.HOUSE_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "house-year-"));
process.env.PEOPLE_FILE = path.join(process.env.HOUSE_DATA_DIR, "people.json");
fs.writeFileSync(process.env.PEOPLE_FILE, JSON.stringify({ people: [
  { email: "alex@example.com", name: "Alex", level: "private" }, { email: "kid@example.com", name: "Kid", level: "kid" },
] }));
const { app, feed } = require("../src/server");
const { db } = require("../src/db");

let base, feedBase, s1, s2;
test.before(async () => {
  s1 = app.listen(0); s2 = feed.listen(0);
  await Promise.all([new Promise((r) => s1.once("listening", r)), new Promise((r) => s2.once("listening", r))]);
  base = `http://127.0.0.1:${s1.address().port}`; feedBase = `http://127.0.0.1:${s2.address().port}`;
});
test.after(() => { s1.close(); s2.close(); });
const get = async (email, q = "?y=2026", at = base) => { const r = await fetch(`${at}/api/year${q}`, { headers: email ? { "Cf-Access-Authenticated-User-Email": email } : {} }); return { status: r.status, body: r.headers.get("content-type")?.includes("json") ? await r.json() : null }; };

test("own jobs, the job done most, family total; no costs; skipped / estimates / other years left out", async () => {
  const t = db.prepare("SELECT id, title FROM tasks ORDER BY id LIMIT 2").all();
  const log = (task, by, on, kind = "done") => db.prepare("INSERT INTO completions (task_id, done_on, done_by, cost, kind) VALUES (?,?,?,?,?)").run(task, on, by, 99, kind);
  log(t[0].id, "alex", "2026-02-01"); log(t[0].id, "alex", "2026-05-01"); log(t[1].id, "alex", "2026-06-01"); log(t[1].id, "kid", "2026-06-02");
  log(t[1].id, "alex", "2026-07-01", "skipped"); log(t[1].id, "alex", "2026-07-02", "estimate"); log(t[0].id, "alex", "2025-01-01");
  const d = (await get("alex@example.com")).body;
  assert.deepStrictEqual(d.cards, [{ big: "3", small: "house jobs you logged done" }, { big: t[0].title, small: "the job you did most: 2 times" }]);
  assert.deepStrictEqual(d.family, [{ big: "4", small: "house upkeep jobs done" }]);
  assert.ok(!/99|cost|\$/.test(JSON.stringify(d)));
  assert.deepStrictEqual((await get("kid@example.com")).body.cards, [{ big: "1", small: "house job you logged done" }]);
});

test("an empty year is empty; sign-in, bad years, and the LAN feed does not answer it", async () => {
  const e = (await get("alex@example.com", "?y=2019")).body;
  assert.deepStrictEqual([e.cards, e.family], [[], []]);
  assert.strictEqual((await get(null)).status, 401);
  assert.strictEqual((await get("stranger@example.com")).status, 401);
  assert.strictEqual((await get("alex@example.com", "?y=x")).status, 400);
  assert.strictEqual((await get("alex@example.com", "?y=2026", feedBase)).status, 404);
});
