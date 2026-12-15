// The rotation rule, the money, and the Today feed. Every scenario here is something Alex asked for on 2026-10-30.
const test = require("node:test");
const assert = require("node:assert");
const { setup, client } = require("./helpers");
setup();
const { app } = require("../src/server");

const c = client(app);
test.before(() => c.start());
test.after(() => c.stop());
const alex = () => c.as("alex");
const kid = (n) => c.as(n);

let n = 0;
// A fresh chore (so each test has its own rotation) with one job up. Returns { chore, job() } where job() is the newest open job.
async function newChore(pay = 1000, extra = {}) {
  const chore = (await alex().post("/api/chores", { name: `Test chore ${++n}`, pay_cents: pay, ...extra })).body.id;
  return { chore, put: async () => (await alex().post(`/api/chores/${chore}/post`)).body.id };
}
const view = async (who, id) => (await kid(who).get("/api/board")).body.jobs.find((j) => j.id === id);
const take = (who, id) => kid(who).post(`/api/jobs/${id}/take`);
const pass = (who, id) => kid(who).post(`/api/jobs/${id}/pass`);
async function doIt(who, id) {
  assert.strictEqual((await take(who, id)).status, 200);
  assert.strictEqual((await kid(who).post(`/api/jobs/${id}/done`)).status, 200);
  assert.strictEqual((await alex().post(`/api/jobs/${id}/approve`)).status, 200);
}

test("the kid who did it cannot take it again until the other two have passed", async () => {
  const { put } = await newChore();
  const j1 = await put();
  await doIt("Zoe".toLowerCase(), j1);
  const j2 = await put();
  // Zoe did the last one: she has to wait for Max and Lily.
  assert.deepStrictEqual([(await view("zoe", j2)).you, (await view("max", j2)).you, (await view("lily", j2)).you], ["locked", "can_take", "can_take"]);
  assert.deepStrictEqual((await view("zoe", j2)).waiting_on.sort(), ["Lily", "Max"]);
  const early = await take("zoe", j2);
  assert.strictEqual(early.status, 403);
  assert.match(early.body.error, /Max and Lily|Lily and Max/);
  await pass("max", j2);
  assert.strictEqual((await take("zoe", j2)).status, 403, "one pass is not enough");
  assert.deepStrictEqual((await view("zoe", j2)).waiting_on, ["Lily"]);
  await pass("lily", j2);
  assert.strictEqual((await view("zoe", j2)).you, "can_take", "both passed: her turn again");
  assert.strictEqual((await take("zoe", j2)).status, 200);
});

test("a sibling doing it counts the same as a pass", async () => {
  const { put } = await newChore();
  const j1 = await put();
  await doIt("zoe", j1);
  const j2 = await put();
  await doIt("max", j2); // Max takes it
  const j3 = await put();
  // Zoe is still waiting on Lily (Max did it); Max is waiting on Zoe AND Lily
  assert.deepStrictEqual((await view("zoe", j3)).waiting_on, ["Lily"]);
  assert.deepStrictEqual((await view("max", j3)).waiting_on.sort(), ["Lily", "Zoe"]);
  assert.strictEqual((await view("lily", j3)).you, "can_take", "Lily has never done it");
  await doIt("lily", j3);
  const j4 = await put();
  // Everyone has done it once, in order Zoe, Max, Lily: Zoe is up again, the others wait.
  assert.strictEqual((await view("zoe", j4)).you, "can_take");
  assert.strictEqual((await view("max", j4)).you, "locked");
  assert.strictEqual((await view("lily", j4)).you, "locked");
});

test("a pass only counts after the kid last did it: doing it again starts a new round", async () => {
  const { put } = await newChore();
  const j1 = await put();
  await doIt("zoe", j1);
  const j2 = await put();
  await pass("max", j2);
  await pass("lily", j2);
  await doIt("zoe", j2); // allowed: both passed
  const j3 = await put();
  assert.strictEqual((await view("zoe", j3)).you, "locked", "their old passes do not carry over");
  assert.strictEqual((await take("zoe", j3)).status, 403);
  assert.strictEqual((await view("max", j3)).you, "can_take", "and a fresh job is theirs to take or pass again");
});

