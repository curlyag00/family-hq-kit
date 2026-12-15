const test = require("node:test");
const assert = require("node:assert/strict");
const { build, hm12 } = require("../src/brief");

const it = (o) => ({ id: Math.random().toString(36), title: "x", tone: "", ...o });

test("quiet day", () => {
  const b = build({ overdue: [], today: [], week: [] }, { nowHHMM: "07:00", date: "2026-10-26" });
  assert.equal(b.greeting, "Good morning");
  assert.deepEqual(b.lines.map((l) => l.text), ["Nothing on the calendar today.", "Nothing due today and nothing overdue."]);
});

test("calendar: next timed event, how many after, all-day line, finished events", () => {
  const today = [
    it({ app: "calendar", title: "Dentist", at: "09:30" }),
    it({ app: "calendar", title: "Soccer", at: "17:15" }),
    it({ app: "calendar", title: "Ski trip", at: "" }),
  ];
  const m = build({ overdue: [], today, week: [] }, { nowHHMM: "08:00" }).lines.map((l) => l.text);
  assert.equal(m[0], "Next: 9:30 AM Dentist (then 1 more event today)");
  assert.equal(m[1], "All day: Ski trip");
  const late = build({ overdue: [], today, week: [] }, { nowHHMM: "18:00" });
  assert.equal(late.greeting, "Good evening");
  assert.match(late.lines[0].text, /Nothing else on the calendar today \(2 events already done\)/);
  assert.equal(hm12("00:05"), "12:05 AM");
  assert.equal(hm12("12:00"), "12:00 PM");
});

test("overdue and due-today lines, tones, done items skipped, long lists trimmed", () => {
  const overdue = [it({ app: "house", title: "Furnace filter", tone: "bad" }), it({ app: "turf", title: "Mow" })];
  const today = [1, 2, 3, 4, 5].map((n) => it({ app: "house", title: "T" + n })).concat(it({ app: "house", title: "Done one", done: true }));
  const l = build({ overdue, today, week: [] }, { nowHHMM: "07:00" }).lines;
  const late = l.find((x) => /overdue/.test(x.text));
  assert.equal(late.text, "2 things are overdue: Furnace filter, Mow");
  assert.equal(late.tone, "bad");
  assert.equal(l.find((x) => /^Due today/.test(x.text)).text, "Due today: T1, T2, T3 and 2 more");
});

test("Alex's own queue: inbox suggestions, HQ PC problems (linked), tomorrow in the evening", () => {
  const today = [it({ app: "inbox", title: "Invoice 12" }), it({ app: "inbox", title: "Netflix" }), it({ app: "tech", title: "Backups", tone: "bad" })];
  const week = [it({ app: "trips", title: "Pack the car", due: "2026-10-27" }), it({ app: "trips", title: "Later", due: "2026-10-30" })];
  const am = build({ overdue: [], today, week }, { nowHHMM: "07:00", date: "2026-10-26" }).lines;
  assert.ok(am.some((l) => l.text === "2 suggestions from your inbox waiting for a yes or no."));
  const tech = am.find((l) => l.text.startsWith("HQ PC"));
  assert.deepEqual([tech.tone, tech.link], ["bad", "/tech/"]);
  assert.ok(!am.some((l) => /Tomorrow/.test(l.text)), "not in the morning");
  const pm = build({ overdue: [], today, week }, { nowHHMM: "19:00", date: "2026-10-26" }).lines;
  assert.ok(pm.some((l) => l.text === "Tomorrow: Pack the car"));
});

test("never more than six lines", () => {
  const today = [it({ app: "calendar", title: "A", at: "09:00" }), it({ app: "calendar", title: "B", at: "" }), it({ app: "house", title: "H" }), it({ app: "inbox", title: "I" }), it({ app: "tech", title: "T", tone: "bad" })];
  const week = [it({ app: "trips", title: "Tm", due: "2026-10-27" })];
  const b = build({ overdue: [it({ app: "house", title: "O" })], today, week }, { nowHHMM: "16:00", date: "2026-10-26" });
  assert.ok(b.lines.length <= 6);
});
