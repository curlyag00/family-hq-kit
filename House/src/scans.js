/*
 * scans.js - the house in 3D, step 1 (2026-12-14, overnight queue "The house in 3D"). Room scans (Gaussian splats from Scaniverse on the
 * phone, .spz or .ply) uploaded here, placed on Smart Home's floor plan by room name, one scan week a year (Christmas week) with a year
 * slider per room, pins that open a House thing or a Binder entry, and a 20 cm card that sets each scan's true scale for measuring.
 *
 *   GET    api/scans                      the plan (floors, rooms, the years scanned), the scan week, rooms scanned but not on the plan
 *   GET    api/scans/:id                  one scan, its pins (Binder pins for Alex and Sam only) and its scale
 *   GET    api/scans/:id/file             the splat file itself (streamed from the pool)
 *   POST   api/scans?room=&year=&filename=   raw body = the file (adults). Checked by its first bytes, capped at HOUSE_SCAN_MAX_MB.
 *   PUT    api/scans/:id/scale            { a: [x,y,z], b: [x,y,z] }: the card's two ends as tapped (adults); { clear: true } removes it
 *   DELETE api/scans/:id                  (adults) hidden at once; the file moves to the scans folder's _deleted\ for Alex to clear
 *   POST   api/scans/:id/pins             { pos: [x,y,z], label, link: { kind: "item" | "binder", id } } (adults)
 *   DELETE api/scan-pins/:id              (adults)
 *   (step 2, src/scanvideos.js: walk-through videos trained on the desktop; a trained scan is hidden until Alex picks it)
 *
 * Files live on the pool, never in data\ or git: HOUSE_SCANS_DIR (default M:\House\scans on Windows, data\scans elsewhere), as
 * <room>\<year>\<id>-<hash>.<ext>. The cap defaults to 95 MB because Cloudflare refuses a request body over 100 MB on this plan.
 */
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const zlib = require("zlib");
const R = require("../public/scans-rules");

const MB = 1024 * 1024;
const defaultDir = (dataDir) => process.env.HOUSE_SCANS_DIR || (process.platform === "win32" ? "M:\\House\\scans" : path.join(dataDir, "scans"));
const maxBytes = () => Math.max(1, Number(process.env.HOUSE_SCAN_MAX_MB) || 95) * MB;
const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "room";

// First bytes after gunzip, or null: enough to read SPZ's magic without inflating the whole file.
function gunzipHead(buf) {
  try { return zlib.gunzipSync(buf, { finishFlush: zlib.constants.Z_SYNC_FLUSH }).subarray(0, 16); } catch { return null; }
}

