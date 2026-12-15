// Kids loop (2026-12-02): "well done" cheers ride on the event feed. Only a kid gets one, each key once a day whichever app reports it,
// kept out of the feed and the unread count, and handed to the page once (seen marks them, a second tab gets nothing).
process.env.HUB_PUSH = "off";
const fs = require("fs");
const os = require("os");
const path = require("path");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cheers-"));
process.env.PUSH_DATA_DIR = tmp;
process.env.CALENDAR_KEY_FILE = path.join(tmp, "no-key.json");
process.env.PEOPLE_FILE = path.join(tmp, "people.json");
const DAD = "dad@example.com", MOM = "mom@example.com", KID = "kid@example.com", KID2 = "kid2@example.com";
fs.writeFileSync(process.env.PEOPLE_FILE, JSON.stringify({ people: [
  { email: DAD, name: "Dad", level: "private" }, { email: MOM, name: "Mom", level: "adult" },
  { email: KID, name: "Kid", level: "kid" }, { email: KID2, name: "Kid2", level: "kid" }] }));
const test = require("node:test");
const assert = require("node:assert");
const { createEvents } = require("../src/events");
const { app, pushes } = require("../src/server");

const P = [{ email: DAD, private: true, adult: true }, { email: MOM, adult: true }, { email: KID, kid: true }, { email: KID2, kid: true }];
const mk = () => { const c = { t: Date.parse("2026-12-02T15:00:00Z") }; return { c, ev: createEvents({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "chev-")), now: () => c.t, people: () => P }) }; };

test("a cheer reaches only kids, never a parent, and needs a key", () => {
  const { ev } = mk();
  assert.equal(ev.add({ app: "chores", what: "Well done", to: [KID, DAD, MOM], cheer: true, key: "chores-done-1" }).stored, 1);
  assert.equal(ev.add({ app: "chores", what: "Well done", audience: "family", cheer: true, key: "chores-done-2" }).stored, 2, "the two kids only");
  assert.equal(ev.add({ app: "chores", what: "Well done", to: [DAD], cheer: true, key: "x" }).stored, 0);
  assert.equal(ev.add({ app: "chores", what: "Well done", to: [KID], cheer: true }).status, 400);
  assert.deepEqual(ev.cheers(DAD), []); assert.deepEqual(ev.cheers(MOM), []);
  assert.equal(ev.cheers(KID).length, 2);
});

test("the same moment reported twice (two apps, a retry) is one cheer for a day", () => {
  const { ev, c } = mk();
  assert.equal(ev.add({ app: "todo", what: "Nice work", to: [KID], cheer: true, key: "m1" }).stored, 1);
  assert.equal(ev.add({ app: "chores", what: "Well done, different words", to: [KID], cheer: true, key: "m1" }).stored, 0);
  c.t += 3 * 3600e3;
  assert.equal(ev.add({ app: "todo", what: "Nice work", to: [KID], cheer: true, key: "m1" }).stored, 0, "still the same day");
  assert.equal(ev.add({ app: "todo", what: "Nice work", to: [KID], cheer: true, key: "m2" }).stored, 1, "another moment, same words, is its own cheer");
  assert.equal(ev.cheers(KID).length, 2);
});

test("cheers stay out of the feed and the unread badge; seen once, then gone; old ones expire", () => {
  const { ev, c } = mk();
  ev.add({ app: "chores", what: "Dishes done", audience: "family" });
  ev.add({ app: "chores", what: "Well done", to: [KID], cheer: true, key: "a" });
  assert.deepEqual(ev.list(KID).map((x) => x.what), ["Dishes done"]);
  assert.equal(ev.unread(KID), 1);
  const [ch] = ev.cheers(KID);
  assert.deepEqual(Object.keys(ch).sort(), ["app", "at", "id", "link", "what"]);
  assert.deepEqual(ev.cheerSeen(KID, [ch.id]).ids, [ch.id]);
  assert.deepEqual(ev.cheerSeen(KID, [ch.id]).ids, [], "a second tab gets nothing to show");
  assert.deepEqual(ev.cheers(KID), []);
  assert.deepEqual(ev.cheerSeen(KID2, [ch.id]).ids, [], "another kid cannot mark it");
  ev.add({ app: "chores", what: "Later", to: [KID], cheer: true, key: "b" });
  c.t += 13 * 3600e3;
  assert.deepEqual(ev.cheers(KID), [], "after 12 hours it is no longer news");
});

let srv, base;
test.before(async () => { srv = app.listen(0, "127.0.0.1"); await new Promise((r) => srv.once("listening", r)); base = `http://127.0.0.1:${srv.address().port}`; });
test.after(() => srv.close());

test("routes: the app door posts a cheer; the kid reads and marks it; a parent and a stranger get nothing", async () => {
  const r = await fetch(`${base}/_hub/events`, { method: "POST", headers: { "Content-Type": "application/json", "X-Push-Token": pushes.callerToken() },
    body: JSON.stringify({ app: "chores", what: "Well done: Mow front finished!", to: [KID], cheer: true, key: "chores-done-9" }) });
  assert.equal((await r.json()).stored, 1);
  const get = async (e) => (await (await fetch(`${base}/_hub/cheers`, { headers: e ? { "Cf-Access-Authenticated-User-Email": e } : {} })).json()).cheers;
  assert.deepEqual(await get(null), []);
  assert.deepEqual(await get(DAD), []);
  const [c] = await get(KID);
  assert.match(c.what, /Mow front/);
  const seen = (e, h = {}) => fetch(`${base}/_hub/cheers/seen`, { method: "POST", headers: { "Content-Type": "application/json", "Cf-Access-Authenticated-User-Email": e, ...h }, body: JSON.stringify({ ids: [c.id] }) });
  assert.equal((await seen(KID, { Origin: "https://evil.example" })).status, 403);
  assert.deepEqual((await (await seen(KID)).json()).ids, [c.id]);
  assert.deepEqual(await get(KID), []);
  const feed = (await (await fetch(`${base}/_hub/events`, { headers: { "Cf-Access-Authenticated-User-Email": KID } })).json()).events;
  assert.ok(!feed.some((x) => /Mow front/.test(x.what)), "not in Around the house");
});
