const test = require("node:test");
const assert = require("node:assert");
const { nextDue, describe, normalize, firstOnOrAfter } = require("../src/repeat");
const { parse } = require("../public/parse");
const { can, canCreateFor, UNDO_MS } = require("../src/perms");
const { duePushes } = require("../src/due");

// ---------------------------------------------------------------- repeat
test("daily, every N days, weekdays", () => {
  assert.strictEqual(nextDue({ type: "daily", n: 1 }, "2026-11-01", "2026-11-01"), "2026-11-02");
  assert.strictEqual(nextDue({ type: "daily", n: 3 }, "2026-11-01", "2026-11-01"), "2026-11-04");
  // Friday -> Monday
  assert.strictEqual(nextDue({ type: "weekdays" }, "2026-11-06", "2026-11-06"), "2026-11-09");
});

test("finishing late jumps to the next FUTURE date; finishing early never repeats the same date", () => {
  assert.strictEqual(nextDue({ type: "daily", n: 1 }, "2026-11-01", "2026-11-06"), "2026-11-07");
  assert.strictEqual(nextDue({ type: "daily", n: 1 }, "2026-11-10", "2026-11-06"), "2026-11-11");
  assert.strictEqual(nextDue({ type: "weekly", n: 1, days: [1] }, "2026-11-02", "2026-11-05"), "2026-11-09"); // Mon, done Thu
});

test("weekly on chosen days and every N weeks", () => {
  const mw = { type: "weekly", n: 1, days: [1, 3] };
  assert.strictEqual(nextDue(mw, "2026-11-02", "2026-11-02"), "2026-11-04"); // Mon -> Wed
  assert.strictEqual(nextDue(mw, "2026-11-04", "2026-11-04"), "2026-11-09"); // Wed -> next Mon
  const biweekly = { type: "weekly", n: 2, days: [5] };
  assert.strictEqual(nextDue(biweekly, "2026-11-06", "2026-11-06"), "2026-11-20");
  const multi = { type: "weekly", n: 2, days: [1, 3] };
  assert.strictEqual(nextDue(multi, "2026-11-02", "2026-11-02"), "2026-11-04"); // same week, Wed
  assert.strictEqual(nextDue(multi, "2026-11-04", "2026-11-04"), "2026-11-16"); // skips the off week
});

test("monthly on day N clamps to short months and comes back", () => {
  const r = { type: "monthly", n: 1, day: 31 };
  assert.strictEqual(nextDue(r, "2026-01-31", "2026-01-31"), "2026-02-28");
  assert.strictEqual(nextDue(r, "2026-02-28", "2026-02-28"), "2026-03-31");
  assert.strictEqual(nextDue(r, "2028-01-31", "2028-01-31"), "2028-02-29"); // leap year
  assert.strictEqual(nextDue({ type: "monthly", n: 1, day: 15 }, "2026-12-15", "2026-12-15"), "2027-01-15"); // year end
  assert.strictEqual(nextDue({ type: "monthly", n: 2, day: 10 }, "2026-11-10", "2026-11-10"), "2027-01-10");
});

test("last <weekday> of the month", () => {
  const r = { type: "monthly_last", n: 1, weekday: 5 }; // last Friday
  assert.strictEqual(nextDue(r, "2026-10-30", "2026-10-30"), "2026-11-27");
  assert.strictEqual(nextDue(r, "2026-11-27", "2026-11-27"), "2026-12-25");
  assert.strictEqual(nextDue(r, "2026-12-25", "2026-12-25"), "2027-01-29");
  assert.strictEqual(nextDue({ type: "monthly_last", n: 1, weekday: 0 }, "2028-02-27", "2028-02-27"), "2028-03-26"); // leap February, last Sunday is the 27th
});

test("yearly, including Feb 29", () => {
  const r = { type: "yearly", month: 2, day: 29 };
  assert.strictEqual(nextDue(r, "2028-02-29", "2028-02-29"), "2029-02-28");
  assert.strictEqual(nextDue(r, "2029-02-28", "2029-02-28"), "2030-02-28");
  assert.strictEqual(nextDue(r, "2031-02-28", "2031-02-28"), "2032-02-29");
  assert.strictEqual(nextDue({ type: "yearly", month: 12, day: 25 }, "2026-12-25", "2026-12-25"), "2027-12-25");
});

