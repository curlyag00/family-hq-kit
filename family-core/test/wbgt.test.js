const test = require("node:test");
const assert = require("node:assert");
const w = require("../wbgt");

test("WBGT: sun raises it, wind lowers it, shade on a mild day is mild", () => {
  // 95 F (35 C), 40% RH, strong sun, light wind: a hot Texas August late morning -> high 80s F.
  const sun = w.wbgtF({ tC: 35, rh: 40, srWm2: 850, wsMs: 2 });
  assert.ok(sun > 86 && sun < 93, String(sun));
  const shade = w.wbgtF({ tC: 35, rh: 40, srWm2: 0, wsMs: 2 });
  assert.ok(sun - shade > 4, "the sun adds several degrees");
  assert.ok(w.wbgtF({ tC: 35, rh: 40, srWm2: 850, wsMs: 8 }) < sun, "wind cools");
  const mild = w.wbgtF({ tC: 15, rh: 50, srWm2: 0, wsMs: 3 });
  assert.ok(mild > 45 && mild < 60, String(mild));
  assert.strictEqual(w.wbgtF({ tC: NaN, rh: 40 }), null);
});

test("bands follow the UIL-style cut-offs", () => {
  assert.strictEqual(w.band(78).key, "ok");
  assert.strictEqual(w.band(84).key, "caution");
  assert.strictEqual(w.band(88).key, "high");
  assert.strictEqual(w.band(91).key, "extreme");
  assert.strictEqual(w.band(null), null);
});

test("compass", () => {
  assert.strictEqual(w.compass(0), "N");
  assert.strictEqual(w.compass(190), "S");
  assert.strictEqual(w.compass(225), "SW");
  assert.strictEqual(w.compass(359), "N");
  assert.strictEqual(w.compass(undefined), null);
});

test("hourly: picks forecast vs archive, shapes the answer, fails soft", async () => {
  const now = Date.parse("2026-11-27T18:00:00Z");
  let url = "";
  const body = { hourly: { time: ["2026-11-20T08:00", "2026-11-21T08:00"], temperature_2m: [10, 12], relative_humidity_2m: [60, 55], wind_speed_10m: [4, 5],
    wind_direction_10m: [180, 200], wind_gusts_10m: [8, 9], shortwave_radiation: [200, 300] } };
  const fake = async (u) => { url = u; return { ok: true, json: async () => body }; };
  const h = await w.hourly({ lat: 32.9, lon: -97.25, from: "2026-11-20", to: "2026-11-20", fetchImpl: fake, now });
  assert.match(url, /^https:\/\/api\.open-meteo\.com\/v1\/forecast\?.*past_days=9/);
  assert.strictEqual(h.length, 1);
  assert.deepStrictEqual(Object.keys(h[0]).sort(), ["gustMph", "rh", "tF", "time", "wbgtF", "windDir", "windMph"]);
  assert.strictEqual(h[0].tF, 50);
  await w.hourly({ lat: 32.9, lon: -97.25, from: "2026-01-10", to: "2026-01-10", fetchImpl: fake, now });
  assert.match(url, /^https:\/\/archive-api\.open-meteo\.com\/v1\/archive\?.*start_date=2026-01-10/);
  assert.deepStrictEqual(await w.hourly({ lat: 1, lon: 1, from: "2026-11-20", to: "2026-11-20", fetchImpl: async () => { throw new Error("down"); }, now }), []);
});
