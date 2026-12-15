const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hubtiles-"));
process.env.TILE_PREFS_FILE = path.join(tmp, "data", "tile-prefs.json");     // before the hub loads its own instance
const { createTiles } = require("../src/tiles");
const { famArrange } = require(path.join(__dirname, "..", "..", "shared", "nav.js"));

const KNOWN = new Set(["house", "trips", "vehicles", "hottub"]);

test("saving keeps only apps this person may see, never hides the Hub, and is per person", () => {
  const t = createTiles({ file: path.join(tmp, "a.json") });
  const r = t.set("kid@x", { order: ["vehicles", "house", "deals", "../etc", "house", 5], hidden: ["hottub", "hub", "ledger", "trips"] }, new Set([...KNOWN, "hub"]));
  assert.deepStrictEqual([r.order, r.hidden], [["vehicles", "house"], ["hottub", "trips"]], "deals/ledger are not theirs, the Hub is never hidden, junk and repeats are gone");
  assert.deepStrictEqual(t.get("kid@x", KNOWN), { order: ["vehicles", "house"], hidden: ["hottub", "trips"] });
  assert.deepStrictEqual(t.get("mom@x", KNOWN), { order: [], hidden: [] }, "nobody else is affected");
  assert.deepStrictEqual(t.get("kid@x", new Set(["house"])), { order: ["house"], hidden: [] }, "an app they can no longer see is ignored on read");
  assert.strictEqual(t.set(null, { order: ["house"] }, KNOWN).status, 400, "no Access email, nothing saved");
  assert.deepStrictEqual(t.set("kid@x", { order: [], hidden: [] }, KNOWN).ok, true);
  assert.deepStrictEqual(t.get("kid@x", KNOWN), { order: [], hidden: [] }, "an empty arrangement removes the record");
  assert.ok(!("kid@x" in JSON.parse(fs.readFileSync(path.join(tmp, "a.json"), "utf8"))));
});

test("the top bar: order, hidden apps, the Hub pill first and the current page never hidden", () => {
  const list = ["hub", "house", "trips", "vehicles", "hottub", "deals"].map((k) => ["/" + k + "/", k, "x", "ice", "#fff", false, k]);
  const keys = (l) => l.map((a) => a[6]);
  assert.deepStrictEqual(keys(famArrange(list, null, "hub")), ["hub", "house", "trips", "vehicles", "hottub", "deals"], "no preference = the normal order");
  assert.deepStrictEqual(keys(famArrange(list, { order: ["vehicles", "trips"], hidden: ["house", "deals"] }, "hub")), ["hub", "vehicles", "trips", "hottub"], "ordered first, the rest in their normal order, hidden gone");
  assert.deepStrictEqual(keys(famArrange(list, { order: [], hidden: ["house"] }, "house")), ["hub", "house", "trips", "vehicles", "hottub", "deals"], "the page you are on stays");
  assert.deepStrictEqual(keys(famArrange(list, { order: ["deals", "hub"], hidden: ["hub"] }, "trips")).slice(0, 2), ["hub", "deals"], "the Hub is always first and never hidden");
});

let hub, base;
test.before(async () => {
  const apps = require("../src/apps");
  apps.length = 0;
  apps.push({ key: "house", name: "House", target: "http://127.0.0.1:1", private: false });
  apps.push({ key: "trips", name: "Trips", target: "http://127.0.0.1:1", private: false });
  apps.push({ key: "vault", name: "Vault", target: "http://127.0.0.1:1", private: true });
  const { app } = require("../src/server");
  hub = app.listen(0); await new Promise((r) => hub.once("listening", r));
  base = `http://127.0.0.1:${hub.address().port}`;
});
test.after(() => hub && hub.close());
const as = (email) => ({ "Cf-Access-Authenticated-User-Email": email });
const put = (email, body, headers = {}) => fetch(`${base}/_hub/tiles`, { method: "PUT", headers: { "Content-Type": "application/json", ...as(email), ...headers }, body: JSON.stringify(body) });

