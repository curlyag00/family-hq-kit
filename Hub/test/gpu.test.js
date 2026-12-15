// The desktop's graphics card as a job runner (2026-12-14, src/gpu.js): the queue and its ONE type list, the claim and its token, the
// door's sender check, input and result files, the run-time limit, the per-night cap, the Wake-on-LAN sender, the sleep rule and an
// awake-while check. The desktop's worker is faked here (plain HTTP calls); its own Python test is scripts/desktop-gpu/test_worker.py.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");
const express = require("express");
const G = require("../src/gpu");

// Local (America/Chicago, UTC-6 in December) times as epoch ms
const at = (hhmm, day = "2026-12-15") => Date.parse(`${day}T${hhmm}:00-06:00`);

function setup({ types, awakeChecks, senders = "127.0.0.1,::1", time = at("02:00") } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gpu-"));
  const pool = fs.mkdtempSync(path.join(os.tmpdir(), "gpu-pool-"));
  const clock = { t: time };
  const packets = [];
  const gpu = G.createGpu({ dataDir: dir, types, awakeChecks, now: () => clock.t, tz: "America/Chicago", resultsDir: path.join(dir, "results"), inputRoots: [pool],
    resultMaxMb: 1, wol: async (mac, bc) => packets.push({ mac, bc, buf: G.magicPacket(mac) }) });
  return { gpu, dir, pool, clock, packets, senders };
}
async function listen(handler) {
  const s = http.createServer(handler);
  s.listen(0, "127.0.0.1");
  await new Promise((r) => s.once("listening", r));
  return { base: `http://127.0.0.1:${s.address().port}`, close: () => s.close() };
}
const fetchJson = async (url, { method = "GET", body, headers = {}, raw } = {}) => {
  const r = await fetch(url, { method, headers: { ...(body !== undefined ? { "Content-Type": "application/json" } : {}), ...headers }, body: raw !== undefined ? raw : body !== undefined ? JSON.stringify(body) : undefined });
  const t = await r.text();
  let j; try { j = t ? JSON.parse(t) : null; } catch { j = t; }
  return { status: r.status, body: j };
};

test("ONE type list: house-3d is a work type owned by House, with a run-time limit and a nightly cap; immich-ml is awake-while", () => {
  assert.deepStrictEqual(G.TYPES.map((t) => [t.type, t.app, t.kind]), [["house-3d", "house", "work"], ["immich-ml", "photos", "awake"]]);
  for (const t of G.TYPES.filter((x) => x.kind === "work")) assert.ok(t.max_run_min > 0 && t.max_per_night > 0);
  assert.deepStrictEqual(G.WINDOW, { from: 60, to: 390 });
});

