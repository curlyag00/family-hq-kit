/* "Your 2026" (2026-12-10): the hub's assembler (src/year.js) and its routes. Each app's own /api/year is tested in that app.
   Checks: who gets which apps, a missing / slow / junk app is skipped, no money ever, the card's date window, the Dec 26 push timing. */
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hubyear-"));
process.env.HEALTH_FILE = path.join(tmp, "health.json");
process.env.MEDIA_FILE = path.join(tmp, "media.json");
process.env.CALENDAR_KEY_FILE = path.join(tmp, "no-key.json");
process.env.INBOX_DIR = path.join(tmp, "inbox");
process.env.PEOPLE_FILE = path.join(tmp, "people.json");
fs.writeFileSync(process.env.PEOPLE_FILE, JSON.stringify({
  people: [{ email: "alex@x.example", name: "Alex", level: "private" }, { email: "mom@x.example", name: "Sam", level: "adult" }, { email: "kid@x.example", name: "Kid", level: "kid" }],
  extended: [{ email: "bro@y.example", name: "Theo" }],
}));

const Y = require("../src/year");
const apps = require("../src/apps");
const realApps = apps.slice();   // before() swaps in fake apps; the money check reads the real registry

test("NEVER money: no money app is wired in, and the assembler refuses one even if it is", () => {
  for (const k of ["ledger", "picks", "deals", "remodel", "recomp"]) {
    const a = realApps.find((x) => x.key === k);
    assert.ok(!a || !a.year, `${k} must not have a year endpoint`);
    assert.ok(Y.NO_YEAR.has(k));
  }
  const v = { email: "alex@x.example", name: "Alex", private: true, adults: true };
  const fake = [{ key: "ledger", year: "/api/year" }, { key: "picks", year: "/api/year" }, { key: "deals", year: "/api/year" }, { key: "games", year: "/api/year" }];
  assert.deepStrictEqual(Y.yearApps(fake, v, () => true).map((a) => a.key), ["games"]);
});

test("a card that talks about money is dropped; text is cleaned and capped", () => {
  const c = Y.cleanCards([{ big: "$1,200", small: "won" }, { big: "40", small: "dollars of chips" }, { big: "12", small: "hands, net +300 bankroll" },
    { big: "7", small: "chores done <b>wow</b>" }, { big: "", small: "x" }, "junk", ...Array(10).fill({ big: "1", small: "ok" })]);
  assert.deepStrictEqual(c[0], { big: "7", small: "chores done  b wow /b".replace(/\s+/g, " ") });
  assert.strictEqual(c.length, 6);
  assert.ok(c.every((x) => !Y.MONEY.test(x.big + " " + x.small)));
});

test("date window: the home card shows Dec 26 to Jan 31 only, for the year just ending", () => {
  assert.strictEqual(Y.cardYear("2026-12-25"), null);
  assert.strictEqual(Y.cardYear("2026-12-26"), 2026);
  assert.strictEqual(Y.cardYear("2026-12-31"), 2026);
  assert.strictEqual(Y.cardYear("2027-01-01"), 2026);
  assert.strictEqual(Y.cardYear("2027-01-31"), 2026);
  assert.strictEqual(Y.cardYear("2027-02-01"), null);
  assert.strictEqual(Y.cardYear("2026-06-15"), null);
  assert.strictEqual(Y.defaultYear("2027-01-10"), 2026);
  assert.strictEqual(Y.defaultYear("2026-12-10"), 2026);
});

test("the push: from 10:00 Central on Dec 26, once a year", () => {
  assert.strictEqual(Y.pushDue({ date: "2026-12-25", min: 900 }, {}), null);
  assert.strictEqual(Y.pushDue({ date: "2026-12-26", min: 599 }, {}), null);
  assert.strictEqual(Y.pushDue({ date: "2026-12-26", min: 600 }, {}), 2026);
  assert.strictEqual(Y.pushDue({ date: "2026-12-28", min: 30 }, {}), 2026);   // the hub was down on the 26th: still sent, once
  assert.strictEqual(Y.pushDue({ date: "2026-12-26", min: 700 }, { 2026: "2026-12-26T16:00:00Z" }), null);
  assert.strictEqual(Y.pushDue({ date: "2027-01-02", min: 700 }, {}), null);
});

// ---- the routes, against fake apps
let answers = {}, slow = false;
const fake = http.createServer((req, res) => {
  const key = req.url.split("/")[1];
  const u = new URL(req.url, "http://x");
  if (key === "slow" && slow) return;   // never answers
  if (key === "down") { res.writeHead(500); return res.end(); }
  res.writeHead(200, { "Content-Type": "application/json" });
  const viewer = req.headers["cf-access-authenticated-user-email"];
  res.end(JSON.stringify(answers[key] ? answers[key](viewer, u.searchParams.get("y")) : { cards: [], family: [] }));
});
let hub, base;
test.before(async () => {
  await new Promise((r) => fake.listen(0, "127.0.0.1", r));
  const t = `http://127.0.0.1:${fake.address().port}`;
  apps.length = 0;
  apps.push(
    { key: "games", name: "Games", target: t + "/games", year: "/api/year", extended: true },
    { key: "chores", name: "Chores", target: t + "/chores", year: "/api/year" },
    { key: "hottub", name: "Hot Tub", target: t + "/hottub", year: "/api/year", adults: true },
    { key: "familytree", name: "Family Tree", target: t + "/familytree", year: "/api/year", extended: true },
    { key: "slow", name: "Slow", target: t + "/slow", year: "/api/year" },
    { key: "down", name: "Down", target: t + "/down", year: "/api/year" },
    { key: "ledger", name: "Ledger", target: t + "/ledger", year: "/api/year", adults: true },
  );
  const { app } = require("../src/server");
  hub = app.listen(0);
  await new Promise((r) => hub.once("listening", r));
  base = `http://127.0.0.1:${hub.address().port}`;
});
test.after(() => { hub.close(); fake.close(); });
const get = async (who, q = "?y=2026") => { const r = await fetch(`${base}/_hub/year${q}`, { headers: who ? { "Cf-Access-Authenticated-User-Email": who } : {} }); return { status: r.status, body: await r.json() }; };

