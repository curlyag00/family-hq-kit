// Winter-break mode and trip pauses (overnight queue 2026-12-09): streaks across a break / a trip, pay untouched, who may set a break,
// Trips down = nobody paused.
const test = require("node:test");
const assert = require("node:assert");
const { setup, client } = require("./helpers");
setup();
const { app, N } = require("../src/server");
const { db } = require("../src/db");
const K = require("../src/kidloop");
const P = require("../src/pause");
const S = require("../src/store");
const { today, addDays } = require("../src/time");
N.setSender(async () => ({ ok: true, sent: 1 }));

const c = client(app);
test.before(() => c.start());
test.after(() => c.stop());
const as = (w) => c.as(w);

const choreId = db.prepare("SELECT id FROM chores WHERE name='Mow front'").get().id;
function row(kid, day, cents, state = "approved", due = null) {
  return db.prepare(`INSERT INTO jobs (chore_id, state, pay_cents, posted_at, due, claimed_by, claimed_at, done_at, done_seq)
    VALUES (?,?,?,?,?,?,?,?,NULL)`).run(choreId, state, cents, `${day}T10:00:00Z`, due, kid, `${day}T11:00:00Z`, state === "claimed" ? null : `${day}T18:00:00Z`).lastInsertRowid;
}
const reset = () => { db.prepare("DELETE FROM jobs").run(); db.prepare("DELETE FROM breaks").run(); P.setTrips([]); };

test("streakFrom: a missed day inside a pause is not a miss; outside it still breaks", () => {
  const S_ = (done, missed, now, paused) => K.streakFrom(new Set(done), new Set(missed), now, new Set(paused));
  assert.equal(S_(["2026-12-01", "2026-12-09"], ["2026-12-05"], "2026-12-10", []), 1, "no pause: the miss breaks it");
  assert.equal(S_(["2026-12-01", "2026-12-09"], ["2026-12-05"], "2026-12-10", ["2026-12-05"]), 2, "paused day: streak kept");
  assert.equal(S_(["2026-12-01", "2026-12-09"], ["2026-12-05", "2026-12-07"], "2026-12-10", ["2026-12-05"]), 1, "a miss outside the pause still breaks");
  assert.equal(S_([], ["2026-12-05"], "2026-12-10", ["2026-12-05"]), 0, "a pause never grows a streak from nothing");
});

test("a break: a held job due during it is no miss (streak kept); without the break it is", async () => {
  reset();
  const t = today();
  row("Zoe", addDays(t, -6), 500);
  row("Zoe", addDays(t, -4), 500, "claimed", addDays(t, -4));   // held, due, never done
  row("Zoe", addDays(t, -1), 500);
  assert.equal(K.streak("Zoe").days, 1, "no break: the missed day breaks it");
  assert.equal((await as("alex").post("/api/breaks", { name: "Winter break", start_on: addDays(t, -5), end_on: addDays(t, 3) })).status, 201);
  assert.equal(K.streak("Zoe").days, 2, "inside the break the miss is ignored");
  assert.equal(K.streak("Max").days, 0, "nothing from nothing");
});

test("a trip pauses only the kids on it, from Trips' state; Trips down = not paused", async () => {
  reset();
  const t = today();
  row("Zoe", addDays(t, -6), 500);
  row("Zoe", addDays(t, -3), 500, "claimed", addDays(t, -3));
  row("Zoe", addDays(t, -1), 500);
  P.setTrips([{ name: "Ski trip", start_on: addDays(t, -4), end_on: addDays(t, 1), travelers: ["Alex", "Sam", "Zoe"] }]);
  assert.equal(K.streak("Zoe").days, 2, "trip: the miss is ignored");
  assert.equal(P.nowFor("Zoe").kind, "trip");
  assert.equal(P.nowFor("Max"), null, "Max is not on the trip");
  assert.equal(P.nowFor("Zoe", addDays(t, 5)), null, "after the trip");
  const me = (await as("zoe").get("/api/kids-loop")).body.me;
  assert.equal(me.pause.text, "On a trip, chores paused");
  assert.equal((await as("max").get("/api/kids-loop")).body.me.pause, null);
  // Trips down: a fetcher that throws, nothing cached
  P.setFetcher(async () => { throw new Error("down"); });
  await P.refresh();
  assert.equal(P.nowFor("Zoe"), null, "Trips down = not paused");
  assert.equal(K.streak("Zoe").days, 1);
  // Trips answers, then goes down: the last good answer is kept
  P.setFetcher(async () => ({ trips: [{ name: "Ski trip", start_on: addDays(t, -4), end_on: addDays(t, 1), status: "planning", travelers: ["Zoe"] }] }));
  await P.refresh();
  assert.equal(P.nowFor("Zoe").kind, "trip");
  assert.equal(P.nowFor("Zoe").until, addDays(t, 1));
  P.setTrips([]);
});

test("payday and earnings are the same with or without a break", async () => {
  reset();
  const t = today();
  row("Lily", t, 300); row("Lily", addDays(t, -2), 700, "approved");
  const before = JSON.stringify([S.balances().Lily, K.earnings("Lily", t)]);
  await as("alex").post("/api/breaks", { name: "Winter break", start_on: addDays(t, -3), end_on: addDays(t, 3) });
  assert.equal(JSON.stringify([S.balances().Lily, K.earnings("Lily", t)]), before);
  const b = (await as("lily").get("/api/board")).body;
  assert.equal(b.pause.kind, "break");
  assert.match(b.pause.text, /^On break until /);
});

test("a parent sets and clears a break; a kid cannot (403); bad dates 400; strangers 403", async () => {
  reset();
  const t = today();
  assert.equal((await as("zoe").post("/api/breaks", { name: "x", start_on: t, end_on: t })).status, 403);
  assert.equal((await as("sam").post("/api/breaks", { name: "x", start_on: t, end_on: addDays(t, -1) })).status, 400);
  assert.equal((await as("sam").post("/api/breaks", { name: "x", start_on: "soon", end_on: t })).status, 400);
  const r = await as("sam").post("/api/breaks", { name: "<b>Winter</b> break", start_on: t, end_on: addDays(t, 5) });
  assert.equal(r.status, 201);
  const list = (await as("max").get("/api/breaks")).body;
  assert.equal(list.breaks.length, 1);
  assert.equal(list.breaks[0].name, "b Winter /b break", "no HTML");
  assert.equal((await as("max").del(`/api/breaks/${r.body.id}`)).status, 403);
  assert.equal(P.list().length, 1);
  assert.equal((await as("alex").del(`/api/breaks/${r.body.id}`)).status, 200);
  assert.equal(P.list().length, 0);
  assert.equal((await as("alex").del(`/api/breaks/999`)).status, 404);
  assert.equal((await as(null).get("/api/breaks")).status, 403);
});

test("a due job during a break is not overdue in Today", async () => {
  reset();
  const t = today();
  const id = row("Zoe", addDays(t, -1), 500, "claimed", addDays(t, -1));
  let items = (await as("zoe").get("/api/today")).body.items;
  assert.equal(items.find((i) => i.id === `hold-${id}`).tone, "bad");
  await as("alex").post("/api/breaks", { name: "Winter break", start_on: addDays(t, -2), end_on: addDays(t, 2) });
  items = (await as("zoe").get("/api/today")).body.items;
  assert.equal(items.find((i) => i.id === `hold-${id}`).tone, "warn");
});