test("the loopback queue: post, read, cancel; only the owning app; input files must be on the pool; direct local callers only", async () => {
  const { gpu, pool } = setup();
  const app = express(); gpu.mount(app);
  const srv = await listen(app);
  try {
    const video = path.join(pool, "walk.mp4"); fs.writeFileSync(video, "video");
    assert.strictEqual((await fetchJson(`${srv.base}/_hub/gpu/jobs`, { method: "POST", body: { type: "house-3d", app: "todo", input: {} } })).status, 403);
    assert.strictEqual((await fetchJson(`${srv.base}/_hub/gpu/jobs`, { method: "POST", body: { type: "bitcoin", app: "house" } })).status, 400);
    assert.strictEqual((await fetchJson(`${srv.base}/_hub/gpu/jobs`, { method: "POST", body: { type: "house-3d", app: "house", input: { files: [{ name: "x.mp4", path: "/etc/passwd" }] } } })).status, 400);
    assert.strictEqual((await fetchJson(`${srv.base}/_hub/gpu/jobs`, { method: "POST", body: { type: "house-3d", app: "house", input: { files: [{ name: "../x", path: video }] } } })).status, 400);
    assert.strictEqual((await fetchJson(`${srv.base}/_hub/gpu/jobs`, { method: "POST", body: { type: "house-3d", app: "house", input: { big: "x".repeat(17000) } } })).status, 413);
    const a = await fetchJson(`${srv.base}/_hub/gpu/jobs`, { method: "POST", body: { type: "house-3d", app: "house", input: { room: "Kitchen", files: [{ name: "walk.mp4", path: video }] } } });
    assert.strictEqual(a.status, 201);
    const one = await fetchJson(`${srv.base}/_hub/gpu/jobs/${a.body.id}`);
    assert.strictEqual(one.body.status, "queued");
    assert.strictEqual(one.body.input.room, "Kitchen");
    assert.strictEqual((await fetchJson(`${srv.base}/_hub/gpu/jobs?app=house`)).body.jobs.length, 1);
    assert.strictEqual((await fetchJson(`${srv.base}/_hub/gpu/jobs?app=todo`)).body.jobs.length, 0);
    for (const h of [{ "X-Forwarded-For": "1.2.3.4" }, { "Cf-Ray": "abc" }, { Forwarded: "for=1.2.3.4" }]) {
      assert.strictEqual((await fetchJson(`${srv.base}/_hub/gpu/jobs`, { headers: h })).status, 403, JSON.stringify(h));
      assert.strictEqual((await fetchJson(`${srv.base}/_hub/gpu/status`, { headers: h })).status, 403);
    }
    const b = await fetchJson(`${srv.base}/_hub/gpu/jobs`, { method: "POST", body: { type: "house-3d", app: "house", input: {} } });
    assert.strictEqual((await fetchJson(`${srv.base}/_hub/gpu/jobs/${b.body.id}`, { method: "DELETE" })).status, 200);
    assert.strictEqual((await fetchJson(`${srv.base}/_hub/gpu/jobs/${b.body.id}`)).body.status, "cancelled");
    assert.strictEqual((await fetchJson(`${srv.base}/_hub/gpu/jobs/${b.body.id}`, { method: "DELETE" })).status, 409);
  } finally { srv.close(); }
});

