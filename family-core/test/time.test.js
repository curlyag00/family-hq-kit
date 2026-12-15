const test = require("node:test");
const assert = require("node:assert");
const T = require("../time");

test("today / nowTime / localHour use Chicago time (CST in winter, CDT in summer)", () => {
  const winter = new Date("2026-01-15T03:30:00Z");   // 21:30 on the 14th in Chicago
  assert.strictEqual(T.today(winter), "2026-01-14");
  assert.strictEqual(T.nowTime(winter), "21:30");
  assert.strictEqual(T.localHour(winter), 21);
  const summer = new Date("2026-07-15T05:05:00Z");    // 00:05 on the 15th (CDT)
  assert.strictEqual(T.today(summer), "2026-07-15");
  assert.strictEqual(T.nowTime(summer), "00:05");
  assert.strictEqual(T.localHour(summer), 0);
});
test("localDate converts a stored UTC timestamp to the household date", () => {
  assert.strictEqual(T.localDate("2026-11-04T02:00:00.000Z"), "2026-11-03");
});
test("daysBetween, addDays, nextSunday", () => {
  assert.strictEqual(T.daysBetween("2026-11-01", "2026-11-04"), 3);
  assert.strictEqual(T.daysBetween("2026-03-07", "2026-03-09"), 2, "across the DST change");
  assert.strictEqual(T.addDays("2026-02-27", 2), "2026-03-01");
  assert.strictEqual(T.nextSunday("2026-11-04"), "2026-11-08");   // a Wednesday
  assert.strictEqual(T.nextSunday("2026-11-08"), "2026-11-08");   // already Sunday
});
