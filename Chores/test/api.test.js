const test = require("node:test");
const assert = require("node:assert");
const { setup, client } = require("./helpers");
setup();
const { app } = require("../src/server");

const c = client(app);
test.before(() => c.start());
test.after(() => c.stop());
const anon = () => c.as(null);

test("healthz, summary (counts only), and an empty Today page", async () => {
  assert.deepStrictEqual((await anon().get("/healthz")).body, { ok: true });
  const s = (await anon().get("/api/summary")).body;
  assert.strictEqual(typeof s.open, "number");
  assert.ok(!JSON.stringify(s).match(/\$|cents/), "the open summary shows no money");
  const t = (await c.as("zoe").get("/api/today")).body;
  assert.match(t.today, /^\d{4}-\d{2}-\d{2}$/);
  assert.ok(Array.isArray(t.items));
  assert.deepStrictEqual((await anon().get("/api/today")).body.items, [], "no email, no items");
});

test("the starting list is seeded: mowing is priced and on, everything else waits for a price", async () => {
  const { chores } = (await c.as("alex").get("/api/chores")).body;
  const by = Object.fromEntries(chores.map((x) => [x.name, x]));
  assert.strictEqual(by["Mow front"].pay_cents, 1000);
  assert.strictEqual(by["Mow back"].pay_cents, 1500);
  assert.ok(by["Mow front"].active && by["Mow back"].active);
  assert.ok(by["Edging and weed-eating"] && !by["Edging and weed-eating"].active);
  assert.ok(!chores.some((x) => /bin/i.test(x.name)), "bins stay in the Google calendar chores");
  assert.ok(chores.length >= 20);
});

test("who may do what: strangers get nothing, kids cannot run the admin, adults do not take chores", async () => {
  assert.strictEqual((await anon().get("/api/board")).status, 403);
  assert.strictEqual((await c.as("stranger").get("/api/board")).status, 403);
  assert.strictEqual((await c.as("zoe").get("/api/chores")).status, 403);
  assert.strictEqual((await c.as("zoe").post("/api/chores", { name: "Sneaky", pay_cents: 5000 })).status, 403);
  assert.strictEqual((await c.as("zoe").post("/api/payouts", { kid: "Zoe" })).status, 403);
  assert.strictEqual((await c.as("alex").post("/api/jobs/1/take")).status, 403);
  assert.deepStrictEqual((await c.as("stranger").get("/api/me")).body, { name: null, kid: false, adult: false });
  assert.deepStrictEqual((await c.as("sam").get("/api/me")).body, { name: "Sam", kid: false, adult: true });
});

test("chores: add, validate, a price is required to switch on, a new price reaches open jobs only", async () => {
  const bad = (b) => c.as("sam").post("/api/chores", b);
  assert.strictEqual((await bad({ name: "x" })).status, 400);
  assert.strictEqual((await bad({ name: "Mow front", pay_cents: 100 })).status, 409);
  assert.strictEqual((await bad({ name: "Pricey", pay_cents: 200000 })).status, 400);
  assert.strictEqual((await bad({ name: "Pricey", pay_cents: 12.5 })).status, 400);
  const id = (await bad({ name: "Wash the dog", pay_cents: 500 })).body.id;
  const edit = (b) => c.as("alex").put(`/api/chores/${id}`, b);
  assert.strictEqual((await edit({ active: false })).status, 200);
  assert.strictEqual((await edit({ pay_cents: 0, active: true })).status, 400, "a free chore cannot be switched on");
  assert.strictEqual((await c.as("alex").post(`/api/chores/${id}/post`)).status, 400, "an off chore cannot be put up");
  assert.strictEqual((await edit({ active: true })).status, 200);
  const job = (await c.as("alex").post(`/api/chores/${id}/post`, { due: "2030-01-05" })).body.id;
  assert.strictEqual((await c.as("alex").post(`/api/chores/${id}/post`, { due: "soon" })).status, 400);
  await edit({ pay_cents: 700 });
  const mine = (await c.as("max").get("/api/board")).body.jobs.find((j) => j.id === job);
  assert.strictEqual(mine.pay_cents, 700, "an open job takes the new price");
  assert.strictEqual(mine.due, "2030-01-05");
  await c.as("max").post(`/api/jobs/${job}/take`);
  await edit({ pay_cents: 900 });
  assert.strictEqual((await c.as("max").get("/api/board")).body.jobs.find((j) => j.id === job).pay_cents, 700, "a taken job keeps its price");
});

