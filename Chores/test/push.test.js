// CH-1: phone pushes. The sender is replaced, so nothing here can buzz a real phone.
const test = require("node:test");
const assert = require("node:assert");
const { setup, client, EMAILS } = require("./helpers");
setup();
const { app, N } = require("../src/server");
const { db } = require("../src/db");
const S = require("../src/store");

const c = client(app);
test.before(() => c.start());
test.after(() => c.stop());
const alex = () => c.as("alex");
const sent = [];
N.setSender(async (m) => { sent.push(m); return { ok: true, sent: 1 }; });
const flush = () => new Promise((r) => setTimeout(r, 30));
const last = () => sent[sent.length - 1];

test("a chore going up pushes every kid, and only the kids", async () => {
  sent.length = 0;
  const id = (await alex().post("/api/chores", { name: "Mow the lawn", pay_cents: 1000 })).body.id;
  await alex().post(`/api/chores/${id}/post`); await flush();
  assert.deepStrictEqual(sent.map((m) => m.to).sort(), [EMAILS.lily, EMAILS.max, EMAILS.zoe].map((e) => e).sort());
  assert.match(sent[0].title, /New chore: Mow the lawn \(\$10/);
  assert.strictEqual(sent[0].app, "chores"); assert.strictEqual(sent[0].urgency, "low");
});

test("approve, send back and payout each push the kid concerned", async () => {
  const id = (await alex().post("/api/chores", { name: "Edge", pay_cents: 500 })).body.id;
  const j = (await alex().post(`/api/chores/${id}/post`)).body.id;
  await c.as("zoe").post(`/api/jobs/${j}/take`); await c.as("zoe").post(`/api/jobs/${j}/done`);
  sent.length = 0;
  await alex().post(`/api/jobs/${j}/reject`, { note: "missed the corner" }); await flush();
  assert.strictEqual(last().to, EMAILS.zoe); assert.match(last().title, /Sent back: Edge/); assert.match(last().body, /missed the corner/);
  await c.as("zoe").post(`/api/jobs/${j}/done`);
  await alex().post(`/api/jobs/${j}/approve`); await flush();
  assert.match(last().title, /Approved: Edge/);
  await alex().post("/api/payouts", { kid: "Zoe" }); await flush();
  assert.strictEqual(last().to, EMAILS.zoe); assert.match(last().title, /^Paid: \$/);
});

test("a failing sender never breaks the chore action", async () => {
  N.setSender(async () => { throw new Error("hub down"); });
  const id = (await alex().post("/api/chores", { name: "Blow leaves", pay_cents: 700 })).body.id;
  assert.strictEqual((await alex().post(`/api/chores/${id}/post`)).status, 201);
  N.setSender(async (m) => { sent.push(m); return { ok: true, sent: 1 }; });
});

test("the 3-day reminder goes once, to the kid holding the job", async () => {
  const id = (await alex().post("/api/chores", { name: "Wash the Jeep", pay_cents: 800 })).body.id;
  const j = (await alex().post(`/api/chores/${id}/post`)).body.id;
  await c.as("max").post(`/api/jobs/${j}/take`);
  sent.length = 0;
  assert.strictEqual(await N.nudgeTick(db, S.PEOPLE), 0, "fresh: nothing yet");
  db.prepare("UPDATE jobs SET claimed_at=? WHERE id=?").run(new Date(Date.now() - 4 * 86400000).toISOString(), j);
  assert.strictEqual(await N.nudgeTick(db, S.PEOPLE), 1);
  assert.strictEqual(last().to, EMAILS.max); assert.match(last().title, /Still on your list: Wash the Jeep/);
  assert.strictEqual(await N.nudgeTick(db, S.PEOPLE), 0, "only once");
});
