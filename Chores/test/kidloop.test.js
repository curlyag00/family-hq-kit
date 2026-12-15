// Kids loop (CH-2 + INT-10, overnight queue 2026-12-02): earnings (week / month / lifetime, beyond the old 60-row history cap), the
// streak rule, each kid's own savings goal, the privacy rules and the "well done" cheer on Done.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const { setup, client, EMAILS } = require("./helpers");
const env = setup();
// one extended-family person (Alex's brothers): never part of the household, so Chores must refuse them
fs.writeFileSync(env.peopleFile, JSON.stringify({ ...JSON.parse(fs.readFileSync(env.peopleFile, "utf8")), extended: [{ email: "uncle@example.com", name: "Uncle" }] }));
const { app, N } = require("../src/server");
const { db } = require("../src/db");
const K = require("../src/kidloop");
const { today, addDays } = require("../src/time");
N.setSender(async () => ({ ok: true, sent: 1 }));
const cheers = [];
N.setCheer(async (m) => { cheers.push(m); return { ok: true, stored: 1 }; });

const c = client(app);
test.before(() => c.start());
test.after(() => c.stop());
const as = (w) => c.as(w);

const choreId = db.prepare("SELECT id FROM chores WHERE name='Mow front'").get().id;
// a finished job straight into the table: kid, Central day it was done (noon there = 18:00Z), pay, state, optional due date
function row(kid, day, cents, state = "approved", due = null) {
  return db.prepare(`INSERT INTO jobs (chore_id, state, pay_cents, posted_at, due, claimed_by, claimed_at, done_at, done_seq)
    VALUES (?,?,?,?,?,?,?,?,NULL)`).run(choreId, state, cents, `${day}T10:00:00Z`, due, kid, `${day}T11:00:00Z`, state === "claimed" ? null : `${day}T18:00:00Z`).lastInsertRowid;
}
const clear = () => db.prepare("DELETE FROM jobs").run();

test("streak rule: done days count, a day with nothing assigned is neutral, a missed due day breaks it", () => {
  const S = (done, missed, now) => K.streakFrom(new Set(done), new Set(missed), now);
  assert.equal(S([], [], "2026-12-10"), 0);
  assert.equal(S(["2026-12-08", "2026-12-09", "2026-12-10"], [], "2026-12-10"), 3);
  assert.equal(S(["2026-12-01", "2026-12-05", "2026-12-09"], [], "2026-12-10"), 3, "gap days with nothing assigned keep it");
  assert.equal(S(["2026-12-01", "2026-12-05", "2026-12-09"], ["2026-12-03"], "2026-12-10"), 2, "a missed day breaks it");
  assert.equal(S(["2026-12-01"], ["2026-12-10"], "2026-12-10"), 1, "today is never missed yet");
  assert.equal(S(["2026-12-01"], ["2026-12-04"], "2026-12-10"), 0);
});

test("streak from the jobs table: a held job due yesterday and not done breaks it; one done on time does not", () => {
  clear();
  const t = today();
  row("Zoe", addDays(t, -5), 500);
  row("Zoe", addDays(t, -3), 500, "approved", addDays(t, -3));   // done on its due day
  row("Zoe", addDays(t, -1), 500);
  assert.equal(K.streak("Zoe").days, 3);
  row("Zoe", addDays(t, -2), 500, "claimed", addDays(t, -2));     // held, due two days ago, still not done
  assert.equal(K.streak("Zoe").days, 1, "only the day after the miss counts");
  row("Max", addDays(t, -4), 500, "paid", addDays(t, -6));          // finished two days late: the due day was missed
  row("Max", addDays(t, -7), 500);
  assert.equal(K.streak("Max").days, 1);
});

test("earnings: this week (Mon-Sun), this month, lifetime; summed past the old 60-row history cap; waiting-for-OK not counted", () => {
  clear();
  const t = today();
  for (let i = 0; i < 70; i++) row("Lily", "2025-06-01", 100, i % 2 ? "paid" : "approved");
  row("Lily", t, 300);
  row("Lily", t, 700, "done");          // not approved yet
  row("Lily", t, 999, "cancelled");
  const e = K.earnings("Lily", t);
  assert.equal(e.lifetime_cents, 7300); assert.equal(e.lifetime_jobs, 71);
  assert.equal(e.week_cents, 300); assert.equal(e.month_cents, 300);
  assert.equal(K.weekStart("2026-12-06"), "2026-11-30", "a Sunday belongs to the week that started Monday");
  assert.equal(K.weekStart("2026-12-07"), "2026-12-07");
  // a fixed month: Dec 2026, Wednesday 2026-12-02; Monday 11-30 is in the week but not the month
  clear();
  row("Lily", "2026-11-30", 200); row("Lily", "2026-12-01", 400); row("Lily", "2026-11-15", 800);
  const f = K.earnings("Lily", "2026-12-02");
  assert.deepEqual([f.week_cents, f.month_cents, f.lifetime_cents], [600, 400, 1400]);
});

