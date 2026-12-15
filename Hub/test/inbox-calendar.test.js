/* B.5: a dated event in an email -> a suggestion whose "Add" is a prefilled Google Calendar page (the hub's Google access is read-only). */
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hubinboxc-"));
process.env.INBOX_DIR = path.join(tmp, "data");
const { createInbox, cleanItem } = require("../src/inbox");

const ev = (n, data = {}) => ({ kind: "calendar_event", source_key: `ev${String(n).padStart(6, "0")}`, from: "office@school.example", subject: "Early release", date: "2026-10-23",
  view_url: "https://mail.google.com/mail/u/0/#all/abc123", data: { title: "Early release", date: "2026-11-03", start: "12:15", end: null, location: "Keller ISD", note: "Pick up at 12:15", ...data } });
const mk = () => createInbox({ dir: fs.mkdtempSync(path.join(tmp, "s-")) });
const params = (u) => Object.fromEntries(new URL(u).searchParams);

test("validation: a real date and a title are required; times are HH:MM; an end before the start is dropped", () => {
  const c = cleanItem(ev(1, { start: "9:05", end: "10:00" }));
  assert.deepStrictEqual([c.data.start, c.data.end, c.topic], ["09:05", "10:00", "event:early release:2026-11-03"]);
  assert.strictEqual(cleanItem(ev(2, { title: "" })), null);
  assert.strictEqual(cleanItem(ev(3, { date: "next Tuesday" })), null);
  assert.strictEqual(cleanItem(ev(4, { date: "2026-02-30" })), null);
  assert.strictEqual(cleanItem(ev(5, { start: "25:00" })).data.start, null);
  assert.strictEqual(cleanItem(ev(6, { start: "10:00", end: "09:00" })).data.end, null);
  assert.strictEqual(cleanItem(ev(7, { start: null, end: "11:00" })).data.end, null, "no end without a start");
  assert.strictEqual(cleanItem(ev(8, { title: "Recital <script>" })).data.title, "Recital script");
});

test("Add opens Google Calendar's create page: timed, all-day (exclusive end) and no end time (an hour)", () => {
  const ib = mk();
  ib.results({ scan_id: ib.claim().scan.id, items: [ev(1), ev(2, { title: "No school", date: "2026-11-11", start: null, location: null, note: null }), ev(3, { title: "Recital", date: "2026-12-05", start: "18:30", end: "20:00" })] });
  const byTitle = Object.fromEntries(ib.list().pending.map((i) => [i.title.split(",")[0], i]));
  const a = byTitle["Early release"];
  assert.strictEqual(a.mode, "open");
  assert.match(a.open, /^https:\/\/calendar\.google\.com\/calendar\/render\?/);
  assert.deepStrictEqual(params(a.open), { action: "TEMPLATE", text: "Early release", dates: "20261103T121500/20261103T131500", ctz: "America/Chicago", location: "Keller ISD", details: "Pick up at 12:15" });
  assert.strictEqual(params(byTitle["No school"].open).dates, "20261111/20261112");
  assert.strictEqual(params(byTitle["Recital"].open).dates, "20261205T183000/20261205T200000");
  assert.match(a.title, /Tue, Nov 3 12:15 PM/);
});

test("an event starting at 23:xx with no end time ends at 23:59, not where it started", () => {
  const ib = mk();
  ib.results({ scan_id: ib.claim().scan.id, items: [ev(1, { title: "Late show", date: "2026-12-05", start: "23:30", end: null })] });
  assert.strictEqual(params(ib.list().pending[0].open).dates, "20261205T233000/20261205T235900");
});

test("past events are not shown on Today, and the same event is never suggested twice", () => {
  const ib = mk();
  ib.results({ scan_id: ib.claim().scan.id, items: [ev(1, { date: "2026-10-01" }), ev(2)] });
  const items = ib.todayItems("2026-10-24");
  assert.strictEqual(items.length, 1);
  assert.strictEqual(items[0].external, true);
  ib.scanNow();
  ib.results({ scan_id: ib.claim().scan.id, items: [ev(9)] });
  assert.strictEqual(ib.list().pending.length, 2, "same title and date = the same topic");
});
