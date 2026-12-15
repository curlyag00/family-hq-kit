// The house in 3D, step 2 (2026-12-14): walk-through videos handed to the hub's GPU queue (type house-3d), followed, and the trained
// splat fetched back as a HIDDEN scan; Alex picks it over the phone scan side by side (and can undo); a whole-house walk; refusals.
// The hub is faked here; the hub's own queue is tested in Hub/test/gpu.test.js.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");
const zlib = require("zlib");

process.env.HOUSE_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "house-videos-"));
const SCANS = fs.mkdtempSync(path.join(os.tmpdir(), "house-videos-pool-"));
process.env.HOUSE_SCANS_DIR = SCANS;
process.env.HOUSE_VIDEO_MAX_MB = "1";
const { videoKind } = require("../src/scanvideos");

const smart = http.createServer((req, res) => {
  res.writeHead(200, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ grid: { w: 40, h: 30 }, rooms: [{ name: "Kitchen", floor: "down", x: 0, y: 0, w: 10, h: 10 }, { name: "Den", floor: "down", x: 10, y: 0, w: 10, h: 10 }] }));
});
// the fake hub: a queue that House posts to and reads
const hub = { jobs: [], up: true, posted: [] };
const fakeHub = http.createServer((req, res) => {
  const send = (code, body, raw) => { res.writeHead(code, { "Content-Type": raw ? "application/octet-stream" : "application/json" }); res.end(raw || JSON.stringify(body)); };
  if (!hub.up) return send(503, { error: "down" });
  let m;
  if (req.method === "POST" && req.url === "/_hub/gpu/jobs") {
    let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => { const j = JSON.parse(b); hub.posted.push(j); const id = hub.jobs.length + 1; hub.jobs.push({ id, status: "queued", files: [], ...j }); send(201, { id }); });
    return;
  }
  if ((m = req.url.match(/^\/_hub\/gpu\/jobs\/(\d+)$/))) {
    const j = hub.jobs[Number(m[1]) - 1];
    if (!j) return send(404, { error: "no" });
    if (req.method === "DELETE") { j.status = "cancelled"; return send(200, { ok: true }); }
    return send(200, { id: j.id, status: j.status, error: j.error || null, files: j.files.map((f) => ({ name: f.name, bytes: f.data.length })) });
  }
  if ((m = req.url.match(/^\/_hub\/gpu\/jobs\/(\d+)\/files\/(.+)$/))) {
    const f = (hub.jobs[Number(m[1]) - 1] || { files: [] }).files.find((x) => x.name === decodeURIComponent(m[2]));
    return f ? send(200, null, f.data) : send(404, { error: "no" });
  }
  send(404, {});
});

const ALEX = { "Cf-Access-Authenticated-User-Email": "alex@example.com" };
const SAM = { "Cf-Access-Authenticated-User-Email": "sam@example.com" };
const KID = { "Cf-Access-Authenticated-User-Email": "max@example.com" };
const mp4 = (n = 100) => Buffer.concat([Buffer.from([0, 0, 0, 0x20]), Buffer.from("ftypisom"), Buffer.alloc(n, 1)]);
const mov = () => Buffer.concat([Buffer.from([0, 0, 0, 0x14]), Buffer.from("ftypqt  "), Buffer.alloc(50, 2)]);
const spz = () => zlib.gzipSync(Buffer.concat([Buffer.from("NGSP"), Buffer.alloc(40, 3)]));

let base, srv, house, db;
test.before(async () => {
  for (const s of [smart, fakeHub]) { s.listen(0, "127.0.0.1"); await new Promise((r) => s.once("listening", r)); }
  process.env.SMARTHOME_URL = `http://127.0.0.1:${smart.address().port}`;
  process.env.HUB_URL = `http://127.0.0.1:${fakeHub.address().port}`;
  house = require("../src/server");
  db = require("../src/db").db;
  srv = house.app.listen(0, "127.0.0.1"); await new Promise((r) => srv.once("listening", r));
  base = `http://127.0.0.1:${srv.address().port}`;
  await house.planRooms.refresh();
});
test.after(() => { srv.close(); smart.close(); fakeHub.close(); });

