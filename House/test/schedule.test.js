const test = require("node:test");
const assert = require("node:assert");
const s = require("../src/schedule");

test("month math clamps to month end", () => {
  assert.strictEqual(s.addMonths("2026-01-31", 1), "2026-02-28");
  assert.strictEqual(s.addMonths("2028-01-31", 1), "2028-02-29");
  assert.strictEqual(s.addMonths("2026-11-15", 3), "2027-02-15");
  assert.strictEqual(s.nextDue("2026-02-29".replace("29", "28"), 1, "year"), "2027-02-28");
});

test("nextDue units", () => {
  assert.strictEqual(s.nextDue("2026-10-01", 2, "week"), "2026-10-15");
  assert.strictEqual(s.nextDue("2026-10-01", 10, "day"), "2026-10-11");
  assert.strictEqual(s.nextDue(null, 1, "month"), null);
});

test("taskStatus buckets", () => {
  const t = { every_n: 1, every_unit: "month" };
  assert.strictEqual(s.taskStatus(t, null, "2026-10-08").status, "unstarted");
  assert.strictEqual(s.taskStatus(t, "2026-08-01", "2026-10-08").status, "overdue");
  assert.strictEqual(s.taskStatus(t, "2026-09-15", "2026-10-08").status, "soon");
  assert.strictEqual(s.taskStatus(t, "2026-10-07", "2026-10-08").status, "ok");
  const snoozed = s.taskStatus({ ...t, snooze_until: "2026-10-20" }, "2026-08-01", "2026-10-08");
  assert.strictEqual(snoozed.status, "snoozed");
  assert.strictEqual(s.taskStatus(t, "2026-08-01", "2026-10-08").days_left, -37);
});

test("daysBetween ignores DST", () => {
  assert.strictEqual(s.daysBetween("2026-11-01", "2026-11-02"), 1);
  assert.strictEqual(s.daysBetween("2026-03-08", "2026-03-09"), 1);
});

// ---- HS-3 seasons
test("HS-3: a season window, including one that wraps the new year", () => {
  assert.strictEqual(s.inSeason("2026-11-01", 11, 11), true);
  assert.strictEqual(s.inSeason("2026-12-01", 11, 11), false);
  for (const d of ["2026-11-15", "2026-12-31", "2027-01-01", "2027-02-28"]) assert.strictEqual(s.inSeason(d, 11, 2), true, d);
  for (const d of ["2026-03-01", "2026-10-31"]) assert.strictEqual(s.inSeason(d, 11, 2), false, d);
  assert.strictEqual(s.seasonStart("2026-11-20", 11, 2), "2026-11-20", "already inside: unchanged");
  assert.strictEqual(s.seasonStart("2026-03-10", 11, 2), "2026-11-01");
  assert.strictEqual(s.seasonStart("2026-12-05", 11, 11), "2027-11-01", "just missed: next year's opening");
  assert.strictEqual(s.seasonLabel({ season_from: 11, season_to: 2 }), "Nov to Feb");
  assert.strictEqual(s.seasonLabel({ season_from: 4, season_to: 4 }), "Apr");
  assert.strictEqual(s.seasonLabel({ season_from: null, season_to: null }), null);
});

test("HS-3: out of season a task is waiting (never overdue), soon once the season is two weeks away, overdue only inside the season", () => {
  const t = { every_n: 1, every_unit: "year", season_from: 11, season_to: 11 };
  assert.strictEqual(s.taskStatus(t, "2025-11-10", "2026-06-01").status, "waiting");
  assert.strictEqual(s.taskStatus(t, "2025-11-10", "2026-06-01").next_due, "2026-11-10");
  assert.strictEqual(s.taskStatus(t, "2025-11-10", "2026-10-25").status, "waiting", "16 days out");
  assert.strictEqual(s.taskStatus({ ...t, every_n: 12, every_unit: "month" }, "2025-10-20", "2026-10-25").status, "soon", "season opens in 7 days (due moved from Oct 20 to Nov 1)");
  assert.strictEqual(s.taskStatus(t, "2025-11-10", "2026-11-20").status, "overdue", "inside the season, past due");
  const missed = s.taskStatus(t, "2025-11-10", "2026-12-20");
  assert.strictEqual(missed.status, "waiting", "the season was missed: it waits for the next one, never overdue");
  assert.strictEqual(missed.next_due, "2027-11-01");
  assert.strictEqual(s.taskStatus(t, null, "2026-06-01").status, "unstarted", "never logged stays not started");
  assert.strictEqual(s.taskStatus({ ...t, snooze_until: "2026-12-30" }, "2025-11-10", "2026-11-20").status, "snoozed");
});

test("HS-3: no season = exactly the old behaviour; leap days", () => {
  const plain = { every_n: 1, every_unit: "year" };
  assert.strictEqual(s.taskStatus(plain, "2025-01-01", "2026-06-01").status, "overdue");
  assert.strictEqual(s.taskStatus({ ...plain, season_from: null, season_to: null }, "2025-01-01", "2026-06-01").status, "overdue");
  // 2028-02-29 + 1 year clamps to 2029-02-28: inside a Nov-Feb season it stays, a Mar-Apr season moves it to Mar 1
  assert.strictEqual(s.taskStatus({ ...plain, season_from: 11, season_to: 2 }, "2028-02-29", "2029-01-15").next_due, "2029-02-28");
  assert.strictEqual(s.taskStatus({ ...plain, season_from: 3, season_to: 4 }, "2028-02-29", "2029-01-15").next_due, "2029-03-01");
  assert.strictEqual(s.inSeason("2028-02-29", 11, 2), true);
});
