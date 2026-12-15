// HS2-7: severe-storm warnings at the house -> a Today suggestion. Pure filter and items, no network.
const test = require("node:test");
const assert = require("node:assert");
const { stormAlerts, toItems, createStormFeed } = require("../src/storms");

const NOW = Date.parse("2026-11-13T18:00:00Z");
const F = (p) => ({ properties: { status: "Actual", messageType: "Alert", ends: "2026-11-13T20:00:00Z", areaDesc: "Tarrant", ...p } });

test("a tornado warning and a thunderstorm warning that mentions hail count; watches, plain thunderstorm warnings, tests, cancels and ended ones do not", () => {
  const out = stormAlerts([
    F({ id: "a", event: "Tornado Warning", headline: "Tornado Warning" }),
    F({ id: "b", event: "Severe Thunderstorm Warning", description: "Damaging winds and quarter size hail." }),
    F({ id: "c", event: "Severe Thunderstorm Warning", description: "Damaging winds." }),
    F({ id: "d", event: "Tornado Watch" }),
    F({ id: "e", event: "Tornado Warning", status: "Test" }),
    F({ id: "f", event: "Tornado Warning", messageType: "Cancel" }),
    F({ id: "g", event: "Tornado Warning", ends: "2026-11-13T17:00:00Z" }),
    F({ id: "h", event: "Flash Flood Warning" }),
  ], NOW);
  assert.deepStrictEqual(out.map((a) => [a.id, a.tornado, a.hail]), [["a", true, false], ["b", false, true]]);
});

test("the Today items say what to do after the storm, and a tornado says shelter first", () => {
  const items = toItems(stormAlerts([F({ id: "x1", event: "Tornado Warning" }), F({ id: "x2", event: "Severe Thunderstorm Warning", headline: "hail up to golf ball" })], NOW), "2026-11-13");
  assert.strictEqual(items[0].title, "Tornado warning for the house");
  assert.match(items[0].detail, /^Take shelter first\./);
  assert.strictEqual(items[1].title, "Severe storm warning with hail");
  assert.match(items[1].detail, /photograph any damage/);
  assert.ok(items.every((i) => i.tone === "bad" && i.standing && i.due === "2026-11-13" && /^storm-/.test(i.id)));
});

test("the feed serves what it last read, nothing when it is old, and never throws", async () => {
  let t = NOW, fail = false;
  const feed = createStormFeed({ point: { lat: 1, lng: 2 }, now: () => t, fetchImpl: async () => { if (fail) throw new Error("down"); return { ok: true, json: async () => ({ features: [F({ id: "q", event: "Tornado Warning" })] }) }; } });
  assert.deepStrictEqual(feed.get(), [], "nothing before the first read");
  assert.deepStrictEqual(await feed.refresh(), { ok: true });
  assert.strictEqual(feed.get().length, 1);
  fail = true; assert.ok((await feed.refresh()).error); assert.strictEqual(feed.get().length, 1, "keeps the last good copy");
  t += 4 * 3600e3; assert.deepStrictEqual(feed.get(), [], "but not for ever");
});

// I2-7 (house half): winter and heat warnings
test("winter storm, ice storm, blizzard and extreme heat warnings count (warnings only); advice is specific and amber", () => {
  const out = stormAlerts([
    F({ id: "w1", event: "Winter Storm Warning" }), F({ id: "w2", event: "Ice Storm Warning" }), F({ id: "w3", event: "Blizzard Warning" }),
    F({ id: "h1", event: "Excessive Heat Warning" }), F({ id: "h2", event: "Extreme Heat Warning" }),
    F({ id: "n1", event: "Winter Storm Watch" }), F({ id: "n2", event: "Heat Advisory" }), F({ id: "n3", event: "Winter Weather Advisory" }),
    F({ id: "n4", event: "Extreme Heat Warning", ends: "2026-11-13T17:00:00Z" }),
  ], NOW);
  assert.deepStrictEqual(out.map((a) => a.id), ["w1", "w2", "w3", "h1", "h2"]);
  const items = toItems(out, "2026-11-13");
  assert.strictEqual(items[0].title, "Winter Storm Warning for the house");
  assert.match(items[0].detail, /main water shut-off/);
  assert.doesNotMatch(items[0].detail, /drip|hose bib/, "Alex, 2026-12-12: no faucet dripping or hose-bib tips");
  assert.match(items[3].detail, /HVAC filter/);
  assert.ok(items.every((i) => i.tone === "warn" && i.standing));
});
