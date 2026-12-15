/*
 * gpu.js - the desktop's graphics card as a job runner (2026-12-14, overnight queue, Alex's design: "a general job runner for the
 * desktop's graphics card ... one queue, one token, one sleep rule", so no app builds its own wake-and-sleep plumbing).
 *
 * ONE queue (here, in the hub), ONE type list (TYPES below), ONE token and door (a LAN listener for GAMING-PC only), ONE wake and
 * sleep rule (01:00-06:30: Wake-on-LAN when there is work; the worker sleeps the desktop when nothing is left, never while someone is
 * using it, never outside the window if it was already on). The worker on the desktop is scripts\desktop-gpu\worker.py.
 *
 * Loopback (apps on the HQ PC; direct local callers only, like Smart Home's room list: no hub, no tunnel, so no browser):
 *   POST   /_hub/gpu/jobs                { type, app, input }   -> 201 { id }     input: JSON (16 KB); input.files: [{ name, path }] on the pool
 *   GET    /_hub/gpu/jobs?app=house      that app's jobs, newest first
 *   GET    /_hub/gpu/jobs/:id            one job: status queued | running | done | failed | cancelled, result, files, error
 *   GET    /_hub/gpu/jobs/:id/files/:name   a result file (streamed)
 *   DELETE /_hub/gpu/jobs/:id            cancel a job that has not started
 *   GET    /_hub/gpu/status              the Tech row: last wake, done / failed (7 days), the oldest waiting job's age
 *
 * The door (GPU_DOOR_PORT, default 8834, 0.0.0.0; Windows Firewall admits only the desktop; the sender is checked here too; header
 * X-GPU-Token = Hub\data\gpu-token.txt):
 *   POST /gpu/claim            { worker, types, user_active }  -> 200 job | 204 nothing for you now
 *   POST /gpu/jobs/:id/beat    still working (the run-time limit still counts from the claim)
 *   GET  /gpu/jobs/:id/input/:name   an input file (streamed from the pool)
 *   PUT  /gpu/jobs/:id/files/:name   a result file (raw body, streamed to GPU_RESULTS_DIR)
 *   POST /gpu/jobs/:id/done    { ok, result, error, log }
 *   POST /gpu/idle             { user_active, up_since, timer_wake? }  -> { sleep, reason, awake: [types], work }   (the worker asks
 *                              before it sleeps the desktop; while awake / work are set it keeps Windows from sleeping)
 */
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const dgram = require("dgram");
const express = require("express");

// ------------------------------------------------------------------ THE type list. A new use = a line here + a handler on the desktop.
// kind "work": claimed, run, result posted back. kind "awake": no claim; while check() says true the desktop is woken and kept awake.
// max_run_min: a job still running after this is failed (the worker is told on its next beat). max_per_night: claims per night.
const TYPES = [
  { type: "house-3d", app: "house", kind: "work", max_run_min: 300, max_per_night: 3, note: "COLMAP + gsplat: a splat from a walk-through video" },
  { type: "immich-ml", app: "photos", kind: "awake", note: "Immich has pending ML work (faces, search, OCR): src/immich.js, docs\\infra\\immich.md" },
];

const WINDOW = { from: 60, to: 390 };             // 01:00-06:30, minutes after local midnight
const WOL_EVERY_MS = 10 * 60e3;                   // at most one magic packet per 10 minutes
const SEEN_FOR_MS = 3 * 60e3;                     // the worker talks to the door at least once a minute while awake
const WOKE_US_MS = 15 * 60e3;                     // up within 15 min after our packet (or the desktop's own wake timer) = we woke it
const KEEP_DONE = 200;
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;

function localParts(ms, tz) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    .formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, min: Number(p.hour) * 60 + Number(p.minute) };
}
const inWindow = (min) => min >= WINDOW.from && min < WINDOW.to;

