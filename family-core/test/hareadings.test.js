// I2-10: the Home Assistant readings reader (Smart Home's 127.0.0.1 route), against a mock fetch.
const test = require("node:test");
const assert = require("node:assert");
const { make, view } = require("../hareadings");

const NOW = Date.parse("2026-12-02T20:00:00Z");
const feed = (readings, status = 200) => async (url) => {
  feed.urls.push(url);
  return { ok: status === 200, status, json: async () => ({ received_at: "x", age_minutes: 0, readings }) };
};
feed.urls = [];

test("reads a current value with its age, from Smart Home's local route", async () => {
  const r = make({ keys: { hottub_temp_f: { max_age_min: 180 } }, url: "http://127.0.0.1:1",
    fetch: feed([{ key: "hottub_temp_f", value: 101.5, unit: "°F", at: "2026-12-02T19:50:00Z" }, { key: "other", value: 5 }]) });
  assert.strictEqual(await r.refresh(), true);
  assert.strictEqual(feed.urls.at(-1), "http://127.0.0.1:1/api/readings");
  assert.deepStrictEqual(r.get("hottub_temp_f", NOW), { key: "hottub_temp_f", value: 101.5, unit: "°F", at: "2026-12-02T19:50:00.000Z", age_minutes: 10, stale: false, state: "current" });
  assert.throws(() => r.get("other"), /unknown key/, "only the keys the app asked for");
});

test("no reading yet: before any fetch, Smart Home down, the key missing, or a null value", async () => {
  const keys = { aquarium_temp_f: { max_age_min: 180 } };
  const none = { key: "aquarium_temp_f", value: null, unit: null, at: null, age_minutes: null, stale: false, state: "none" };
  assert.deepStrictEqual(make({ keys, fetch: feed([]) }).get("aquarium_temp_f", NOW), none);
  const down = make({ keys, fetch: async () => { throw new Error("ECONNREFUSED"); } });
  assert.strictEqual(await down.refresh(), false);
  assert.deepStrictEqual(down.get("aquarium_temp_f", NOW), none);
  assert.match(down.health().error, /ECONNREFUSED/);
  const r500 = make({ keys, fetch: feed([], 500) });
  assert.strictEqual(await r500.refresh(), false);
  const nul = make({ keys, fetch: feed([{ key: "aquarium_temp_f", value: null, unit: "°F", at: null }]) });
  await nul.refresh();
  assert.strictEqual(nul.get("aquarium_temp_f", NOW).state, "none");
  assert.strictEqual(nul.get("aquarium_temp_f", NOW).unit, "°F");
});

test("stale: an old reading, a reading with no time, and a last good value kept when the sensor drops out", async () => {
  let readings = [{ key: "wrangler_charge_pct", value: 74, unit: "%", at: "2026-12-02T19:00:00Z" }];
  const r = make({ keys: { wrangler_charge_pct: { max_age_min: 30 } }, fetch: async () => ({ ok: true, json: async () => ({ readings }) }) });
  await r.refresh();
  const v = r.get("wrangler_charge_pct", NOW);
  assert.deepStrictEqual([v.value, v.age_minutes, v.stale, v.state], [74, 60, true, "stale"]);
  readings = [{ key: "wrangler_charge_pct", value: null, unit: "%", at: null }];
  await r.refresh();
  assert.strictEqual(r.get("wrangler_charge_pct", NOW).value, 74, "unavailable now: the last real value stays, and keeps ageing");
  assert.strictEqual(r.get("wrangler_charge_pct", NOW + 3600e3).age_minutes, 120);
  assert.deepStrictEqual(view("k", { value: 3, unit: "%", at: null }, 30, NOW).state, "stale", "no time = never shown as current");
});

test("set-up mistakes throw", () => {
  assert.throws(() => make({}), /keys required/);
  assert.throws(() => make({ keys: { a: {} } }), /max_age_min/);
});
