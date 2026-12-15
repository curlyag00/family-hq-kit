/*
 * parts.js - House part numbers (HS-7, 2026-12-02). Pure cleaning plus the queries, tested without a server.
 *
 * The paperwork runner (Assistant\runner\paperwork.js) is also asked, per thing, for CONSUMABLE parts only: air / water / fridge filters (with size),
 * bulbs (base and type), batteries, and the consumables a vacuum or water heater's manual lists. No repair parts, no prices, no shopping links.
 * Nothing it says is trusted: clean() keeps plain short text, a known kind, at most MAX_PARTS parts, and refuses a filter whose size is not plausible.
 * The result is a pending suggestion; Add copies the parts to item_parts, Undo removes exactly those.
 */
const RECHECK_DAYS = 180;       // a thing looked up for parts (found or not) is not looked up again for this long
const MAX_PARTS = 8;
const KINDS = ["filter", "bulb", "battery", "consumable"];

const text = (v, n) => String(v ?? "").replace(/[\u0000-\u001f\u007f<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, n);
const httpsUrl = (v) => { const s = String(v ?? "").trim(); return /^https:\/\/[^\s"'<>]+$/.test(s) && s.length <= 400 ? s : null; };
const hasLink = (s) => /https?:|www\.|\.(com|net|org)\b/i.test(s);

// "20x25x1", "16 x 25 x 4", "20 x 25 x 1 in": every side 0.25..60 inches. Not a size at all is fine (spec stays free text); an implausible one is refused.
function sizeOk(spec) {
  const m = String(spec).match(/(\d+(?:\.\d+)?)\s*(?:x|×|by)\s*(\d+(?:\.\d+)?)(?:\s*(?:x|×|by)\s*(\d+(?:\.\d+)?))?/i);
  if (!m) return true;
  return [m[1], m[2], m[3]].filter((s) => s != null).every((s) => Number(s) >= 0.25 && Number(s) <= 60);
}

// raw = the runner's `parts` array for one thing -> a clean array (maybe empty)
function clean(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [], seen = new Set();
  for (const p of raw) {
    if (!p || typeof p !== "object") continue;
    const kind = KINDS.includes(String(p.kind)) ? String(p.kind) : null;
    const name = text(p.name, 80), spec = text(p.spec, 60) || null, note = text(p.note, 120) || null;
    if (!kind || name.length < 2) continue;
    if ([name, spec, note].some((s) => s && hasLink(s))) continue;
    if (spec && kind === "filter" && !sizeOk(spec)) continue;
    const key = `${kind}|${name.toLowerCase()}|${(spec || "").toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ kind, name, spec, note });
    if (out.length >= MAX_PARTS) break;
  }
  return out;
}

// Things the runner may be asked for parts: a brand and model, not retired, not looked up for RECHECK_DAYS.
function eligible(db, limit, skipIds = []) {
  const rows = db.prepare(
    `SELECT i.id FROM items i
      WHERE i.retired_on IS NULL AND TRIM(COALESCE(i.brand, '')) <> '' AND TRIM(COALESCE(i.model, '')) <> ''
        AND NOT EXISTS (SELECT 1 FROM part_finds f WHERE f.item_id = i.id AND f.found_at > datetime('now', ?))
      ORDER BY i.price IS NULL, i.price DESC, i.id`
  ).all(`-${RECHECK_DAYS} days`).map((r) => r.id).filter((id) => !skipIds.includes(id));
  return rows.slice(0, limit);
}
const wants = (db, id) => eligible(db, 1e6).includes(id);

function record(db, itemId, rawParts, sourceUrl) {
  const parts = clean(rawParts);
  db.prepare("INSERT INTO part_finds (item_id, state, parts, source_url) VALUES (?,?,?,?)")
    .run(itemId, parts.length ? "pending" : "none", JSON.stringify(parts), parts.length ? httpsUrl(sourceUrl) : null);
  return parts.length;
}

const parse = (s) => { try { return JSON.parse(s); } catch { return []; } };

function pending(db) {
  return db.prepare(
    `SELECT f.id, f.item_id, f.parts, f.source_url, i.name AS item_name FROM part_finds f JOIN items i ON i.id = f.item_id WHERE f.state = 'pending' ORDER BY f.id`
  ).all().map((f) => ({ ...f, parts: parse(f.parts) }));
}

function apply(db, id, by) {
  const f = db.prepare("SELECT * FROM part_finds WHERE id = ?").get(id);
  if (!f) return { status: 404, error: "No such find." };
  if (f.state !== "pending") return { status: 409, error: f.state === "applied" ? "Already added." : "That one is closed." };
  const parts = clean(parse(f.parts));
  if (!parts.length) return { status: 409, error: "Nothing usable in that find." };
  db.transaction(() => {
    const ins = db.prepare("INSERT INTO item_parts (item_id, find_id, kind, name, spec, note, added_by) VALUES (?,?,?,?,?,?,?)");
    for (const p of parts) ins.run(f.item_id, f.id, p.kind, p.name, p.spec, p.note, by || null);
    db.prepare("UPDATE part_finds SET state = 'applied', resolved_at = datetime('now'), resolved_by = ? WHERE id = ?").run(by || null, f.id);
  })();
  return { ok: true, added: parts.length };
}

function undo(db, id) {
  const f = db.prepare("SELECT * FROM part_finds WHERE id = ?").get(id);
  if (!f) return { status: 404, error: "No such find." };
  if (f.state !== "applied") return { status: 409, error: "That one was not added." };
  db.transaction(() => {
    db.prepare("DELETE FROM item_parts WHERE find_id = ?").run(f.id);
    db.prepare("UPDATE part_finds SET state = 'pending', resolved_at = NULL, resolved_by = NULL WHERE id = ?").run(f.id);
  })();
  return { ok: true };
}

function dismiss(db, id, by) {
  const n = db.prepare("UPDATE part_finds SET state = 'dismissed', resolved_at = datetime('now'), resolved_by = ? WHERE id = ? AND state = 'pending'").run(by || null, id).changes;
  return n ? { ok: true } : { status: 409, error: "Nothing to dismiss." };
}
const restore = (db, id) => (db.prepare("UPDATE part_finds SET state = 'pending', resolved_at = NULL, resolved_by = NULL WHERE id = ? AND state = 'dismissed'").run(id).changes ? { ok: true } : { status: 409, error: "Nothing to restore." });

const forItem = (db, itemId) => db.prepare("SELECT id, kind, name, spec, note FROM item_parts WHERE item_id = ? ORDER BY kind, name").all(itemId);

// "Parts for the store": every accepted part of a thing that is not retired, with where it goes.
function storeList(db) {
  return db.prepare(
    `SELECT p.id, p.item_id, p.kind, p.name, p.spec, p.note, i.name AS item_name, i.room, i.brand, i.model
       FROM item_parts p JOIN items i ON i.id = p.item_id WHERE i.retired_on IS NULL ORDER BY i.room IS NULL, i.room, i.name, p.kind, p.name`
  ).all();
}

const remove = (db, id) => (db.prepare("DELETE FROM item_parts WHERE id = ?").run(id).changes ? { ok: true } : { status: 404, error: "No such part." });

module.exports = { clean, eligible, wants, record, pending, apply, undo, dismiss, restore, forItem, storeList, remove, sizeOk, RECHECK_DAYS, MAX_PARTS, KINDS };
