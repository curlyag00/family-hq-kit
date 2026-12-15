// "Your 2026" (2026-12-10): GET /api/year for Family HQ's year in review. Own finished tasks only (no titles), skipped / deleted
// never count, the family total, an empty year is empty.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "todo-year-"));
process.env.TODO_DATA_DIR = path.join(tmp, "data");
process.env.SHARED_DIR = path.join(tmp, "shared");
process.env.HUB_PUSH = "off";
fs.mkdirSync(process.env.SHARED_DIR, { recursive: true });
fs.writeFileSync(path.join(process.env.SHARED_DIR, "family.css"), "body{}");
process.env.PEOPLE_FILE = path.join(tmp, "people.json");
fs.writeFileSync(process.env.PEOPLE_FILE, JSON.stringify({ people: [
  { email: "alex@example.com", name: "Alex", level: "private" }, { email: "kid@example.com", name: "Kid", level: "kid" },
] }));
const { app } = require("../src/server");
const { db } = require("../src/db");

let base, srv;
test.before(async () => { srv = app.listen(0); await new Promise((r) => srv.once("listening", r)); base = `http://127.0.0.1:${srv.address().port}`; });
test.after(() => srv.close());
const get = async (email, q = "?y=2026") => { const r = await fetch(`${base}/api/year${q}`, { headers: email ? { "Cf-Access-Authenticated-User-Email": email } : {} }); return { status: r.status, body: await r.json() }; };
let seq = 1000;
const task = (who, doneAt, extra = {}) => db.prepare(`INSERT INTO tasks (series_id, title, assignee, created_by, done_at, done_by, skipped, deleted_at) VALUES (?,?,?,?,?,?,?,?)`)
  .run(++seq, "Secret title", who, who, doneAt, who, extra.skipped ? 1 : 0, extra.deleted ? "2026-01-01T00:00:00Z" : null);

test("own finished tasks, busiest month, family total; skipped, deleted and other years left out", async () => {
  task("kid@example.com", "2026-03-03T15:00:00Z"); task("kid@example.com", "2026-03-04T15:00:00Z"); task("kid@example.com", "2026-07-04T15:00:00Z");
  task("kid@example.com", "2026-03-05T15:00:00Z", { skipped: true }); task("kid@example.com", "2026-03-05T15:00:00Z", { deleted: true });
  task("kid@example.com", "2027-01-01T03:00:00Z");   // Dec 31, 2026 in Central: counts for 2026
  task("alex@example.com", "2026-05-05T15:00:00Z"); task("alex@example.com", "2025-05-05T15:00:00Z");
  const k = (await get("kid@example.com")).body;
  assert.deepStrictEqual(k.cards, [{ big: "4", small: "to-dos you finished" }, { big: "March", small: "your busiest month: 2 finished" }]);
  assert.deepStrictEqual(k.family, [{ big: "5", small: "to-dos finished by the family" }]);
  assert.ok(!JSON.stringify(k).includes("Secret"));
  assert.strictEqual((await get("alex@example.com")).body.cards[0].big, "1");
});

test("an empty year is empty; sign-in and bad years", async () => {
  const e = (await get("alex@example.com", "?y=2019")).body;
  assert.deepStrictEqual([e.cards, e.family], [[], []]);
  assert.strictEqual((await get(null)).status, 401);
  assert.strictEqual((await get("alex@example.com", "?y=x")).status, 400);
});
