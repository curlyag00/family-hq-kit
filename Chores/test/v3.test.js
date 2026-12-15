// Visual polish v3 (2026-12-05): the kid page's chore tiles and headline card (public/viz.js).
const test = require("node:test");
const assert = require("node:assert");
const V = require("../public/viz");

const j = (id, you, name = "Job " + id) => ({ id, you, name, pay_cents: 300 });

test("kidTiles: held first, then your turn, checking, passed, waiting; a sibling's job is not a tile", () => {
  const t = V.kidTiles([j(1, "passed"), j(2, "waits"), j(3, "taken"), j(4, "waiting_approval"), j(5, "can_take"), j(6, "holding")]);
  assert.deepStrictEqual(t.map((x) => x.job.id), [6, 5, 4, 1, 2]);
  assert.deepStrictEqual(t.map((x) => x.pill.cls), ["todo", "warn", "good", "quiet", "quiet"]);
  assert.strictEqual(t[4].kind, "waits");
});

test("kidNext: the first held job, else the first one that is their turn, else nothing", () => {
  assert.strictEqual(V.kidNext([j(1, "can_take"), j(2, "holding")]).job.id, 2);
  assert.strictEqual(V.kidNext([j(1, "passed"), j(2, "can_take")]).job.id, 2);
  assert.strictEqual(V.kidNext([j(1, "passed"), j(2, "waiting_approval")]), null);
  assert.strictEqual(V.kidNext(undefined), null);
});

test("choreIcon: from words in the name, a star otherwise", () => {
  assert.strictEqual(V.choreIcon("Mow front"), "🌱");
  assert.strictEqual(V.choreIcon("Edging and weed-eating"), "✂️");
  assert.strictEqual(V.choreIcon("Vacuum the cars"), "🚗");
  assert.strictEqual(V.choreIcon("Aquarium water change"), "🐠");
  assert.strictEqual(V.choreIcon("Hot tub water test"), "♨️");
  assert.strictEqual(V.choreIcon("Clean the patio"), "🧹");
  assert.strictEqual(V.choreIcon("Something new"), "⭐");
});

test("choreColor: a design token, the same for the same name", () => {
  assert.match(V.choreColor("Mow front"), /^var\(--[a-z]+\)$/);
  assert.strictEqual(V.choreColor("Mow front"), V.choreColor("Mow front"));
});
