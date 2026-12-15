const test = require("node:test");
const assert = require("node:assert");
const L = require("../public/lifecycle");

const items = [
  { id: 1, name: "Dishwasher", purchased_on: "2018-04-01", warranty_until: "2020-04-01" },
  { id: 2, name: "Water heater", purchased_on: "2012-06-10", warranty_until: null },
  { id: 3, name: "Mystery lamp", purchased_on: null },
  { id: 4, name: "Old fridge", purchased_on: "2005-01-01", retired_on: "2019-01-01" },
  { id: 5, name: "Router", purchased_on: "2024-01-01", warranty_until: "2025-01-01" },
];
const things = [
  { id: 1, life_years: 10, replace_year: 2028, life_source: "usual" },
  { id: 2, life_years: 11, replace_year: 2023, life_source: "usual" },
  { id: 5, life_years: null, replace_year: null, life_source: null },
];

test("a bar per thing with a purchase year; undated things are listed, retired ones left out; overdue is flagged", () => {
  const m = L.rows(items, things, "2026-11-13");
  assert.deepStrictEqual(m.rows.map((r) => r.name), ["Water heater", "Dishwasher", "Router"], "soonest end first, no end last");
  assert.deepStrictEqual(m.missing, ["Mystery lamp"]);
  const wh = m.rows[0];
  assert.strictEqual(wh.start, 2012); assert.strictEqual(wh.end, 2023); assert.strictEqual(wh.overdue, true);
  assert.strictEqual(m.rows[1].overdue, false);
  assert.strictEqual(m.rows[2].end, null, "no expected life known: no end is invented");
  assert.strictEqual(m.from, 2012); assert.strictEqual(m.now, 2026); assert.ok(m.to >= 2028);
});

test("layout stays inside 0-100 and marks the warranty and today", () => {
  const m = L.rows(items, things, "2026-11-13");
  for (const r of m.rows) {
    const l = L.layout(m, r);
    assert.ok(l.left >= 0 && l.left + l.width <= 100.0001 + 1.5 && l.now >= 0 && l.now <= 100, r.name);
  }
  assert.strictEqual(L.layout(m, m.rows[2]).warranty > 0, true);
});

test("nothing to draw gives an empty, safe model", () => {
  const m = L.rows([], [], "2026-11-13");
  assert.deepStrictEqual(m.rows, []); assert.strictEqual(m.now, 2026);
});
