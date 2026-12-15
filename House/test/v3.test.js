// Visual polish v3 (2026-12-05): House's headline card and room tiles (public/v3.js).
const test = require("node:test");
const assert = require("node:assert");
const V = require("../public/v3");

const t = (id, status, days_left, extra) => ({ id, status, days_left, active: 1, ...extra });

test("nextUp: most overdue first, then the soonest due, then the soonest on track; paused and unstarted never", () => {
  assert.strictEqual(V.nextUp([t(1, "soon", 3), t(2, "overdue", -2), t(3, "overdue", -9)]).id, 3);
  assert.strictEqual(V.nextUp([t(1, "ok", 40), t(2, "soon", 13), t(3, "soon", 2)]).id, 3);
  assert.strictEqual(V.nextUp([t(1, "ok", 40), t(2, "ok", 20), t(3, "unstarted", null)]).id, 2);
  assert.strictEqual(V.nextUp([t(1, "overdue", -5, { active: 0 }), t(2, "unstarted", null)]), null);
  assert.strictEqual(V.nextUp(null), null);
});

test("schedule: the ring is started jobs not overdue; unstarted and paused are left out", () => {
  const s = V.schedule([t(1, "overdue", -1), t(2, "soon", 4), t(3, "ok", 30), t(4, "ok", 50), t(5, "unstarted", null), t(6, "overdue", -3, { active: 0 })]);
  assert.deepStrictEqual(s, { started: 4, onTime: 3, pct: 75, overdue: 1, soon: 1, unstarted: 1 });
  assert.strictEqual(V.schedule([t(1, "unstarted", null)]).pct, 0);
});

test("roomIcon: from words in the name, a house otherwise", () => {
  assert.strictEqual(V.roomIcon("Kitchen"), "🍳");
  assert.strictEqual(V.roomIcon("Primary Bathroom"), "🛁");
  assert.strictEqual(V.roomIcon("Guest Bath"), "🛁");
  assert.strictEqual(V.roomIcon("Max's Room"), "🛏️");
  assert.strictEqual(V.roomIcon("Primary Closet"), "👔");
  assert.strictEqual(V.roomIcon("Outside / Patio"), "🌳");
  assert.strictEqual(V.roomIcon("Not in a room yet"), "❔");
  assert.strictEqual(V.roomIcon("Wine cellar"), "🏠");
});
