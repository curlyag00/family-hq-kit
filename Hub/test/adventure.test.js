/* "Our next adventure" card (2026-12-09): /_hub/adventure reads Trips' /api/next for the household (kids too), never for the extended
   family or a signed-out visitor; only typed fields pass; home-core's adventureOf turns it into the card's lines. */
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hubadv-"));
process.env.HEALTH_FILE = path.join(tmp, "health.json");
process.env.MEDIA_FILE = path.join(tmp, "media.json");
process.env.CALENDAR_KEY_FILE = path.join(tmp, "no-key.json");
process.env.INBOX_DIR = path.join(tmp, "inbox");
process.env.PEOPLE_FILE = path.join(tmp, "people.json");
fs.writeFileSync(process.env.PEOPLE_FILE, JSON.stringify({
  people: [{ email: "alex@x.example", name: "Alex", level: "private" }, { email: "kid@x.example", name: "Kid", level: "kid" }],
  extended: [{ email: "bro@y.example", name: "Theo" }],
}));

let answer = { trip: null };
const fake = http.createServer((req, res) => {
  res.writeHead(200, { "Content-Type": "application/json" });
  res.end(req.url === "/api/next" ? JSON.stringify(answer) : "{}");
});
let hub, base;
test.before(async () => {
  await new Promise((r) => fake.listen(0, "127.0.0.1", r));
  const target = `http://127.0.0.1:${fake.address().port}`;
  const apps = require("../src/apps");
  apps.length = 0;
  apps.push({ key: "trips", name: "Trips", target, private: false }, { key: "games", name: "Games", target, private: false, extended: true });
  const { app } = require("../src/server");
  hub = app.listen(0);
  await new Promise((r) => hub.once("listening", r));
  base = `http://127.0.0.1:${hub.address().port}`;
});
test.after(() => { hub.close(); fake.close(); });
const card = async (email) => (await (await fetch(`${base}/_hub/adventure`, { headers: email ? { "Cf-Access-Authenticated-User-Email": email } : {} })).json()).trip;
const TRIP = { id: 7, name: "Great Lakes Road Trip", destination: "Mackinac Island, MI", start_on: "2027-06-12", end_on: "2027-06-20", days_to: 185, on_trip: null,
  cover: { kind: "places", url: "api/trips/7/cover?v=g" } };

test("the household (a kid too) gets the card with the cover under /trips/ and the trip link", async () => {
  answer = { trip: TRIP };
  for (const who of ["alex@x.example", "kid@x.example"]) {
    const t = await card(who);
    assert.strictEqual(t.name, "Great Lakes Road Trip");
    assert.strictEqual(t.cover, "/trips/api/trips/7/cover?v=g");
    assert.strictEqual(t.link, "/trips/#trip/7");
    assert.strictEqual(t.days_to, 185);
  }
});

test("no card: the extended family, a signed-out visitor, no trip, Trips down or answering junk", async () => {
  answer = { trip: TRIP };
  assert.strictEqual(await card("bro@y.example"), null);
  assert.strictEqual(await card(null), null);
  answer = { trip: null };
  assert.strictEqual(await card("alex@x.example"), null);
  answer = { trip: { id: "7; drop", name: "x" } };
  assert.strictEqual(await card("alex@x.example"), null);
});

test("only typed fields pass: a cover pointing anywhere else is dropped (plain design)", async () => {
  answer = { trip: { ...TRIP, cover: { url: "https://evil.example/x.jpg" }, start_on: "<b>", extra: "nope" } };
  const t = await card("kid@x.example");
  assert.strictEqual(t.cover, null);
  assert.strictEqual(t.start_on, null);
  assert.ok(!("extra" in t));
  answer = { trip: { ...TRIP, cover: { url: "api/trips/8/cover" } } };   // another trip's cover
  assert.strictEqual((await card("kid@x.example")).cover, null);
});

test("adventureOf: before, tomorrow, during, plain, none", () => {
  const { adventureOf } = require("../public/home-core");
  assert.strictEqual(adventureOf(null), null);
  const a = adventureOf({ name: "Great Lakes Road Trip", start_on: "2027-06-12", end_on: "2027-06-20", days_to: 185, cover: "/trips/api/trips/7/cover", link: "/trips/#trip/7" });
  assert.deepStrictEqual([a.kicker, a.title, a.dates, a.when, a.plain], ["Our next adventure", "Great Lakes Road Trip", "Jun 12–20, 2027", "in 185 days", false]);
  assert.strictEqual(adventureOf({ name: "Ski", start_on: "2027-01-30", end_on: "2027-02-02", days_to: 1 }).when, "tomorrow");
  assert.strictEqual(adventureOf({ name: "Ski", start_on: "2027-01-30", end_on: "2027-02-02", days_to: 1 }).dates, "Jan 30–Feb 2, 2027");
  const on = adventureOf({ name: "Ski trip", start_on: "2027-01-30", end_on: "2027-02-02", days_to: 0, on_trip: { day: 2, of: 4 } });
  assert.deepStrictEqual([on.kicker, on.title, on.when, on.plain], ["On the trip now", "On the Ski trip · day 2 of 4", "", true]);
});

test("a ski trip's mountain line passes as plain text (markup and control characters dropped, capped) and reaches the card", async () => {
  answer = { trip: { ...TRIP, mountain: 'Angel Fire summit Sat: 38°/16°, 3" new snow<script>' } };
  const t = await card("kid@x.example");
  assert.strictEqual(t.mountain, 'Angel Fire summit Sat: 38°/16°, 3" new snowscript');
  answer = { trip: { ...TRIP, mountain: "x".repeat(300) } };
  assert.strictEqual((await card("kid@x.example")).mountain.length, 120);
  answer = { trip: { ...TRIP, mountain: 42 } };
  assert.strictEqual((await card("kid@x.example")).mountain, null);
  const { adventureOf } = require("../public/home-core");
  assert.strictEqual(adventureOf({ name: "Ski trip", start_on: "2026-12-19", end_on: "2026-12-23", days_to: 3, mountain: "Angel Fire summit Sat: 38°/16°" }).mountain, "Angel Fire summit Sat: 38°/16°");
  assert.strictEqual(adventureOf({ name: "Ski trip", start_on: "2026-12-19", end_on: "2026-12-23", days_to: 30 }).mountain, "");
});