test("the door: token and sender checked; a faked worker claims, beats, reads its input, posts a result file and finishes", async () => {
  const { gpu, dir, pool, clock } = setup();
  const video = path.join(pool, "walk.mp4"); fs.writeFileSync(video, "the walk-through video");
  const id = gpu.add({ type: "house-3d", app: "house", input: { room: "Den", files: [{ name: "walk.mp4", path: video }] } }).id;
  const door = await listen(gpu.door({ senders: "127.0.0.1,::1" }));
  const blocked = await listen(gpu.door({ senders: "10.20.4.33" }));
  const app = express(); gpu.mount(app);
  const loop = await listen(app);
  const T = { "X-GPU-Token": gpu.token() };
  {
    assert.strictEqual((await fetchJson(`${door.base}/gpu/claim`, { method: "POST", body: { types: ["house-3d"] } })).status, 403, "no token");
    assert.strictEqual((await fetchJson(`${door.base}/gpu/claim`, { method: "POST", body: { types: ["house-3d"] }, headers: { "X-GPU-Token": "0".repeat(64) } })).status, 403);
    assert.strictEqual((await fetchJson(`${blocked.base}/gpu/claim`, { method: "POST", body: { types: ["house-3d"] }, headers: T })).status, 403, "not the desktop's address");
    fs.writeFileSync(path.join(dir, "gpu.json"), JSON.stringify({ desktop: "127.0.0.1" }));
    assert.strictEqual((await fetchJson(`${blocked.base}/gpu/claim`, { method: "POST", body: { types: [] }, headers: T })).status, 204, "the desktop's address from data\\gpu.json");
    fs.unlinkSync(path.join(dir, "gpu.json"));
  }
  try {
    assert.strictEqual((await fetchJson(`${door.base}/gpu/claim`, { method: "POST", body: { types: ["other"] }, headers: T })).status, 204, "no handler for it");
    assert.strictEqual((await fetchJson(`${door.base}/gpu/claim`, { method: "POST", body: { types: ["house-3d"], user_active: true }, headers: T })).status, 204, "Alex is using it");
    const c = await fetchJson(`${door.base}/gpu/claim`, { method: "POST", body: { worker: "GAMING-PC", types: ["house-3d"] }, headers: T });
    assert.strictEqual(c.status, 200);
    assert.deepStrictEqual(c.body, { id, type: "house-3d", input: { room: "Den", files: [{ name: "walk.mp4" }] }, max_run_min: 300 }, "the pool path stays on the HQ PC");
    assert.strictEqual((await fetchJson(`${door.base}/gpu/claim`, { method: "POST", body: { types: ["house-3d"] }, headers: T })).status, 204, "claimed once");

    const inp = await fetch(`${door.base}/gpu/jobs/${id}/input/walk.mp4`, { headers: T });
    assert.strictEqual(await inp.text(), "the walk-through video");
    assert.strictEqual((await fetch(`${door.base}/gpu/jobs/${id}/input/other.mp4`, { headers: T })).status, 404);
    assert.strictEqual((await fetchJson(`${door.base}/gpu/jobs/${id}/beat`, { method: "POST", headers: T })).status, 200);

    const big = await fetchJson(`${door.base}/gpu/jobs/${id}/files/scene.ply`, { method: "PUT", raw: Buffer.alloc(1024 * 1024 + 5), headers: { ...T, "Content-Type": "application/octet-stream" } });
    assert.strictEqual(big.status, 413);
    const up = await fetchJson(`${door.base}/gpu/jobs/${id}/files/scene.ply`, { method: "PUT", raw: Buffer.from("ply\nsplats"), headers: { ...T, "Content-Type": "application/octet-stream" } });
    assert.strictEqual(up.status, 201);
    assert.strictEqual((await fetchJson(`${door.base}/gpu/jobs/${id}/files/..%2Fevil`, { method: "PUT", raw: Buffer.from("x"), headers: T })).status, 400);
    clock.t += 60e3;
    assert.strictEqual((await fetchJson(`${door.base}/gpu/jobs/${id}/done`, { method: "POST", body: { ok: true, result: { frames: 240 }, log: "trained" }, headers: T })).status, 200);
    assert.strictEqual((await fetchJson(`${door.base}/gpu/jobs/${id}/done`, { method: "POST", body: { ok: true }, headers: T })).status, 409, "only once");

    const j = (await fetchJson(`${loop.base}/_hub/gpu/jobs/${id}`)).body;
    assert.strictEqual(j.status, "done");
    assert.deepStrictEqual(j.result, { frames: 240 });
    assert.deepStrictEqual(j.files.map((f) => [f.name, f.bytes]), [["scene.ply", 10]]);
    const f = await fetch(`${loop.base}/_hub/gpu/jobs/${id}/files/scene.ply`);
    assert.strictEqual(await f.text(), "ply\nsplats");
    assert.strictEqual((await fetch(`${loop.base}/_hub/gpu/jobs/${id}/files/nope.ply`)).status, 404);
  } finally { door.close(); blocked.close(); loop.close(); }
});

test("the claim waits for the window (01:00-06:30) and the nightly cap; the run-time limit fails a stuck job", () => {
  const { gpu, clock } = setup({ time: at("23:30", "2026-12-14") });
  const ids = [1, 2, 3, 4].map(() => gpu.add({ type: "house-3d", app: "house", input: {} }).id);
  assert.strictEqual(gpu.claim({ types: ["house-3d"] }), null, "not before 01:00");
  clock.t = at("01:00");
  const first = gpu.claim({ types: ["house-3d"] });
  assert.strictEqual(first.id, ids[0]);
  clock.t += 301 * 60e3;   // past max_run_min
  assert.strictEqual(gpu.beat(first.id).status, 409);
  assert.match(gpu.get(first.id).error, /longer than 300 minutes/);
  for (const n of [1, 2]) { const j = gpu.claim({ types: ["house-3d"] }); assert.strictEqual(j.id, ids[n]); gpu.done(j.id, { ok: false, error: "COLMAP found no poses" }); }
  assert.strictEqual(gpu.claim({ types: ["house-3d"] }), null, "3 per night, failed ones included");
  clock.t = at("06:30");
  assert.strictEqual(gpu.claim({ types: ["house-3d"] }), null, "not after 06:30");
  clock.t = at("01:05", "2026-12-16");
  assert.strictEqual(gpu.claim({ types: ["house-3d"] }).id, ids[3], "a new night");
  const s = gpu.status();
  assert.strictEqual(s.failed_7d, 3);
  assert.strictEqual(s.running, 1);
  assert.strictEqual(s.last_failure, "COLMAP found no poses");
});

