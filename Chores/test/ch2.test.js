// CH2-1 payout amount guard, CH2-2 parents told when a kid finishes or gives back, CH2-3 kid undo of Done.
const test = require("node:test");
const assert = require("node:assert");
const { setup, client, EMAILS } = require("./helpers");
setup();
const { app, N } = require("../src/server");
const { db } = require("../src/db");

const c = client(app);
test.before(() => c.start());
test.after(() => c.stop());
const alex = () => c.as("alex");
const kid = () => c.as("zoe");
const sent = [];
N.setSender(async (m) => { sent.push(m); return { ok: true, sent: 1 }; });
const flush = () => new Promise((r) => setTimeout(r, 30));

async function claimed(name, pay = 500) {
  const id = (await alex().post("/api/chores", { name, pay_cents: pay })).body.id;
  const j = (await alex().post(`/api/chores/${id}/post`)).body.id;
  await kid().post(`/api/jobs/${j}/take`);
  return j;
}

test("parents (not kids) are told when a kid finishes or gives a job back", async () => {
  const j = await claimed("Dishes");
  sent.length = 0;
  await kid().post(`/api/jobs/${j}/done`); await flush();
  assert.ok(sent.length >= 1);
  assert.ok(sent.every((m) => [EMAILS.alex, EMAILS.sam].includes(m.to)), "only adults are told");
  assert.match(sent[0].title, /Zoe finished: Dishes/);
  const k = await claimed("Trash");
  sent.length = 0;
  await kid().post(`/api/jobs/${k}/release`); await flush();
  assert.match(sent[0].title, /Zoe gave back: Trash/);
});

test("a kid can undo Done within 5 minutes, and the job is claimed again", async () => {
  const j = await claimed("Vacuum");
  await kid().post(`/api/jobs/${j}/done`);
  const r = await kid().post(`/api/jobs/${j}/undo`);
  assert.strictEqual(r.status, 200);
  const row = db.prepare("SELECT state, done_at, done_seq FROM jobs WHERE id=?").get(j);
  assert.deepStrictEqual({ ...row }, { state: "claimed", done_at: null, done_seq: null });
  assert.ok(db.prepare("SELECT 1 FROM events WHERE job_id=? AND kind='undone'").get(j));
});

test("undo is refused after 5 minutes, after approval, and for another kid", async () => {
  const j = await claimed("Windows");
  await kid().post(`/api/jobs/${j}/done`);
  assert.strictEqual((await c.as("max").post(`/api/jobs/${j}/undo`)).status, 409);
  db.prepare("UPDATE jobs SET done_at=? WHERE id=?").run(new Date(Date.now() - 6 * 60000).toISOString(), j);
  const late = await kid().post(`/api/jobs/${j}/undo`);
  assert.strictEqual(late.status, 409); assert.match(late.body.error, /5 minutes/);
  const k = await claimed("Garage");
  await kid().post(`/api/jobs/${k}/done`);
  await alex().post(`/api/jobs/${k}/approve`);
  assert.strictEqual((await kid().post(`/api/jobs/${k}/undo`)).status, 409);
});

test("payout refuses when the total changed since the screen was drawn", async () => {
  const a = await claimed("Mow", 1000); await kid().post(`/api/jobs/${a}/done`); await alex().post(`/api/jobs/${a}/approve`);
  const owed = db.prepare("SELECT SUM(pay_cents) AS c FROM jobs WHERE state='approved' AND claimed_by='Zoe'").get().c;
  const stale = await alex().post("/api/payouts", { kid: "Zoe", expect_cents: owed - 100 });
  assert.strictEqual(stale.status, 409); assert.match(stale.body.error, /total changed/);
  assert.strictEqual(db.prepare("SELECT COUNT(*) AS n FROM payouts").get().n, 0, "nothing was recorded");
  const good = await alex().post("/api/payouts", { kid: "Zoe", expect_cents: owed });
  assert.strictEqual(good.status, 201); assert.strictEqual(good.body.total_cents, owed);
});

test("payout without expect_cents still works (older callers)", async () => {
  const a = await claimed("Rake", 300); await kid().post(`/api/jobs/${a}/done`); await alex().post(`/api/jobs/${a}/approve`);
  assert.strictEqual((await alex().post("/api/payouts", { kid: "Zoe" })).status, 201);
});

test("a parent can finish a claimed job for the kid and approve it; the kid cannot; it then pays out", async () => {
  const j = await claimed("Mow back (parent finish)", 1500);
  assert.strictEqual((await kid().post(`/api/jobs/${j}/complete`)).status, 403);
  const r = await alex().post(`/api/jobs/${j}/complete`);
  assert.strictEqual(r.status, 200);
  const row = db.prepare("SELECT state, claimed_by, pay_cents FROM jobs WHERE id=?").get(j);
  assert.deepStrictEqual({ ...row }, { state: "approved", claimed_by: "Zoe", pay_cents: 1500 });
  const ev = db.prepare("SELECT actor, note FROM events WHERE job_id=? AND kind='done'").get(j);
  assert.strictEqual(ev.actor, "Alex"); assert.match(ev.note, /parent/);
  assert.strictEqual((await alex().post(`/api/jobs/${j}/complete`)).status, 409, "not claimed any more");
  const owed = db.prepare("SELECT SUM(pay_cents) AS c FROM jobs WHERE state='approved' AND claimed_by='Zoe'").get().c;
  assert.strictEqual((await alex().post("/api/payouts", { kid: "Zoe", expect_cents: owed })).status, 201);
});