test("if every kid declines, nobody is paid and the job stays open", async () => {
  const { put } = await newChore();
  const j = await put();
  const before = JSON.stringify((await alex().get("/api/board")).body.balances);
  await pass("zoe", j);
  await pass("max", j);
  await pass("lily", j);
  const v = await view("zoe", j);
  assert.strictEqual(v.state, "open");
  assert.strictEqual(v.you, "passed");
  const adult = await view("alex", j);
  assert.strictEqual(adult.everyone_passed, true);
  assert.strictEqual(adult.state, "open");
  assert.strictEqual(JSON.stringify((await alex().get("/api/board")).body.balances), before, "no one earned anything");
});

test("declining is not final: a kid who passed can still take it, and only one kid gets it", async () => {
  const { put } = await newChore();
  const j = await put();
  await pass("max", j);
  assert.strictEqual((await take("max", j)).status, 200, "changed their mind");
  const late = await take("lily", j);
  assert.strictEqual(late.status, 409);
  assert.match(late.body.error, /already took/);
  assert.strictEqual((await view("lily", j)).you, "taken");
  assert.strictEqual((await pass("lily", j)).status, 409, "no passing on a job that is gone");
});

test("a kid holds one job per chore, and handing a job back counts as a pass", async () => {
  const { put } = await newChore();
  const a = await put(), b = await put();
  await take("max", a);
  const second = await take("max", b);
  assert.strictEqual(second.status, 409);
  assert.match(second.body.error, /Finish the one you have/);
  assert.strictEqual((await kid("lily").post(`/api/jobs/${a}/release`)).status, 409, "not Lily's to give back");
  assert.strictEqual((await kid("max").post(`/api/jobs/${a}/release`)).status, 200);
  assert.strictEqual((await view("max", a)).state, "open");
  // Max never finished, so nobody is locked out, but the hand-back is on record as a pass
  assert.strictEqual((await view("zoe", a)).you, "can_take");
});

test("done needs a parent's OK before it pays; sending it back keeps the rotation fair", async () => {
  const { put } = await newChore(1500);
  const j = await put();
  await take("zoe", j);
  assert.strictEqual((await kid("max").post(`/api/jobs/${j}/done`)).status, 409, "only the holder can finish it");
  await kid("zoe").post(`/api/jobs/${j}/done`);
  const start = (await kid("zoe").get("/api/board")).body.balance;
  let b = (await kid("zoe").get("/api/board")).body;
  assert.strictEqual(b.balance.pending_cents, 1500);
  assert.strictEqual(b.balance.owed_cents, start.owed_cents, "not owed until a parent approves");
  assert.strictEqual((await view("zoe", j)).you, "waiting_approval");
  // while it waits, it already counts as done for the rotation
  const j2 = await put();
  assert.strictEqual((await view("zoe", j2)).you, "locked");
  // a parent sends it back: it was not really done, so the lock lifts and she can redo it
  assert.strictEqual((await alex().post(`/api/jobs/${j}/reject`, { note: "edges missed" })).status, 200);
  assert.strictEqual((await view("zoe", j)).you, "holding");
  assert.strictEqual((await view("zoe", j2)).you, "can_take");
  await kid("zoe").post(`/api/jobs/${j}/done`);
  assert.strictEqual((await alex().post(`/api/jobs/${j}/approve`)).status, 200);
  assert.strictEqual((await alex().post(`/api/jobs/${j}/approve`)).status, 409, "approved once");
  b = (await kid("zoe").get("/api/board")).body;
  assert.deepStrictEqual([b.balance.pending_cents, b.balance.owed_cents], [0, start.owed_cents + 1500]);
});