test("Wake-on-LAN: in the window, with work waiting, desktop not seen, at most every 10 minutes, only once the MAC is known", async () => {
  const { gpu, dir, clock, packets } = setup({ time: at("00:30") });
  gpu.add({ type: "house-3d", app: "house", input: {} });
  assert.match((await gpu.wakeTick()).reason, /MAC/);
  fs.writeFileSync(path.join(dir, "gpu.json"), "﻿" + JSON.stringify({ mac: "A1-B2-C3-D4-E5-F6", broadcast: "10.20.7.255" }));
  assert.strictEqual((await gpu.wakeTick()).wake, false, "before 01:00");
  clock.t = at("01:00");
  assert.strictEqual((await gpu.wakeTick()).wake, true);
  assert.deepStrictEqual(packets.map((p) => [p.mac, p.bc]), [["A1-B2-C3-D4-E5-F6", "10.20.7.255"]]);
  const buf = packets[0].buf;
  assert.strictEqual(buf.length, 102);
  assert.ok(buf.subarray(0, 6).every((b) => b === 0xff));
  assert.strictEqual(buf.subarray(96).toString("hex"), "a1b2c3d4e5f6");
  clock.t += 5 * 60e3;
  assert.match((await gpu.wakeTick()).reason, /recently/);
  gpu.claim({ types: ["nothing"] });   // the worker said hello: seen
  clock.t += 2 * 60e3;
  assert.match((await gpu.wakeTick()).reason, /already awake/, "the worker was seen 2 minutes ago");
  clock.t += 4 * 60e3;
  assert.strictEqual((await gpu.wakeTick()).wake, true, "not seen for 6 min and the last packet was 11 min ago");
  assert.ok(gpu.status().last_wake);
  assert.throws(() => G.magicPacket("nope"), /MAC/);
});

test("the sleep rule: never while someone is active, never a desktop that was already on, only in the window, never with work or an awake-while check", async () => {
  const D = (o) => G.sleepDecision({ min: 120, userActive: false, wokeByUs: true, workWaiting: false, awake: [], ...o });
  assert.deepStrictEqual(D({}), { sleep: true, reason: "nothing left to do" });
  assert.strictEqual(D({ userActive: true }).sleep, false);
  assert.strictEqual(D({ wokeByUs: false }).sleep, false);
  assert.strictEqual(D({ min: 400 }).sleep, false);
  assert.strictEqual(D({ workWaiting: true }).sleep, false);
  assert.match(D({ awake: ["immich-ml"] }).reason, /immich-ml/);

  // end to end: an awake-while type (as Immich's will be) wakes the desktop and keeps it awake without any claim
  let pending = true;
  const types = [...G.TYPES, { type: "fake-ml", app: "photos", kind: "awake", note: "test only" }];
  const { gpu, dir, clock, packets } = setup({ types, awakeChecks: { "fake-ml": async () => pending }, time: at("02:00") });
  fs.writeFileSync(path.join(dir, "gpu.json"), JSON.stringify({ mac: "a1b2c3d4e5f6" }));
  assert.strictEqual((await gpu.wakeTick()).wake, true);
  assert.strictEqual(packets.length, 1);
  const up = new Date(clock.t + 90e3).toISOString();   // it came up a minute and a half after our packet
  clock.t += 3 * 60e3;
  assert.deepStrictEqual(await gpu.idle({ user_active: false, up_since: up }), { sleep: false, reason: "keep awake: fake-ml", awake: ["fake-ml"], work: false });
  // a desktop Alex turned on himself is never slept, but the worker is still told there is work, so it can hold Windows awake for it
  assert.deepStrictEqual(await gpu.idle({ user_active: false, up_since: new Date(at("01:00") - 3600e3).toISOString() }), { sleep: false, reason: "it was already on: Alex's own use wins", awake: ["fake-ml"], work: false });
  pending = false;
  assert.deepStrictEqual(await gpu.idle({ user_active: false, up_since: up }), { sleep: true, reason: "nothing left to do", awake: [], work: false });
  assert.strictEqual((await gpu.idle({ user_active: true, up_since: up })).sleep, false);
  assert.strictEqual((await gpu.idle({ user_active: false, up_since: new Date(at("01:00") - 3600e3).toISOString() })).sleep, false, "it was on before our packet");
  assert.strictEqual(gpu.add({ type: "fake-ml", app: "photos" }).status, 400, "awake-while types take no jobs");
  // a check that throws never wakes anyone
  const bad = setup({ types, awakeChecks: { "fake-ml": async () => { throw new Error("Immich down"); } }, time: at("02:00") });
  fs.writeFileSync(path.join(bad.dir, "gpu.json"), JSON.stringify({ mac: "a1b2c3d4e5f6" }));
  assert.strictEqual((await bad.gpu.wakeTick()).wake, false);
});

