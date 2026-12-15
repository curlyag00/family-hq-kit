// The house critter, step 1 (2026-12-13, src/critter.js): event -> mood mapping, the away / asleep rules, the yearly growth on fixture
// months, the "house" audience that feeds it without a Today line, and no person's name ever reaching the page.
process.env.HUB_PUSH = "off";
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "critter-"));
process.env.PUSH_DATA_DIR = tmp;
process.env.HEALTH_FILE = path.join(tmp, "health.json");
process.env.MEDIA_FILE = path.join(tmp, "media.json");
process.env.CALENDAR_KEY_FILE = path.join(tmp, "no-key.json");
process.env.INBOX_DIR = path.join(tmp, "inbox");
process.env.PEOPLE_FILE = path.join(tmp, "people.json");
const DAD = "dad@x.example", MOM = "mom@x.example", KID = "kid@x.example";
fs.writeFileSync(process.env.PEOPLE_FILE, JSON.stringify({
  people: [{ email: DAD, name: "Alex", level: "private" }, { email: MOM, name: "Sam", level: "adult" }, { email: KID, name: "Zoe", level: "kid" }],
  extended: [{ email: "bro@y.example", name: "Theo" }],
}));
const NAMES = ["Alex", "Sam", "Zoe", "Theo", DAD, MOM, KID];
const test = require("node:test");
const assert = require("node:assert");
const C = require("../src/critter");
const { createEvents } = require("../src/events");
const HomeCore = require("../public/home-core.js");
const CritterYear = require("../public/critter/critter.js");

const H = 3600e3;
const T0 = Date.parse("2026-12-13T18:00:00Z");
const mk = (start = T0) => { const c = { t: start }; return { c, cr: C.createCritter({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "crit-")), now: () => c.t }) }; };

test("event -> kind: only the five things it eats, by app and key", () => {
  assert.equal(C.classify({ app: "chores", key: "chore-ok-12", what: "Approved: Dishes ($2): It will be in your pay on Sunday." }), "crumb");
  assert.equal(C.classify({ app: "chores", key: "chore-done-12", what: "Zoe finished: Dishes" }), null, "finished is not approved");
  assert.equal(C.classify({ app: "chores", key: "chore-back-12" }), null);
  assert.equal(C.classify({ app: "tracks", key: "tracks-run-88", house: true }), "sprint");
  assert.equal(C.classify({ app: "games", key: "games-wordle-2026-12-13", cheer: true, what: "You solved Wordle!" }), "smug");
  assert.equal(C.classify({ app: "games", key: "games-wordle-2026-12-13", what: "x" }), null, "a daily win counts as the kid's cheer");
  assert.equal(C.classify({ app: "games", key: "games-match-7", what: "You won at Checkers: resigned" }), "smug");
  assert.equal(C.classify({ app: "games", key: "games-match-7", what: "Alex won at Checkers" }), null, "the loser's push is not a second win");
  assert.equal(C.classify({ app: "games", key: "games-match-7", what: "Alex moved in Checkers" }), null);
  assert.equal(C.classify({ app: "recipes", key: "recipes-made-31" }), "fat");
  assert.equal(C.classify({ app: "recipes", key: "meal-dinner-4" }), null);
  assert.equal(C.classify({ app: "hottub", key: "hottub-soak-9" }), "pink");
  assert.equal(C.classify({ app: "hottub", key: "hottub-chlorine" }), null);
  assert.equal(C.classify({ app: "deals", key: "chore-ok-1" }), null, "the key only counts from its own app");
  assert.equal(C.classify(null), null);
});

