/*
 * nameplate.js - HS2-4 (2026-11-13): read a nameplate / label photo into brand, model and serial.
 *
 * The runner (Assistant\runner\nameplate.js, as Alex) polls claim(); a person is waiting, so this is NOT queued for the night. Claude is given the one picture and the
 * Read tool only, and answers JSON. Nothing it says is trusted: clean() keeps short plain text, and the result is a suggestion (state 'done') until someone taps
 * Fill in blanks, which only fills fields that are empty. House keeps its own allowance (DAILY_LIMIT reads a day) and one open read per photo.
 */
const fs = require("fs");
const path = require("path");

const DAILY_LIMIT = 10;
const BUSY_MIN = 10;                       // a running read older than this is given up on
const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
const IMAGE_MIME = /^image\/(jpeg|png|webp)$/;

const text = (v, n) => String(v ?? "").replace(/[\u0000-\u001f\u007f<>`{}"\\]/g, " ").replace(/\s+/g, " ").trim().slice(0, n);
const isoDate = (v) => { const s = String(v ?? "").trim(); return /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s)) ? s : null; };

// One runner answer -> { brand, model, serial, made_on, note } with nulls for anything not readable, or null when nothing was read.
function clean(raw) {
  if (!raw || typeof raw !== "object") return null;
  const out = {
    brand: text(raw.brand, 60) || null, model: text(raw.model, 60) || null, serial: text(raw.serial, 60) || null,
    made_on: isoDate(raw.made_on), note: text(raw.note, 160) || null,
  };
  return out.brand || out.model || out.serial ? out : null;
}

// What Fill in blanks would change right now: only empty fields, never an existing value.
function plan(item, read) {
  const set = {};
  for (const k of ["brand", "model", "serial"]) if (read[k] && !String(item[k] || "").trim()) set[k] = read[k];
  return set;
}

// A person pressed "Read this photo". -> { ok, id } | { status, error }
function request(db, itemId, fileId, by, now = new Date()) {
  const item = db.prepare("SELECT id FROM items WHERE id = ?").get(itemId);
  if (!item) return { status: 404, error: "No such thing." };
  const f = db.prepare("SELECT * FROM files WHERE id = ? AND owner_type = 'item' AND owner_id = ?").get(fileId, itemId);
  if (!f) return { status: 404, error: "That photo is not on this thing." };
  if (!IMAGE_MIME.test(f.mime)) return { status: 400, error: "Only a JPEG, PNG or WebP photo can be read." };
  if (f.size > MAX_IMAGE_BYTES) return { status: 400, error: "That photo is too large to read (over 4 MB)." };
  if (db.prepare("SELECT 1 FROM nameplate_reads WHERE file_id = ? AND state IN ('requested','running') AND created_at > datetime('now', ?)").get(fileId, `-${BUSY_MIN} minutes`))
    return { status: 409, error: "That photo is already being read." };
  const today = db.prepare("SELECT COUNT(*) FROM nameplate_reads WHERE created_at >= datetime('now', '-24 hours')").pluck().get();
  if (today >= DAILY_LIMIT) return { status: 429, error: `Up to ${DAILY_LIMIT} photo reads a day: try again tomorrow.` };
  const id = Number(db.prepare("INSERT INTO nameplate_reads (item_id, file_id, requested_by) VALUES (?, ?, ?)").run(itemId, fileId, by || null).lastInsertRowid);
  return { ok: true, id };
}

// The runner asks for work. -> { read_id, mime, image_b64, item_name } or { read_id: null }.
function claim(db, filesDir) {
  db.prepare("UPDATE nameplate_reads SET state = 'failed', finished_at = datetime('now'), error = 'gave up waiting' WHERE state = 'running' AND started_at < datetime('now', ?)").run(`-${BUSY_MIN} minutes`);
  const r = db.prepare("SELECT * FROM nameplate_reads WHERE state = 'requested' ORDER BY id LIMIT 1").get();
  if (!r) return { read_id: null };
  const f = db.prepare("SELECT f.*, i.name AS item_name FROM files f JOIN items i ON i.id = ? WHERE f.id = ?").get(r.item_id, r.file_id);
  let buf = null;
  try { if (f) buf = fs.readFileSync(path.join(filesDir, f.stored_name)); } catch { /* gone */ }
  if (!buf || buf.length > MAX_IMAGE_BYTES) {
    db.prepare("UPDATE nameplate_reads SET state = 'failed', finished_at = datetime('now'), error = 'the photo is no longer there' WHERE id = ?").run(r.id);
    return { read_id: null };
  }
  db.prepare("UPDATE nameplate_reads SET state = 'running', started_at = datetime('now') WHERE id = ?").run(r.id);
  return { read_id: r.id, mime: f.mime, image_b64: buf.toString("base64"), item_name: text(f.item_name, 80) };
}

// The runner reports { result } or { error }. -> { ok } | { status, error }
function finish(db, id, body) {
  const r = db.prepare("SELECT * FROM nameplate_reads WHERE id = ? AND state = 'running'").get(id);
  if (!r) return { status: 409, error: "That read is not in progress." };
  if (body && body.error) {
    db.prepare("UPDATE nameplate_reads SET state = 'failed', finished_at = datetime('now'), error = ? WHERE id = ?").run(text(body.error, 200), id);
    return { ok: true };
  }
  const c = clean(body && body.result);
  if (!c) {
    db.prepare("UPDATE nameplate_reads SET state = 'failed', finished_at = datetime('now'), error = 'Nothing readable on that photo.' WHERE id = ?").run(id);
    return { ok: true, read: false };
  }
  db.prepare("UPDATE nameplate_reads SET state = 'done', finished_at = datetime('now'), brand = ?, model = ?, serial = ?, made_on = ?, note = ? WHERE id = ?")
    .run(c.brand, c.model, c.serial, c.made_on, c.note, id);
  return { ok: true, read: true };
}

// The reads for a thing's sheet (newest first), each with what Fill in blanks would set.
function forItem(db, itemId) {
  const item = db.prepare("SELECT * FROM items WHERE id = ?").get(itemId);
  if (!item) return [];
  return db.prepare("SELECT * FROM nameplate_reads WHERE item_id = ? AND state IN ('requested','running','done','failed') AND created_at > datetime('now', '-3 days') ORDER BY id DESC LIMIT 5").all(itemId)
    .map((r) => ({ ...r, will_set: r.state === "done" ? plan(item, r) : {} }));
}

function apply(db, id, by) {
  const r = db.prepare("SELECT * FROM nameplate_reads WHERE id = ?").get(id);
  if (!r) return { status: 404, error: "No such read." };
  if (r.state !== "done") return { status: 409, error: r.state === "applied" ? "Already filled in." : "That read is not ready." };
  const item = db.prepare("SELECT * FROM items WHERE id = ?").get(r.item_id);
  const set = plan(item, r);
  if (!Object.keys(set).length) return { status: 409, error: "The thing already has those filled in." };
  db.transaction(() => {
    db.prepare(`UPDATE items SET ${Object.keys(set).map((k) => `${k} = ?`).join(", ")} WHERE id = ?`).run(...Object.values(set), item.id);
    db.prepare("UPDATE nameplate_reads SET state = 'applied' WHERE id = ?").run(r.id);
  })();
  return { ok: true, set };
}

const dismiss = (db, id) => (db.prepare("UPDATE nameplate_reads SET state = 'dismissed' WHERE id = ? AND state IN ('done','failed')").run(id).changes ? { ok: true } : { status: 409, error: "Nothing to dismiss." });

module.exports = { clean, plan, request, claim, finish, forItem, apply, dismiss, DAILY_LIMIT, MAX_IMAGE_BYTES };