test("over Wi-Fi: the desktop's own 01:05 wake timer counts as ours; a desktop Alex left on, a stale or daytime note never sleeps", async () => {
  const { gpu, dir, clock, packets } = setup({ time: at("01:10") });
  fs.writeFileSync(path.join(dir, "gpu.json"), JSON.stringify({ wake: "timer", desktop: "10.20.4.38" }));
  const st = gpu.status();
  assert.strictEqual(st.configured, true);
  assert.strictEqual(st.wake, "timer");
  assert.strictEqual((await gpu.wakeTick()).wake, false, "no MAC: never a packet");
  assert.strictEqual(packets.length, 0);
  const up = new Date(at("01:05")).toISOString(), note = new Date(at("01:05") + 20e3).toISOString();
  assert.deepStrictEqual(await gpu.idle({ user_active: false, up_since: up, timer_wake: note }), { sleep: true, reason: "nothing left to do", awake: [], work: false });
  assert.strictEqual((await gpu.idle({ user_active: false, up_since: up })).sleep, false, "no note: not ours");
  assert.strictEqual((await gpu.idle({ user_active: true, up_since: up, timer_wake: note })).sleep, false, "someone at the desk");
  const onSince = new Date(at("22:00", "2026-12-14")).toISOString();
  assert.strictEqual((await gpu.idle({ user_active: false, up_since: onSince, timer_wake: note })).sleep, false, "left on since the evening: Alex's");
  clock.t = at("01:10", "2026-12-16");
  assert.strictEqual((await gpu.idle({ user_active: false, up_since: new Date(at("01:06", "2026-12-16")).toISOString(), timer_wake: note })).sleep, false, "yesterday's note");
  clock.t = at("14:00");
  const day = new Date(at("13:58")).toISOString();
  assert.strictEqual((await gpu.idle({ user_active: false, up_since: day, timer_wake: day })).sleep, false, "a daytime note is not the wake timer");
});

test("the token file is made once and kept; jobs survive a restart", () => {
  const { gpu, dir, clock } = setup();
  const t = gpu.token();
  assert.match(t, /^[0-9a-f]{64}$/);
  assert.strictEqual(fs.readFileSync(path.join(dir, "gpu-token.txt"), "utf8").trim(), t);
  const id = gpu.add({ type: "house-3d", app: "house", input: { room: "Den" } }).id;
  const again = G.createGpu({ dataDir: dir, now: () => clock.t, tz: "America/Chicago", inputRoots: [] });
  assert.strictEqual(again.token(), t);
  assert.strictEqual(again.get(id).input.room, "Den");
});

test("the hub mounts the queue and starts the door and the wake tick", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "src", "server.js"), "utf8");
  assert.match(src, /require\("\.\/gpu"\)\.createGpu\(\{ dataDir: pushes\.dataDir, awakeChecks: \{ "immich-ml": immichMl\.check \} \}\)/);
  assert.match(src, /gpu\.mount\(app\)/);
  assert.match(src, /GPU_DOOR_PORT \|\| 8834/);
  assert.match(src, /gpu\.wakeTick\(\)/);
});
