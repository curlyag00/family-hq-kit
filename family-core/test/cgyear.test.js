// Print the year's Camp Gladiator days (2026-12-12): the schedule, trips left out, the person's own ticks, watch-detected days from 2027.
const test = require("node:test");
const assert = require("node:assert");
const CG = require("../cgyear");

test("2026: every scheduled Mon / Tue / Thu counts, and only those weekdays", () => {
  const days = CG.list({ year: 2026, weekdays: [0, 1, 3] });
  assert.ok(days.every((d) => [0, 1, 3].includes(CG.dow(d.date))));
  assert.strictEqual(days[0].date, "2026-01-01", "Jan 1 2026 is a Thursday");
  assert.strictEqual(days.length, 157);   // 52 Mondays + 52 Tuesdays + 53 Thursdays
  assert.ok(days.every((d) => d.attended && d.trip === null && d.marked === null));
  assert.strictEqual(CG.attended(days).length, 157);
});

test("a trip the person travels on leaves its class days out; a trip without them does not", () => {
  const state = [
    { name: "Breckenridge", start_on: "2026-03-09", end_on: "2026-03-13", status: "booked", travelers: ["Alex", "Sam Parker"] },
    { name: "Girls' weekend", start_on: "2026-05-04", end_on: "2026-05-05", status: "booked", travelers: ["Sam"] },
    { name: "Someday", start_on: "2026-06-01", end_on: "2026-06-02", status: "idea", travelers: ["Alex"] },
    { name: "Called off", start_on: "2026-07-06", end_on: "2026-07-07", status: "cancelled", travelers: ["Alex"] },
  ];
  const alex = CG.list({ year: 2026, weekdays: [0, 1, 3], trips: CG.travelerTrips(state, "Alex") });
  const off = alex.filter((d) => !d.attended);
  assert.deepStrictEqual(off.map((d) => [d.date, d.trip]), [["2026-03-09", "Breckenridge"], ["2026-03-10", "Breckenridge"], ["2026-03-12", "Breckenridge"]]);
  const sam = CG.list({ year: 2026, weekdays: [0, 1, 3], trips: CG.travelerTrips(state, "Sam") });
  assert.deepStrictEqual(sam.filter((d) => !d.attended).map((d) => d.date), ["2026-03-09", "2026-03-10", "2026-03-12", "2026-05-04", "2026-05-05"]);
});

test("the person's own ticks win: an untick drops a class, a tick brings back a trip day", () => {
  const trips = [{ name: "Angel Fire", start_on: "2026-12-17", end_on: "2026-12-21" }];
  const days = CG.list({ year: 2026, weekdays: [0, 1, 3], trips, marks: { "2026-02-02": false, "2026-12-17": true, "2026-02-03": true } });
  const at = (d) => days.find((x) => x.date === d);
  assert.deepStrictEqual([at("2026-02-02").attended, at("2026-02-02").marked], [false, false]);
  assert.deepStrictEqual([at("2026-12-17").attended, at("2026-12-17").trip], [true, "Angel Fire"]);
  assert.strictEqual(at("2026-12-21").attended, false, "Monday of the trip, not ticked back");
  assert.strictEqual(at("2026-02-03").attended, true);
  const s = CG.summary(days);
  assert.deepStrictEqual(s.counts, { scheduled: 157, attended: 155, trips: 2, unticked: 1 });
  assert.ok(CG.onList(days, "2026-02-02") && !CG.onList(days, "2026-02-04"), "a Wednesday is not on the list");
});

test("from 2027 the days a watch saw take over when given; without them the schedule still counts", () => {
  const seen = ["2027-01-04", "2027-01-05", "2027-01-05", "2026-12-31", "nope"];
  const days = CG.list({ year: 2027, weekdays: [0, 1, 3], detected: seen, marks: { "2027-01-05": false } });
  assert.deepStrictEqual(days.map((d) => [d.date, d.attended]), [["2027-01-04", true], ["2027-01-05", false]]);
  assert.strictEqual(CG.list({ year: 2027, weekdays: [0, 1, 3] }).length, 156);
  assert.strictEqual(CG.list({ year: 2026, weekdays: [0, 1, 3], detected: seen }).length, 157, "2026 keeps the schedule even when a watch list is passed");
});

test("travelerTrips matches first names only and skips broken rows", () => {
  const t = CG.travelerTrips([{ name: "A", start_on: "2026-01-01", end_on: "2026-01-02", travelers: ["Danielle"] }, { name: "B", start_on: "bad", end_on: "2026-01-02", travelers: ["Alex"] }, null], "Alex");
  assert.deepStrictEqual(t, []);
  assert.deepStrictEqual(CG.travelerTrips(null, "Alex"), []);
});
