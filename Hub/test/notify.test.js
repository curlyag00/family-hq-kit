process.env.HUB_PUSH = "off";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { createNotify } = require("../src/notify");

const ALEX = "alex@gmail.example", KID = "kid@gmail.example";
// July: Central is UTC-5. at("23:30") = 23:30 Central on 2026-07-15.
const at = (hhmm, day = 15) => Date.parse(`2026-07-${String(day).padStart(2, "0")}T${hhmm}:00-05:00`);
function setup(t0 = at("12:00")) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "notify-"));
  const sent = [];
  const pushes = { send: async (o) => { sent.push(o); return { status: 200, sent: [].concat(o.to).length, failed: 0, removed: 0 }; } };
  const clock = { t: t0 };
  const n = createNotify({ pushes, dataDir: dir, now: () => clock.t });
  return { n, sent, clock, dir };
}
const known = new Set(["deals", "trips", "grammy"]);

test("default quiet hours are 23:00 to 05:00 Central and cross midnight", () => {
  const { n, clock } = setup();
  for (const [hhmm, day, q] of [["22:59", 15, false], ["23:00", 15, true], ["02:00", 16, true], ["04:59", 16, true], ["05:00", 16, false], ["12:00", 15, false]]) {
    clock.t = at(hhmm, day); assert.equal(n.inQuiet(ALEX), q, hhmm);
  }
});

test("outside quiet hours everything goes straight through", async () => {
  const { n, sent } = setup();
  const r = await n.send({ to: ALEX, title: "Deal", urgency: "low", app: "deals" });
  assert.equal(r.sent, 1); assert.equal(sent.length, 1); assert.equal(r.held || 0, 0);
});

test("urgent always goes through, even in quiet time and with the app switched off", async () => {
  const { n, sent } = setup(at("23:30"));
  n.setSettings(ALEX, { apps: { grammy: "off" } }, known);
  const r = await n.send({ to: ALEX, title: "Check-in missed", urgency: "urgent", app: "grammy" });
  assert.equal(r.sent, 1); assert.equal(sent.length, 1);
});

test("normal and low are held in quiet time, nothing sent, and the caller is told", async () => {
  const { n, sent } = setup(at("23:30"));
  const a = await n.send({ to: ALEX, title: "A", urgency: "normal" });
  const b = await n.send({ to: ALEX, title: "B", urgency: "low" });
  assert.equal(sent.length, 0); assert.equal(a.held, 1); assert.equal(a.sent, 0); assert.equal(b.held, 1);
  assert.equal(n.heldCount(), 2);
});

test("at the end of quiet time: normal ones singly, low ones folded into one summary", async () => {
  const { n, sent, clock } = setup(at("23:30"));
  await n.send({ to: ALEX, title: "N1", urgency: "normal" });
  await n.send({ to: ALEX, title: "L1", urgency: "low" });
  await n.send({ to: ALEX, title: "L2", urgency: "low" });
  clock.t = at("04:00", 16); await n.flush(); assert.equal(sent.length, 0, "still quiet");
  clock.t = at("05:01", 16); await n.flush();
  assert.deepEqual(sent.map((s) => s.title), ["N1", "2 updates while you were away"]);
  assert.match(sent[1].body, /L1; L2/);
  assert.equal(n.heldCount(), 0);
  await n.flush(); assert.equal(sent.length, 2, "delivered once only");
});

test("more than three normal ones: the rest fold into the summary", async () => {
  const { n, sent, clock } = setup(at("23:30"));
  for (const t of ["1", "2", "3", "4", "5"]) await n.send({ to: ALEX, title: "N" + t, urgency: "normal" });
  clock.t = at("06:00", 16); await n.flush();
  assert.deepEqual(sent.map((s) => s.title), ["N1", "N2", "N3", "2 updates while you were away"]);
});

test("a held push with the same tag replaces the earlier one; a clear removes it", async () => {
  const { n, sent, clock } = setup(at("23:30"));
  await n.send({ to: ALEX, title: "Down", tag: "svc" });
  await n.send({ to: ALEX, title: "Still down", tag: "svc" });
  assert.equal(n.heldCount(), 1);
  await n.send({ to: ALEX, title: "Back", tag: "svc", clear: true });
  assert.equal(n.heldCount(), 0);
  clock.t = at("06:00", 16); await n.flush();
  assert.deepEqual(sent.map((s) => s.title), ["Back"]);   // only the clear itself went out
});

test("an app switched off is dropped; summary mode waits for 08:00", async () => {
  const { n, sent, clock } = setup();
  n.setSettings(ALEX, { apps: { deals: "off", trips: "summary" } }, known);
  const off = await n.send({ to: ALEX, title: "Deal", app: "deals" });
  assert.equal(off.muted, 1); assert.equal(sent.length, 0);
  const sm = await n.send({ to: ALEX, title: "Trip price", app: "trips" });
  assert.equal(sm.held, 1);
  clock.t = at("07:00", 16); await n.flush(); assert.equal(sent.length, 0);
  clock.t = at("08:05", 16); await n.flush();
  assert.equal(sent.length, 1); assert.match(sent[0].title, /^Daily summary: 1 update/);
  clock.t = at("09:00", 16); await n.flush(); assert.equal(sent.length, 1, "once a day");
});