test("each person gets their own cards; apps they cannot see are never asked; money apps never asked", async () => {
  const asked = [];
  const mk = (key) => (viewer, y) => { asked.push(`${key}:${viewer}:${y}`); return { cards: [{ big: "3", small: `${key} for ${viewer}` }], family: [{ big: "9", small: `${key} family` }] }; };
  answers = { games: mk("games"), chores: mk("chores"), hottub: mk("hottub"), familytree: mk("familytree"), ledger: mk("ledger") };
  const kid = (await get("kid@x.example")).body;
  assert.deepStrictEqual(kid.mine.map((s) => s.key), ["games", "chores", "familytree"]);
  assert.ok(kid.mine.every((s) => s.cards[0].small.endsWith("kid@x.example")));
  assert.deepStrictEqual(kid.family.map((s) => s.key), ["games", "chores", "familytree"]);   // a kid sees the family totals too
  assert.strictEqual(kid.family_stack, false);
  const mom = (await get("mom@x.example")).body;
  assert.deepStrictEqual(mom.mine.map((s) => s.key), ["games", "chores", "hottub", "familytree"]);
  assert.strictEqual(mom.family_stack, true);
  assert.strictEqual((await get("alex@x.example")).body.family_stack, true);
  assert.ok(!asked.some((a) => a.startsWith("ledger")), "Ledger must never be asked");
  assert.ok(!asked.some((a) => a.startsWith("hottub:kid")), "a kid's stack never asks an adults-only app");
});

test("the extended family: Games only, their own, no family totals", async () => {
  answers = { games: (v) => ({ cards: [{ big: "5", small: "puzzles" }], family: [{ big: "99", small: "family puzzles" }] }),
    familytree: () => ({ cards: [{ big: "2", small: "people" }], family: [] }) };
  const b = (await get("bro@y.example")).body;
  assert.deepStrictEqual(b.mine.map((s) => s.key), ["games"]);
  assert.deepStrictEqual(b.family, []);
  assert.strictEqual(b.family_stack, false);
});

test("an empty year = empty stack; a slow, down or junk app is skipped, never fatal", async () => {
  answers = { games: () => ({ cards: [], family: [] }), chores: () => "junk", familytree: () => ({ cards: "nope" }) };
  slow = true;
  const t0 = Date.now();
  const b = (await get("kid@x.example")).body;
  assert.deepStrictEqual(b.mine, []);
  assert.deepStrictEqual(b.family, []);
  assert.deepStrictEqual(b.skipped.map((s) => s.app).sort(), ["down", "slow"]);
  assert.strictEqual(b.skipped.find((s) => s.app === "slow").error, "timeout");
  assert.ok(Date.now() - t0 < 8000);
  slow = false;
});

test("no money fields anywhere in the output, whatever an app sends", async () => {
  answers = { games: () => ({ cards: [{ big: "+$300", small: "play money" }, { big: "12", small: "puzzles" }], family: [{ big: "$5", small: "spent" }], net: 300, bankroll: 1000 }) };
  const b = (await get("alex@x.example")).body;
  const s = JSON.stringify(b);
  assert.ok(!/\$|bankroll|"net"|money|spent/i.test(s), s);
  assert.deepStrictEqual(b.mine[0].cards, [{ big: "12", small: "puzzles" }]);
});

test("sign-in and bad years", async () => {
  assert.strictEqual((await get(null)).status, 401);
  assert.strictEqual((await get("stranger@z.example")).status, 401);
  assert.strictEqual((await get("alex@x.example", "?y=1999")).status, 400);
  assert.strictEqual((await get("alex@x.example", "?y=abc")).status, 400);
  assert.strictEqual((await get("alex@x.example", "?y=2999")).status, 400);
  const card = await (await fetch(`${base}/_hub/year/card`, { headers: { "Cf-Access-Authenticated-User-Email": "kid@x.example" } })).json();
  assert.ok(card.year === null || Number.isInteger(card.year));
  const none = await (await fetch(`${base}/_hub/year/card`)).json();
  assert.strictEqual(none.year, null);
});

test("the page: own stack, a kid's ends with the family, Alex's family stack, an empty year says see you next year", () => {
  const { stack } = require("../public/year/year.js");
  const d = { year: 2026, name: "Kid", mine: [{ key: "chores", name: "Chores", cards: [{ big: "12", small: "chores done" }] }],
    family: [{ key: "games", name: "Games", cards: [{ big: "400", small: "puzzles <b>" }] }], family_stack: false };
  const kid = stack(d, "mine");
  assert.match(kid, /Kid&#39;s year in the family apps/);
  assert.match(kid, /data-app="chores"/);
  assert.match(kid, /And all of us/);
  assert.match(kid, /puzzles &lt;b&gt;/);
  assert.match(kid, /See you in 2027/);
  const alex = stack({ ...d, name: "Alex", family_stack: true }, "mine");
  assert.doesNotMatch(alex, /And all of us/, "Alex and Sam get the family as its own stack");
  assert.match(stack({ ...d, family_stack: true }, "family"), /The Parker family&#39;s year/);
  const empty = stack({ year: 2026, name: "Kid", mine: [], family: [], family_stack: false }, "mine");
  assert.match(empty, /See you in 2027/);
  assert.doesNotMatch(empty, /And all of us/);
});
