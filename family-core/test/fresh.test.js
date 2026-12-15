const test = require("node:test");
const assert = require("node:assert");
const fresh = require("../fresh");

const NOW = Date.parse("2026-12-02T12:00:00Z");

test("build turns timestamps of every accepted shape into age_h", () => {
  const out = fresh.build([
    { source: "Date", at: new Date("2026-12-02T09:00:00Z"), max_age_h: 6 },
    { source: "ms", at: NOW - 90 * 60000, max_age_h: 6 },
    { source: "ISO", at: "2026-12-02T06:00:00.000Z", max_age_h: 6 },
    { source: "SQLite UTC", at: "2026-12-02 11:30:00", max_age_h: 1 },
    { source: "Day", at: "2026-12-01", max_age_h: 72 },   // noon Chicago = 18:00Z
  ], NOW);
  assert.deepStrictEqual(out.map((e) => e.age_h), [3, 1.5, 6, 0.5, 18]);
  assert.strictEqual(out[2].at, "2026-12-02T06:00:00.000Z");
  assert.ok(out.every((e) => typeof e.max_age_h === "number"));
});

test("missing or unreadable timestamps count as never (age_h null), and never is stale", () => {
  const out = fresh.build([
    { source: "null", at: null, max_age_h: 6 },
    { source: "empty", at: "", max_age_h: 6 },
    { source: "junk", at: "yesterday", max_age_h: 6 },
    { source: "bad date", at: new Date("x"), max_age_h: 6 },
  ], NOW);
  for (const e of out) { assert.strictEqual(e.age_h, null); assert.strictEqual(e.at, null); assert.ok(fresh.stale(e)); }
});

test("stale is past the limit only; a future timestamp counts as age 0", () => {
  assert.strictEqual(fresh.stale(fresh.entry("a", NOW - 6 * 3600000, 6, NOW)), false, "exactly at the limit is still fresh");
  assert.strictEqual(fresh.stale(fresh.entry("a", NOW - 6.2 * 3600000, 6, NOW)), true);
  assert.strictEqual(fresh.entry("a", NOW + 3600000, 6, NOW).age_h, 0);
});

test("a bad limit or no source name throws (caught by the adopting app's own test)", () => {
  assert.throws(() => fresh.entry("x", NOW, 0, NOW), /max_age_h/);
  assert.throws(() => fresh.entry("x", NOW, "6", NOW), /max_age_h/);
  assert.throws(() => fresh.entry("", NOW, 6, NOW), /source/);
  assert.strictEqual(fresh.entry("x".repeat(80), NOW, 6, NOW).source.length, 60);
});
