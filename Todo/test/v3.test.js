// Visual polish v3 (2026-12-05): To-do's headline card (public/v3.js).
const test = require("node:test");
const assert = require("node:assert");
const V = require("../public/v3");

const T = "2026-12-05";
const t = (id, due_date, due_time, extra) => ({ id, due_date, due_time, ...extra });

test("next: the oldest overdue first, then today's by time (no time last); upcoming, undated and done never", () => {
  assert.strictEqual(V.next([t(1, T, "09:00"), t(2, "2026-12-03", null), t(3, "2026-12-01", "18:00")], T).id, 3);
  assert.strictEqual(V.next([t(1, T, null), t(2, T, "17:00"), t(3, T, "08:00")], T).id, 3);
  assert.strictEqual(V.next([t(1, T, null), t(2, T, "17:00")], T).id, 2);
  assert.strictEqual(V.next([t(1, "2026-12-09", null), t(2, null, null), t(3, T, null, { done_at: "x" })], T), null);
});

test("todayRing: finished today against what was due by today; skipped does not count as done", () => {
  const r = V.todayRing([t(1, T, null), t(2, "2026-12-01", null), t(3, T, null, { done_at: "x" }), t(4, T, null, { done_at: "x", skipped: 1 }), t(5, "2026-12-08", null)], T);
  assert.deepStrictEqual(r, { done: 1, total: 3, pct: 33 });
  assert.deepStrictEqual(V.todayRing([], T), { done: 0, total: 0, pct: 0 });
});

test("soonest: the earliest open task dated after today", () => {
  assert.strictEqual(V.soonest([t(1, "2027-01-25", null), t(2, "2026-12-08", null), t(3, T, null), t(4, null, null)], T).id, 2);
  assert.strictEqual(V.soonest([t(1, T, null)], T), null);
});