test("through the hub: save, read back, /_hub/me carries it, private apps cannot be named by a kid, a foreign page cannot save", async () => {
  const r = await put("kid@example.com", { order: ["trips", "house", "vault"], hidden: ["vault", "house"] });
  assert.strictEqual(r.status, 200);
  assert.deepStrictEqual(await r.json(), { ok: true, order: ["trips", "house"], hidden: ["house"] });
  const me = await (await fetch(`${base}/_hub/me`, { headers: as("kid@example.com") })).json();
  assert.deepStrictEqual(me.tiles, { order: ["trips", "house"], hidden: ["house"] });
  assert.strictEqual((await (await fetch(`${base}/_hub/tiles`, { headers: as("kid@example.com") })).json()).can_save, true);
  const alex = await put("alex@example.com", { order: ["vault"], hidden: ["tech"] });
  assert.deepStrictEqual((await alex.json()).order, ["vault"], "Alex may name the private app and the Tech page");
  assert.strictEqual((await put("kid@example.com", { order: ["house"] }, { Origin: "https://evil.example" })).status, 403);
  assert.strictEqual((await fetch(`${base}/_hub/tiles`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: "{}" })).status, 400, "no Access email");
  assert.strictEqual((await (await fetch(`${base}/_hub/tiles`)).json()).can_save, false);
  assert.deepStrictEqual((await (await fetch(`${base}/_hub/me`, { headers: as("other@example.com") })).json()).tiles.order.slice(0, 2), ["house", "trips"], "no saved order: the static A to Z default");
});

test("default order is static: Games, Picks, To-do, Ledger, then A to Z by top-bar name; a saved order, hidden apps and unseen apps are untouched", () => {
  const { withDefault } = require("../src/tiles");
  const known = new Set(["todo", "ledger", "recipes", "picks", "house", "aquarium", "chores", "games", "recomp", "tech", "hub"]);
  const none = { order: [], hidden: [] };
  const kid = { name: "Zoe", adults: false, private: false }, alex = { name: "Alex", adults: true, private: true };
  assert.deepStrictEqual(withDefault(none, alex, known).order, ["games", "picks", "todo", "ledger", "recomp", "chores", "aquarium", "house", "recipes", "tech"], "then Body, Chores, Fish, House, Recipes, Tech; Hub is never listed (nav.js puts it first)");
  assert.strictEqual(withDefault(none, alex, known).default_order, true);
  assert.deepStrictEqual(withDefault(none, kid, new Set(["todo", "chores", "games", "house"])).order, ["games", "todo", "chores", "house"], "kids get the same static order (no Picks or Ledger for them)");
  assert.deepStrictEqual(withDefault({ order: ["house"], hidden: ["games"] }, kid, known), { order: ["house"], hidden: ["games"] }, "their own Arrange always wins");
  assert.deepStrictEqual(withDefault({ order: [], hidden: ["games"] }, kid, known).hidden, ["games"], "hidden is never touched by the default");
  assert.deepStrictEqual(withDefault(none, kid, new Set()), none, "nothing to show, nothing added");
  assert.deepStrictEqual(withDefault(none, alex, known, ["house", "todo"]).order[0], "games", "what a person opens most no longer reorders anything");
});

test("HB-8: a tile sparkline is 2-30 finite numbers or nothing", () => {
  const { cleanSpark } = require("../src/tiles");
  assert.deepStrictEqual(cleanSpark([1, 2, 3.5]), [1, 2, 3.5]);
  for (const bad of [undefined, null, "1,2,3", [1], [], [1, "2"], [1, NaN], [1, Infinity], [1, null], new Array(31).fill(1), { length: 3 }]) assert.strictEqual(cleanSpark(bad), undefined, JSON.stringify(bad));
  assert.strictEqual(cleanSpark(new Array(30).fill(1)).length, 30);
});