test("N days after I finish it counts from completion, not the due date", () => {
  assert.strictEqual(nextDue({ type: "after", n: 3 }, "2026-11-01", "2026-11-10"), "2026-11-13");
  assert.strictEqual(nextDue({ type: "after", n: 1 }, "2026-11-01", "2026-11-01"), "2026-11-02");
});

test("daylight-saving weekends do not move a date", () => {
  // US clocks: spring forward 2027-03-14, fall back 2026-11-01
  assert.strictEqual(nextDue({ type: "daily", n: 1 }, "2027-03-13", "2027-03-13"), "2027-03-14");
  assert.strictEqual(nextDue({ type: "daily", n: 1 }, "2027-03-14", "2027-03-14"), "2027-03-15");
  assert.strictEqual(nextDue({ type: "daily", n: 1 }, "2026-10-31", "2026-10-31"), "2026-11-01");
  assert.strictEqual(nextDue({ type: "weekly", n: 1, days: [0] }, "2026-11-01", "2026-11-01"), "2026-11-08");
  assert.strictEqual(nextDue({ type: "weekly", n: 1, days: [0] }, "2027-03-14", "2027-03-14"), "2027-03-21");
});

test("rules are checked, described and started sensibly", () => {
  assert.strictEqual(normalize({ type: "bogus" }), null);
  assert.strictEqual(normalize({ type: "monthly", day: 40 }), null);
  assert.deepStrictEqual(normalize({ type: "weekly", n: 2, days: [3, 1, 1, 9] }), { type: "weekly", n: 2, days: [1, 3] });
  assert.strictEqual(describe({ type: "monthly_last", n: 1, weekday: 5 }), "every month on the last Friday");
  assert.strictEqual(describe({ type: "after", n: 3 }), "3 days after I finish it");
  assert.strictEqual(firstOnOrAfter({ type: "weekdays" }, "2026-11-07"), "2026-11-09");
});

// ---------------------------------------------------------------- fast add
const people = [
  { name: "Alex", email: "alex@x.example" }, { name: "Sam", email: "sam@x.example" },
  { name: "Max", email: "max@x.example" }, { name: "Zoe", email: "zoe@x.example" },
];
// 2026-11-04 is a Wednesday
const ctx = (viewer = { email: "alex@x.example", adult: true }, nowTime = "09:00") => ({ today: "2026-11-04", nowTime, people, viewer });
const P = (t, c) => parse(t, c || ctx());

test("the plan's example: Feed the fish every day 7am @Max !", () => {
  const r = P("Feed the fish every day 7am @Max !");
  assert.strictEqual(r.title, "Feed the fish");
  assert.deepStrictEqual(r.repeat, { type: "daily", n: 1 });
  assert.strictEqual(r.due_time, "07:00");
  assert.strictEqual(r.assignee, "max@x.example");
  assert.strictEqual(r.important, true);
  assert.strictEqual(r.due_date, "2026-11-05"); // 7am has passed at 09:00, so a daily task starts tomorrow
  assert.deepStrictEqual(r.chips.map((c) => c.kind), ["assignee", "date", "time", "repeat", "important"]);
});

test("dates", () => {
  assert.strictEqual(P("call mom today").due_date, "2026-11-04");
  assert.strictEqual(P("call mom tomorrow").due_date, "2026-11-05");
  assert.strictEqual(P("trash fri").due_date, "2026-11-06");
  assert.strictEqual(P("trash next fri").due_date, "2026-11-06");
  assert.strictEqual(P("trash wednesday").due_date, "2026-11-11"); // today is Wednesday: the next one
  assert.strictEqual(P("pay bill nov 12").due_date, "2026-11-12");
  assert.strictEqual(P("pay bill 12 november").due_date, "2026-11-12");
  assert.strictEqual(P("pay bill 11/12").due_date, "2026-11-12");
  assert.strictEqual(P("pay bill 1/5").due_date, "2027-01-05"); // already passed this year
  assert.strictEqual(P("pay bill 2026-12-01").due_date, "2026-12-01");
  assert.strictEqual(P("dentist in 3 days").due_date, "2026-11-07");
  assert.strictEqual(P("dentist in 2 weeks").due_date, "2026-11-18");
  assert.strictEqual(P("pay bill nov 12").title, "pay bill");
  assert.strictEqual(P("no date here").due_date, null);
  assert.strictEqual(P("May the force").due_date, null, "a bare month word is not a date");
});

