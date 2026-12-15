/* Visual polish v3 (2026-12-05): the hub home page's headline card and app tiles. The page's plain decisions are in public/home-core.js. */
const test = require("node:test");
const assert = require("node:assert");
const C = require("../public/home-core.js");
const APPS = require("../src/apps.js");

const it = (id, extra) => ({ id, title: id, ...extra });

test("hero: the next thing is the first open overdue item, then today, then this week", () => {
  const h = C.heroOf({ overdue: [it("o1", { done: true }), it("o2")], today: [it("t1")], week: [it("w1")] });
  assert.strictEqual(h.next.id, "o2");
  assert.strictEqual(h.group, "overdue");
  assert.strictEqual(h.overdue, 1);
  assert.strictEqual(C.heroOf({ overdue: [], today: [it("t1", { done: true }), it("t2")], week: [] }).next.id, "t2");
  const w = C.heroOf({ overdue: [], today: [it("t1", { done: true })], week: [it("w1")] });
  assert.strictEqual(w.next.id, "w1");
  assert.strictEqual(w.group, "week");
  assert.strictEqual(w.clear, true);
});

test("hero: today's ring counts done items; nothing at all is clear with no next", () => {
  const h = C.heroOf({ overdue: [], today: [it("a", { done: true }), it("b"), it("c"), it("d", { done: true })], week: [] });
  assert.deepStrictEqual([h.done, h.total, h.pct, h.today], [2, 4, 50, 2]);
  const e = C.heroOf({});
  assert.strictEqual(e.next, null);
  assert.strictEqual(e.pct, 0);
  assert.strictEqual(e.clear, true);
});

test("tile pill: worst toned stat first, zero and good stats get none, an error says Not answering", () => {
  assert.deepStrictEqual(C.pillOf({ stats: [[3, "open now", "warn"], [1, "missed", "bad"]] }), { cls: "warn", text: "1 missed" });
  assert.deepStrictEqual(C.pillOf({ stats: [[3, "to look at", "warn"]] }), { cls: "todo", text: "3 to look at" });
  assert.strictEqual(C.pillOf({ stats: [[0, "failing", "bad"], [0, "problems", "good"], [5, "drives", ""]] }), null);
  assert.strictEqual(C.pillOf({ stats: null }), null);
  assert.deepStrictEqual(C.pillOf({ error: "Not responding (timeout)" }), { cls: "warn", text: "Not answering" });
});

test("tile: note before blurb, no text on an error, access tag", () => {
  const t = C.tileOf({ key: "house", name: "House", note: "Next: filter", blurb: "b", private: false, adults: false });
  assert.deepStrictEqual([t.icon, t.text, t.tag, t.pill], ["🏡", "Next: filter", "", null]);
  assert.strictEqual(C.tileOf({ key: "deals", name: "Deals", blurb: "b", private: true }).tag, "only you");
  assert.strictEqual(C.tileOf({ key: "ledger", adults: true, error: "x", note: "n" }).text, "");
});

test("every hub app, plus the Tech and Media tiles, has an emoji", () => {
  for (const a of APPS) assert.ok(C.ICON[a.key], `no emoji for ${a.key}`);
  assert.ok(C.ICON.tech && C.ICON.media);
});
