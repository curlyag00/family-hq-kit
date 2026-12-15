const test = require("node:test");
const assert = require("node:assert");
const W = require("../weather");

const ok = (body) => ({ ok: true, status: 200, json: async () => body });
const bad = (status) => ({ ok: false, status, json: async () => ({}) });
const NOW = Date.parse("2026-11-05T12:00:00Z");
const feat = (event, over = {}) => ({ properties: { id: event + (over.id || ""), event, status: "Actual", messageType: "Alert", severity: "Severe", ends: "2026-11-05T18:00:00Z", headline: event + " for Tarrant", areaDesc: "Tarrant", ...over } });

test("userAgent names the app and the family site, never a person", () => {
  assert.match(W.userAgent("House"), /^House \(family apps; apps\.family\.example\)$/);
});

test("levelOf: only the six tornado / severe thunderstorm / flash flood watches and warnings", () => {
  assert.strictEqual(W.levelOf("Tornado Warning"), "warning");
  assert.strictEqual(W.levelOf("Severe Thunderstorm Watch"), "watch");
  assert.strictEqual(W.levelOf("Flash Flood Warning"), "warning");
  for (const e of ["Winter Storm Warning", "Tornado Emergency", "Flash Flood Statement", "Special Weather Statement", "", null]) assert.strictEqual(W.levelOf(e), null, String(e));
});

test("filterSevere drops tests, cancels, non-severe, ended; warnings first then soonest; dedupe and limit", () => {
  const f = [
    feat("Tornado Watch", { ends: "2026-11-05T20:00:00Z" }),
    feat("Tornado Warning", { id: "a", ends: "2026-11-05T15:00:00Z" }),
    feat("Tornado Warning", { id: "b", ends: "2026-11-05T13:00:00Z" }),
    feat("Flash Flood Warning", { status: "Test" }),
    feat("Flash Flood Warning", { messageType: "Cancel" }),
    feat("Flash Flood Watch", { severity: "Moderate" }),
    feat("Severe Thunderstorm Warning", { ends: "2026-11-05T11:00:00Z" }),     // already over
    feat("Winter Storm Warning"),
  ];
  const all = W.filterSevere(f, NOW);
  assert.deepStrictEqual(all.map((a) => a.id), ["b", "a", "Tornado Watch"]);
  assert.strictEqual(all[0].level, "warning");
  assert.strictEqual(all[0].ends, "2026-11-05T13:00:00.000Z");
  assert.strictEqual(all[0].until, Date.parse("2026-11-05T13:00:00Z"));
  assert.deepStrictEqual(W.filterSevere(f, NOW, { dedupe: true }).map((a) => a.event), ["Tornado Warning", "Tornado Watch"]);
  assert.strictEqual(W.filterSevere(f, NOW, { limit: 1 }).length, 1);
  assert.deepStrictEqual(W.filterSevere(null, NOW), []);
  const noEnd = W.filterSevere([feat("Tornado Watch", { ends: null, expires: null })], NOW);
  assert.strictEqual(noEnd[0].ends, null);
});

test("fetchAlertFeatures asks for the point with a UA, throws on a bad answer", async () => {
  let seen;
  const f = await W.fetchAlertFeatures({ lat: 32.934, lng: -97.229 }, { ua: "T/1", fetchImpl: async (u, o) => { seen = { u, o }; return ok({ features: [feat("Tornado Watch")] }); } });
  assert.strictEqual(f.length, 1);
  assert.strictEqual(seen.u, "https://api.weather.gov/alerts/active?point=32.9340,-97.2290");
  assert.strictEqual(seen.o.headers["User-Agent"], "T/1");
  await assert.rejects(W.fetchAlertFeatures({ lat: 1, lng: 2 }, { fetchImpl: async () => bad(503) }), /NWS 503/);
  await assert.rejects(W.fetchAlertFeatures({ lat: 1, lng: 2 }, { fetchImpl: async () => ok({}) }), /no alert list/);
});

test("createAlertsFeed keeps the last good answer, re-checks expiry on read, and drops it after the TTL", async () => {
  let t = NOW, mode = "ok";
  const feed = W.createAlertsFeed({ point: { lat: 32.9, lng: -97.2 }, now: () => t, ttlMs: 3600e3, fetchImpl: async () => (mode === "ok" ? ok({ features: [feat("Tornado Warning", { ends: "2026-11-05T12:30:00Z" })] }) : bad(500)) });
  assert.deepStrictEqual(feed.get(), []);                       // nothing fetched yet
  assert.deepStrictEqual(await feed.refresh(), { ok: true });
  assert.strictEqual(feed.get().length, 1);
  mode = "down";
  assert.match((await feed.refresh()).error, /NWS 500/);
  assert.strictEqual(feed.status().ok, false);
  assert.strictEqual(feed.get().length, 1, "last good kept while the source is down");
  t = NOW + 31 * 60e3;
  assert.strictEqual(feed.get().length, 0, "expiry re-checked on every read");
  t = NOW + 2 * 3600e3;
  assert.strictEqual(feed.status().fresh, false);
});

const periods = (list) => list.map((p, i) => ({ startTime: new Date(NOW + i * 12 * 3600e3).toISOString(), endTime: new Date(NOW + (i + 1) * 12 * 3600e3).toISOString(), temperatureUnit: "F", ...p }));