test("mood: fed for a day after a crumb, then hungry; the newest of pink / fat / smug wins while it lasts; a run = a lap for 2 h", () => {
  const { c, cr } = mk();
  assert.equal(cr.look({}).mood, "hungry", "a new critter starts hungry (a look, never a message)");
  cr.eat({ app: "chores", key: "chore-ok-1", at: new Date(c.t).toISOString() });
  assert.equal(cr.look({}).mood, "fed");
  c.t += 23 * H; assert.equal(cr.look({}).mood, "fed");
  c.t += 2 * H; assert.equal(cr.look({}).mood, "hungry");
  cr.eat({ app: "recipes", key: "recipes-made-5", house: true });
  assert.equal(cr.look({}).mood, "fat");
  c.t += 1 * H;
  cr.eat({ app: "games", key: "games-match-3", what: "You won at Chess" });
  assert.equal(cr.look({}).mood, "smug", "newer than the dinner");
  c.t += 7 * H; assert.equal(cr.look({}).mood, "fat", "smug lasts 6 h, fat a day");
  cr.eat({ app: "hottub", key: "hottub-soak-2", house: true });
  assert.equal(cr.look({}).mood, "pink");
  c.t += 17 * H; assert.equal(cr.look({}).mood, "hungry", "pink 6 h, fat gone after a day, no crumb in a day");
  cr.eat({ app: "tracks", key: "tracks-run-40", house: true });
  assert.equal(cr.look({}).sprint, true);
  c.t += 2.5 * H; assert.equal(cr.look({}).sprint, false);
  assert.deepEqual(C.KINDS, ["crumb", "sprint", "smug", "fat", "pink"]);
});

test("away beats asleep beats everything: the whole household on a trip packs a suitcase and sends a postcard; an empty house sleeps", () => {
  const { cr } = mk();
  cr.eat({ app: "hottub", key: "hottub-soak-1", house: true });
  cr.eat({ app: "tracks", key: "tracks-run-1", house: true });
  const trip = { everyone: true, on: true, place: "Angel Fire, NM" };
  let l = cr.look({ trip, empty: true });
  assert.equal(l.mood, "away"); assert.equal(l.postcard, "Angel Fire, NM"); assert.equal(l.sprint, false);
  assert.equal(cr.look({ trip: { ...trip, on: false } }).mood, "pink", "a trip that has not started yet changes nothing");
  assert.equal(cr.look({ trip: { ...trip, everyone: false } }).mood, "pink", "only part of the household away: it stays home");
  l = cr.look({ empty: true });
  assert.equal(l.mood, "asleep"); assert.equal(l.sprint, false); assert.equal(l.postcard, null);
  assert.equal(cr.look({ trip: { everyone: true, on: true, place: "<b>x</b>" } }).postcard.includes("<"), false);
  assert.equal(cr.look({ trip: { everyone: true, on: true, place: "" } }).postcard, "somewhere fun");
});

test("it eats each thing once, keeps no person, and counts the meal in the family's month", () => {
  const { c, cr } = mk(Date.parse("2027-01-01T03:00:00Z"));   // 9 PM Dec 31 in Texas
  assert.equal(cr.eat({ app: "chores", key: "chore-ok-9", what: "Approved: Dishes", who: "Zoe" }), "crumb");
  assert.equal(cr.eat({ app: "chores", key: "chore-ok-9", what: "Approved: Dishes" }), null, "the same push again is not a second crumb");
  assert.equal(cr.eat({ app: "chores", key: "chore-done-9", what: "Zoe finished: Dishes" }), null);
  const s = cr.state();
  assert.deepEqual(s.months, { "2026-12": { crumb: 1, sprint: 0, smug: 0, fat: 0, pink: 0 } });
  assert.equal(s.meals.length, 1);
  assert.deepEqual(Object.keys(s.meals[0]).sort(), ["at", "kind"]);
  for (const n of NAMES) assert.ok(!JSON.stringify(s).includes(n), `${n} is not kept`);
  c.t += 4 * 864e5;
  cr.eat({ app: "chores", key: "chore-ok-10" });
  assert.equal(cr.state().meals.length, 1, "meals older than 3 days are dropped (the months keep the count)");
  assert.equal(cr.state().months["2027-01"].crumb, 1);
});