test("goal: the kid sets, edits and deletes their own; progress counts what they earned since they set it", async () => {
  clear();
  assert.equal((await as("alex").put("/api/goal", { name: "Lego set", cents: 5000 })).status, 403, "parents can't set it");
  assert.equal((await as("sam").del("/api/goal")).status, 403);
  assert.equal((await as("zoe").put("/api/goal", { name: "x", cents: 5000 })).status, 400);
  assert.equal((await as("zoe").put("/api/goal", { name: "Lego set", cents: 50 })).status, 400);
  assert.equal((await as("zoe").put("/api/goal", { name: "Lego set", cents: 12.5 })).status, 400);
  row("Zoe", "2025-01-01", 9999);     // before the goal: does not count
  const g = (await as("zoe").put("/api/goal", { name: "Lego <b>set</b>", cents: 5000 })).body.goal;
  assert.equal(g.name, "Lego b set /b", "no HTML");
  row("Zoe", today(), 1000);
  row("Zoe", today(), 600, "done");
  let me = (await as("zoe").get("/api/kids-loop")).body.me;
  assert.deepEqual([me.goal.saved_cents, me.goal.waiting_cents, me.goal.left_cents, me.goal.reached], [1000, 600, 4000, false]);
  me = (await as("zoe").put("/api/goal", { name: "Lego set", cents: 1000 })).body.goal;
  assert.equal(me.reached, true, "editing keeps the start day");
  assert.equal((await as("zoe").del("/api/goal")).status, 200);
  assert.equal((await as("zoe").get("/api/kids-loop")).body.me.goal, null);
});

test("privacy: a kid sees only their own; parents see all three read-only; extended family and strangers get 403", async () => {
  clear();
  row("Max", today(), 1234);
  await as("max").put("/api/goal", { name: "Bike", cents: 20000 });
  row("Lily", today(), 4321);
  const kid = (await as("lily").get("/api/kids-loop")).body;
  assert.deepEqual(Object.keys(kid), ["me"]);
  assert.equal(kid.me.kid, "Lily");
  const txt = JSON.stringify(kid);
  assert.ok(!/Max|Zoe|1234|Bike/.test(txt), "no sibling's name, cents, streak or goal");
  const adult = (await as("sam").get("/api/kids-loop")).body;
  assert.deepEqual(adult.kids.map((k) => k.kid).sort(), ["Lily", "Max", "Zoe"]);
  assert.equal(adult.kids.find((k) => k.kid === "Max").goal.name, "Bike");
  assert.equal(adult.kids.find((k) => k.kid === "Max").earnings.week_cents, 1234);
  assert.equal((await as("uncle@example.com").get("/api/kids-loop")).status, 403);
  assert.equal((await as("uncle@example.com").put("/api/goal", { name: "Car", cents: 500 })).status, 403);
  assert.equal((await as("stranger").get("/api/kids-loop")).status, 403);
  assert.equal((await as(null).get("/api/kids-loop")).status, 403);
  // the assistant's changes feed: a goal shows for adults only
  const ch = (await as("zoe").get(`/api/changes?since=${today()}`)).body.changes;
  assert.ok(!ch.some((x) => /Bike|goal/.test(x.what)));
  assert.ok((await as("alex").get(`/api/changes?since=${today()}`)).body.changes.some((x) => /savings goal: Bike/.test(x.what)));
});

test("Done sends ONE cheer to that kid only (streak and goal in it); nothing to a parent; same job again keeps its key", async () => {
  clear();
  cheers.length = 0;
  await as("max").put("/api/goal", { name: "Bike", cents: 2000 });
  row("Max", addDays(today(), -1), 500);
  await as("alex").put(`/api/chores/${choreId}`, { pay_cents: 700, active: true });
  const j = (await as("alex").post(`/api/chores/${choreId}/post`)).body.id;
  assert.equal((await as("max").post(`/api/jobs/${j}/take`)).status, 200);
  assert.equal((await as("max").post(`/api/jobs/${j}/done`)).status, 200);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(cheers.length, 1);
  assert.equal(cheers[0].to, EMAILS.max);
  assert.equal(cheers[0].key, `chores-done-${j}`);
  assert.match(cheers[0].what, /Mow front finished!/);
  assert.match(cheers[0].what, /2-day streak!/);
  assert.match(cheers[0].what, /\$13 to go for your Bike/, "2000 - 0 saved since today - 700 waiting");
  // undo and done again: a second report with the SAME key (the hub keeps one)
  await as("max").post(`/api/jobs/${j}/undo`);
  await as("max").post(`/api/jobs/${j}/done`);
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(cheers.every((m) => m.key === `chores-done-${j}` && m.to === EMAILS.max));
  // a parent finishing it for the kid is not the kid's moment: no cheer
  const j2 = (await as("alex").post(`/api/chores/${choreId}/post`)).body.id;
  await as("alex").post(`/api/jobs/${j}/approve`);
  await as("zoe").post(`/api/jobs/${j2}/take`);
  const n = cheers.length;
  await as("alex").post(`/api/jobs/${j2}/complete`);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(cheers.length, n);
});
