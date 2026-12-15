// The sky at five (family-core/sky.js): fixed dates, a fixture orbit, fake fetches. Never touches the network.
const test = require("node:test");
const assert = require("node:assert");
const sky = require("../sky");

const HOME = { lat: 32.934, lng: -97.229 };
// A space-station-like orbit (epoch 2026-12-13 12:00 UTC). Its morning pass on Mon 2026-12-14 was checked against satellite.js (full SGP4):
// highest at 11:44:31 UTC (5:44 Chicago), 15.3 degrees up, azimuth 32 (north-east).
const TLE = [
  "ISS (ZARYA)",
  "1 25544U 98067A   26347.50000000  .00016717  00000-0  30202-3 0  9999",
  "2 25544  51.6416  37.5000 0004210 304.8132  55.2457 15.49801734490012",
].join("\n");

test("Geminids 2026-12-14 named; a day either side counts, two days does not", () => {
  assert.strictEqual(sky.showerNear("2026-12-14").name, "Geminid");
  assert.strictEqual(sky.showerNear("2026-12-13").name, "Geminid");
  assert.strictEqual(sky.showerNear("2026-12-15").name, "Geminid");
  assert.strictEqual(sky.showerNear("2026-12-11"), null);
  assert.strictEqual(sky.showerNear("2027-08-13").name, "Perseid");
  assert.strictEqual(sky.showerNear("2026-12-31"), null);
  assert.strictEqual(sky.showerNear("2027-01-04").name, "Quadrantid", "the year turns over");
});

test("a known space-station pass from the fixture orbit", () => {
  const tle = sky.parseTle(TLE);
  assert.ok(tle);
  const passes = sky.issPasses(tle, sky.localMs("2026-12-14", 4, 45), sky.localMs("2026-12-14", 6, 15), HOME.lat, HOME.lng);
  assert.strictEqual(passes.length, 1);
  const p = passes[0];
  assert.ok(Math.abs(p.peak - Date.parse("2026-12-14T11:44:31Z")) <= 60e3, new Date(p.peak).toISOString());
  assert.ok(p.max_alt >= 13 && p.max_alt <= 18, String(p.max_alt));
  assert.ok(p.az >= 20 && p.az <= 45, String(p.az));
  const items = sky.skyItems("2026-12-14", { ...HOME, tle });
  assert.strictEqual(items[0].kind, "station");
  assert.strictEqual(items[0].text, "the space station crosses low in the NE at 5:44");
  // The same orbit the next evening (no pass in the window that night is fine); a broken orbit is no orbit.
  assert.strictEqual(sky.parseTle("1 nonsense\n2 nonsense"), null);
});

test("planet and moon pick", () => {
  // 2026-12-14 05:00: Venus (about -4.6) low in the south-east beats Jupiter high in the south; the moon (a young crescent) has set.
  const five = sky.localMs("2026-12-14", 5, 0);
  const ps = sky.planets(five, HOME.lat, HOME.lng);
  assert.strictEqual(ps[0].name, "Venus");
  assert.ok(ps[0].mag < -4 && ps[0].alt > 8 && ps[0].az > 100 && ps[0].az < 130);
  assert.ok(ps.find((p) => p.name === "Jupiter").alt > 60);
  assert.ok(sky.moon(five, HOME.lat, HOME.lng).alt < 0);
  const items = sky.skyItems("2026-12-14", HOME);
  assert.deepStrictEqual(items.map((i) => i.kind), ["meteors", "planet"]);
  assert.strictEqual(items[1].text, "Venus is the bright one low in the southeast");
  // 2027-06-08 05:00: Venus is below the horizon, so the brightest planet that is up (Saturn) is named.
  assert.strictEqual(sky.skyItems("2027-06-08", HOME).find((i) => i.kind === "planet").name, "Saturn");
  // A morning with the moon up: it gets its words (phase, height, direction).
  const withMoon = ["2027-01-28", "2027-01-29", "2027-01-30", "2027-02-01"].map((d) => sky.skyItems(d, HOME).find((i) => i.kind === "moon")).find(Boolean);
  assert.ok(withMoon && /moon .*in the (north|south|east|west)/.test(withMoon.text), JSON.stringify(withMoon));
});

test("at most two sky items, in order of interest", () => {
  const tle = sky.parseTle(TLE);
  const items = sky.skyItems("2026-12-14", { ...HOME, tle });
  assert.deepStrictEqual(items.map((i) => i.kind).slice(0, 3), ["station", "meteors", "planet"]);
  const line = sky.compose({ lead: "Tomorrow at 5", temp_f: 34, items });
  assert.strictEqual(line, "Tomorrow at 5: 34 F, the space station crosses low in the NE at 5:44, the Geminid meteor shower is at its peak.");
  assert.strictEqual(sky.compose({ lead: "Tomorrow at 5", items: [] }), "Tomorrow at 5: Camp Gladiator.", "nothing known still makes a line");
});