function make({ db, planRooms, PEOPLE, who, sameOrigin, dataDir, today }) {
  const dir = () => defaultDir(dataDir);
  const viewer = (req) => PEOPLE.find(req.get("Cf-Access-Authenticated-User-Email") || "") || null;
  const isAdult = (req) => !!(viewer(req) || {}).adult;
  const live = "deleted_at IS NULL";
  const row = (id) => db.prepare(`SELECT * FROM scans WHERE id = ? AND ${live}`).get(Number(id));
  const pointOf = (j) => { try { const p = JSON.parse(j); return R.isPoint(p) ? p : null; } catch { return null; } };
  const pub = (s) => ({ id: s.id, room: s.room, year: s.year, format: s.format, filename: s.filename, bytes: s.bytes, uploaded_by: s.uploaded_by,
    uploaded_at: s.uploaded_at, source: s.source || "phone", hidden: !!s.hidden, scale_m: s.scale_m, scale_a: pointOf(s.scale_a), scale_b: pointOf(s.scale_b), file: `api/scans/${s.id}/file` });

  function overview(req) {
    const l = planRooms.list();
    const all = db.prepare(`SELECT id, room, year, uploaded_at FROM scans WHERE ${live} AND hidden = 0`).all();
    const scannedRooms = [...new Map(all.map((s) => [s.room.toLowerCase(), s.room])).values()];
    const floors = R.planFloors(l.rooms).map((f) => ({ ...f, rooms: f.rooms.map((r) => ({ ...r, years: R.yearsFor(all, r.name) })) }));
    const onPlan = new Set(l.rooms.map((r) => r.name.toLowerCase()));
    return {
      drawn: l.drawn,
      floors,
      plan_rooms: l.rooms.map((r) => r.name),
      off_plan: scannedRooms.filter((n) => !onPlan.has(n.toLowerCase())).sort().map((name) => ({ name, years: R.yearsFor(all, name) })),
      scan_week: R.scanWeek(today()),
      default_year: R.defaultYear(today()),
      max_mb: Math.round(maxBytes() / MB),
      can_edit: isAdult(req),
    };
  }

  // Stream the upload to a temp file beside its final place, hashing and counting; check its first bytes; then rename. Never buffers it.
  function upload(req, res) {
    if (!isAdult(req) || !sameOrigin(req)) return res.status(403).json({ error: "Only Alex and Sam can add scans." });
    const room = String(req.query.room || "").replace(/[\u0000-\u001f\u007f<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, 30);
    if (!room) return res.status(400).json({ error: "Pick the room this scan is of." });
    const plan = planRooms.list();
    const known = plan.rooms.length ? planRooms.match(room) : null;
    if (plan.rooms.length && !known) return res.status(400).json({ error: "That room isn't on the floor plan. Add it in Smart Home first." });
    const year = Number(req.query.year || R.defaultYear(today()));
    const thisYear = Number(today().slice(0, 4));
    if (!Number.isInteger(year) || year < 2020 || year > thisYear) return res.status(400).json({ error: `The year must be between 2020 and ${thisYear}.` });
    const declared = Number(req.get("content-length"));
    if (declared > maxBytes()) return res.status(413).json({ error: `That file is ${Math.round(declared / MB)} MB; the most is ${Math.round(maxBytes() / MB)} MB. Export it as .spz from Scaniverse (much smaller).` });
    const filename = String(req.query.filename || "").replace(/[\u0000-\u001f\u007f<>\\/]/g, " ").trim().slice(0, 80) || null;
    const roomName = known || room;
    const sub = path.join(slug(roomName), String(year));
    const folder = path.join(dir(), sub);
    try { fs.mkdirSync(folder, { recursive: true }); } catch (e) { return res.status(503).json({ error: `The scans folder can't be written (${e.code || e.message}).` }); }
    const tmp = path.join(folder, `.upload-${process.pid}-${crypto.randomBytes(4).toString("hex")}`);
    const out = fs.createWriteStream(tmp);
    const hash = crypto.createHash("sha256");
    let bytes = 0, head = Buffer.alloc(0), failed = null;
    const fail = (status, error) => { if (failed) return; failed = { status, error }; req.unpipe(out); out.destroy(); fs.rm(tmp, { force: true }, () => {}); if (!res.headersSent) res.status(status).json({ error }); req.resume(); };
    req.on("data", (c) => {
      if (failed) return;
      bytes += c.length;
      if (bytes > maxBytes()) return fail(413, `That file is over ${Math.round(maxBytes() / MB)} MB. Export it as .spz from Scaniverse (much smaller).`);
      hash.update(c);
      if (head.length < 64 * 1024) head = Buffer.concat([head, c.subarray(0, 64 * 1024 - head.length)]);
      if (!out.write(c)) { req.pause(); out.once("drain", () => req.resume()); }
    });
    req.on("aborted", () => fail(400, "The upload was cut off."));
    req.on("error", () => fail(400, "The upload was cut off."));
    req.on("end", () => {
      if (failed) return;
      out.end(() => {
        if (failed) return;
        if (!bytes) return fail(400, "That file is empty.");
        const format = R.kindOf(head, gunzipHead);
        if (!format) return fail(415, "That isn't a splat scan: export the room from Scaniverse as .spz (or .ply).");
        const sha = hash.digest("hex");
        const id = Number(db.prepare("INSERT INTO scans (room, year, format, filename, stored, bytes, sha256, uploaded_by) VALUES (?, ?, ?, ?, '', ?, ?, ?)")
          .run(roomName, year, format, filename, bytes, sha, who(req)).lastInsertRowid);
        const stored = path.join(sub, `${id}-${sha.slice(0, 8)}.${format}`);
        try { fs.renameSync(tmp, path.join(dir(), stored)); } catch (e) {
          db.prepare("DELETE FROM scans WHERE id = ?").run(id);
          return fail(503, `The scan couldn't be saved (${e.code || e.message}).`);
        }
        db.prepare("UPDATE scans SET stored = ? WHERE id = ?").run(stored.split(path.sep).join("/"), id);
        res.status(201).json(pub(row(id)));
      });
    });
  }

  function mount(app) {
    app.get("/api/scans", (req, res) => res.json(overview(req)));
    app.post("/api/scans", upload);
    app.get("/api/scans/:id", (req, res) => {
      const s = row(req.params.id);
      if (!s) return res.status(404).json({ error: "No such scan." });
      const adult = isAdult(req);
      const pins = db.prepare("SELECT p.id, p.x, p.y, p.z, p.label, p.link_kind, p.link_ref, i.name AS item_name, i.retired_on FROM scan_pins p LEFT JOIN items i ON p.link_kind = 'item' AND i.id = p.link_ref WHERE p.scan_id = ? ORDER BY p.id").all(s.id)
        .filter((p) => adult || p.link_kind !== "binder")   // Binder is Alex and Sam's: its pins stay out of a kid's view
        .map((p) => ({ id: p.id, pos: [p.x, p.y, p.z], label: p.label, link: p.link_kind === "item" ? `./#things/${p.link_ref}` : `../binder/#e-${p.link_ref}`, kind: p.link_kind, gone: p.link_kind === "item" && !p.item_name }));
      const years = R.yearsFor(db.prepare(`SELECT id, room, year, uploaded_at FROM scans WHERE ${live} AND hidden = 0`).all(), s.room);
      res.json({ ...pub(s), pins, years, can_edit: adult });
    });
    app.get("/api/scans/:id/file", (req, res) => {
      const s = row(req.params.id);
      if (!s || !s.stored) return res.status(404).json({ error: "No such scan." });
      const file = path.join(dir(), ...s.stored.split("/"));
      if (!path.resolve(file).startsWith(path.resolve(dir()) + path.sep)) return res.status(404).json({ error: "No such scan." });
      fs.stat(file, (err, st) => {
        if (err) return res.status(404).json({ error: "The scan's file is missing from the scans folder." });
        res.set({ "Content-Type": "application/octet-stream", "Content-Length": String(st.size), "Cache-Control": "private, max-age=31536000, immutable", ETag: `"${s.sha256}"` });
        fs.createReadStream(file).pipe(res);
      });
    });
    const adultWrite = (req, res, next) => (isAdult(req) && sameOrigin(req) ? next() : res.status(403).json({ error: "Only Alex and Sam can change scans." }));
    app.put("/api/scans/:id/scale", adultWrite, (req, res) => {
      const s = row(req.params.id);
      if (!s) return res.status(404).json({ error: "No such scan." });
      const b = req.body || {};
      if (b.clear) { db.prepare("UPDATE scans SET scale_m = NULL, scale_a = NULL, scale_b = NULL WHERE id = ?").run(s.id); return res.json(pub(row(s.id))); }
      let m;
      try { m = R.scaleFromCard(b.a, b.b); } catch (e) { return res.status(400).json({ error: e.message }); }
      db.prepare("UPDATE scans SET scale_m = ?, scale_a = ?, scale_b = ? WHERE id = ?").run(m, JSON.stringify(b.a), JSON.stringify(b.b), s.id);
      res.json(pub(row(s.id)));
    });
    app.delete("/api/scans/:id", adultWrite, (req, res) => {
      const s = row(req.params.id);
      if (!s) return res.status(404).json({ error: "No such scan." });
      db.prepare("UPDATE scans SET deleted_at = datetime('now') WHERE id = ?").run(s.id);
      if (s.stored) {
        const from = path.join(dir(), ...s.stored.split("/"));
        const to = path.join(dir(), "_deleted", path.basename(from));
        try { fs.mkdirSync(path.dirname(to), { recursive: true }); fs.renameSync(from, to); } catch { /* hidden either way; the file stays where it was */ }
      }
      res.json({ ok: true });
    });
    app.post("/api/scans/:id/pins", adultWrite, (req, res) => {
      const s = row(req.params.id);
      if (!s) return res.status(404).json({ error: "No such scan." });
      const b = req.body || {};
      if (!R.isPoint(b.pos)) return res.status(400).json({ error: "Tap a spot in the scan for the pin." });
      const label = R.cleanLabel(b.label);
      if (!label) return res.status(400).json({ error: "Give the pin a name." });
      const link = b.link || {};
      const ref = Number(link.id);
      if (!["item", "binder"].includes(link.kind) || !Number.isInteger(ref) || ref <= 0) return res.status(400).json({ error: "A pin opens a thing in House or a Binder entry." });
      if (link.kind === "item" && !db.prepare("SELECT 1 FROM items WHERE id = ?").get(ref)) return res.status(400).json({ error: "No such thing in House." });
      const id = Number(db.prepare("INSERT INTO scan_pins (scan_id, x, y, z, label, link_kind, link_ref, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
        .run(s.id, b.pos[0], b.pos[1], b.pos[2], label, link.kind, ref, who(req)).lastInsertRowid);
      res.status(201).json({ id });
    });
    app.delete("/api/scan-pins/:id", adultWrite, (req, res) => {
      const r = db.prepare("DELETE FROM scan_pins WHERE id = ?").run(Number(req.params.id));
      res.status(r.changes ? 200 : 404).json(r.changes ? { ok: true } : { error: "No such pin." });
    });
    return app;
  }

  return { mount, overview, dir };
}

module.exports = { make, gunzipHead, defaultDir };
