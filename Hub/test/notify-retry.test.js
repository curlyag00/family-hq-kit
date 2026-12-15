// Later #1 (audit plan, 2026-11-12): an urgent push with retry: true that fails for a passing reason is tried again by the minute timer
// for up to 6 hours; replaced by tag, dropped by clear, never folded into quiet-time delivery; a lasting reason (no phone) is not retried.
process.env.HUB_PUSH = "off";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { createNotify } = require("../src/notify");

const ALEX = "alex@gmail.example";
const at = (hhmm, day = 15) => Date.parse(`2026-07-${String(day).padStart(2, "0")}T${hhmm}:00-05:00`);
// mode: "down" (Google unreachable, 502), "fail" (phone there, FCM failed), "nophone", "ok"
function setup(t0 = at("12:00")) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "notify-retry-"));
  const sent = [], state = { mode: "down" };
  const pushes = { send: async (o) => {
    sent.push(o);
    if (state.mode === "down") return { status: 502, error: "fetch failed" };
    if (state.mode === "fail") return { status: 200, sent: 0, failed: 1, removed: 0 };
    if (state.mode === "nophone") return { status: 200, sent: 0, skipped: "no phone registered" };
    return { status: 200, sent: 1, failed: 0, removed: 0 };
  } };
  const clock = { t: t0 };
  const n = createNotify({ pushes, dataDir: dir, now: () => clock.t });
  const held = () => JSON.parse(fs.readFileSync(path.join(dir, "push-held.json"), "utf8")).held;
  return { n, sent, state, clock, held };
}
const MIN = 60e3;

test("a failed urgent push with retry is kept and delivered once the internet is back", async () => {
  const { n, sent, state, clock, held } = setup();
  const r = await n.send({ to: ALEX, title: "UPS on battery", urgency: "urgent", retry: true, tag: "ups" });
  assert.equal(r.status, 502, "the caller is still told it failed");
  assert.equal(r.retrying, 1);
  assert.equal(held().filter((h) => h.kind === "retry").length, 1);
  await n.flush();
  assert.equal(sent.length, 1, "not before its next try time");
  clock.t += MIN; await n.flush();
  assert.equal(sent.length, 2, "tried again after a minute");
  assert.equal(held().length, 1, "still failing: still kept");
  state.mode = "ok";
  clock.t += 10 * MIN; await n.flush();
  assert.equal(sent.at(-1).title, "UPS on battery");
  assert.equal(held().length, 0, "delivered: gone");
});

test("gives up after 6 hours; quiet hours never hold an urgent retry", async () => {
  const { n, sent, clock, held } = setup(at("23:30"));
  await n.send({ to: ALEX, title: "Grammy missed", urgency: "urgent", retry: true });
  for (let i = 0; i < 40; i++) { clock.t += 10 * MIN; await n.flush(); }
  assert.ok(sent.length > 20, "kept trying through quiet time");
  assert.equal(held().length, 0, "dropped after 6 hours");
});

test("a newer push with the same tag, or a clear, removes the waiting retry", async () => {
  const { n, sent, state, clock, held } = setup();
  await n.send({ to: ALEX, title: "Water heater out", urgency: "urgent", retry: true, tag: "wh" });
  assert.equal(held().length, 1);
  state.mode = "ok";
  await n.send({ to: ALEX, title: "Water heater fixed", urgency: "normal", tag: "wh" });
  assert.equal(held().length, 0, "'fixed' replaces the stale 'out'");
  state.mode = "down";
  await n.send({ to: ALEX, title: "Door open", urgency: "urgent", retry: true, tag: "door" });
  await n.send({ to: ALEX, title: "x", tag: "door", clear: true });
  assert.equal(held().length, 0, "a clear takes it away");
  clock.t += 30 * MIN; const before = sent.length; await n.flush();
  assert.equal(sent.length, before, "nothing left to retry");
});

test("no retry for a lasting reason, without the flag, or for a non-urgent push", async () => {
  const { n, state, held } = setup();
  state.mode = "nophone";
  const a = await n.send({ to: ALEX, title: "A", urgency: "urgent", retry: true });
  assert.equal(a.retrying, 0);
  state.mode = "fail";
  const b = await n.send({ to: ALEX, title: "B", urgency: "urgent" });
  assert.equal(b.retrying, undefined, "not opted in: the old answer, no retry");
  const c = await n.send({ to: ALEX, title: "C", urgency: "normal", retry: true });
  assert.equal(c.retrying, undefined);
  const d = await n.send({ to: ALEX, title: "D", urgency: "urgent", retry: true });
  assert.equal(d.retrying, 1, "phones there but none reached: retried");
  assert.deepStrictEqual(held().map((h) => h.title), ["D"]);
});

test("a retry waiting does not disturb quiet-time delivery", async () => {
  const { n, sent, state, clock, held } = setup(at("23:30"));
  await n.send({ to: ALEX, title: "Held deal", urgency: "normal" });
  await n.send({ to: ALEX, title: "Urgent", urgency: "urgent", retry: true });
  assert.equal(held().length, 2);
  state.mode = "ok";
  clock.t = at("05:01", 16); await n.flush();
  assert.deepStrictEqual(sent.slice(-2).map((o) => o.title).sort(), ["Held deal", "Urgent"]);
  assert.equal(held().length, 0);
});
