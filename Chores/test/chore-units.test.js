// "The casino, priced in chores" (Games, 2026-12-13): GET /api/feed/chore-units gives each kid's most-done PRICED chore and the mows,
// and answers only the token in data\games-feed-token.txt.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const { setup, client } = require("./helpers");
setup();
const { app, N } = require("../src/server");
const { db, DATA_DIR } = require("../src/db");
N.setSender(async () => ({ ok: true, sent: 1 }));

const c = client(app);
test.before(() => c.start());
test.after(() => c.stop());
const token = () => fs.readFileSync(path.join(DATA_DIR, "games-feed-token.txt"), "utf8").trim();
const get = async (headers = {}) => { const r = await fetch(c.base + "/api/feed/chore-units", { headers }); return { status: r.status, body: await r.json() }; };
const idOf = (name) => db.prepare("SELECT id FROM chores WHERE name=?").get(name).id;
const job = (kid, chore, state = "paid") => db.prepare(`INSERT INTO jobs (chore_id, state, pay_cents, posted_at, claimed_by, claimed_at, done_at)
  VALUES (?,?,100,'2026-12-01T10:00:00Z',?,'2026-12-01T11:00:00Z','2026-12-01T18:00:00Z')`).run(idOf(chore), state, kid);

test("only the Games token is answered; people (kids, Alex) and wrong tokens get 401", async () => {
  assert.ok(token().length >= 40);
  for (const who of [null, "zoe", "alex"]) assert.strictEqual((await c.as(who).get("/api/feed/chore-units")).status, 401);
  assert.strictEqual((await get({ "X-Feed-Token": "x".repeat(43) })).status, 401);
  assert.strictEqual((await get({ "X-Feed-Token": token() })).status, 200);
});

test("most-done priced chore per kid; a chore with no price, or a retired one, never counts; the mows' prices", async () => {
  const free = "Feed the dog";
  db.prepare("INSERT INTO chores (name, pay_cents, active) VALUES ('Feed the dog', 0, 1), ('Wash car', 800, 1), ('Old chore', 300, 0)").run();
  for (let i = 0; i < 5; i++) job("Zoe", free);           // done most, but no price
  for (let i = 0; i < 3; i++) job("Zoe", "Wash car");
  job("Zoe", "Mow front");
  for (let i = 0; i < 4; i++) job("Max", "Old chore");       // retired
  job("Max", "Mow back", "claimed");                          // not done yet
  job("Lily", "Mow front", "approved"); job("Lily", "Mow back", "done");   // a tie: the higher price wins
  const r = (await get({ "X-Feed-Token": token() })).body;
  assert.deepStrictEqual(r.kids, [{ name: "Lily", chore: "Mow back", cents: 1500 }, { name: "Zoe", chore: "Wash car", cents: 800 }]);
  assert.deepStrictEqual(r.yard, { front: 1000, back: 1500 });
  assert.ok(!/Max/.test(JSON.stringify(r)), "a kid with no priced chore done is left out (Games falls back to Mow front)");
});
