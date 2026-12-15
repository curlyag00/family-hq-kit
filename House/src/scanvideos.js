/*
 * scanvideos.js - the house in 3D, step 2 (2026-12-14, overnight queue "The desktop's graphics card as a job runner"). Walk-through
 * VIDEOS uploaded here are trained into splats overnight on the desktop's RTX 5060 Ti, through the hub's ONE GPU job runner
 * (Hub\src\gpu.js, type house-3d: COLMAP + gsplat; the handler is scripts\desktop-gpu\handlers\house_3d.py). A video is one room, or one
 * continuous walk through the whole house trained as a single model. A trained scan replaces the phone scan only if Alex picks it, side by
 * side; until then it is hidden (scans.hidden = 1).
 *
 *   GET    api/scan-videos                      the videos and where each stands (adults)
 *   POST   api/scan-videos?room=&year=&filename=   raw body = the video, .mp4 / .mov (adults); room empty = the whole house
 *          [&upload=<token>&part=i&parts=n]       a video over 95 MB in pieces, in order (202 until the last, which answers 201)
 *   POST   api/scan-videos/:id/pick             { use: "trained" | "phone" } (Alex only; "phone" also undoes an earlier "trained")
 *   DELETE api/scan-videos/:id                  (adults) cancels a job that has not started; the file moves to _deleted\
 *
 * sync() (every 5 minutes, and on each GET): hands waiting videos to the hub, follows their jobs, and fetches a finished job's splat
 * into the scans folder as a hidden trained scan.
 */
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { pipeline } = require("stream/promises");
const { Readable } = require("stream");

const MB = 1024 * 1024;
const WHOLE = "Whole house";
const maxBytes = () => Math.max(1, Number(process.env.HOUSE_VIDEO_MAX_MB) || 95) * MB;          // one request (Cloudflare: 100 MB)
const totalBytes = () => Math.max(1, Number(process.env.HOUSE_VIDEO_TOTAL_MB) || 4096) * MB;    // one video, sent in parts
const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "room";

// MP4 / MOV (ISO base media): a box whose type at bytes 4-8 is ftyp (QuickTime may start with a free / wide / mdat box first).
function videoKind(head) {
  if (!head || head.length < 12) return null;
  const t = head.toString("latin1", 4, 8);
  if (t === "ftyp") return head.toString("latin1", 8, 10) === "qt" ? "mov" : "mp4";
  if (["wide", "free", "mdat", "moov"].includes(t)) return "mov";
  return null;
}

