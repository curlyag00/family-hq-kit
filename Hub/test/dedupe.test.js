/* One line per real-world thing on Today: the same title and date from two different sources is one item; the same source is never merged. */
const test = require("node:test");
const assert = require("node:assert");
const { dedupeAcrossApps } = require("../src/dedupe");

const it = (app, id, title, due) => ({ app, id, title, due });

test("an inbox suggestion that repeats an app's own item is dropped; other sources are never merged", () => {
  const out = dedupeAcrossApps([
    it("trips", "trips-1", "Flight to Boston", "2026-11-02"),
    it("inbox", "ab12", "Flight to Boston!", "2026-11-02"),
    it("remodel", "p1", "Kitchen paint", "2026-11-12"),
    it("remodel", "p2", "Kitchen paint", "2026-11-12"),
    it("inbox", "cd34", "Flight to Boston", "2026-11-03"),
  ]);
  assert.deepStrictEqual(out.map((i) => i.id), ["trips-1", "p1", "p2", "cd34"]);
});

test("two apps sharing a title both stay, and empty titles are never treated as the same thing", () => {
  const out = dedupeAcrossApps([it(undefined, "a", "X", null), it("house", "b", "X", null), it("house", "c", "", "2026-11-02"), it("trips", "d", "", "2026-11-02")]);
  assert.deepStrictEqual(out.map((i) => i.id), ["a", "b", "c", "d"]);
});
