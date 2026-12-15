const test = require("node:test");
const assert = require("node:assert");
const A = require("../src/airquality");

test("poor air: a bad average or one very bad hour, never too little data", () => {
  assert.strictEqual(A.assess(Array(24).fill(60)), null);
  assert.deepStrictEqual(A.assess(Array(24).fill(110)), { avg: 110, worst: 110 });
  assert.deepStrictEqual(A.assess([...Array(23).fill(40), 160]), { avg: 45, worst: 160 });
  assert.strictEqual(A.assess([200, 200, 200]), null, "three readings say nothing");
  assert.strictEqual(A.assess(null), null);
  assert.strictEqual(A.assess([...Array(30).fill(300), ...Array(24).fill(20)]), null, "only the last 24 hours count");
});

test("the Today item is a standing suggestion, and nothing when the air is fine", () => {
  assert.deepStrictEqual(A.toItems(null, "2026-11-13"), []);
  const [i] = A.toItems({ avg: 120, worst: 180 }, "2026-11-13");
  assert.strictEqual(i.id, "air-quality-filter"); assert.strictEqual(i.standing, true); assert.match(i.detail, /AQI 120/); assert.match(i.detail, /Suggestion only/);
});

test("the feed reads only hours that have happened, keeps the last good copy 6 hours, and never throws", async () => {
  let t = Date.parse("2026-11-13T12:30:00Z"), fail = false;
  const times = Array.from({ length: 48 }, (_, i) => new Date(Date.parse("2026-11-12T00:00:00Z") + i * 3600e3).toISOString().slice(0, 16));
  const aqi = times.map((x) => (x <= "2026-11-13T12:00" ? 130 : 0));       // the future hours are 0 and must not drag the average down
  const f = A.createFeed({ lat: 30.123, lng: -97.456, now: () => t, fetchImpl: async (url) => {
    assert.match(url, /latitude=30\.12&longitude=-97\.46/);
    if (fail) throw new Error("offline");
    return { ok: true, json: async () => ({ hourly: { time: times, us_aqi: aqi } }) };
  } });
  assert.strictEqual(f.get(), null);
  assert.deepStrictEqual(await f.refresh(), { ok: true });
  assert.strictEqual(f.get().avg, 130);
  fail = true; assert.ok((await f.refresh()).error);
  t += 5 * 3600e3; assert.strictEqual(f.get().avg, 130);
  t += 2 * 3600e3; assert.strictEqual(f.get(), null);
});