test("an adult can record a pass for a kid, and it unlocks the others the same way", async () => {
  const { put } = await newChore();
  const j1 = await put();
  await doIt("lily", j1);
  const j2 = await put();
  assert.strictEqual((await kid("max").post(`/api/jobs/${j2}/pass-for`, { kid: "Zoe" })).status, 403);
  assert.strictEqual((await alex().post(`/api/jobs/${j2}/pass-for`, { kid: "Nobody" })).status, 400);
  await alex().post(`/api/jobs/${j2}/pass-for`, { kid: "Zoe" });
  await alex().post(`/api/jobs/${j2}/pass-for`, { kid: "Max" });
  assert.strictEqual((await view("lily", j2)).you, "can_take");
  const who = (await view("alex", j2)).kids.map((k) => `${k.kid}:${k.status}`);
  assert.deepStrictEqual(who, ["Zoe:passed", "Max:passed", "Lily:can_take"]);
  const log = (await alex().get("/api/changes?since=2020-01-01")).body.changes.map((x) => x.what);
  assert.ok(log.some((w) => /Alex passed on Test chore \d+ for Max/.test(w)));
});

test("the weekly payout pays what is approved, once, and kids see only their own money", async () => {
  const mowing = (await alex().get("/api/chores")).body.chores.find((x) => x.name === "Mow back");
  const j = (await alex().post(`/api/chores/${mowing.id}/post`)).body.id;
  await doIt("lily", j);
  const pay = (await alex().get("/api/payroll")).body;
  assert.match(pay.payday, /^\d{4}-\d{2}-\d{2}$/);
  const owed = pay.balances.find((b) => b.kid === "Lily").owed_cents;
  assert.ok(owed >= 1500);
  assert.ok(pay.jobs.some((x) => x.id === j && x.kid === "Lily" && x.pay_cents === 1500));
  // kids cannot see anyone else's money
  const kb = (await kid("max").get("/api/board")).body;
  assert.strictEqual(kb.balances, undefined);
  assert.strictEqual(kb.balance.kid, "Max");
  assert.strictEqual((await kid("max").get("/api/payroll")).status, 403);
  assert.strictEqual((await kid("max").get("/api/history?kid=Lily")).body.kid, "Max", "a kid's history is always their own");
  // pay out
  assert.strictEqual((await alex().post("/api/payouts", { kid: "Nobody" })).status, 409);
  const paid = await alex().post("/api/payouts", { kid: "Lily", note: "cash Sunday" });
  assert.strictEqual(paid.status, 201);
  assert.strictEqual(paid.body.total_cents, owed);
  assert.strictEqual((await alex().post("/api/payouts", { kid: "Lily" })).status, 409, "nothing left to pay");
  const after = (await kid("lily").get("/api/board")).body.balance;
  assert.deepStrictEqual([after.owed_cents, after.paid_cents], [0, owed]);
  const hist = (await kid("lily").get("/api/history")).body.jobs;
  assert.strictEqual(hist.find((x) => x.id === j).state, "paid");
  // a paid job cannot be cancelled out from under the payout
  assert.strictEqual((await alex().post(`/api/jobs/${j}/cancel`)).status, 409);
});

test("auto-approve chores pay without waiting for a parent", async () => {
  const { put } = await newChore(200, { auto_approve: true });
  const j = await put();
  await take("max", j);
  await kid("max").post(`/api/jobs/${j}/done`);
  const b = (await kid("max").get("/api/board")).body.balance;
  assert.ok(b.owed_cents >= 200);
  assert.strictEqual((await kid("max").get("/api/board")).body.jobs.some((x) => x.id === j), false);
});

test("approving can adjust the pay for that one job", async () => {
  const { put } = await newChore(1000);
  const j = await put();
  await take("zoe", j);
  await kid("zoe").post(`/api/jobs/${j}/done`);
  assert.strictEqual((await alex().post(`/api/jobs/${j}/approve`, { pay_cents: -5 })).status, 400);
  assert.strictEqual((await alex().post(`/api/jobs/${j}/approve`, { pay_cents: 1250 })).status, 200);
  const row = (await alex().get("/api/payroll")).body.jobs.find((x) => x.id === j);
  assert.strictEqual(row.pay_cents, 1250);
});