test("times", () => {
  assert.strictEqual(P("x 7pm").due_time, "19:00");
  assert.strictEqual(P("x 7:30am").due_time, "07:30");
  assert.strictEqual(P("x 12am").due_time, "00:00");
  assert.strictEqual(P("x 12pm").due_time, "12:00");
  assert.strictEqual(P("x 19:30").due_time, "19:30");
  assert.strictEqual(P("x at noon").due_time, "12:00");
  assert.strictEqual(P("x 7pm").due_date, "2026-11-04", "a time later today means today");
  assert.strictEqual(P("x 7am").due_date, "2026-11-05", "a time already past means tomorrow");
  assert.strictEqual(P("tomorrow 7am x").due_date, "2026-11-05");
  assert.strictEqual(P("buy 3 apples").due_time, null, "a bare number is not a time");
});

test("repeats", () => {
  assert.deepStrictEqual(P("x every weekday").repeat, { type: "weekdays" });
  assert.deepStrictEqual(P("x every week").repeat.type, "weekly");
  assert.deepStrictEqual(P("x every mon,wed").repeat, { type: "weekly", n: 1, days: [1, 3] });
  assert.deepStrictEqual(P("x every friday").repeat, { type: "weekly", n: 1, days: [5] });
  assert.strictEqual(P("x every friday").due_date, "2026-11-06");
  assert.deepStrictEqual(P("x every 2 weeks").repeat, { type: "weekly", n: 2, days: [3] });
  assert.deepStrictEqual(P("x every month").repeat, { type: "monthly", n: 1, day: 4 });
  assert.deepStrictEqual(P("x every 1st").repeat, { type: "monthly", n: 1, day: 1 });
  assert.strictEqual(P("x every 1st").due_date, "2026-12-01");
  assert.deepStrictEqual(P("x every last fri").repeat, { type: "monthly_last", n: 1, weekday: 5 });
  assert.strictEqual(P("x every last fri").due_date, "2026-11-27");
  assert.deepStrictEqual(P("x after 3 days").repeat, { type: "after", n: 3 });
  assert.strictEqual(P("x every year nov 20").repeat.day, 20);
  assert.strictEqual(P("x every day").title, "x");
  assert.strictEqual(P("x every weekday").due_date, "2026-11-04");
});

test("@names: adults assign anyone, kids only themselves", () => {
  assert.strictEqual(P("x @zoe").assignee, "zoe@x.example");
  assert.strictEqual(P("x @me").assignee, "alex@x.example");
  const kid = ctx({ email: "max@x.example", adult: false });
  assert.strictEqual(P("x @max", kid).assignee, "max@x.example");
  assert.strictEqual(P("x @me", kid).assignee, "max@x.example");
  const bad = P("x @zoe", kid);
  assert.strictEqual(bad.assignee, null);
  assert.ok(bad.chips.some((c) => c.bad && /only make tasks for yourself/.test(c.label)));
  assert.match(P("email @zed about it").title, /@zed/, "unknown names stay in the title");
});

test("unparsed text stays in the title", () => {
  assert.strictEqual(P("Take out the trash").title, "Take out the trash");
  assert.strictEqual(P("  ").title, "");
  assert.strictEqual(P("Wow! great").important, false, "! inside a word is not the flag");
  assert.strictEqual(P("ship it !").important, true);
});

// ---------------------------------------------------------------- permissions: every row, both ways
const adult = { email: "alex@x.example", adult: true };
const kid = { email: "max@x.example", adult: false };
const other = { email: "zoe@x.example", adult: false };
const given = { assignee: "max@x.example", created_by: "alex@x.example", done_at: null, done_by: null };   // a parent's task
const own = { assignee: "max@x.example", created_by: "max@x.example", done_at: null, done_by: null };    // made by the kid

test("permissions: adults may do everything", () => {
  for (const a of ["view", "edit", "check", "note", "complete", "reopen", "skip", "delete", "assign"]) {
    assert.ok(can(adult, a, given) && can(adult, a, own), a);
  }
  assert.ok(canCreateFor(adult, "zoe@x.example"));
});

