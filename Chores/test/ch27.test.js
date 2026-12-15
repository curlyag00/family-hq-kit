// Batch B27 (2026-11-12): CH2-6 family monthly target + badges (counts only for kids), CH2-7 fairness (parents only).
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
const as = (w) => c.as(w);

// put a chore up and run it through: a list of passers first, then the taker finishes it and a parent approves
async function job(name, taker, passers = [], pay = 500) {
  let id = (await as("alex").get("/api/chores")).body.chores.find((x) => x.name === name)?.id;
  if (!id) id = (await as("alex").post("/api/chores", { name, pay_cents: pay })).body.id;
  else await as("alex").put(`/api/chores/${id}`, { name, pay_cents: pay, active: true });   // the starter list has no prices and is switched off
  const j = (await as("alex").post(`/api/chores/${id}/post`)).body.id;
  assert.ok(j, "posted");
  for (const p of passers) assert.strictEqual((await as(p).post(`/api/jobs/${j}/pass`)).status, 200);
  assert.strictEqual((await as(taker).post(`/api/jobs/${j}/take`)).status, 200, `${taker} takes ${name}`);
  await as(taker).post(`/api/jobs/${j}/done`);
  await as("alex").post(`/api/jobs/${j}/approve`);
  return j;
}

test("CH2-6: the family target counts every kid's finished jobs this month; a kid sees the total and only their own count", async () => {
  assert.strictEqual((await as("zoe").put("/api/family-target", { monthly_jobs: 3, reward: "Pizza" })).status, 403);
  assert.strictEqual((await as("alex").put("/api/family-target", { monthly_jobs: 3, reward: "" })).status, 400);
  assert.strictEqual((await as("alex").put("/api/family-target", { monthly_jobs: 2.5, reward: "Pizza" })).status, 400);
  assert.strictEqual((await as("alex").put("/api/family-target", { monthly_jobs: 3, reward: "Pizza night" })).status, 200);
  await job("Wash a car", "zoe", [], 700);
  await job("Vacuum the cars", "max", [], 400);
  const kid = (await as("max").get("/api/family")).body;
  assert.deepStrictEqual([kid.target.done, kid.target.goal, kid.target.mine, kid.target.reached], [2, 3, 1, false]);
  assert.strictEqual(kid.target.kids, undefined, "no per-kid counts for a kid");
  assert.strictEqual(kid.badges.length, 1); assert.strictEqual(kid.badges[0].kid, "Max");
  assert.ok(!/cents|Zoe/.test(JSON.stringify(kid)), "nothing about a sibling, no money");
  await job("Clean the patio", "lily");
  const adult = (await as("sam").get("/api/family")).body;
  assert.strictEqual(adult.target.reached, true);
  assert.strictEqual(adult.target.kids.length, 3);
  assert.strictEqual(adult.badges.length, 3);
});

test("CH2-6: badges come from the history (first job, stepped up after two others passed)", async () => {
  await job("Rake leaves", "zoe", ["max", "lily"]);
  const b = (await as("zoe").get("/api/family")).body.badges[0].badges;
  const got = Object.fromEntries(b.map((x) => [x.id, x]));
  assert.strictEqual(got.first.earned, true);
  assert.strictEqual(got.stepped.earned, true, "took it after Max and Lily passed");
  assert.strictEqual(got.ten.earned, false); assert.strictEqual(got.ten.have, 2);
  const j = (await as("max").get("/api/family")).body.badges[0].badges.find((x) => x.id === "stepped");
  assert.strictEqual(j.earned, false);
});

test("CH2-7: fairness is parents only and splits jobs, money and passes by kid and month", async () => {
  assert.strictEqual((await as("zoe").get("/api/fairness")).status, 403);
  assert.strictEqual((await c.as(null).get("/api/fairness")).status, 403);
  const f = (await as("alex").get("/api/fairness?months=3")).body;
  assert.strictEqual(f.months.length, 3);
  const now = Object.fromEntries(f.months[0].kids.map((k) => [k.kid, k]));
  assert.deepStrictEqual([now.Zoe.jobs, now.Zoe.cents], [2, 1200]);
  assert.strictEqual(now.Max.passes, 1);
  const rake = f.chores.find((x) => x.name === "Rake leaves");
  assert.deepStrictEqual([rake.posted, rake.passes, rake.passed_by_all], [1, 2, 0]);
  // every kid passes on the next one: it shows as passed by all
  const id = (await as("alex").get("/api/chores")).body.chores.find((x) => x.name === "Rake leaves").id;
  const j = (await as("alex").post(`/api/chores/${id}/post`)).body.id;
  for (const k of ["zoe", "max", "lily"]) await as(k).post(`/api/jobs/${j}/pass`);
  const again = (await as("alex").get("/api/fairness")).body.chores.find((x) => x.name === "Rake leaves");
  assert.strictEqual(again.passed_by_all, 1);
  assert.strictEqual(f.totals.length, 3);
  assert.ok(db.prepare("SELECT COUNT(*) AS n FROM family_target").get().n === 1);
});
