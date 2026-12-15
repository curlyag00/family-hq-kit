// CH-5: the jar, the rotation ring, the payday count-up, and the rule that a kid never sees another kid's money.
const test = require("node:test");
const assert = require("node:assert");
const V = require("../public/viz");
const { setup, client } = require("./helpers");
setup();
const { app } = require("../src/server");

test("jarLevel: empty is empty, a little is visible, a lot stays full", () => {
  assert.strictEqual(V.jarLevel(0), 0);
  assert.strictEqual(V.jarLevel(-5), 0);
  assert.strictEqual(V.jarLevel(100), 0.08, "$1 still shows a little");
  assert.strictEqual(V.jarLevel(1000), 0.5);
  assert.strictEqual(V.jarLevel(5000), 1);
  assert.strictEqual(V.jarLevel("junk"), 0);
});

test("paydayText", () => {
  assert.strictEqual(V.paydayText(0), "Payday is today");
  assert.strictEqual(V.paydayText(1), "Payday is tomorrow");
  assert.strictEqual(V.paydayText(5), "Payday in 5 days");
  assert.strictEqual(V.paydayText(-1), "");
  assert.strictEqual(V.paydayText(NaN), "");
});

test("jar and ring SVG carry a text alternative and escape names", () => {
  const jar = V.jarSvg(1337);
  assert.match(jar, /role="img"/);
  assert.match(jar, /Your jar holds \$13\.37, coming on Sunday\./);
  const ring = V.ringSvg([{ kid: "Zoe", state: "turn" }, { kid: "Max", state: "waits" }, { kid: "<b>Abby", state: "waits" }]);
  assert.match(ring, /Zoe can take it now\. .*wait/);
  assert.ok(!ring.includes("<b>"), "names are escaped");
  assert.strictEqual(V.ringSvg([]), "");
});

const c = client(app);
test.before(() => c.start());
test.after(() => c.stop());

test("a kid's board has the rotation and payday but never another kid's money", async () => {
  const alex = () => c.as("alex");
  // Lily earns an odd amount that is easy to spot: $13.37 approved.
  const chore = (await alex().post("/api/chores", { name: "Wash the car", pay_cents: 1337 })).body.id;
  const job = (await alex().post(`/api/chores/${chore}/post`)).body.id;
  assert.strictEqual((await c.as("lily").post(`/api/jobs/${job}/take`)).status, 200);
  assert.strictEqual((await c.as("lily").post(`/api/jobs/${job}/done`)).status, 200);
  assert.strictEqual((await alex().post(`/api/jobs/${job}/approve`)).status, 200);

  const zoe = (await c.as("zoe").get("/api/board")).body;
  assert.ok(zoe.payday && Number.isInteger(zoe.payday.days) && zoe.payday.days >= 0 && zoe.payday.days <= 6);
  assert.ok(Array.isArray(zoe.rotation) && zoe.rotation.length > 0);
  const wash = zoe.rotation.find((r) => r.name === "Wash the car");
  assert.deepStrictEqual(wash.kids.map((k) => k.kid).sort(), ["Lily", "Max", "Zoe"]);
  assert.strictEqual(wash.kids.find((k) => k.kid === "Lily").state, "waits", "Lily did it last, so she waits");
  assert.ok(!("balances" in zoe), "a kid gets only their own balance");
  assert.strictEqual(zoe.balance.owed_cents, 0);
  const text = JSON.stringify(zoe.rotation) + JSON.stringify(zoe.payday) + JSON.stringify(zoe.balance);
  assert.ok(!/1337|13\.37/.test(text), "no sign of Lily's money in Zoe's view");
  for (const r of zoe.rotation) for (const k of r.kids) assert.deepStrictEqual(Object.keys(k).sort(), ["kid", "state"], "names and a state only");

  const own = (await c.as("lily").get("/api/board")).body;
  assert.strictEqual(own.balance.owed_cents, 1337, "her own jar shows her own money");
});