function make({ db, planRooms, PEOPLE, who, sameOrigin, scansDir, hubUrl = process.env.HUB_URL || "http://127.0.0.1:7800", fetchImpl = fetch, today }) {
  const viewer = (req) => PEOPLE.find(req.get("Cf-Access-Authenticated-User-Email") || "") || null;
  const isAdult = (req) => !!(viewer(req) || {}).adult;
  const isAlex = (req) => !!(viewer(req) || {}).private;
  const dir = scansDir;
  const rowOf = (id) => db.prepare("SELECT * FROM scan_videos WHERE id = ? AND deleted_at IS NULL").get(Number(id));

  // The phone scan this video's trained scan is compared with: the one the year slider shows for that room and year.
  const phoneFor = (v) => (v.room ? db.prepare("SELECT id FROM scans WHERE deleted_at IS NULL AND source = 'phone' AND lower(room) = lower(?) AND year = ? ORDER BY (replaced_by IS NULL) DESC, uploaded_at DESC, id DESC").pluck().get(v.room, v.year) : null) || null;
  const pub = (v) => ({ id: v.id, room: v.room || WHOLE, whole_house: !v.room, year: v.year, filename: v.filename, bytes: v.bytes, uploaded_by: v.uploaded_by, uploaded_at: v.uploaded_at,
    status: v.status, error: v.error, trained_scan_id: v.trained_scan_id, phone_scan_id: phoneFor(v) });

  async function hub(method, p, body) {
    const r = await fetchImpl(hubUrl + p, { method, headers: body ? { "Content-Type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(15000) });
    return r;
  }

  async function handOver(v) {
    const file = path.join(dir, ...v.stored.split("/"));
    const ext = path.extname(v.stored).slice(1);
    const r = await hub("POST", "/_hub/gpu/jobs", { type: "house-3d", app: "house", input: { video_id: v.id, room: v.room, whole_house: !v.room, year: v.year, files: [{ name: `walk.${ext}`, path: path.resolve(file) }] } });
    const j = await r.json().catch(() => ({}));
    if (r.status === 201 && j.id) { db.prepare("UPDATE scan_videos SET job_id = ?, error = NULL WHERE id = ?").run(j.id, v.id); return true; }
    db.prepare("UPDATE scan_videos SET error = ? WHERE id = ?").run(`The hub didn't take it yet (${j.error || r.status}); trying again.`, v.id);
    return false;
  }

  async function fetchResult(v, job) {
    const f = (job.files || []).find((x) => /\.(spz|ply)$/i.test(x.name));
    if (!f) { db.prepare("UPDATE scan_videos SET status = 'failed', error = 'The desktop finished without a splat file.' WHERE id = ?").run(v.id); return; }
    const format = f.name.toLowerCase().endsWith(".spz") ? "spz" : "ply";
    const room = v.room || WHOLE;
    const sub = path.join(slug(room), String(v.year));
    fs.mkdirSync(path.join(dir, sub), { recursive: true });
    const tmp = path.join(dir, sub, `.trained-${v.id}-${crypto.randomBytes(4).toString("hex")}`);
    const r = await fetchImpl(`${hubUrl}/_hub/gpu/jobs/${job.id}/files/${encodeURIComponent(f.name)}`, { signal: AbortSignal.timeout(30 * 60e3) });
    if (!r.ok || !r.body) throw new Error(`hub file ${r.status}`);
    const hash = crypto.createHash("sha256");
    let bytes = 0;
    const counted = Readable.fromWeb(r.body);
    counted.on("data", (c) => { bytes += c.length; hash.update(c); });
    try { await pipeline(counted, fs.createWriteStream(tmp)); } catch (e) { fs.rmSync(tmp, { force: true }); throw e; }
    const sha = hash.digest("hex");
    const id = Number(db.prepare("INSERT INTO scans (room, year, format, filename, stored, bytes, sha256, uploaded_by, source, video_id, hidden) VALUES (?, ?, ?, ?, '', ?, ?, 'desktop', 'trained', ?, 1)")
      .run(room, v.year, format, `trained from ${v.filename || "a video"}`, bytes, sha, v.id).lastInsertRowid);
    const stored = path.join(sub, `${id}-${sha.slice(0, 8)}.${format}`);
    fs.renameSync(tmp, path.join(dir, stored));
    db.prepare("UPDATE scans SET stored = ? WHERE id = ?").run(stored.split(path.sep).join("/"), id);
    db.prepare("UPDATE scan_videos SET status = 'ready', error = NULL, trained_scan_id = ? WHERE id = ?").run(id, v.id);
  }

  let syncing = null;
  function sync() {
    if (syncing) return syncing;
    syncing = (async () => {
      const open = db.prepare("SELECT * FROM scan_videos WHERE deleted_at IS NULL AND status IN ('waiting', 'training')").all();
      for (const v of open) {
        try {
          if (!v.job_id) { await handOver(v); continue; }
          const r = await hub("GET", `/_hub/gpu/jobs/${v.job_id}`);
          if (r.status === 404) { db.prepare("UPDATE scan_videos SET job_id = NULL, status = 'waiting' WHERE id = ?").run(v.id); continue; }   // the hub lost it: hand over again
          const job = await r.json();
          if (job.status === "queued") db.prepare("UPDATE scan_videos SET status = 'waiting' WHERE id = ?").run(v.id);
          else if (job.status === "running") db.prepare("UPDATE scan_videos SET status = 'training', error = NULL WHERE id = ?").run(v.id);
          else if (job.status === "failed" || job.status === "cancelled") db.prepare("UPDATE scan_videos SET status = 'failed', error = ? WHERE id = ?").run(job.error || job.status, v.id);
          else if (job.status === "done") await fetchResult(v, job);
        } catch (e) {
          db.prepare("UPDATE scan_videos SET error = ? WHERE id = ?").run(`Can't reach the hub just now (${e.message}).`, v.id);
        }
      }
    })().finally(() => { syncing = null; });
    return syncing;
  }

  // A long video (the whole-house walk) comes in parts: Cloudflare refuses a request body over 100 MB, so the page sends PART_MB pieces
  // in order, each with ?upload=<token>&part=i&parts=n, and the last one finishes the video. A short one is one part, no token needed.
  const uploads = new Map();   // token -> { tmp, sub, room, year, filename, by, parts, next, bytes, hash, head, at }
  function sweepUploads() {
    for (const [k, u] of uploads) if (Date.now() - u.at > 60 * 60e3) { uploads.delete(k); fs.rm(u.tmp, { force: true }, () => {}); }
  }

  function upload(req, res) {
    if (!isAdult(req) || !sameOrigin(req)) return res.status(403).json({ error: "Only Alex and Sam can add videos." });
    sweepUploads();
    const token = /^[0-9a-f]{16,64}$/.test(String(req.query.upload || "")) ? String(req.query.upload) : null;
    const part = token ? Number(req.query.part) : 0;
    const parts = token ? Number(req.query.parts) : 1;
    if (!Number.isInteger(part) || !Number.isInteger(parts) || parts < 1 || parts > 200 || part < 0 || part >= parts)
      return res.status(400).json({ error: "That upload's parts don't add up. Start it again." });
    if (Number(req.get("content-length")) > maxBytes()) return res.status(413).json({ error: `Each piece of an upload is at most ${Math.round(maxBytes() / MB)} MB.` });
    let u = token && uploads.get(token);
    if (part === 0) {
      if (u) return res.status(409).json({ error: "That upload has already started. Start it again." });
      const asked = String(req.query.room || "").replace(/[\u0000-\u001f\u007f<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, 30);
      const whole = !asked || asked.toLowerCase() === WHOLE.toLowerCase();
      const plan = planRooms.list();
      const room = whole ? null : (plan.rooms.length ? planRooms.match(asked) : asked);
      if (!whole && !room) return res.status(400).json({ error: "That room isn't on the floor plan. Add it in Smart Home first." });
      const year = Number(req.query.year || today().slice(0, 4));
      const thisYear = Number(today().slice(0, 4));
      if (!Number.isInteger(year) || year < 2020 || year > thisYear) return res.status(400).json({ error: `The year must be between 2020 and ${thisYear}.` });
      const filename = String(req.query.filename || "").replace(/[\u0000-\u001f\u007f<>\\/]/g, " ").trim().slice(0, 80) || null;
      const sub = path.join(slug(room || WHOLE), String(year), "videos");
      try { fs.mkdirSync(path.join(dir, sub), { recursive: true }); } catch (e) { return res.status(503).json({ error: `The scans folder can't be written (${e.code || e.message}).` }); }
      u = { tmp: path.join(dir, sub, `.upload-${process.pid}-${crypto.randomBytes(4).toString("hex")}`), sub, room, year, filename, by: who(req),
        parts, next: 0, bytes: 0, hash: crypto.createHash("sha256"), head: Buffer.alloc(0), at: Date.now() };
      if (token) uploads.set(token, u);
    } else if (!u || u.by !== who(req) || u.parts !== parts || u.next !== part) {
      return res.status(409).json({ error: "A piece of that upload went missing. Start it again." });
    }
    const out = fs.createWriteStream(u.tmp, { flags: part === 0 ? "w" : "a" });
    let failed = false;
    const fail = (status, error) => {
      if (failed) return; failed = true;
      req.unpipe(out); out.destroy(); if (token) uploads.delete(token); fs.rm(u.tmp, { force: true }, () => {});
      if (!res.headersSent) res.status(status).json({ error }); req.resume();
    };
    let here = 0;
    req.on("data", (c) => {
      if (failed) return;
      here += c.length; u.bytes += c.length;
      if (here > maxBytes()) return fail(413, `Each piece of an upload is at most ${Math.round(maxBytes() / MB)} MB.`);
      if (u.bytes > totalBytes()) return fail(413, `That video is over ${Math.round(totalBytes() / MB)} MB. Record at 1080p.`);
      u.hash.update(c);
      if (u.head.length < 64) u.head = Buffer.concat([u.head, c.subarray(0, 64 - u.head.length)]);
      if (!out.write(c)) { req.pause(); out.once("drain", () => req.resume()); }
    });
    req.on("aborted", () => fail(400, "The upload was cut off."));
    req.on("end", () => {
      if (failed) return;
      out.end(() => {
        if (failed) return;
        if (part === 0 && !videoKind(u.head)) return fail(415, "That isn't a video the desktop can read: record with the phone's camera (.mp4 or .mov).");
        u.next = part + 1; u.at = Date.now();
        if (u.next < u.parts) return res.status(202).json({ part, parts });
        if (token) uploads.delete(token);
        const kind = videoKind(u.head);
        if (!u.bytes || !kind) return fail(415, "That isn't a video the desktop can read: record with the phone's camera (.mp4 or .mov).");
        const sha = u.hash.digest("hex");
        const id = Number(db.prepare("INSERT INTO scan_videos (room, year, filename, stored, bytes, sha256, uploaded_by) VALUES (?, ?, ?, '', ?, ?, ?)").run(u.room, u.year, u.filename, u.bytes, sha, u.by).lastInsertRowid);
        const stored = path.join(u.sub, `${id}-${sha.slice(0, 8)}.${kind}`);
        try { fs.renameSync(u.tmp, path.join(dir, stored)); } catch (e) { db.prepare("DELETE FROM scan_videos WHERE id = ?").run(id); return fail(503, `The video couldn't be saved (${e.code || e.message}).`); }
        db.prepare("UPDATE scan_videos SET stored = ? WHERE id = ?").run(stored.split(path.sep).join("/"), id);
        handOver(rowOf(id)).catch((e) => db.prepare("UPDATE scan_videos SET error = ? WHERE id = ?").run(`Can't reach the hub just now (${e.message}); trying again.`, id))
          .finally(() => res.status(201).json(pub(rowOf(id))));
      });
    });
  }

  // Alex's pick, side by side. "trained": the trained scan shows in the slider and the phone scan(s) of that room and year step aside
  // (kept, hidden, replaced_by). "phone": the other way round, which also undoes an earlier "trained".
  function pick(req, res) {
    if (!isAlex(req) || !sameOrigin(req)) return res.status(403).json({ error: "Only Alex picks which scan stays." });
    const v = rowOf(req.params.id);
    if (!v) return res.status(404).json({ error: "No such video." });
    if (!["ready", "picked", "kept"].includes(v.status) || !v.trained_scan_id) return res.status(409).json({ error: "It hasn't been trained yet." });
    const use = (req.body || {}).use;
    if (!["trained", "phone"].includes(use)) return res.status(400).json({ error: "Pick the trained scan or the phone scan." });
    const t = v.trained_scan_id;
    db.transaction(() => {
      if (use === "trained") {
        if (v.room) db.prepare("UPDATE scans SET hidden = 1, replaced_by = ? WHERE deleted_at IS NULL AND source = 'phone' AND hidden = 0 AND lower(room) = lower(?) AND year = ?").run(t, v.room, v.year);
        db.prepare("UPDATE scans SET hidden = 0 WHERE id = ?").run(t);
        db.prepare("UPDATE scan_videos SET status = 'picked' WHERE id = ?").run(v.id);
      } else {
        db.prepare("UPDATE scans SET hidden = 0, replaced_by = NULL WHERE replaced_by = ?").run(t);
        db.prepare("UPDATE scans SET hidden = 1 WHERE id = ?").run(t);
        db.prepare("UPDATE scan_videos SET status = 'kept' WHERE id = ?").run(v.id);
      }
    })();
    res.json(pub(rowOf(v.id)));
  }

  async function remove(req, res) {
    if (!isAdult(req) || !sameOrigin(req)) return res.status(403).json({ error: "Only Alex and Sam can change videos." });
    const v = rowOf(req.params.id);
    if (!v) return res.status(404).json({ error: "No such video." });
    if (v.job_id && ["waiting", "training"].includes(v.status)) { try { await hub("DELETE", `/_hub/gpu/jobs/${v.job_id}`); } catch { /* a running job just finishes unread */ } }
    db.prepare("UPDATE scan_videos SET deleted_at = datetime('now') WHERE id = ?").run(v.id);
    const from = path.join(dir, ...v.stored.split("/"));
    try { fs.mkdirSync(path.join(dir, "_deleted"), { recursive: true }); fs.renameSync(from, path.join(dir, "_deleted", path.basename(from))); } catch { /* hidden either way */ }
    res.json({ ok: true });
  }

  function mount(app) {
    app.get("/api/scan-videos", async (req, res) => {
      if (!isAdult(req)) return res.json({ videos: [], can_edit: false, can_pick: false, max_mb: Math.round(maxBytes() / MB), total_mb: Math.round(totalBytes() / MB) });
      await Promise.race([sync(), new Promise((r) => setTimeout(r, 2000))]);
      res.json({ videos: db.prepare("SELECT * FROM scan_videos WHERE deleted_at IS NULL ORDER BY id DESC LIMIT 50").all().map(pub), can_edit: true, can_pick: isAlex(req), max_mb: Math.round(maxBytes() / MB), total_mb: Math.round(totalBytes() / MB) });
    });
    app.post("/api/scan-videos", upload);
    app.post("/api/scan-videos/:id/pick", pick);
    app.delete("/api/scan-videos/:id", remove);
    return app;
  }
  function start() { const t = setInterval(() => sync().catch(() => {}), 5 * 60e3); t.unref(); return t; }

  return { mount, sync, start, WHOLE };
}

module.exports = { make, videoKind, WHOLE };