test("permissions: a kid on a task a parent gave them", () => {
  assert.ok(can(kid, "view", given));
  assert.ok(can(kid, "check", given));
  assert.ok(can(kid, "note", given));
  assert.ok(can(kid, "complete", given));
  for (const a of ["edit", "delete", "skip", "assign"]) assert.strictEqual(can(kid, a, given), false, a);
  // reopen only inside the Undo window, and only their own completion
  const now = Date.now();
  const doneNow = { ...given, done_at: new Date(now - 10000).toISOString(), done_by: kid.email };
  const doneOld = { ...given, done_at: new Date(now - UNDO_MS - 5000).toISOString(), done_by: kid.email };
  assert.ok(can(kid, "reopen", doneNow, now));
  assert.strictEqual(can(kid, "reopen", doneOld, now), false);
  assert.strictEqual(can(kid, "reopen", { ...doneNow, done_by: "alex@x.example" }, now), false);
});

test("permissions: a kid on their own task has full control, except giving it away", () => {
  for (const a of ["view", "edit", "check", "note", "complete", "reopen", "skip", "delete"]) assert.ok(can(kid, a, own), a);
  assert.strictEqual(can(kid, "assign", own), false);
  assert.ok(canCreateFor(kid, "max@x.example"));
  assert.strictEqual(canCreateFor(kid, "zoe@x.example"), false);
});

test("permissions: other kids and strangers see nothing", () => {
  for (const a of ["view", "edit", "check", "note", "complete", "reopen", "skip", "delete", "assign"]) {
    assert.strictEqual(can(other, a, given), false, a);
    assert.strictEqual(can(null, a, given), false, a);
    assert.strictEqual(can({ email: "", adult: false }, a, given), false, a);
  }
});

// ---------------------------------------------------------------- which pushes are due
const task = (o) => ({ id: 1, title: "t", assignee: "max@x.example", created_by: "alex@x.example", due_date: "2026-11-04", due_time: "16:00", remind_at: null, ...o });

test("due push: at the due time, to the assignee and the assigner, once each", () => {
  assert.deepStrictEqual(duePushes([task()], new Set(), "2026-11-04", "15:59"), []);
  const at = duePushes([task()], new Set(), "2026-11-04", "16:00");
  assert.deepStrictEqual(at.map((p) => [p.kind, p.to]).sort(), [["due", "alex@x.example"], ["due", "max@x.example"]]);
  const sent = new Set(["1|due|max@x.example"]);
  assert.deepStrictEqual(duePushes([task()], sent, "2026-11-04", "16:05").map((p) => p.to), ["alex@x.example"]);
  assert.deepStrictEqual(duePushes([task({ created_by: "max@x.example" })], new Set(), "2026-11-04", "16:00").length, 1, "own task: one person");
});

test("due push: a date with no time is due at 18:00", () => {
  assert.strictEqual(duePushes([task({ due_time: null })], new Set(), "2026-11-04", "17:59").length, 0);
  assert.strictEqual(duePushes([task({ due_time: null })], new Set(), "2026-11-04", "18:00").length, 2);
});

test("due push: catch-up after downtime, but nothing older than 12 hours", () => {
  assert.strictEqual(duePushes([task()], new Set(), "2026-11-04", "20:00").length, 2); // missed minutes: still sends
  assert.strictEqual(duePushes([task()], new Set(), "2026-11-05", "04:01").length, 0, "stale");
  assert.strictEqual(duePushes([task({ due_date: "2026-11-01" })], new Set(), "2026-11-04", "09:00").length, 0, "days old");
});

test("reminder: at remind_at to the assignee only, and not once the due moment has passed", () => {
  const t = task({ remind_at: "14:00" });
  assert.strictEqual(duePushes([t], new Set(), "2026-11-04", "13:59").length, 0);
  assert.deepStrictEqual(duePushes([t], new Set(), "2026-11-04", "14:00").map((p) => [p.kind, p.to]), [["remind", "max@x.example"]]);
  assert.strictEqual(duePushes([t], new Set(["1|remind|max@x.example"]), "2026-11-04", "14:30").length, 0);
  assert.ok(duePushes([t], new Set(), "2026-11-04", "16:30").every((p) => p.kind === "due"));
});

test("tasks without a date never push", () => {
  assert.strictEqual(duePushes([task({ due_date: null, due_time: null })], new Set(), "2026-11-04", "18:00").length, 0);
});
