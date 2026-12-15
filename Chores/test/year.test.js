// "Your 2026" (2026-12-10): GET /api/year for Family HQ's year in review. A kid sees their own chores only, the family total has no
// names, nothing has money in it, an empty year is empty.
const test = require("node:test");
const assert = require("node:assert");
const { setup, client } = require("./helpers");
setup();
const { app, N } = require("../src/server");
const { db } = require("../src/db");
N.setSender(async () => ({ ok: true, sent: 1 }));

const c = client(app);
test.before(() => c.start());
test.after(() => c.stop());
const choreId = db.prepare("SELECT id FROM chores WHERE name='Mow front'").get().id;
const row = (kid, day) => db.prepare(`INSERT INTO jobs (chore_id, state, pay_cents, posted_at, claimed_by, claimed_at, done_at)
  VALUES (?,'paid',1500,?,?,?,?)`).run(choreId, `${day}T10:00:00Z`, kid, `${day}T11:00:00Z`, `${day}T18:00:00Z`);

test("a kid's own year, the family total, no money, other years apart", async () => {
  row("Zoe", "2026-05-01"); row("Zoe", "2026-05-02"); row("Zoe", "2026-05-03"); row("Max", "2026-06-01"); row("Zoe", "2025-07-01");
  const r = (await c.as("zoe").get("/api/year?y=2026")).body;
  assert.deepStrictEqual(r.cards[0], { big: "3", small: "chores done on 3 days" });
  assert.deepStrictEqual(r.cards[1], { big: "3 days", small: "your longest run of days in a row with a chore done" });
  assert.strictEqual(r.cards[2].big, "Mow front");
  assert.deepStrictEqual(r.family, [{ big: "4", small: "chores done by the kids" }]);
  const s = JSON.stringify(r);
  assert.ok(!/Max|\$|cents|pay/i.test(s), s);
  const j = (await c.as("max").get("/api/year?y=2026")).body;
  assert.strictEqual(j.cards[0].big, "1");
  const d = (await c.as("alex").get("/api/year?y=2026")).body;
  assert.deepStrictEqual(d.cards, [], "adults do not take chores: no own cards");
  assert.strictEqual(d.family[0].big, "4");
});

test("an empty year is empty; sign-in and bad years", async () => {
  const e = (await c.as("zoe").get("/api/year?y=2019")).body;
  assert.deepStrictEqual([e.cards, e.family], [[], []]);
  assert.strictEqual((await c.as(null).get("/api/year?y=2026")).status, 401);
  assert.strictEqual((await c.as("stranger@example.com").get("/api/year?y=2026")).status, 401);
  assert.strictEqual((await c.as("alex").get("/api/year?y=abc")).status, 400);
});