test("switching a chore off withdraws jobs nobody has taken", async () => {
  const id = (await c.as("alex").post("/api/chores", { name: "Sweep the porch", pay_cents: 300 })).body.id;
  const job = (await c.as("alex").post(`/api/chores/${id}/post`)).body.id;
  await c.as("alex").put(`/api/chores/${id}`, { active: false });
  assert.ok(!(await c.as("lily").get("/api/board")).body.jobs.some((j) => j.id === job));
});

test("repeating chores put themselves up once, and again after their interval", async () => {
  const id = (await c.as("alex").post("/api/chores", { name: "Water the pots", pay_cents: 200, repeat_days: 7 })).body.id;
  const count = async () => (await c.as("alex").get("/api/board")).body.jobs.filter((j) => j.chore_id === id).length;
  assert.strictEqual(await count(), 1);
  assert.strictEqual(await count(), 1, "asking again does not duplicate it");
  const S = require("../src/store");
  assert.deepStrictEqual(S.autoOpen("2999-01-01"), [], "an unclaimed job blocks the next one");
  const job = (await c.as("alex").get("/api/board")).body.jobs.find((j) => j.chore_id === id);
  await c.as("alex").post(`/api/jobs/${job.id}/cancel`);
  assert.strictEqual(S.autoOpen().length, 0, "cancelled today, the interval has not passed");
  assert.strictEqual(S.autoOpen("2999-01-01").length >= 1, true, "a week later it is up again");
});

test("changes: needs a since date, tells the story, and hides money from the kids", async () => {
  assert.strictEqual((await anon().get("/api/changes")).status, 400);
  assert.strictEqual((await anon().get("/api/changes?since=yesterday")).status, 400);
  const adult = (await c.as("alex").get("/api/changes?since=2020-01-01")).body.changes;
  assert.ok(adult.some((x) => /New chore: Wash the dog/.test(x.what)));
  const kid = (await c.as("zoe").get("/api/changes?since=2020-01-01")).body.changes;
  assert.ok(kid.some((x) => /was put up|took/.test(x.what)));
  assert.ok(!kid.some((x) => /\$\d/.test(x.what)), "no dollar amounts for a kid");
  assert.deepStrictEqual((await anon().get("/api/changes?since=2999-01-01")).body.changes, []);
});

test("the assistant manifest is valid and its paths exist", async () => {
  const m = (await anon().get("/api/agent")).body;
  assert.ok(Array.isArray(m.tools) && m.tools.length >= 1);
  for (const t of m.tools) {
    assert.match(t.name, /^[a-z][a-z0-9_]{1,40}$/);
    assert.ok(t.description.length >= 8);
    assert.match(t.path, /^\/api\/[A-Za-z0-9/_{}.-]*$/);
    assert.strictEqual(t.method === "GET", t.risk === "read", "reads are GET; writes are not");
    if (t.risk === "write") assert.ok(t.undo || t.no_undo, `${t.name} declares its undo`);
    const needsArgs = t.path.includes("{") || (t.params && (t.params.required || []).length);
    if (t.method === "GET" && !needsArgs) assert.strictEqual((await c.as("alex").get(t.path)).status, 200, t.path);
  }
});

test("serves only public\\ and _shared\\ (never .env, source, data or the database), and no stale caching", async () => {
  for (const p of ["/.env", "/package.json", "/src/server.js", "/data/chores.db", "/agent.json", "/migrations/001_schema.sql", "/%2e%2e/package.json", "/..%2fpackage.json", "/_shared/../package.json"]) {
    const r = await anon().get(p);
    assert.ok(r.status === 404 || r.status === 400 || r.status === 403, `${p} -> ${r.status}`);
  }
  const page = await anon().get("/");
  assert.strictEqual(page.status, 200);
  assert.strictEqual(page.headers.get("cache-control"), "private, no-cache");
  assert.strictEqual((await anon().get("/_shared/family.css")).status, 200);
  assert.strictEqual((await anon().get("/_shared/family.css")).headers.get("cache-control"), "private, no-cache");
  assert.match(page.text, /data-app="chores"/);
  assert.ok(!/(src|href)="\//.test(page.text), "no absolute URLs in the page: the hub serves it under /chores/");
});

test("unknown API paths are a JSON 404, not the page", async () => {
  const r = await anon().get("/api/nope");
  assert.strictEqual(r.status, 404);
  assert.deepStrictEqual(r.body, { error: "no such endpoint" });
});
