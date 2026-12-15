// "Immich has pending ML work" (2026-12-14, src/immich.js): the awake-while check behind the GPU type "immich-ml". Immich and the
// desktop's ML server are faked with a fetch stub; nothing here touches the real N150.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { createImmichMl, ML_QUEUES } = require("../src/immich");
const G = require("../src/gpu");

function fakeImmich({ waiting = 0, paused = false } = {}) {
  const queues = ["thumbnailGeneration", ...ML_QUEUES].map((name) => ({ name, isPaused: ML_QUEUES.includes(name) ? paused : false, statistics: { waiting: ML_QUEUES.includes(name) ? waiting : 7, active: 0, delayed: 0, paused: 0 } }));
  const world = { queues, mlUp: false, puts: [], keySeen: null };
  world.fetch = async (url, opt = {}) => {
    if (url.startsWith("http://ml.test")) {
      if (!world.mlUp) throw new Error("ECONNREFUSED");
      return { ok: true, json: async () => ({}) };
    }
    world.keySeen = opt.headers["x-api-key"];
    const p = url.replace("http://immich.test/api", "");
    if (opt.method === "GET" && p === "/queues") return { ok: true, json: async () => world.queues };
    const m = /^\/queues\/(\w+)$/.exec(p);
    if (opt.method === "PUT" && m) {
      const q = world.queues.find((x) => x.name === m[1]);
      q.isPaused = JSON.parse(opt.body).isPaused;
      world.puts.push(`${m[1]}=${q.isPaused}`);
      return { ok: true, json: async () => q };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };
  return world;
}

function setup(world, extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "immich-"));
  const keyFile = path.join(dir, "key.txt");
  fs.writeFileSync(keyFile, "secret-key\n");
  const clock = { t: Date.parse("2026-12-15T08:00:00Z") };
  const ml = createImmichMl({ dataDir: dir, base: "http://immich.test", keyFile, mlUrl: "http://ml.test:3003", fetchFn: world.fetch, now: () => clock.t, off: false, ...extra });
  return { ml, dir, clock };
}

test("while the desktop's ML server is away the ML queues are paused (jobs wait), and only the ML queues", async () => {
  const w = fakeImmich({ waiting: 12 });
  const { ml } = setup(w);
  assert.strictEqual(await ml.check(), false, "never seen: do not wake a desktop that was never set up");
  assert.deepStrictEqual(w.puts.sort(), ML_QUEUES.map((q) => `${q}=true`).sort());
  assert.strictEqual(w.queues.find((q) => q.name === "thumbnailGeneration").isPaused, false, "thumbnails are the N150's own work");
  assert.strictEqual(w.keySeen, "secret-key");
  assert.match(ml.status().why, /not answering/);
  w.puts.length = 0;
  await ml.check();
  assert.deepStrictEqual(w.puts, [], "already paused: no calls");
});

test("the desktop answers: queues resume; work pending keeps it awake; seen within 14 days still wakes it later", async () => {
  const w = fakeImmich({ waiting: 30, paused: true });
  const { ml, clock } = setup(w);
  w.mlUp = true;
  assert.strictEqual(await ml.check(), true);
  assert.ok(w.queues.filter((q) => ML_QUEUES.includes(q.name)).every((q) => !q.isPaused));
  w.mlUp = false;   // it went to sleep with work left
  clock.t += 3 * 864e5;
  assert.strictEqual(await ml.check(), true, "seen 3 days ago and work waits: wake it");
  assert.ok(w.queues.filter((q) => ML_QUEUES.includes(q.name)).every((q) => q.isPaused), "paused again while it is away");
  clock.t += 12 * 864e5;
  assert.strictEqual(await ml.check(), false, "not seen for 15 days: stop waking it");
  for (const q of w.queues) q.statistics.waiting = 0;
  w.mlUp = true;
  assert.strictEqual(await ml.check(), false, "nothing waiting: nothing to keep awake for");
});