// The sleep rule, pure. The worker asks when it has nothing to do.
//   never while someone is signed in and active (Alex's own use wins)
//   never outside 01:00-06:30 if the desktop was already on (only a desktop we woke may be put back to sleep, and only in the window)
//   never while there is work it could take or an awake-while check is true
function sleepDecision({ min, userActive, wokeByUs, workWaiting, awake }) {
  if (userActive) return { sleep: false, reason: "someone is using the desktop" };
  if (!wokeByUs) return { sleep: false, reason: "it was already on: Alex's own use wins" };
  if (!inWindow(min)) return { sleep: false, reason: "outside 01:00-06:30" };
  if (workWaiting) return { sleep: false, reason: "work is waiting" };
  if (awake.length) return { sleep: false, reason: `keep awake: ${awake.join(", ")}` };
  return { sleep: true, reason: "nothing left to do" };
}

// The wake rule, pure: in the window, work or an awake-while check, the desktop not seen lately, no packet in the last 10 minutes.
function wakeDecision({ min, workWaiting, awake, lastSeen, lastWol, now, mac }) {
  if (!mac) return { wake: false, reason: "no MAC address in data\\gpu.json yet" };
  if (!inWindow(min)) return { wake: false, reason: "outside 01:00-06:30" };
  if (!workWaiting && !awake.length) return { wake: false, reason: "nothing to do" };
  if (lastSeen && now - lastSeen < SEEN_FOR_MS) return { wake: false, reason: "already awake" };
  if (lastWol && now - lastWol < WOL_EVERY_MS) return { wake: false, reason: "packet sent recently" };
  return { wake: true, reason: workWaiting ? "work is waiting" : `keep awake: ${awake.join(", ")}` };
}

function magicPacket(mac) {
  const hex = String(mac || "").replace(/[^0-9a-f]/gi, "");
  if (hex.length !== 12) throw new Error("bad MAC address");
  const m = Buffer.from(hex, "hex");
  return Buffer.concat([Buffer.alloc(6, 0xff), ...Array(16).fill(m)]);
}

function sendWol(mac, broadcast = "255.255.255.255", port = 9) {
  return new Promise((resolve, reject) => {
    const s = dgram.createSocket("udp4");
    s.once("error", (e) => { s.close(); reject(e); });
    s.bind(() => {
      s.setBroadcast(true);
      s.send(magicPacket(mac), port, broadcast, (e) => { s.close(); e ? reject(e) : resolve(); });
    });
  });
}