test("yearly growth on fixture months: size from the year's points, trait from what it ate most, shown in December of a year it lived from January", () => {
  const state = { born: "2026-12-13", months: {
    "2026-12": { crumb: 40, fat: 1 },
    "2027-01": { crumb: 10, sprint: 5 }, "2027-02": { crumb: 8 }, "2027-03": { fat: 6, crumb: 4 },
    "2027-06": { sprint: 30, crumb: 6 }, "2027-07": { sprint: 40 }, "2027-11": { pink: 12, smug: 4 },
  } };
  const v = C.yearView(state, 2027, "2027-12-05");
  assert.equal(v.months.length, 12);
  assert.deepEqual(v.months[0].ate, { crumb: 10, sprint: 5, smug: 0, fat: 0, pink: 0 });
  assert.equal(v.months[0].points, 15); assert.equal(v.months[0].stage, 1);
  assert.equal(v.months[2].points, 22); assert.equal(v.months[2].stage, 2, "45 points by March: stage 2");
  assert.equal(v.months[2].top, "fat");
  assert.equal(v.points, 15 + 8 + 22 + 36 + 40 + 16);
  assert.equal(v.stage, 3, "137 points: stage 3 (75+)");
  assert.equal(v.trait, "speedy", "75 laps is what it ate most");
  assert.equal(v.show, true);
  assert.equal(C.yearView(state, 2027, "2027-11-30").show, false, "only in December");
  assert.equal(C.yearView(state, 2026, "2026-12-20").show, false, "born Dec 13: 2026 is not a real year yet (first real one Dec 2027)");
  assert.equal(C.yearView(state, 2026, "2026-12-20").stage, 2, "Dec 2026 alone: 43 points");
  assert.deepEqual([1, 24, 25, 74, 75, 174, 175, 349, 350, 9999].map((p) => C.stageOf(p)), [1, 1, 2, 2, 3, 3, 4, 4, 5, 5]);
  const empty = C.yearView({ born: "2026-01-01", months: {} }, 2026, "2026-12-01");
  assert.equal(empty.points, 0); assert.equal(empty.trait, null); assert.equal(empty.stage, 1);
  const html = CritterYear.page(v, HomeCore.critterSvg);
  assert.equal((html.match(/class="cy-card"/g) || []).length, 12);
  assert.match(html, /January<\/b><span>10 crumbs, 5 laps/);
  assert.match(html, /April<\/b><span>Nothing this month/);
  assert.match(html, /I grew into a medium speedy critter/);
  assert.match(CritterYear.page(empty, HomeCore.critterSvg), /I stayed small this year/);
});

test("the event feed hands every event to the critter once; a house event feeds it without a line on anyone's Today", () => {
  const seen = [];
  const P = [{ email: DAD, private: true, adult: true }, { email: MOM, adult: true }, { email: KID, kid: true }];
  const ev = createEvents({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "critev-")), people: () => P, onAdd: (e) => seen.push(e) });
  assert.deepEqual(ev.add({ app: "tracks", what: "A run", audience: "house", key: "tracks-run-5" }), { status: 200, ok: true, stored: 0 });
  assert.equal(seen.length, 1); assert.equal(seen[0].house, true); assert.equal(seen[0].key, "tracks-run-5");
  for (const p of P) assert.deepEqual(ev.list(p.email), [], "nobody's feed gets the house event");
  for (const p of P) assert.equal(ev.unread(p.email), 0);
  ev.add({ app: "games", what: "Big news", audience: "family", key: "k1" });
  assert.equal(seen.length, 2, "one family event = one hand-over, not one per person");
  ev.add({ app: "games", what: "You solved Wordle!", to: [KID], cheer: true, key: "games-wordle-2026-12-13" });
  assert.equal(seen[2].cheer, true);
  ev.add({ app: "games", what: "Big news", audience: "family", key: "k1" });
  assert.equal(seen.length, 3, "a repeat the feed keeps once is not handed over again");
  assert.equal(ev.add({ app: "tracks", what: "", audience: "house" }).status, 400);
  const boom = createEvents({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "critev-")), people: () => P, onAdd: () => { throw new Error("x"); } });
  assert.equal(boom.add({ app: "games", what: "ok", audience: "family" }).stored, 3, "a listener that throws never breaks the feed");
});

