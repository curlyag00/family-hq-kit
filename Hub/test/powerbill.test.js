/* "Every app's electric bill": sampling rules, the share split and the monthly rollup on fixture samples. */
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hubpower-"));
process.env.HEALTH_FILE = path.join(tmp, "health.json");
process.env.MEDIA_FILE = path.join(tmp, "media.json");
process.env.CALENDAR_KEY_FILE = path.join(tmp, "no-key.json");
process.env.INBOX_DIR = path.join(tmp, "inbox");
const P = require("../src/powerbill");
const people = require("../../access/people");
const PRIVATE_EMAIL = people.emails("private")[0];

const at = (min) => new Date(Date.parse("2026-12-05T12:00:00Z") + min * 60000).toISOString();
const S = (min, cpu_pct, cpu, extra = {}) => ({ at: at(min), interval_s: 600, cpu_pct, cpu, io: {}, ...extra });

test("estimate: a straight line from idle to full load, clamped", () => {
  assert.strictEqual(P.estimateW(0), 20);
  assert.strictEqual(P.estimateW(100), 65);
  assert.strictEqual(P.estimateW(50), 42.5);
  assert.strictEqual(P.estimateW(400), 65);
  assert.strictEqual(P.estimateW("x"), 20);
});

test("share split: cost follows each group's share of the CPU time, and the parts add up to the whole", () => {
  const r = P.rollup([S(0, 50, { Plex: 30, PicksSports: 10 })], { month: "2026-12", centsPerKwh: 10 });
  const kwh = (42.5 * 600) / 3600 / 1000;
  assert.strictEqual(r.samples, 1);
  assert.ok(Math.abs(r.kwh - Math.round(kwh * 100) / 100) < 1e-9);
  const plex = r.rows.find((x) => x.name === "Plex"), picks = r.rows.find((x) => x.name === "PicksSports");
  assert.ok(Math.abs(plex.kwh - kwh * 0.75) < 1e-4 && Math.abs(picks.kwh - kwh * 0.25) < 1e-4);
  assert.ok(Math.abs(r.rows.reduce((a, x) => a + x.kwh, 0) - kwh) < 1e-3);
  assert.strictEqual(r.estimated, true);
});

test("a missed or gapped sample is skipped, never counted as zero", () => {
  const r = P.rollup([
    S(0, 20, { A: 5 }),
    S(10, 90, {}, { gap: true }),                     // after a gap: no numbers
    S(20, 20, { A: 5 }, { interval_s: 7200 }),        // far too long since the last run
    { at: "garbage" }, null,
    S(30, 20, { A: 5 }),
  ], { month: "2026-12", centsPerKwh: 10 });
  assert.strictEqual(r.samples, 2);
  assert.strictEqual(r.skipped, 4);
  assert.strictEqual(r.watts.avg, P.estimateW(20));   // the average ignores the skipped ones
});

test("idle sample with no measurable CPU goes to Everything else", () => {
  const r = P.rollup([S(0, 0, {})], { month: "2026-12", centsPerKwh: 10 });
  assert.deepStrictEqual(r.rows.map((x) => x.name), [P.OTHER]);
});

test("top 10 plus Everything else; the overnight runner is always its own line", () => {
  const cpu = { [P.RUNNER]: 1 };
  for (let i = 1; i <= 14; i++) cpu[`svc${String(i).padStart(2, "0")}`] = 100 - i;
  const r = P.rollup([S(0, 80, cpu)], { month: "2026-12", centsPerKwh: 10 });
  assert.strictEqual(r.rows.length, 11);
  assert.ok(r.rows.some((x) => x.name === P.RUNNER));
  assert.strictEqual(r.rows[r.rows.length - 1].name, P.OTHER);
  assert.ok(Math.abs(r.rows.reduce((a, x) => a + x.cents, 0) - r.total_cents) < 0.1);
});

test("a measured plug reading replaces the estimate; months are kept apart", () => {
  const r = P.rollup([S(0, 0, { A: 1 }, { measured_w: 100 }), { ...S(0, 0, { A: 1 }), at: "2026-11-05T12:00:00Z" }], { month: "2026-12", centsPerKwh: 12 });
  assert.strictEqual(r.samples, 1);
  assert.strictEqual(r.watts.min, 100);
  assert.strictEqual(r.estimated, false);
});

test("rate: Energy's rate is used and named; without one the fallback is named", () => {
  const a = P.rollup([S(0, 50, { A: 1 })], { month: "2026-12", centsPerKwh: 15 });
  assert.strictEqual(a.cents_per_kwh, 15);
  const b = P.rollup([S(0, 50, { A: 1 })], { month: "2026-12", centsPerKwh: null });
  assert.strictEqual(b.cents_per_kwh, 12);
  assert.match(b.rate_source, /fallback/);
});

test("energyRate reads the newest bill with a rate; an error gives null", async () => {
  const ok = async () => ({ ok: true, json: async () => ({ bills: [{ cents_per_kwh: null }, { cents_per_kwh: 13.4 }] }) });
  assert.strictEqual(await P.energyRate(ok), 13.4);
  assert.strictEqual(await P.energyRate(async () => { throw new Error("down"); }), null);
});

test("files: a half-written last line is ignored", () => {
  const dir = path.join(tmp, "power"); fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "samples-2026-12.jsonl"), JSON.stringify(S(0, 10, { A: 1 })) + "\n" + '{"at":"2026-12-05T1');
  assert.strictEqual(P.readSamples(dir, ["2026-12", "2026-11"]).length, 1);
});

test("route: Alex only, months from the sample files", async () => {
  const dir = path.join(tmp, "power");
  process.env.POWER_DIR = dir;
  const now = new Date();
  const m = P.monthOf(now.toISOString());
  fs.writeFileSync(path.join(dir, `samples-${m}.jsonl`), JSON.stringify({ at: now.toISOString(), interval_s: 600, cpu_pct: 40, cpu: { Plex: 4 }, io: {} }) + "\n");
  delete require.cache[require.resolve("../src/server")];
  const { app } = require("../src/server");
  app.locals.energyRate = async () => 11;
  const srv = app.listen(0);
  const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    const kid = await fetch(`${base}/_hub/power-bill`, { headers: { "Cf-Access-Authenticated-User-Email": "kid@example.com" } });
    assert.strictEqual(kid.status, 403);
    const alex = await fetch(`${base}/_hub/power-bill`, { headers: { "Cf-Access-Authenticated-User-Email": PRIVATE_EMAIL } });
    assert.strictEqual(alex.status, 200);
    const j = await alex.json();
    assert.strictEqual(j.months[0].rows[0].name, "Plex");
    assert.strictEqual(j.months[0].cents_per_kwh, 11);
  } finally { srv.close(); }
});
