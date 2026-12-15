/*
 * uploads.js - INT-7, server side: attachments (receipts, photos, PDFs) for any app, written once. Extracted from Vehicles' receipts
 * (POST /api/files raw body, metadata in the query string, no multipart parser) and made reusable.
 *
 *   const uploads = require("../family-core/uploads");
 *   const files = uploads.make({ express, db, dir: path.join(DATA_DIR, "receipts"), parentCol: "service_id", Bad });
 *   files.mount(app, { parentExists: (id) => db.prepare("SELECT 1 FROM services WHERE id=?").get(id) });
 *        // POST   /api/files?service_id=&filename=   (Content-Type = the file's type, body = the bytes)  -> 201 { id }
 *        // GET    /api/files/:id                      inline, nosniff, private no-cache, the original filename
 *        // DELETE /api/files/:id
 *   files.removeFor(serviceId);     // call when a parent is deleted: removes its files from disk (rows go with the parent's FK / delete)
 *   files.list(serviceId)           // [{ id, filename, mime, size }]
 *
 * Table (add in the app's own migration): files (id INTEGER PRIMARY KEY AUTOINCREMENT, <parentCol> INTEGER NOT NULL REFERENCES parent(id) ON DELETE CASCADE,
 *   filename TEXT NOT NULL, mime TEXT NOT NULL, size INTEGER NOT NULL, stored_name TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now'))).
 * Rules (the same as Vehicles today, plus byte sniffing): JPEG / PNG / WebP / GIF / PDF only; 8 MB; 10 files per parent; stored under a random name
 * in a data subfolder and served only through GET /api/files/:id, never as static files; the Content-Type must match the first bytes (new).
 * Access control is the app's: pass `guard(req)` (throw to refuse) for apps whose attachments are not for every family member.
 *
 * Photos everywhere (BB-2, 2026-12-03) added, all optional and backward compatible:
 *   make({ ..., types: IMAGES })          photos only (JPEG / PNG / WebP / GIF); default stays photos + PDFs
 *   make({ ..., replace: true })          at the limit the OLDEST file is removed instead of refusing (a cover photo: maxPerParent 1)
 *   make({ ..., noun: "photos" })         the word in "That already has 10 photos."
 *   mount(app, ...) also answers GET /api/files?<parentCol>=N with the list (behind the same guard).
 *   files.sweep({ keep })                 removes files in dir that no row points to and whose name is not in `keep` (a Set, e.g. the
 *                                         stored names still held by a "Recently deleted" snapshot); files younger than 10 minutes are left.
 *   viewerGuard(people, { level, Bad })   a guard for mount(): 403 unless the Cf-Access email is a household person ("household") or an
 *                                         adult ("adult"); the extended family and requests with no email are always refused.
 *
 * Tables with SEVERAL kinds of owner (CR-18, 2026-12-08: House's and Remodel's one `files` table: owner_type + owner_id):
 *   const files = uploads.owned({ express, db, dir, owners: { item: (id) => exists, ... }, idOf: (type, raw) => Number(raw), maxBytes, maxPerParent, types });
 *   files.mount(app, { route: "/api/files", guard });   // POST ?owner_type=&owner_id=&filename=, GET /:id, DELETE /:id (no list route: the app has its own)
 *   An owner checker of null = no parent row to check (Remodel's "project"). Same rules as make(): allowed types only, first bytes must match,
 *   random stored names, a cap per owner. Rows stored before these rules (any type) still download; only images and PDFs open in the browser.
 *   DOCX: types WITH_DOCX adds Word files (checked as a zip: PK\x03\x04).
 * Content-Type empty or application/octet-stream (a phone that does not know the type): the type is taken from the file name's extension,
 * and the first bytes are still checked, so a renamed file is refused all the same.
 */
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const EXT = { "image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp", "image/gif": ".gif", "application/pdf": ".pdf", [DOCX]: ".docx" };
const BY_EXT = { ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp", ".gif": "image/gif", ".pdf": "application/pdf", ".docx": DOCX };
const TYPES = /^(image\/(jpeg|png|webp|gif)|application\/pdf)$/;
const IMAGES = /^image\/(jpeg|png|webp|gif)$/;
const WITH_DOCX = /^(image\/(jpeg|png|webp|gif)|application\/pdf|application\/vnd\.openxmlformats-officedocument\.wordprocessingml\.document)$/;
const INLINE = TYPES;   // the only types a browser is allowed to open in place; everything else downloads

class HttpError extends Error { constructor(msg, status = 400) { super(msg); this.status = status; } }

// Do the first bytes say what the Content-Type claims? (A script named .jpg is not a photo.)
function sniff(buf, mime) {
  if (!Buffer.isBuffer(buf) || buf.length < 4) return false;
  switch (mime) {
    case "image/jpeg": return buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
    case "image/png": return buf.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    case "image/gif": return /^GIF8[79]a$/.test(buf.slice(0, 6).toString("latin1"));
    case "image/webp": return buf.length >= 12 && buf.slice(0, 4).toString("latin1") === "RIFF" && buf.slice(8, 12).toString("latin1") === "WEBP";
    case "application/pdf": return buf.slice(0, 5).toString("latin1") === "%PDF-";
    case DOCX: return buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04;   // a zip
    default: return false;
  }
}

// The upload's type: the Content-Type, or (when the browser sent none / octet-stream) the file name's extension.
function typeOf(req, filename) {
  let mime = String(req.get("Content-Type") || "").split(";")[0].trim().toLowerCase();
  if (!mime || mime === "application/octet-stream") mime = BY_EXT[path.extname(String(filename || "")).toLowerCase()] || mime;
  return mime;
}

const what = (types) => types === IMAGES ? "Only photos (JPEG, PNG, WebP, GIF)." : types === WITH_DOCX ? "Only photos (JPEG, PNG, WebP, GIF), PDFs and Word files (.docx)." : "Only photos (JPEG, PNG, WebP, GIF) and PDFs.";
const kindWord = (mime) => (mime === "application/pdf" ? "PDF" : mime === DOCX ? "Word file" : "photo");

// The checks every upload passes (both modes). Throws Bad; returns the type.
function checkUpload(req, { types, Bad }) {
  const mime = typeOf(req, req.query.filename);
  if (!types.test(mime)) throw new Bad(what(types), 415);
  if (!Buffer.isBuffer(req.body) || !req.body.length) throw new Bad("That file is empty.");
  if (!sniff(req.body, mime)) throw new Bad("That file is not really a " + kindWord(mime) + ".", 415);
  return mime;
}

// Serve one stored file: inline only for photos and PDFs, nosniff, never cached by the edge.
function serve(res, f, full) {
  const inline = INLINE.test(f.mime);
  res.set("Content-Type", inline ? f.mime : "application/octet-stream");
  res.set("X-Content-Type-Options", "nosniff");
  res.set("Cache-Control", "private, no-cache");
  res.set("Content-Disposition", `${inline ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(f.filename)}`);
  res.sendFile(full);
}

const safeName = (n, fallback = "file") => path.basename(String(n || fallback)).replace(/[\u0000-\u001f\u007f"<>:*?|\\/]/g, "_").slice(0, 120) || fallback;

function make({ express, db, dir, parentCol, table = "files", maxBytes = 8 * 1024 * 1024, maxPerParent = 10, Bad = HttpError, types = TYPES, replace = false, noun = "files" }) {
  const photosOnly = types === IMAGES;
  fs.mkdirSync(dir, { recursive: true });
  const stored = (name) => path.join(dir, path.basename(name));   // basename: a stored_name can never climb out of dir

  function mount(app, { route = "/api/files", parentParam = parentCol, parentExists, guard = () => {} } = {}) {
    app.get(route, (req, res) => {
      guard(req);
      const pid = Number(req.query[parentParam]);
      if (!Number.isInteger(pid) || !parentExists(pid)) throw new Bad("Not found.", 404);
      res.json(list(pid));
    });
    // The guard runs before the body is read: a refused viewer never gets to stream 8 MB at the app.
    app.post(route, (req, res, next) => { guard(req); next(); }, express.raw({ type: () => true, limit: maxBytes }), (req, res) => {
      const pid = Number(req.query[parentParam]);
      if (!Number.isInteger(pid) || !parentExists(pid)) throw new Bad("Not found.", 404);
      const mime = checkUpload(req, { types, Bad });
      const count = db.prepare(`SELECT COUNT(*) FROM ${table} WHERE ${parentCol}=?`).pluck().get(pid);
      if (count >= maxPerParent && !replace) throw new Bad(`That already has ${maxPerParent} ${noun}.`);
      if (count >= maxPerParent) {
        for (const old of db.prepare(`SELECT id, stored_name FROM ${table} WHERE ${parentCol}=? ORDER BY id LIMIT ?`).all(pid, count - maxPerParent + 1)) {
          fs.rmSync(stored(old.stored_name), { force: true });
          db.prepare(`DELETE FROM ${table} WHERE id=?`).run(old.id);
        }
      }
      const name = safeName(req.query.filename, photosOnly ? "photo" : "receipt");
      const file = `${Date.now()}-${crypto.randomBytes(8).toString("hex")}${EXT[mime]}`;
      fs.writeFileSync(stored(file), req.body);
      const info = db.prepare(`INSERT INTO ${table} (${parentCol}, filename, mime, size, stored_name) VALUES (?,?,?,?,?)`).run(pid, name, mime, req.body.length, file);
      res.status(201).json({ id: Number(info.lastInsertRowid) });
    });
    app.get(`${route}/:id`, (req, res) => {
      guard(req);
      const f = db.prepare(`SELECT * FROM ${table} WHERE id=?`).get(req.params.id);
      if (!f) return res.status(404).json({ error: "not found" });
      serve(res, f, stored(f.stored_name));
    });
    app.delete(`${route}/:id`, (req, res) => {
      guard(req);
      const f = db.prepare(`SELECT * FROM ${table} WHERE id=?`).get(req.params.id);
      if (!f) return res.status(404).json({ error: "not found" });
      fs.rmSync(stored(f.stored_name), { force: true });
      db.prepare(`DELETE FROM ${table} WHERE id=?`).run(f.id);
      res.json({ ok: true });
    });
  }

  // Remove a parent's files from disk. Call it BEFORE the parent row is deleted (the rows may cascade away with it).
  function removeFor(parentId) {
    for (const f of db.prepare(`SELECT stored_name FROM ${table} WHERE ${parentCol}=?`).all(parentId)) fs.rmSync(stored(f.stored_name), { force: true });
  }
  const list = (parentId) => db.prepare(`SELECT id, filename, mime, size FROM ${table} WHERE ${parentCol}=? ORDER BY id`).all(parentId);

  // Files on disk with no row (a parent removed by a cascade, e.g. a soft-deleted record whose "Recently deleted" copy has expired).
  function sweep({ keep = new Set(), minAgeMs = 10 * 60e3, now = Date.now() } = {}) {
    const known = new Set(db.prepare(`SELECT stored_name FROM ${table}`).pluck().all());
    let removed = 0;
    for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!d.isFile() || known.has(d.name) || keep.has(d.name)) continue;
      const p = path.join(dir, d.name);
      try { if (now - fs.statSync(p).mtimeMs < minAgeMs) continue; fs.rmSync(p, { force: true }); removed++; } catch { /* next time */ }
    }
    return removed;
  }

  return { mount, removeFor, list, sweep, dir, maxPerParent };
}

// One `files` table for several kinds of owner (owner_type, owner_id): House's things / projects / decisions, Remodel's lines, payments, ...
// owners: { type: (id) => truthy if that parent exists, or null for "no parent row" }. idOf(type, raw) turns the query value into the stored id.
function owned({ express, db, dir, owners, idOf = (type, raw) => Number(raw), table = "files", maxBytes = 25 * 1024 * 1024, maxPerParent = 50,
  types = TYPES, Bad = HttpError, noun = "files" }) {
  fs.mkdirSync(dir, { recursive: true });
  const stored = (name) => path.join(dir, path.basename(name));
  const known = (type) => Object.prototype.hasOwnProperty.call(owners, type);

  function mount(app, { route = "/api/files", guard = () => {} } = {}) {
    app.post(route, (req, res, next) => { guard(req); next(); }, express.raw({ type: () => true, limit: maxBytes }), (req, res) => {
      const type = String(req.query.owner_type || "");
      if (!known(type)) throw new Bad("bad owner_type", 400);
      const id = idOf(type, req.query.owner_id);
      if (id === undefined || id === null || (typeof id === "number" && !Number.isInteger(id))) throw new Bad("owner not found", 404);
      if (owners[type] && !owners[type](id)) throw new Bad("owner not found", 404);
      const mime = checkUpload(req, { types, Bad });
      const count = db.prepare(`SELECT COUNT(*) FROM ${table} WHERE owner_type=? AND owner_id=?`).pluck().get(type, id);
      if (count >= maxPerParent) throw new Bad(`That already has ${maxPerParent} ${noun}.`);
      const name = safeName(req.query.filename, "file");
      const file = `${Date.now()}-${crypto.randomBytes(8).toString("hex")}${EXT[mime]}`;
      fs.writeFileSync(stored(file), req.body);
      const info = db.prepare(`INSERT INTO ${table} (owner_type, owner_id, filename, mime, size, stored_name) VALUES (?,?,?,?,?,?)`).run(type, id, name, mime, req.body.length, file);
      res.status(201).json({ id: Number(info.lastInsertRowid) });
    });
    app.get(`${route}/:id`, (req, res) => {
      guard(req);
      const f = db.prepare(`SELECT * FROM ${table} WHERE id=?`).get(req.params.id);
      if (!f) return res.status(404).json({ error: "not found" });
      serve(res, f, stored(f.stored_name));
    });
    app.delete(`${route}/:id`, (req, res) => {
      guard(req);
      const f = db.prepare(`SELECT * FROM ${table} WHERE id=?`).get(req.params.id);
      if (!f) return res.status(404).json({ error: "not found" });
      fs.rmSync(stored(f.stored_name), { force: true });
      db.prepare(`DELETE FROM ${table} WHERE id=?`).run(f.id);
      res.json({ ok: true });
    });
  }
  const list = (type, id) => db.prepare(`SELECT id, filename, mime, size FROM ${table} WHERE owner_type=? AND owner_id=? ORDER BY id`).all(type, id);
  function removeFor(type, id) {
    for (const f of db.prepare(`SELECT stored_name FROM ${table} WHERE owner_type=? AND owner_id=?`).all(type, id)) fs.rmSync(stored(f.stored_name), { force: true });
  }
  return { mount, list, removeFor, dir, maxPerParent };
}

// A guard for mount(): who may see / add / delete these files. `people` is access/people.js (passed in: family-core has no dependencies).
// level "household" = anyone in people.json's household list (kids included); "adult" = Alex + Sam. The extended family is never let in,
// and neither is a request with no Cloudflare Access email (the hub always passes it for a signed-in viewer).
function viewerGuard(people, { level = "household", Bad = HttpError } = {}) {
  return (req) => {
    const p = people.find(req.get("Cf-Access-Authenticated-User-Email"));
    if (!p || (level === "adult" && !p.adult)) throw new Bad("Not allowed.", 403);
  };
}

// The stored file names a "Recently deleted" snapshot still holds (family-core/trash.js keeps rows as JSON), so sweep() leaves them alone.
function namesInTrash(db) {
  const keep = new Set();
  try {
    for (const s of db.prepare("SELECT snapshot FROM row_trash").pluck().all()) for (const m of s.matchAll(/"stored_name":"([^"\\]+)"/g)) keep.add(m[1]);
  } catch { /* no trash table */ }
  return keep;
}

module.exports = { make, owned, sniff, typeOf, safeName, viewerGuard, namesInTrash, TYPES, IMAGES, WITH_DOCX, DOCX, EXT, HttpError };