const call = async (url, { method = "GET", body, headers = {} } = {}) => {
  const r = await fetch(base + url, { method, headers: { "Content-Type": "application/json", ...headers }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json() };
};
const upload = async (qs, buf, headers = ALEX, url = "/api/scan-videos") => {
  const r = await fetch(`${base}${url}?${qs}`, { method: "POST", headers: { "Content-Type": "application/octet-stream", ...headers }, body: buf });
  return { status: r.status, body: await r.json() };
};

test("video kinds by their first bytes", () => {
  assert.strictEqual(videoKind(mp4()), "mp4");
  assert.strictEqual(videoKind(mov()), "mov");
  assert.strictEqual(videoKind(Buffer.from("ply\nnot a video at all")), null);
  assert.strictEqual(videoKind(Buffer.alloc(4)), null);
});

test("a room video is stored on the pool and handed to the hub as a house-3d job, its file named by its pool path", async () => {
  const r = await upload("room=kitchen&year=2026&filename=kitchen.mp4", mp4(), SAM);
  assert.strictEqual(r.status, 201, JSON.stringify(r.body));
  assert.strictEqual(r.body.room, "Kitchen");
  assert.strictEqual(r.body.status, "waiting");
  const v = db.prepare("SELECT * FROM scan_videos WHERE id = ?").get(r.body.id);
  assert.match(v.stored, new RegExp(`^kitchen/2026/videos/${v.id}-[0-9a-f]{8}\\.mp4$`));
  assert.strictEqual(v.job_id, 1);
  const job = hub.posted[0];
  assert.strictEqual(job.type, "house-3d");
  assert.strictEqual(job.app, "house");
  assert.deepStrictEqual([job.input.video_id, job.input.room, job.input.whole_house, job.input.year], [v.id, "Kitchen", false, 2026]);
  assert.strictEqual(job.input.files[0].name, "walk.mp4");
  assert.strictEqual(job.input.files[0].path, path.resolve(path.join(SCANS, ...v.stored.split("/"))));
  assert.ok(fs.existsSync(job.input.files[0].path));
});

test("refused: a kid, another site, not a video, over the cap, a room off the plan, a bad year; nothing stored", async () => {
  const before = db.prepare("SELECT COUNT(*) FROM scan_videos").pluck().get();
  assert.strictEqual((await upload("room=Den&year=2026", mp4(), KID)).status, 403);
  assert.strictEqual((await upload("room=Den&year=2026", mp4(), { ...ALEX, Origin: "https://evil.example" })).status, 403);
  assert.strictEqual((await upload("room=Den&year=2026", Buffer.from("ply\nformat binary"))).status, 415);
  assert.strictEqual((await upload("room=Den&year=2026", mp4(1024 * 1024))).status, 413);
  assert.strictEqual((await upload("room=Attic&year=2026", mp4())).status, 400);
  assert.strictEqual((await upload("room=Den&year=2019", mp4())).status, 400);
  assert.strictEqual(db.prepare("SELECT COUNT(*) FROM scan_videos").pluck().get(), before);
  const kid = await call("/api/scan-videos", { headers: KID });
  assert.deepStrictEqual(kid.body.videos, [], "kids don't see the list");
});

test("the hub down at upload: kept as waiting, handed over by the next sync", async () => {
  hub.up = false;
  const r = await upload("room=Den&year=2026&filename=den.mov", mov());
  assert.strictEqual(r.status, 201);
  const v = db.prepare("SELECT * FROM scan_videos WHERE id = ?").get(r.body.id);
  assert.strictEqual(v.job_id, null);
  assert.match(v.error, /hub/);
  hub.up = true;
  await house.scanVideos.sync();
  assert.strictEqual(db.prepare("SELECT job_id FROM scan_videos WHERE id = ?").pluck().get(v.id), 2);
});

test("follow the job: training, then the trained splat fetched as a hidden scan; Alex picks it side by side, then undoes it", async () => {
  // a phone scan of the kitchen, 2026
  const ph = await upload("room=Kitchen&year=2026", spz(), ALEX, "/api/scans");
  assert.strictEqual(ph.status, 201);
  hub.jobs[0].status = "running";
  await house.scanVideos.sync();
  assert.strictEqual(db.prepare("SELECT status FROM scan_videos WHERE job_id = 1").pluck().get(), "training");
  hub.jobs[0].status = "done";
  hub.jobs[0].files = [{ name: "train.log", data: Buffer.from("log") }, { name: "scene.ply", data: Buffer.from("ply\ntrained splats") }];
  await house.scanVideos.sync();
  const v = db.prepare("SELECT * FROM scan_videos WHERE job_id = 1").get();
  assert.strictEqual(v.status, "ready");
  const t = db.prepare("SELECT * FROM scans WHERE id = ?").get(v.trained_scan_id);
  assert.deepStrictEqual([t.room, t.year, t.format, t.source, t.hidden, t.video_id], ["Kitchen", 2026, "ply", "trained", 1, v.id]);
  assert.strictEqual(fs.readFileSync(path.join(SCANS, ...t.stored.split("/")), "utf8"), "ply\ntrained splats");

  const list = (await call("/api/scan-videos", { headers: ALEX })).body;
  const item = list.videos.find((x) => x.id === v.id);
  assert.deepStrictEqual([item.trained_scan_id, item.phone_scan_id], [t.id, ph.body.id]);
  assert.strictEqual(list.can_pick, true);
  assert.strictEqual((await call("/api/scan-videos", { headers: SAM })).body.can_pick, false);

  const slider = async () => (await call("/api/scans", { headers: ALEX })).body.floors[0].rooms.find((r) => r.name === "Kitchen").years;
  assert.deepStrictEqual(await slider(), [{ year: 2026, scan_id: ph.body.id }], "hidden until picked");

  assert.strictEqual((await call(`/api/scan-videos/${v.id}/pick`, { method: "POST", headers: SAM, body: { use: "trained" } })).status, 403, "Alex picks");
  assert.strictEqual((await call(`/api/scan-videos/${v.id}/pick`, { method: "POST", headers: ALEX, body: { use: "both" } })).status, 400);
  const p = await call(`/api/scan-videos/${v.id}/pick`, { method: "POST", headers: ALEX, body: { use: "trained" } });
  assert.strictEqual(p.status, 200);
  assert.strictEqual(p.body.status, "picked");
  assert.deepStrictEqual(await slider(), [{ year: 2026, scan_id: t.id }]);
  assert.strictEqual(db.prepare("SELECT replaced_by FROM scans WHERE id = ?").pluck().get(ph.body.id), t.id, "the phone scan is kept, hidden");
  assert.strictEqual((await call(`/api/scans/${ph.body.id}`)).status, 200, "and can still be opened");

  const back = await call(`/api/scan-videos/${v.id}/pick`, { method: "POST", headers: ALEX, body: { use: "phone" } });
  assert.strictEqual(back.body.status, "kept");
  assert.deepStrictEqual(await slider(), [{ year: 2026, scan_id: ph.body.id }]);
});

test("a whole-house walk trains one model, listed as Whole house; a failed job says why; removing cancels a queued job", async () => {
  const r = await upload("room=&year=2026&filename=walk.mp4", mp4());
  assert.strictEqual(r.status, 201);
  assert.deepStrictEqual([r.body.room, r.body.whole_house], ["Whole house", true]);
  const job = hub.jobs.find((j) => j.input.video_id === r.body.id);
  assert.strictEqual(job.input.room, null);
  assert.strictEqual(job.input.whole_house, true);
  job.status = "done"; job.files = [{ name: "scene.spz", data: spz() }];
  await house.scanVideos.sync();
  const v = db.prepare("SELECT * FROM scan_videos WHERE id = ?").get(r.body.id);
  assert.strictEqual(v.status, "ready");
  assert.strictEqual(db.prepare("SELECT room FROM scans WHERE id = ?").pluck().get(v.trained_scan_id), "Whole house");
  assert.strictEqual((await call(`/api/scan-videos/${v.id}/pick`, { method: "POST", headers: ALEX, body: { use: "trained" } })).status, 200);
  const o = (await call("/api/scans", { headers: ALEX })).body;
  assert.deepStrictEqual(o.off_plan.map((x) => x.name), ["Whole house"]);

  const den = db.prepare("SELECT * FROM scan_videos WHERE room = 'Den'").get();
  hub.jobs[den.job_id - 1].status = "failed"; hub.jobs[den.job_id - 1].error = "COLMAP registered 3 of 240 frames";
  await house.scanVideos.sync();
  assert.deepStrictEqual(Object.values(db.prepare("SELECT status, error FROM scan_videos WHERE id = ?").get(den.id)), ["failed", "COLMAP registered 3 of 240 frames"]);

  const q = await upload("room=Den&year=2026", mp4());
  assert.strictEqual((await call(`/api/scan-videos/${q.body.id}`, { method: "DELETE", headers: KID })).status, 403);
  assert.strictEqual((await call(`/api/scan-videos/${q.body.id}`, { method: "DELETE", headers: ALEX })).status, 200);
  assert.strictEqual(hub.jobs.find((j) => j.input.video_id === q.body.id).status, "cancelled");
  assert.ok(fs.readdirSync(path.join(SCANS, "_deleted")).some((n) => n.startsWith(`${q.body.id}-`)));
});

test("a long video comes in pieces under the per-request cap, in order, and is joined into one file", async () => {
  const MB = 1024 * 1024;
  const whole = mp4(2 * MB + 300);                               // over the 1 MB per-request cap set above
  const crypto = require("crypto");
  const token = crypto.randomBytes(16).toString("hex");
  const pieces = [whole.subarray(0, MB - 10), whole.subarray(MB - 10, 2 * MB - 20), whole.subarray(2 * MB - 20)];
  const q = (i) => `room=&year=2026&filename=walk.mp4&upload=${token}&part=${i}&parts=3`;
  const jobsBefore = hub.posted.length;

  assert.strictEqual((await upload(q(1), pieces[1])).status, 409, "a later piece first is refused");
  assert.strictEqual((await upload(q(0), pieces[0])).status, 202);
  assert.strictEqual((await upload(q(0), pieces[0])).status, 409, "the same upload can't start twice");
  assert.strictEqual((await upload(q(1), pieces[1], SAM)).status, 409, "only the person who started it can add to it");
  assert.strictEqual((await upload(q(1), pieces[1])).status, 202);
  const r = await upload(q(2), pieces[2]);
  assert.strictEqual(r.status, 201);
  assert.deepStrictEqual([r.body.room, r.body.whole_house, r.body.bytes], ["Whole house", true, whole.length]);
  const row = db.prepare("SELECT * FROM scan_videos WHERE id = ?").get(r.body.id);
  assert.strictEqual(row.sha256, crypto.createHash("sha256").update(whole).digest("hex"));
  assert.ok(fs.readFileSync(path.join(SCANS, ...row.stored.split("/"))).equals(whole), "the pieces joined, byte for byte");
  assert.strictEqual(hub.posted.length, jobsBefore + 1, "handed to the hub once, when complete");

  const bad = crypto.randomBytes(16).toString("hex");
  assert.strictEqual((await upload(`room=Den&year=2026&upload=${bad}&part=0&parts=2`, Buffer.from("ply\nnot a video"))).status, 415, "checked on the first piece");
  assert.strictEqual((await upload(`room=Den&year=2026&upload=${bad}&part=1&parts=2`, pieces[1])).status, 409, "and that upload is gone");
  assert.strictEqual((await upload(`room=Den&year=2026&upload=${bad}&part=2&parts=2`, pieces[1])).status, 400);
  assert.deepStrictEqual(fs.readdirSync(path.join(SCANS, "whole-house", "2026", "videos")).filter((f) => f.startsWith(".upload-")), [], "no half files left");
});