test("settings are per person, validated, and limited to apps the person may see", () => {
  const { n } = setup();
  assert.equal(n.setSettings(KID, { quiet: { start: "25:00" } }, known).status, 400);
  n.setSettings(KID, { quiet: { on: true, start: "21:00", end: "07:00" }, apps: { deals: "off", secret: "off", trips: "bogus" } }, new Set(["trips"]));
  const k = n.settings(KID);
  assert.deepEqual(k.apps, {}); assert.equal(k.quiet.start, "21:00");
  assert.equal(n.settings(ALEX).quiet.start, "23:00");
  n.setSettings(KID, { quiet: { on: false } }, known);
  assert.equal(n.inQuiet(KID, at("23:30")), false);
});

test("two recipients are decided separately", async () => {
  const { n, sent } = setup(at("22:00"));
  n.setSettings(KID, { quiet: { on: true, start: "21:00", end: "07:00" } }, known);
  const r = await n.send({ to: [ALEX, KID], title: "Hi" });
  assert.equal(r.sent, 1); assert.equal(r.held, 1); assert.deepEqual(sent[0].to, [ALEX]);
});

test("a failed delivery keeps the item for the next minute", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "notify-"));
  let up = false;
  const pushes = { send: async () => (up ? { status: 200, sent: 1 } : { status: 200, sent: 0, skipped: "no phone" }) };
  const clock = { t: at("23:30") };
  const n = createNotify({ pushes, dataDir: dir, now: () => clock.t });
  await n.send({ to: ALEX, title: "N1" });
  clock.t = at("06:00", 16); await n.flush(); assert.equal(n.heldCount(), 1);
  up = true; await n.flush(); assert.equal(n.heldCount(), 0);
});

// ---- HB-7: the opt-in overnight digest
test("digest OFF by default: held items still go out the old way", async () => {
  const { n, sent, clock } = setup(at("23:30"));
  for (const t of ["A", "B", "C", "D"]) await n.send({ to: ALEX, title: t, urgency: "normal" });
  clock.t = at("05:01", 16); await n.flush();
  assert.ok(!sent.some((m) => /came in overnight/.test(m.title)), "no digest unless chosen");
  assert.equal(sent.length, 4, "3 singles + 1 fold");
});

test("digest ON: 2+ held items become ONE push with the first three titles; once per day", async () => {
  const { n, sent, clock } = setup(at("23:30"));
  n.setSettings(ALEX, { digest: true }, known);
  for (const t of ["A", "B", "C", "D", "E"]) await n.send({ to: ALEX, title: t, urgency: "normal", app: "deals" });
  await n.send({ to: ALEX, title: "Urgent thing", urgency: "urgent" });
  assert.equal(sent.length, 1, "the urgent one went at once");
  sent.length = 0;
  clock.t = at("04:00", 16); await n.flush(); assert.equal(sent.length, 0, "still quiet");
  clock.t = at("05:01", 16); await n.flush();
  assert.equal(sent.length, 1); assert.equal(sent[0].title, "5 things came in overnight");
  assert.equal(sent[0].body, "A; B; C; and 2 more"); assert.equal(sent[0].to, ALEX);
  clock.t = at("05:05", 16); await n.flush(); assert.equal(sent.length, 1, "nothing repeats");
  assert.equal(n.heldCount(), 0);
});

test("digest: a single held item is sent as itself, and summary-mode items stay in their own daily summary", async () => {
  const { n, sent, clock } = setup(at("23:30"));
  n.setSettings(ALEX, { digest: true, apps: { trips: "summary" } }, known);
  await n.send({ to: ALEX, title: "Only one", urgency: "normal", app: "deals" });
  await n.send({ to: ALEX, title: "Trip news 1", urgency: "normal", app: "trips" });
  await n.send({ to: ALEX, title: "Trip news 2", urgency: "normal", app: "trips" });
  clock.t = at("05:01", 16); await n.flush();
  assert.equal(sent.length, 1); assert.equal(sent[0].title, "Only one");
  clock.t = at("08:01", 16); await n.flush();
  assert.match(sent[1].title, /Daily summary: 2 updates/); assert.ok(!sent.some((m) => /overnight/.test(m.title)));
});

test("digest: kill-switch file, a failed send keeps everything held, muted apps are never counted", async () => {
  const { n, sent, clock, dir } = setup(at("23:30"));
  n.setSettings(ALEX, { digest: true, apps: { grammy: "off" } }, known);
  await n.send({ to: ALEX, title: "Muted", urgency: "normal", app: "grammy" });
  for (const t of ["A", "B"]) await n.send({ to: ALEX, title: t, urgency: "normal", app: "deals" });
  assert.equal(n.heldCount(), 2, "the muted one was dropped, not held");
  fs.writeFileSync(path.join(dir, "digest-off"), "");
  assert.equal(n.digestPaused(), true);
  clock.t = at("05:01", 16); await n.flush();
  assert.ok(!sent.some((m) => /overnight/.test(m.title)), "paused: the old delivery");
});

test("digest: a push the phone did not accept stays held and is tried again", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "notify-")), clock = { t: at("23:30") }, sent = []; let fail = true;
  const pushes = { send: async (o) => { sent.push(o); return fail ? { status: 200, sent: 0, failed: 1, removed: 0 } : { status: 200, sent: 1, failed: 0, removed: 0 }; } };
  const n = createNotify({ pushes, dataDir: dir, now: () => clock.t });
  n.setSettings(ALEX, { digest: true }, known);
  for (const t of ["A", "B"]) await n.send({ to: ALEX, title: t, urgency: "normal" });
  sent.length = 0; clock.t = at("05:01", 16); await n.flush();
  assert.equal(n.heldCount(), 2); fail = false; clock.t = at("05:03", 16); await n.flush();
  assert.equal(n.heldCount(), 0); assert.equal(sent.filter((m) => /overnight/.test(m.title)).length, 2);
});