test("the drawing: every mood, tokens only, its label, and growth / traits change it", () => {
  for (const m of HomeCore.CRITTER_MOODS) {
    const svg = HomeCore.critterSvg({ mood: m, stage: 3 });
    assert.match(svg, /^<svg class="critter-svg" viewBox="0 0 120 100"/);
    assert.match(svg, /role="img" aria-label="The house critter, /);
    assert.ok(!/#[0-9a-f]{3,6}\b/i.test(svg), `${m}: no raw colours`);
    assert.match(svg, /class="cr-move"/);
  }
  assert.match(HomeCore.critterSvg({ mood: "asleep" }), />z</);
  assert.match(HomeCore.critterSvg({ mood: "away" }), /var\(--copper\)/, "the suitcase");
  assert.match(HomeCore.critterSvg({ mood: "pink" }), /fill:var\(--pink\)/);
  assert.notEqual(HomeCore.critterSvg({ mood: "fed", stage: 1 }), HomeCore.critterSvg({ mood: "fed", stage: 5 }));
  assert.match(HomeCore.critterSvg({ mood: "fed", trait: "proud" }), /var\(--gold\)/, "a crown");
  assert.equal(HomeCore.critterLabel({ mood: "smug" }), "The house critter, looking smug");
  assert.equal(HomeCore.critterLabel({ mood: "nope" }), "The house critter, a little hungry");
});

// ---------------------------------------------------------------- the page's endpoint, behind the real hub
let trips = { trip: null }, away = { stretches: [], now: null }, down = false;
const fake = http.createServer((req, res) => {
  if (down) { res.writeHead(503); return res.end("{}"); }
  res.writeHead(200, { "Content-Type": "application/json" });
  res.end(req.url === "/api/next" ? JSON.stringify(trips) : req.url.startsWith("/api/away") ? JSON.stringify(away) : "{}");
});
let hub, base, server;
test.before(async () => {
  await new Promise((r) => fake.listen(0, "127.0.0.1", r));
  const target = `http://127.0.0.1:${fake.address().port}`;
  const apps = require("../src/apps");
  apps.length = 0;
  apps.push({ key: "trips", name: "Trips", target, private: false }, { key: "energy", name: "Energy", target, private: false },
    { key: "games", name: "Games", target, private: false, extended: true }, { key: "chores", name: "Chores", target, private: false });
  server = require("../src/server");
  hub = server.app.listen(0);
  await new Promise((r) => hub.once("listening", r));
  base = `http://127.0.0.1:${hub.address().port}`;
});
test.after(() => { hub && hub.close(); fake.close(); });
const get = async (p, email) => fetch(`${base}${p}`, { headers: email ? { "Cf-Access-Authenticated-User-Email": email } : {} });

test("/_hub/critter: the household sees it, the extended family and a signed-out visitor don't; pushes with names feed it but no name comes back", async () => {
  // A real push path: the chore approval push to Zoe becomes her event and the critter's crumb.
  const post = (b) => fetch(`${base}/_hub/events`, { method: "POST", headers: { "Content-Type": "application/json", "X-Push-Token": server.pushes.callerToken() }, body: JSON.stringify(b) });
  assert.equal((await post({ app: "chores", what: "Approved: Zoe's dishes", to: [KID], key: "chore-ok-77", who: "Zoe" })).status, 200);
  assert.equal((await post({ app: "hottub", what: "A soak", audience: "house", key: "hottub-soak-3" })).status, 200);
  const r = await get("/_hub/critter", KID);
  assert.equal(r.headers.get("cache-control"), "no-store");
  const body = await r.json();
  assert.equal(body.critter.mood, "pink");
  assert.equal(body.critter.postcard, null);
  assert.equal(body.critter.year, null, "no year view in December 2026: it was born this month");
  for (const n of NAMES) assert.ok(!JSON.stringify(body).includes(n), `${n} never reaches the page`);
  assert.deepEqual(Object.keys(body.critter).sort(), ["mood", "postcard", "sprint", "stage", "trait", "year"]);
  assert.deepEqual(await (await get("/_hub/critter", "bro@y.example")).json(), { critter: null });
  assert.deepEqual(await (await get("/_hub/critter", null)).json(), { critter: null });
  assert.equal((await get("/_hub/critter/year", null)).status, 401);
  const fileText = fs.readFileSync(path.join(tmp, "critter.json"), "utf8");
  for (const n of NAMES) assert.ok(!fileText.includes(n), `${n} is not in data/critter.json`);
  assert.deepEqual((await get("/_hub/events", KID).then((x) => x.json())).events.map((e) => e.app), ["chores"], "the soak put no line on Today");
});

test("/_hub/critter/wall: the kiosk's Dashboard reads it over loopback with no sign-in; Cloudflare or forwarded callers get 403", async () => {
  server.critterReset();
  const r = await fetch(`${base}/_hub/critter/wall`);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("cache-control"), "no-store");
  const c = (await r.json()).critter;
  assert.deepEqual(Object.keys(c).sort(), ["mood", "postcard", "sprint", "stage", "trait"], "no year link, no person");
  assert.ok(HomeCore.CRITTER_MOODS.includes(c.mood));
  assert.equal((await fetch(`${base}/_hub/critter/wall`, { headers: { "Cf-Ray": "abc-DFW" } })).status, 403);
  assert.equal((await fetch(`${base}/_hub/critter/wall`, { headers: { "X-Forwarded-For": "1.2.3.4" } })).status, 403);
});

test("/_hub/critter: Trips says everyone is on the trip -> away with a postcard; Energy says nobody is home -> asleep", async () => {
  const look = async () => { server.critterReset(); return (await (await get("/_hub/critter", DAD)).json()).critter; };
  trips = { trip: { id: 3, name: "Angel Fire ski trip", destination: "Angel Fire, NM", start_on: "2026-12-12", end_on: "2026-12-16", on_trip: { day: 2, of: 5 }, everyone: true } };
  away = { stretches: [], now: { from: "2026-12-12", days: 2 } };
  let c = await look();
  assert.equal(c.mood, "away"); assert.equal(c.postcard, "Angel Fire, NM");
  trips.trip.everyone = false;
  c = await look();
  assert.equal(c.mood, "asleep", "not everyone on the trip, but the meter says nobody is home");
  away = { stretches: [], now: null };
  c = await look();
  assert.equal(c.mood, "pink");
  trips = { trip: { ...trips.trip, everyone: true, on_trip: null, days_to: 4 } };
  assert.equal((await look()).mood, "pink", "a trip that has not started");
  trips = { trip: { ...trips.trip, on_trip: { day: 2, of: 5 } } };
  away = { stretches: [], now: { from: "2026-12-12", days: 2 } };
  assert.equal((await look()).mood, "away");
  down = true;
  assert.equal((await look()).mood, "pink", "Trips and Energy down = no away, no asleep");
  down = false;
});

test("/_hub/critter/year answers the view for a year (fixture-free: the live file), and refuses junk", async () => {
  const j = await (await get("/_hub/critter/year?y=2026", DAD)).json();
  assert.equal(j.year, 2026); assert.equal(j.months.length, 12);
  assert.equal(j.show, false);
  assert.equal((await get("/_hub/critter/year?y=1999", DAD)).status, 400);
  assert.equal((await get("/_hub/critter/year?y=abc", DAD)).status, 400);
});

test("the front page draws it in a corner and the year page exists", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "public", "index.html"), "utf8");
  assert.match(html, /<a class="critter" id="critter" hidden><\/a>\s*<h1>Today<\/h1>/);
  assert.match(html, /critterLoad\(\); };/);
  assert.match(html, /prefers-reduced-motion: reduce\)\{\.critter\.sprint \.cr-move\{animation:none\}/);
  assert.ok(fs.existsSync(path.join(__dirname, "..", "public", "critter", "index.html")));
});