test("analyseWindow: a freeze in the next 48 h and heavy rain, nothing outside the window", () => {
  const r = W.analyseWindow(periods([{ temperature: 45 }, { temperature: 31, name: "Tonight" }, { temperature: 20 }, { temperature: 50 }, { temperature: 10 }]), NOW);
  assert.strictEqual(r.freeze.low, 20 < 31 ? 20 : 31);         // lowest inside 48 h wins; the 5th period (60 h out) is ignored
  assert.strictEqual(analyseNoFreeze(), null);
  const wet = W.analyseWindow(periods([{ temperature: 55, probabilityOfPrecipitation: { value: 80 }, shortForecast: "Showers" }]), NOW);
  assert.strictEqual(wet.rain.pop, 80);
  const dry = W.analyseWindow(periods([{ temperature: 55, probabilityOfPrecipitation: { value: 80 }, shortForecast: "Sunny" }]), NOW);
  assert.strictEqual(dry.rain, null);
  const heavy = W.analyseWindow(periods([{ temperature: 55, probabilityOfPrecipitation: { value: 30 }, shortForecast: "Rain", detailedForecast: "Heavy rain likely." }]), NOW);
  assert.strictEqual(heavy.rain.heavy, true);
  const c = W.analyseWindow(periods([{ temperature: -1, temperatureUnit: "C" }]), NOW);
  assert.strictEqual(c.freeze.low, 30);
  function analyseNoFreeze() { return W.analyseWindow(periods([{ temperature: 40 }, { temperature: 41 }]), NOW).freeze; }
});

test("createForecastWatch: grid looked up once, last good dropped after the good-for time, freeze that has passed not reported", async () => {
  let t = NOW, calls = [], fail = false;
  const fetchImpl = async (u) => {
    calls.push(u);
    if (fail) return bad(500);
    if (u.includes("/points/")) return ok({ properties: { forecast: "https://api.weather.gov/gridpoints/FWD/1,1/forecast" } });
    return ok({ properties: { periods: periods([{ temperature: 28, name: "Tonight" }]) } });
  };
  const w = W.createForecastWatch({ lat: 32.934, lon: -97.229, ua: "H/1", fetchImpl, now: () => t, goodForMs: 24 * 3600e3 });
  assert.strictEqual(w.current(), null);
  const first = await w.refresh();
  assert.strictEqual(first.freeze.low, 28);
  await w.refresh();
  assert.strictEqual(calls.filter((u) => u.includes("/points/")).length, 1);
  assert.ok(calls[0].includes("/points/32.9340,-97.2290"));
  assert.strictEqual(w.current().freeze.low, 28);
  t = NOW + 13 * 3600e3 + 1;                                     // the freeze period began at NOW; 12 h grace has passed
  assert.strictEqual(w.current().freeze, null);
  fail = true;
  t = NOW + 25 * 3600e3;
  assert.match((await w.refresh()).error, /NWS 500/);
  assert.strictEqual(w.current(), null, "after the good-for time of failed refreshes the old answer is gone");
});

test("createOpenMeteo: forecast map, 15-day window, cache, 5-minute park after a failure", async () => {
  let n = 0, t = 1000, mode = "ok";
  const f = async (u) => {
    n++;
    if (mode === "down") return bad(500);
    if (u.includes("geocoding")) return ok({ results: String(u).includes("Nowhere") ? [] : [{ latitude: 35.6, longitude: -82.5 }] });
    if (u.includes("climate-api")) return ok({ daily: { time: ["2027-03-01", "2027-03-02"], temperature_2m_max: [60.14, 61], temperature_2m_min: [40, null], precipitation_sum: [1.26, 0] } });
    return ok({ daily: { time: ["2026-11-06", "2026-11-07"], temperature_2m_max: [60.4, 70], temperature_2m_min: [40, 41], precipitation_probability_max: [10, 90] } });
  };
  const om = W.createOpenMeteo({ fetchImpl: f, now: () => t });
  const days = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000);
  const m = await om.forecast({ place: "Asheville, NC" }, ["2026-11-06", "2026-11-07", "2027-03-01"], "2026-11-05", days);
  assert.strictEqual(m.size, 2);
  assert.deepStrictEqual(m.get("2026-11-06"), { hi: 60, lo: 40, rain: 10 });
  const before = n;
  await om.forecast({ place: "Asheville, NC" }, ["2026-11-06", "2026-11-07"], "2026-11-05", days);
  assert.ok(n - before <= 0 || n - before === 0, "second identical ask is cached");
  assert.strictEqual((await om.forecast({ place: "Nowhere" }, ["2026-11-06"], "2026-11-05", days)).size, 0);
  const rows = await om.climate({ lat: 35.6, lng: -82.5 }, ["2027-03-01", "2027-03-02"]);
  assert.deepStrictEqual(rows, [{ date: "2027-03-01", hi: 60.1, lo: 40, mm: 1.3 }, { date: "2027-03-02", hi: 61, lo: null, mm: 0 }]);
  om.reset();
  mode = "down";
  assert.strictEqual((await om.forecast({ lat: 1, lng: 2 }, ["2026-11-06"], "2026-11-05", days)).size, 0);
  const calls = n;
  assert.strictEqual((await om.forecast({ lat: 1, lng: 2 }, ["2026-11-06"], "2026-11-05", days)).size, 0);
  assert.strictEqual(n, calls, "parked: no new request for 5 minutes");
  t += 6 * 60e3; mode = "ok";
  assert.strictEqual((await om.forecast({ lat: 1, lng: 2 }, ["2026-11-06", "2026-11-07"], "2026-11-05", days)).size, 2);
  assert.strictEqual(await om.locate({ place: "x" }), null);
});