test("Today: a kid sees what they can take and what they hold; parents see approvals and payday", async () => {
  const { put } = await newChore(800);
  const j = await put();
  const kidsToday = async (who) => (await kid(who).get("/api/today")).body.items;
  assert.ok((await kidsToday("max")).some((i) => i.id === `offer-${j}` && /up for grabs/.test(i.title) && /\$8/.test(i.detail)));
  await take("max", j);
  assert.ok((await kidsToday("max")).some((i) => i.id === `hold-${j}`));
  assert.ok(!(await kidsToday("lily")).some((i) => i.id === `offer-${j}`), "a taken job is gone from the others");
  await kid("max").post(`/api/jobs/${j}/done`);
  const adult = (await alex().get("/api/today")).body.items;
  const approve = adult.find((i) => i.id === "approve");
  assert.ok(approve && /waiting for your OK/.test(approve.title) && /Max/.test(approve.detail));
  assert.ok(!(await kidsToday("max")).some((i) => i.id === "approve"), "approvals are for parents");
  await alex().post(`/api/jobs/${j}/approve`);
  const payday = (await alex().get("/api/today")).body.items.find((i) => i.id === "payday");
  assert.ok(payday && /Payday: \$/.test(payday.title));
  for (const i of [...adult, payday]) assert.match(i.due, /^\d{4}-\d{2}-\d{2}$/);
});

test("a job nobody holds can be cancelled by a parent, and disappears for the kids", async () => {
  const { put } = await newChore();
  const j = await put();
  assert.strictEqual((await kid("max").post(`/api/jobs/${j}/cancel`)).status, 403);
  assert.strictEqual((await alex().post(`/api/jobs/${j}/cancel`)).status, 200);
  assert.strictEqual(await view("max", j), undefined);
  assert.strictEqual((await take("max", j)).status, 409);
});

// CH2-4: "away" counts as an automatic pass; only a parent or the kid themself may set it.
const dayPlus = (d) => new Date(Date.now() + d * 86400000).toLocaleDateString("en-CA", { timeZone: "America/Chicago" });   // the app counts days in Central time; UTC is a day ahead after 18:00 (2026-11-13)
async function rotationReady() {
  const { put } = await newChore();
  const j1 = await put();
  await doIt("zoe", j1);          // Zoe did it: she now waits on Max and Lily
  const j2 = await put();
  return j2;
}
test("away: a kid who is away no longer holds the others up, and coming back restores the wait", async () => {
  const j = await rotationReady();
  assert.strictEqual((await take("zoe", j)).status, 403);
  assert.strictEqual((await alex().put("/api/away/Max", { until: dayPlus(3) })).status, 200);
  assert.strictEqual((await take("zoe", j)).status, 403, "still waiting on Lily");
  assert.strictEqual((await alex().put("/api/away/Lily", { until: dayPlus(3) })).status, 200);
  const board = (await kid("zoe").get("/api/board")).body;
  assert.deepStrictEqual(board.away.list.map((a) => a.kid).sort(), ["Lily", "Max"]);
  assert.strictEqual((await take("zoe", j)).status, 200, "both away: Zoe can take it again");
  assert.strictEqual((await alex().del("/api/away/Max")).status, 200);
  assert.strictEqual((await alex().del("/api/away/Lily")).status, 200);
});
test("away: who may set it, and bad dates", async () => {
  assert.strictEqual((await kid("max").put("/api/away/Lily", { until: dayPlus(2) })).status, 403, "a kid cannot mark another kid");
  assert.strictEqual((await kid("max").put("/api/away/Max", { until: dayPlus(2) })).status, 200, "a kid can mark themself");
  assert.strictEqual((await alex().put("/api/away/Max", { until: dayPlus(-1) })).status, 400, "past date refused");
  assert.strictEqual((await alex().put("/api/away/Max", { until: dayPlus(200) })).status, 400, "too far ahead");
  assert.strictEqual((await alex().put("/api/away/Nobody", { until: dayPlus(2) })).status, 400);
  assert.strictEqual((await kid("max").del("/api/away/Max")).status, 200);
});
test("away: it stops counting after the date", async () => {
  const S = require("../src/store");
  const { db } = require("../src/db");
  await alex().put("/api/away/Max", { until: dayPlus(1) });
  assert.ok(S.awayList().some((a) => a.kid === "Max"));
  db.prepare("UPDATE away SET until=? WHERE kid='Max'").run(dayPlus(-1));
  assert.ok(!S.awayList().some((a) => a.kid === "Max"), "an old row is ignored");
});