function directLocal(req) {
  const ip = String((req.socket && req.socket.remoteAddress) || "");
  if (!["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(ip)) return false;
  return !Object.keys(req.headers || {}).some((h) => h.startsWith("x-forwarded-") || h.startsWith("cf-") || h === "forwarded" || h === "x-real-ip");
}

function createGpu({
  dataDir,
  types = TYPES,
  awakeChecks = {},                                   // { type: async () => bool } for kind "awake" types
  now = Date.now,
  tz = process.env.HUB_TZ || "America/Chicago",
  resultsDir = process.env.GPU_RESULTS_DIR || (process.platform === "win32" ? "M:\\GPU\\results" : path.join(dataDir, "gpu-results")),
  inputRoots = (process.env.GPU_INPUT_ROOTS || (process.platform === "win32" ? "M:\\" : "")).split(";").filter(Boolean),
  resultMaxMb = Number(process.env.GPU_RESULT_MAX_MB) || 4096,
  wol = sendWol,
} = {}) {
  const byType = new Map(types.map((t) => [t.type, t]));
  const file = path.join(dataDir, "gpu-jobs.json");
  const cfgFile = path.join(dataDir, "gpu.json");      // { mac, broadcast, desktop } written by Alex from setup-desktop.ps1's output
  const tokenFile = path.join(dataDir, "gpu-token.txt");

  let state;
  function load() {
    if (state) return state;
    try { state = JSON.parse(fs.readFileSync(file, "utf8")); } catch { state = {}; }
    state = { next: state.next || 1, jobs: Array.isArray(state.jobs) ? state.jobs : [], last_wol: state.last_wol || null, last_seen: state.last_seen || null, last_wake: state.last_wake || null, up_since: state.up_since || null };
    return state;
  }
  function save() {
    const s = load();
    const live = s.jobs.filter((j) => ["queued", "running"].includes(j.status));
    const old = s.jobs.filter((j) => !["queued", "running"].includes(j.status)).slice(-KEEP_DONE);
    s.jobs = [...old, ...live].sort((a, b) => a.id - b.id);
    fs.mkdirSync(dataDir, { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(s, null, 1));
    fs.renameSync(tmp, file);
  }
  const iso = (ms = now()) => new Date(ms).toISOString();
  const config = () => { try { return JSON.parse(fs.readFileSync(cfgFile, "utf8").replace(/^\uFEFF/, "")); } catch { return {}; } };

  function token() {
    try { const t = fs.readFileSync(tokenFile, "utf8").trim(); if (/^[0-9a-f]{64}$/.test(t)) return t; } catch { /* make one */ }
    fs.mkdirSync(dataDir, { recursive: true });
    const t = crypto.randomBytes(32).toString("hex");
    fs.writeFileSync(tokenFile, t + "\n");
    return t;
  }
  const tokenOk = (got) => { const a = Buffer.from(String(got || "")), b = Buffer.from(token()); return a.length === b.length && crypto.timingSafeEqual(a, b); };

  // ---- the queue
  function insideRoots(p) {
    if (!inputRoots.length || typeof p !== "string" || !path.isAbsolute(p)) return false;
    const r = path.resolve(p);
    return inputRoots.some((root) => { const x = path.resolve(root); return r === x || r.startsWith(x.endsWith(path.sep) ? x : x + path.sep); });
  }
  function add({ type, app, input } = {}) {
    const t = byType.get(type);
    if (!t || t.kind !== "work") return { status: 400, error: "Unknown job type." };
    if (app !== t.app) return { status: 403, error: `Only ${t.app} may post ${type} jobs.` };
    const inp = input && typeof input === "object" && !Array.isArray(input) ? input : {};
    if (Buffer.byteLength(JSON.stringify(inp)) > 16 * 1024) return { status: 413, error: "The job's input is over 16 KB (put files on the pool and name them)." };
    const files = Array.isArray(inp.files) ? inp.files : [];
    for (const f of files) {
      if (!f || !NAME_RE.test(String(f.name || ""))) return { status: 400, error: "Each input file needs a plain name." };
      if (!insideRoots(f.path)) return { status: 400, error: "Input files must be on the pool." };
    }
    if (new Set(files.map((f) => f.name)).size !== files.length) return { status: 400, error: "The same input file name twice." };
    const s = load();
    const job = { id: s.next++, type, app, input: inp, status: "queued", created_at: iso(), claimed_at: null, finished_at: null, night: null, worker: null, beat_at: null, result: null, files: [], error: null, log: null };
    s.jobs.push(job);
    save();
    return { status: 201, id: job.id };
  }
  const get = (id) => load().jobs.find((j) => j.id === Number(id)) || null;
  const pub = (j) => ({ id: j.id, type: j.type, app: j.app, status: j.status, input: j.input, created_at: j.created_at, claimed_at: j.claimed_at, finished_at: j.finished_at,
    result: j.result, files: j.files.map((f) => ({ name: f.name, bytes: f.bytes, sha256: f.sha256 })), error: j.error });

  // A running job past its type's max run time is failed (its files are kept for a look; the worker learns on its next beat).
  function sweep() {
    const t = now();
    let changed = false;
    for (const j of load().jobs) {
      if (j.status !== "running") continue;
      const max = (byType.get(j.type) || { max_run_min: 60 }).max_run_min * 60e3;
      if (t - Date.parse(j.claimed_at) > max) { Object.assign(j, { status: "failed", finished_at: iso(t), error: `ran longer than ${max / 60e3} minutes` }); changed = true; }
    }
    if (changed) save();
  }

  const nightOf = (ms) => localParts(ms, tz).date;      // claims only happen in the window, so the window's own date names the night
  function claimable(min) {
    const s = load(), night = nightOf(now());
    return s.jobs.filter((j) => j.status === "queued" && byType.has(j.type) && inWindow(min)
      && s.jobs.filter((x) => x.type === j.type && x.night === night).length < byType.get(j.type).max_per_night);
  }
  function claim({ worker, types: can, user_active }) {
    sweep();
    const s = load();
    s.last_seen = now();
    const { min } = localParts(now(), tz);
    s.user_active = !!user_active;
    if (user_active) { save(); return null; }   // Alex's own use wins: no GPU job starts under him
    const list = Array.isArray(can) ? can : [];
    const j = claimable(min).find((x) => list.includes(x.type));
    if (!j) { save(); return null; }
    Object.assign(j, { status: "running", claimed_at: iso(), beat_at: iso(), night: nightOf(now()), worker: String(worker || "desktop").slice(0, 40) });
    save();
    return { id: j.id, type: j.type, input: { ...j.input, files: (j.input.files || []).map((f) => ({ name: f.name })) }, max_run_min: byType.get(j.type).max_run_min };
  }
  function beat(id) {
    sweep();
    const s = load(), j = get(id);
    s.last_seen = now();
    if (!j || j.status !== "running") { save(); return { status: 409, error: j ? `job is ${j.status}` : "no such job" }; }
    j.beat_at = iso();
    save();
    return { status: 200, ok: true };
  }
  function done(id, b = {}) {
    sweep();
    const s = load(), j = get(id);
    s.last_seen = now();
    if (!j || j.status !== "running") { save(); return { status: 409, error: j ? `job is ${j.status}` : "no such job" }; }
    const clip = (v, n) => (v == null ? null : String(v).slice(-n));
    const result = b.result && typeof b.result === "object" && Buffer.byteLength(JSON.stringify(b.result)) <= 16 * 1024 ? b.result : null;
    Object.assign(j, { status: b.ok === true ? "done" : "failed", finished_at: iso(), result, error: b.ok === true ? null : clip(b.error || "failed", 500), log: clip(b.log, 8000) });
    save();
    return { status: 200, ok: true };
  }
  function cancel(id) {
    const j = get(id);
    if (!j) return { status: 404, error: "No such job." };
    if (j.status !== "queued") return { status: 409, error: `It is ${j.status}.` };
    Object.assign(j, { status: "cancelled", finished_at: iso() });
    save();
    return { status: 200, ok: true };
  }

  async function awakeNow() {
    const out = [];
    for (const t of types.filter((x) => x.kind === "awake")) {
      try { if (await (awakeChecks[t.type] || (async () => false))()) out.push(t.type); } catch { /* a broken check never wakes anyone */ }
    }
    return out;
  }
  const workWaiting = (min) => claimable(min).length > 0;

  async function idle({ user_active, up_since, timer_wake } = {}) {
    sweep();
    const s = load();
    s.last_seen = now();
    s.user_active = !!user_active;
    const up = Date.parse(up_since);
    if (Number.isFinite(up)) s.up_since = new Date(up).toISOString();
    // Over Wi-Fi (no Wake-on-LAN) the desktop wakes itself at 01:05 (task ParkerGPUWake, setup-desktop.ps1) and notes the time: a wake
    // that close to that note counts as ours, if the note is from this window. A desktop Alex turned on is up long before it: never slept.
    const tw = Date.parse(timer_wake), t = now();
    const byTimer = Number.isFinite(up) && Number.isFinite(tw) && tw <= t + 60e3 && t - tw < 6 * 36e5 && Math.abs(tw - up) <= WOKE_US_MS && inWindow(localParts(tw, tz).min);
    const wokeByUs = byTimer || !!(s.last_wol && Number.isFinite(up) && up >= s.last_wol - 60e3 && up - s.last_wol <= WOKE_US_MS);
    const { min } = localParts(now(), tz);
    const awake = await awakeNow(), work = workWaiting(min);
    const d = sleepDecision({ min, userActive: !!user_active, wokeByUs, workWaiting: work, awake });
    save();
    // awake / work always go back (not only in the reason): the worker holds Windows awake while either is set, even on a desktop
    // Alex turned on himself, so Windows' own sleep timer (and its 2-minute unattended timeout after a timer wake) cannot cut the work.
    return { ...d, awake, work };
  }

  // Once a minute on the HQ PC.
  async function wakeTick() {
    sweep();
    const s = load(), cfg = config(), t = now();
    const { min } = localParts(t, tz);
    const d = wakeDecision({ min, workWaiting: workWaiting(min), awake: await awakeNow(), lastSeen: s.last_seen, lastWol: s.last_wol, now: t, mac: cfg.mac });
    if (!d.wake) return d;
    try { await wol(cfg.mac, cfg.broadcast || "255.255.255.255"); } catch (e) { return { wake: false, reason: `packet not sent: ${e.message}` }; }
    s.last_wol = t; s.last_wake = iso(t);
    save();
    return d;
  }

  // Someone is at the desktop: its worker said so in the last few minutes (claim / idle carry user_active). Awake-while types use this to
  // hold their work back (immich.js keeps Immich's ML queues paused), the same "Alex's own use wins" as a claim.
  function userActive() {
    const s = load();
    return !!(s.user_active && s.last_seen && now() - s.last_seen < SEEN_FOR_MS);
  }

  function status() {
    sweep();
    const s = load(), t = now(), week = t - 7 * 864e5;
    const recent = s.jobs.filter((j) => j.finished_at && Date.parse(j.finished_at) >= week);
    const waiting = s.jobs.filter((j) => j.status === "queued");
    const oldest = waiting.length ? Math.min(...waiting.map((j) => Date.parse(j.created_at))) : null;
    return {
      configured: !!(config().mac || config().wake === "timer"), wake: config().mac ? "lan" : config().wake === "timer" ? "timer" : null,
      last_wake: s.last_wake, last_seen: s.last_seen ? iso(s.last_seen) : null,
      done_7d: recent.filter((j) => j.status === "done").length, failed_7d: recent.filter((j) => j.status === "failed").length,
      running: s.jobs.filter((j) => j.status === "running").length, waiting: waiting.length,
      queue_age_h: oldest == null ? null : Math.round((t - oldest) / 36e5 * 10) / 10,
      last_failure: (recent.filter((j) => j.status === "failed").pop() || {}).error || null,
    };
  }

  // ---- files
  const jobDir = (id) => path.join(resultsDir, String(Number(id)));
  function receive(id, name, req, res) {
    const j = get(id);
    if (!j || j.status !== "running") return res.status(409).json({ error: "That job is not running." });
    if (!NAME_RE.test(name)) return res.status(400).json({ error: "bad name" });
    const max = resultMaxMb * 1024 * 1024;
    if (Number(req.get("content-length")) > max) return res.status(413).json({ error: "too big" });
    fs.mkdirSync(jobDir(id), { recursive: true });
    const final = path.join(jobDir(id), name), tmp = `${final}.part`;
    const out = fs.createWriteStream(tmp), hash = crypto.createHash("sha256");
    let bytes = 0, failed = false;
    const fail = (code, msg) => { if (failed) return; failed = true; req.unpipe(out); out.destroy(); fs.rm(tmp, { force: true }, () => {}); if (!res.headersSent) res.status(code).json({ error: msg }); req.resume(); };
    req.on("data", (c) => { bytes += c.length; if (bytes > max) return fail(413, "too big"); hash.update(c); });
    req.on("aborted", () => fail(400, "cut off"));
    req.pipe(out);
    out.on("finish", () => {
      if (failed) return;
      fs.renameSync(tmp, final);
      const s = load();
      s.last_seen = now();
      j.files = j.files.filter((f) => f.name !== name).concat({ name, bytes, sha256: hash.digest("hex") });
      save();
      res.status(201).json({ ok: true, bytes });
    });
  }
  function sendFile(res, file) {
    fs.stat(file, (err, st) => {
      if (err || !st.isFile()) return res.status(404).json({ error: "No such file." });
      res.set({ "Content-Type": "application/octet-stream", "Content-Length": String(st.size) });
      fs.createReadStream(file).pipe(res);
    });
  }

  // ---- loopback routes, mounted on the hub
  function mount(app) {
    const local = (req, res, next) => (directLocal(req) ? next() : res.status(403).json({ error: "Loopback only." }));
    app.post("/_hub/gpu/jobs", local, express.json({ limit: "32kb" }), (req, res) => { const r = add(req.body || {}); res.status(r.status).json(r.error ? { error: r.error } : { id: r.id }); });
    app.get("/_hub/gpu/jobs", local, (req, res) => { sweep(); res.set("Cache-Control", "no-store"); res.json({ jobs: load().jobs.filter((j) => !req.query.app || j.app === req.query.app).slice().reverse().slice(0, 100).map(pub) }); });
    app.get("/_hub/gpu/jobs/:id", local, (req, res) => { sweep(); const j = get(req.params.id); res.set("Cache-Control", "no-store"); j ? res.json(pub(j)) : res.status(404).json({ error: "No such job." }); });
    app.get("/_hub/gpu/jobs/:id/files/:name", local, (req, res) => {
      const j = get(req.params.id);
      if (!j || !j.files.some((f) => f.name === req.params.name)) return res.status(404).json({ error: "No such file." });
      sendFile(res, path.join(jobDir(j.id), req.params.name));
    });
    app.delete("/_hub/gpu/jobs/:id", local, (req, res) => { const r = cancel(req.params.id); res.status(r.status).json(r.error ? { error: r.error } : { ok: true }); });
    app.get("/_hub/gpu/status", local, (req, res) => { res.set("Cache-Control", "no-store"); res.json(status()); });
    return app;
  }

  // ---- the door, its own listener (like the push door)
  function door({ senders = process.env.GPU_DOOR_SENDERS || "127.0.0.1,::1" } = {}) {
    const allowed = new Set(String(senders).split(",").map((x) => x.trim()).filter(Boolean));
    token();   // made at start, so setup-desktop.ps1 can be given it
    const d = express();
    d.disable("x-powered-by");
    // the desktop's address may also come from data\gpu.json ("desktop", printed by setup-desktop.ps1), so a new eero reservation needs no service change
    const sender = (req) => String(req.socket.remoteAddress || "").replace(/^::ffff:/, "");
    d.use((req, res, next) => (allowed.has(sender(req)) || (config().desktop && sender(req) === String(config().desktop)) ? next() : res.status(403).json({ error: "no" })));
    d.use((req, res, next) => (tokenOk(req.get("X-GPU-Token")) ? next() : res.status(403).json({ error: "no" })));
    const json = express.json({ limit: "64kb" });
    d.post("/gpu/claim", json, (req, res) => { const j = claim(req.body || {}); j ? res.json(j) : res.status(204).end(); });
    d.post("/gpu/jobs/:id/beat", (req, res) => { const r = beat(req.params.id); res.status(r.status).json(r.error ? { error: r.error } : { ok: true }); });
    d.post("/gpu/jobs/:id/done", json, (req, res) => { const r = done(req.params.id, req.body || {}); res.status(r.status).json(r.error ? { error: r.error } : { ok: true }); });
    d.post("/gpu/idle", json, async (req, res) => res.json(await idle(req.body || {})));
    d.get("/gpu/jobs/:id/input/:name", (req, res) => {
      const j = get(req.params.id);
      if (!j || j.status !== "running") return res.status(409).json({ error: "That job is not running." });
      const f = (j.input.files || []).find((x) => x.name === req.params.name);
      if (!f || !insideRoots(f.path)) return res.status(404).json({ error: "No such file." });
      sendFile(res, f.path);
    });
    d.put("/gpu/jobs/:id/files/:name", (req, res) => receive(req.params.id, req.params.name, req, res));
    d.use((req, res) => res.status(404).end());
    d.use((err, req, res, next) => res.status(err.status === 413 ? 413 : 400).json({ error: "bad request" }));
    return d;
  }

  return { mount, door, add, get, claim, beat, done, cancel, idle, wakeTick, status, token, sweep, types, userActive };
}

module.exports = { createGpu, TYPES, WINDOW, sleepDecision, wakeDecision, magicPacket, localParts, directLocal };