test("someone at the desktop: the queues stay paused even though the ML server answers (Alex's own use wins)", async () => {
  const w = fakeImmich({ waiting: 5 });
  let active = true;
  const { ml } = setup(w, { userActive: () => active });
  w.mlUp = true;
  await ml.check();
  assert.ok(w.queues.filter((q) => ML_QUEUES.includes(q.name)).every((q) => q.isPaused));
  assert.match(ml.status().why, /using the desktop/);
  active = false;
  await ml.check();
  assert.ok(w.queues.filter((q) => ML_QUEUES.includes(q.name)).every((q) => !q.isPaused));
});

test("started by hand: force_until runs it even while someone is at the desktop, until that time", async () => {
  const w = fakeImmich({ waiting: 5 });
  const { ml, dir, clock } = setup(w, { userActive: () => true });
  w.mlUp = true;
  fs.writeFileSync(path.join(dir, "immich-ml.json"), JSON.stringify({ force_until: new Date(clock.t + 3600e3).toISOString() }));
  await ml.check();
  assert.ok(w.queues.filter((q) => ML_QUEUES.includes(q.name)).every((q) => !q.isPaused));
  assert.match(ml.status().why, /by hand/);
  assert.ok(ml.status().force_until, "kept across checks");
  clock.t += 2 * 3600e3;
  await ml.check();
  assert.ok(w.queues.filter((q) => ML_QUEUES.includes(q.name)).every((q) => q.isPaused), "after it: Alex's use wins again");
  w.mlUp = false;
  w.queues.forEach((q) => (q.isPaused = false));
  fs.writeFileSync(path.join(dir, "immich-ml.json"), JSON.stringify({ force_until: new Date(clock.t + 3600e3).toISOString() }));
  await ml.check();
  assert.ok(w.queues.filter((q) => ML_QUEUES.includes(q.name)).every((q) => q.isPaused), "never runs with the ML server away");
});

test("off (tests, smoke: HUB_PUSH=off) never calls anything; an Immich error is a false in gpu.js, never a wake", async () => {
  const w = fakeImmich({ waiting: 5 });
  let calls = 0;
  const { ml } = setup({ fetch: async (...a) => { calls++; return w.fetch(...a); } }, { off: true });
  assert.strictEqual(await ml.check(), false);
  assert.strictEqual(calls, 0);

  const broken = setup({ fetch: async (url) => { if (url.includes("ml.test")) return { ok: true }; return { ok: false, status: 500, json: async () => ({}) }; } });
  await assert.rejects(broken.ml.check(), /500/);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gpu-"));
  fs.writeFileSync(path.join(dir, "gpu.json"), JSON.stringify({ mac: "a1b2c3d4e5f6" }));
  const gpu = G.createGpu({ dataDir: dir, awakeChecks: { "immich-ml": broken.ml.check }, now: () => Date.parse("2026-12-15T02:00:00-06:00"), wol: async () => { throw new Error("no packet in a test"); } });
  assert.strictEqual((await gpu.wakeTick()).wake, false);
});

test("the GPU type list has immich-ml as an awake-while type, and the hub remembers someone at the desktop", () => {
  const t = G.TYPES.find((x) => x.type === "immich-ml");
  assert.ok(t && t.kind === "awake");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gpu-"));
  const clock = { t: Date.parse("2026-12-15T14:00:00-06:00") };
  const gpu = G.createGpu({ dataDir: dir, now: () => clock.t });
  assert.strictEqual(gpu.userActive(), false);
  gpu.claim({ worker: "desktop", types: [], user_active: true });
  assert.strictEqual(gpu.userActive(), true);
  clock.t += 5 * 60e3;
  assert.strictEqual(gpu.userActive(), false, "not heard from for 5 minutes: no longer counts");
  gpu.claim({ worker: "desktop", types: [], user_active: false });
  assert.strictEqual(gpu.userActive(), false);
});