test("the line only shows 18:00 to 06:00 before a Camp Gladiator day", () => {
  const CG = [0, 1, 3];   // Mon, Tue, Thu
  const at = (iso) => Date.parse(iso);
  // Sunday 2026-12-13 (CST = UTC-6)
  assert.strictEqual(sky.windowFor(at("2026-12-13T23:59:00Z"), CG), null, "17:59 Sunday: not yet");
  assert.deepStrictEqual(sky.windowFor(at("2026-12-14T00:00:00Z"), CG), { date: "2026-12-14", lead: "Tomorrow at 5", shown_on: "2026-12-13" });
  assert.deepStrictEqual(sky.windowFor(at("2026-12-14T11:59:00Z"), CG), { date: "2026-12-14", lead: "This morning at 5", shown_on: "2026-12-14" });
  assert.strictEqual(sky.windowFor(at("2026-12-14T12:00:00Z"), CG), null, "06:00 Monday: gone");
  assert.strictEqual(sky.windowFor(at("2026-12-16T01:00:00Z"), CG), null, "Tuesday evening: Wednesday is not a CG day");
  assert.strictEqual(sky.windowFor(at("2026-12-16T09:00:00Z"), CG), null, "Wednesday 03:00: not a CG day");
  assert.strictEqual(sky.windowFor(at("2026-12-17T01:00:00Z"), CG).date, "2026-12-17", "Wednesday evening: Thursday is");
  assert.strictEqual(sky.windowFor(at("2026-12-14T00:00:00Z"), []), null, "no CG days, no line");
  // Summer time (CDT = UTC-5): Sunday 2027-06-06 18:00 local is 23:00 UTC.
  assert.strictEqual(sky.windowFor(at("2027-06-06T22:59:00Z"), CG), null);
  assert.strictEqual(sky.windowFor(at("2027-06-06T23:00:00Z"), CG).date, "2027-06-07");
});

// A fake network: the orbit and the 05:00 temperature, or failures.
function fakeFetch({ orbit = "ok", temp = "ok" } = {}) {
  const calls = [];
  const fn = async (url) => {
    calls.push(String(url));
    const reply = (status, text) => ({ ok: status < 400, status, text: async () => text });
    if (String(url).startsWith(sky.TLE_URL)) {
      if (orbit === "throw") throw new Error("offline");
      return orbit === "ok" ? reply(200, TLE) : reply(503, "");
    }
    if (temp === "throw") throw new Error("offline");
    if (temp !== "ok") return reply(500, "");
    const time = Array.from({ length: 24 }, (_, h) => `2026-12-14T${String(h).padStart(2, "0")}:00`);
    return reply(200, JSON.stringify({ hourly: { time, temperature_2m: time.map((_, h) => (h === 5 ? 33.6 : 50)) } }));
  };
  fn.calls = calls;
  return fn;
}

test("the service: temperature and pass when the network answers; a failure drops only that item", async () => {
  const sunday7pm = () => Date.parse("2026-12-14T01:00:00Z");
  const good = sky.create({ fetchImpl: fakeFetch(), now: sunday7pm, home: HOME });
  const l = await good.line({ cgDays: [0, 1, 3] });
  assert.strictEqual(l.text, "Tomorrow at 5: 34 F, the space station crosses low in the NE at 5:44, the Geminid meteor shower is at its peak.");
  assert.strictEqual(l.items.length, 2);

  const noOrbit = sky.create({ fetchImpl: fakeFetch({ orbit: "throw" }), now: sunday7pm, home: HOME });
  assert.strictEqual((await noOrbit.line({ cgDays: [0, 1, 3] })).text, "Tomorrow at 5: 34 F, the Geminid meteor shower is at its peak, Venus is the bright one low in the southeast.");

  const noTemp = sky.create({ fetchImpl: fakeFetch({ temp: "500" }), now: sunday7pm, home: HOME });
  assert.strictEqual((await noTemp.line({ cgDays: [0, 1, 3] })).text, "Tomorrow at 5: the space station crosses low in the NE at 5:44, the Geminid meteor shower is at its peak.");

  const nothing = sky.create({ fetchImpl: fakeFetch({ orbit: "throw", temp: "throw" }), now: sunday7pm, home: HOME });
  const n = await nothing.line({ cgDays: [0, 1, 3] });
  assert.ok(n && n.text.startsWith("Tomorrow at 5: the Geminid"), n && n.text);

  const noon = sky.create({ fetchImpl: fakeFetch(), now: () => Date.parse("2026-12-13T18:00:00Z"), home: HOME });
  assert.strictEqual(await noon.line({ cgDays: [0, 1, 3] }), null, "outside the window: no line, no fetch");
});

test("the orbit is fetched at most once a day; a failure is not retried for 15 minutes", async () => {
  let t = Date.parse("2026-12-14T01:00:00Z");
  const f = fakeFetch();
  const s = sky.create({ fetchImpl: f, now: () => t, home: HOME });
  await s.line({ cgDays: [0] });
  t += 3600e3;
  await s.line({ cgDays: [0] });
  assert.strictEqual(f.calls.filter((u) => u.startsWith(sky.TLE_URL)).length, 1);
  const bad = fakeFetch({ orbit: "503" });
  const s2 = sky.create({ fetchImpl: bad, now: () => t, home: HOME });
  await s2.line({ cgDays: [0] });
  await s2.line({ cgDays: [0] });
  assert.strictEqual(bad.calls.filter((u) => u.startsWith(sky.TLE_URL)).length, 1);
});

test("SKY_FETCH=off never touches the network", async () => {
  const f = fakeFetch();
  process.env.SKY_FETCH = "off";
  try {
    const s = sky.create({ fetchImpl: f, now: () => Date.parse("2026-12-14T01:00:00Z"), home: HOME });
    assert.ok((await s.line({ cgDays: [0] })).text.startsWith("Tomorrow at 5: the Geminid"));
    assert.strictEqual(f.calls.length, 0);
  } finally { delete process.env.SKY_FETCH; }
});
