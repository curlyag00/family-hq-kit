process.env.HUB_PUSH = "off";
const fs = require("fs");
const os = require("os");
const path = require("path");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "events-"));
process.env.PUSH_DATA_DIR = dir;
process.env.CALENDAR_KEY_FILE = path.join(dir, "no-key.json");
const test = require("node:test");
const assert = require("node:assert");
const { createEvents } = require("../src/events");
const { app, pushes, events } = require("../src/server");

const ALEX = "alex@example.com", SAM = "sam@example.com", KID = "zoe@example.com";
const P = [{ email: ALEX, private: true, adult: true }, { email: SAM, adult: true }, { email: KID }];
const mk = (t = Date.parse("2026-07-15T12:00:00Z")) => { const c = { t }; const ev = createEvents({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "ev-")), now: () => c.t, people: () => P }); return { ev, c }; };

test("audience decides who gets the event; strangers are dropped", () => {
  const { ev } = mk();
  assert.equal(ev.add({ app: "chores", what: "Dishes done", audience: "family" }).stored, 3);
  assert.equal(ev.add({ app: "deals", what: "TV dropped", audience: "private" }).stored, 1);
  assert.equal(ev.add({ app: "ledger", what: "Balances updated", audience: "adults" }).stored, 2);
  assert.equal(ev.add({ app: "x1", what: "hi", to: ["stranger@evil.example"] }).status, 400);
  assert.deepEqual(ev.list(KID).map((e) => e.app), ["chores"]);
  assert.deepEqual(ev.list(ALEX).map((e) => e.app).sort(), ["chores", "deals", "ledger"]);
});

test("validates, cleans text, keeps hub links only, and dedupes an hour", () => {
  const { ev, c } = mk();
  assert.equal(ev.add({ app: "Bad App", what: "x", audience: "family" }).status, 400);
  assert.equal(ev.add({ app: "chores", what: "  ", audience: "family" }).status, 400);
  ev.add({ app: "chores", what: "<b>Done</b>\n now", link: "https://evil.com/", audience: "private" });
  assert.doesNotMatch(ev.list(ALEX)[0].what, /[<>]/); assert.equal(ev.list(ALEX)[0].link, undefined);
  assert.equal(ev.add({ app: "chores", what: "Same", audience: "private" }).stored, 1);
  assert.equal(ev.add({ app: "chores", what: "Same", audience: "private" }).stored, 0, "same thing within the hour");
  c.t += 2 * 3600e3;
  assert.equal(ev.add({ app: "chores", what: "Same", audience: "private" }).stored, 1);
});

test("30 days, newest first, capped per person", () => {
  const { ev, c } = mk();
  ev.add({ app: "chores", what: "old", audience: "private" });
  c.t += 31 * 864e5;
  ev.add({ app: "chores", what: "new", audience: "private" });
  assert.deepEqual(ev.list(ALEX, { days: 30 }).map((e) => e.what), ["new"]);
  for (let i = 0; i < 230; i++) { c.t += 1000 * 3600; ev.add({ app: "chores", what: "e" + i, audience: "private" }); }
  assert.ok(ev.list(ALEX, { days: 30, limit: 100 }).length <= 100);
});

let srv, base;
test.before(async () => { srv = app.listen(0, "127.0.0.1"); await new Promise((r) => srv.once("listening", r)); base = `http://127.0.0.1:${srv.address().port}`; });
test.after(() => srv.close());
const token = () => pushes.callerToken();

test("POST /_hub/events needs the token and no Cf-Ray", async () => {
  const post = (h) => fetch(`${base}/_hub/events`, { method: "POST", headers: { "Content-Type": "application/json", ...h }, body: JSON.stringify({ app: "chores", what: "Dishes done", audience: "family" }) });
  assert.equal((await post({})).status, 401);
  assert.equal((await post({ "X-Push-Token": "wrong" })).status, 401);
  assert.equal((await post({ "X-Push-Token": token(), "Cf-Ray": "abc" })).status, 401);
  const ok = await post({ "X-Push-Token": token() });
  assert.equal(ok.status, 200); assert.equal((await ok.json()).stored, 5);
});

test("each person reads only their own stream, and not apps they cannot open", { skip: "the kit carries only the sample apps" }, async () => {
  await fetch(`${base}/_hub/events`, { method: "POST", headers: { "Content-Type": "application/json", "X-Push-Token": token() }, body: JSON.stringify({ app: "deals", what: "TV watch hit", to: [KID] }) });
  const get = async (e) => (await (await fetch(`${base}/_hub/events`, { headers: e ? { "Cf-Access-Authenticated-User-Email": e } : {} })).json()).events;
  assert.deepEqual((await get(null)), []);
  assert.deepEqual((await get(KID)).map((x) => x.app), ["chores"], "deals is Alex-only, so a kid never sees it");
  assert.ok((await get(ALEX)).some((x) => x.what === "Dishes done"));
});

test("a push is also an event for its recipient, even when muted", async () => {
  const before = events.list(ALEX).length;
  await require("../src/server").notify.send({ to: [ALEX], title: "Deal watch", body: "TV", app: "deals", urgency: "low" });
  assert.equal(events.list(ALEX).length, before + 1);
  assert.match(events.list(ALEX)[0].what, /^Deal watch: TV/);
});

test("dismissing hides events for that person only, one or all", () => {
  const { ev } = mk();
  ev.add({ app: "chores", what: "Dishes done", audience: "family" });
  ev.add({ app: "chores", what: "Trash out", audience: "family" });
  const [a] = ev.list(KID, { hideDismissed: true });
  assert.equal(ev.dismiss(KID, [a.id]).dismissed, 1);
  assert.equal(ev.list(KID, { hideDismissed: true }).length, 1);
  assert.equal(ev.list(ALEX, { hideDismissed: true }).length, 2);   // nobody else's page changes
  assert.equal(ev.list(KID).length, 2);                            // the assistant's feed still has it
  assert.equal(ev.dismiss(KID, "all").dismissed, 1);
  assert.equal(ev.list(KID, { hideDismissed: true }).length, 0);
});

test("HB2-8 unread: counts events newer than the person's read pointer; marking read zeroes it; no pointer = last 2 days", () => {
  const { createEvents } = require("../src/events");
  const fs = require("fs"), os = require("os"), path = require("path");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "evread-"));
  let t = Date.parse("2026-11-12T12:00:00Z");
  const ev = createEvents({ dataDir: dir, now: () => t, people: () => [{ email: "a@x", private: true, adult: true }] });
  ev.add({ app: "house", what: "old one", to: ["a@x"], at: new Date(t - 5 * 864e5).toISOString() });
  ev.add({ app: "house", what: "new one", to: ["a@x"] });
  assert.strictEqual(ev.unread("a@x"), 1);
  assert.strictEqual(ev.unread("a@x", { canSee: (k) => k !== "house" }), 0);
  ev.markRead("a@x");
  assert.strictEqual(ev.unread("a@x"), 0);
  t += 1000; ev.add({ app: "todo", what: "later", to: ["a@x"] });
  assert.strictEqual(ev.unread("a@x"), 1);
  assert.strictEqual(ev.unread("nobody@x"), 0);
});
