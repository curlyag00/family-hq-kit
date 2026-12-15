/*
 * paperwork.js - rules for the paperwork finder (2026-10-24). Pure pieces plus the queries, so they can be tested without a server.
 *
 * The runner (Assistant\runner\paperwork.js, as Alex) claims up to MAX_PER_RUN items, searches the web for each one's manual and the
 * maker's usual warranty, and posts what it found. Nothing it says is trusted: clean() keeps an https manual link and a whole number
 * of months, and the result lands as a pending suggestion.
 */
const sched = require("./schedule");
const parts = require("./parts");
const walks = require("./walks");

const MAX_PER_RUN = 5;
const RECHECK_DAYS = 60;          // an item that was looked up (found or not) is not looked up again for this long
const AUTO_FROM_HOUR = 3;         // Central: one automatic run per Chicago calendar day, from this hour on (so it stays the night's work)
const BUSY_MIN = 30;              // a running run older than this is given up on

const text = (v, n) => String(v ?? "").replace(/[\u0000-\u001f\u007f<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, n);
const httpsUrl = (v) => { const s = String(v ?? "").trim(); return /^https:\/\/[^\s"'<>]+$/.test(s) && s.length <= 400 ? s : null; };
const chicagoHour = (now = new Date()) => Number(new Intl.DateTimeFormat("en-GB", { timeZone: "America/Chicago", hour: "2-digit", hourCycle: "h23" }).format(now));

// One result from the runner -> { manual_url, warranty_months, source_url, note } or null for "nothing usable".
function clean(raw) {
  if (!raw || typeof raw !== "object") return null;
  const months = Number(raw.warranty_months);
  const out = {
    manual_url: httpsUrl(raw.manual_url),
    warranty_months: Number.isInteger(months) && months >= 1 && months <= 240 ? months : null,
    source_url: httpsUrl(raw.source_url),
    note: text(raw.note, 200) || null,
  };
  return out.manual_url || out.warranty_months ? out : null;
}

// What Add would change on this item right now: only blanks are filled, never an existing value.
function plan(item, find) {
  const set = {};
  if (find.manual_url && !item.manual_url) set.manual_url = find.manual_url;
  if (find.warranty_months && !item.warranty_until && item.purchased_on) set.warranty_until = sched.addMonths(item.purchased_on, find.warranty_months);
  return set;
}

function eligible(db, limit = MAX_PER_RUN) {
  return db.prepare(
    `SELECT i.id, i.name, i.brand, i.model, i.purchased_on, i.manual_url IS NOT NULL AS has_manual, i.warranty_until IS NOT NULL AS has_warranty
       FROM items i
      WHERE i.retired_on IS NULL AND TRIM(COALESCE(i.brand, '')) <> '' AND TRIM(COALESCE(i.model, '')) <> ''
        AND (i.manual_url IS NULL OR (i.warranty_until IS NULL AND i.purchased_on IS NOT NULL))
        AND NOT EXISTS (SELECT 1 FROM paperwork_finds f WHERE f.item_id = i.id AND f.found_at > datetime('now', ?))
      ORDER BY i.price IS NULL, i.price DESC, i.id LIMIT ?`
  ).all(`-${RECHECK_DAYS} days`, limit);
}

const CHECKLIST_DAYS = 120;
function checklistEligible(db, today, limit = MAX_PER_RUN) {
  return db.prepare(
    `SELECT id FROM items
      WHERE retired_on IS NULL AND TRIM(COALESCE(brand, '')) <> '' AND TRIM(COALESCE(model, '')) <> ''
        AND feature_checklist IS NULL AND checklist_edited = 0 AND checklist_asked_at IS NULL
        AND warranty_until IS NOT NULL AND warranty_until >= ? AND warranty_until <= ?
      ORDER BY warranty_until, id LIMIT ?`
  ).all(today, sched.addDays(today, CHECKLIST_DAYS), limit).map((r) => r.id);
}

// The runner asks for work. -> { run_id, today, items } or { run_id: null, items: [] }.
function claim(db, now = new Date()) {
  const busy = db.prepare("SELECT 1 FROM paperwork_runs WHERE status = 'running' AND started_at > datetime('now', ?)").get(`-${BUSY_MIN} minutes`);
  if (busy) return { run_id: null, items: [] };
  db.prepare("UPDATE paperwork_runs SET status = 'failed', finished_at = datetime('now'), error = 'gave up waiting' WHERE status = 'running'").run();
  const asked = db.prepare("SELECT id FROM paperwork_runs WHERE status = 'requested' ORDER BY id LIMIT 1").get();
  if (!asked) {
    // started_at is UTC text; "today" is the Chicago calendar day, so a run at 03:10 does not allow the next at 23:10 (a sliding window drifted into the day).
    const startedToday = db.prepare("SELECT started_at FROM paperwork_runs WHERE status IN ('running','done','failed') AND started_at IS NOT NULL ORDER BY id DESC LIMIT 1").get();
    const day = (d) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }).format(d);
    if ((startedToday && day(new Date(startedToday.started_at.replace(" ", "T") + "Z")) === day(now)) || chicagoHour(now) < AUTO_FROM_HOUR) return { run_id: null, items: [] };
  }
  const items = eligible(db);
  // HS-7: room left in the run goes to things that still need their consumable parts looked up (60-day paperwork rule is separate: 180 days here).
  const partIds = parts.eligible(db, MAX_PER_RUN);
  for (const it of items) it.want_parts = partIds.includes(it.id);
  for (const id of partIds) {
    if (items.length >= MAX_PER_RUN) break;
    if (items.some((it) => it.id === id)) continue;
    const it = db.prepare("SELECT id, name, brand, model, purchased_on, manual_url IS NOT NULL AS has_manual, warranty_until IS NOT NULL AS has_warranty FROM items WHERE id = ?").get(id);
    items.push({ ...it, want_parts: true });
  }
  // Warranty walks (2026-12-11): a "test every feature" checklist is drafted once per item, for things whose warranty ends within
  // CHECKLIST_DAYS (so it is ready before the walk). Never asked again once tried (checklist_asked_at), never when one exists.
  const listIds = checklistEligible(db, new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }).format(now));
  for (const it of items) it.want_checklist = listIds.includes(it.id);
  for (const id of listIds) {
    if (items.length >= MAX_PER_RUN) break;
    if (items.some((it) => it.id === id)) continue;
    const it = db.prepare("SELECT id, name, brand, model, purchased_on, manual_url IS NOT NULL AS has_manual, warranty_until IS NOT NULL AS has_warranty FROM items WHERE id = ?").get(id);
    items.push({ ...it, want_parts: false, want_checklist: true });
  }
  if (!items.length) {
    if (asked) db.prepare("UPDATE paperwork_runs SET status = 'done', started_at = datetime('now'), finished_at = datetime('now'), found = 0 WHERE id = ?").run(asked.id);
    return { run_id: null, items: [] };
  }
  const ids = JSON.stringify(items.map((i) => i.id));
  const pids = JSON.stringify(items.filter((i) => i.want_parts).map((i) => i.id));
  const cids = JSON.stringify(items.filter((i) => i.want_checklist).map((i) => i.id));
  const run_id = asked
    ? (db.prepare("UPDATE paperwork_runs SET status = 'running', started_at = datetime('now'), item_ids = ?, parts_ids = ?, checklist_ids = ? WHERE id = ?").run(ids, pids, cids, asked.id), asked.id)
    : Number(db.prepare("INSERT INTO paperwork_runs (status, started_at, item_ids, parts_ids, checklist_ids) VALUES ('running', datetime('now'), ?, ?, ?)").run(ids, pids, cids).lastInsertRowid);
  return { run_id, today: sched.today(), items };
}

// The runner reports. results: [{ id, manual_url, warranty_months, source_url, note }]. -> { ok } | { status, error }
function finish(db, runId, body) {
  const run = db.prepare("SELECT * FROM paperwork_runs WHERE id = ? AND status = 'running'").get(runId);
  if (!run) return { status: 409, error: "That run is not in progress." };
  if (body && body.error) {
    db.prepare("UPDATE paperwork_runs SET status = 'failed', finished_at = datetime('now'), error = ? WHERE id = ?").run(text(body.error, 200), run.id);
    return { ok: true, found: 0 };
  }
  const asked = new Set(JSON.parse(run.item_ids || "[]"));
  const byId = new Map((Array.isArray(body && body.results) ? body.results : []).map((r) => [Number(r && r.id), r]));
  const askedParts = new Set(JSON.parse(run.parts_ids || "[]"));
  const askedList = new Set(JSON.parse(run.checklist_ids || "[]"));
  let found = 0, partsFound = 0, lists = 0;
  db.transaction(() => {
    for (const id of asked) {
      const item = db.prepare("SELECT * FROM items WHERE id = ?").get(id);
      if (!item) continue;
      if (askedParts.has(id)) { const r = byId.get(id); partsFound += parts.record(db, id, r && r.parts, r && r.source_url); }
      if (askedList.has(id)) {
        // Asked once, whatever came back. A draft lands only on a blank, never on a list someone saved (or one that arrived meanwhile).
        const r = byId.get(id), draft = walks.cleanChecklist(r && r.checklist);
        if (draft && !item.checklist_edited && !item.feature_checklist) { db.prepare("UPDATE items SET feature_checklist = ? WHERE id = ?").run(draft, id); lists++; }
        db.prepare("UPDATE items SET checklist_asked_at = datetime('now') WHERE id = ?").run(id);
      }
      const needsPaper = !item.manual_url || (!item.warranty_until && item.purchased_on);
      if (!needsPaper && (askedParts.has(id) || askedList.has(id))) continue;   // only asked for parts / a checklist: no paperwork row (it would delay a real look-up by 60 days)
      let c = clean(byId.get(id));
      if (c) { const keep = plan(item, c); if (!keep.manual_url) c.manual_url = null; if (!keep.warranty_until) c.warranty_months = null; if (!c.manual_url && !c.warranty_months) c = null; }
      db.prepare("INSERT INTO paperwork_finds (item_id, state, manual_url, warranty_months, source_url, note) VALUES (?,?,?,?,?,?)")
        .run(id, c ? "pending" : "none", c && c.manual_url, c && c.warranty_months, c && c.source_url, c && c.note);
      if (c) found++;
    }
    db.prepare("UPDATE paperwork_runs SET status = 'done', finished_at = datetime('now'), found = ? WHERE id = ?").run(found, run.id);
  })();
  return { ok: true, found, checked: asked.size, parts: partsFound, checklists: lists };
}

const describe = (f) => [f.manual_url && "the manual", f.warranty_months && `a ${f.warranty_months % 12 === 0 ? `${f.warranty_months / 12}-year` : `${f.warranty_months}-month`} warranty`].filter(Boolean).join(" and ");

function pending(db) {
  return db.prepare(
    `SELECT f.*, i.name, i.brand, i.model, i.purchased_on, i.manual_url AS item_manual, i.warranty_until AS item_warranty
       FROM paperwork_finds f JOIN items i ON i.id = f.item_id WHERE f.state = 'pending' ORDER BY f.id`
  ).all().map((f) => ({ ...f, will_set: plan({ manual_url: f.item_manual, warranty_until: f.item_warranty, purchased_on: f.purchased_on }, f), summary: describe(f) }));
}

function apply(db, id, by) {
  const f = db.prepare("SELECT * FROM paperwork_finds WHERE id = ?").get(id);
  if (!f) return { status: 404, error: "No such find." };
  if (f.state !== "pending") return { status: 409, error: f.state === "applied" ? "Already added." : "That one is closed." };
  const item = db.prepare("SELECT * FROM items WHERE id = ?").get(f.item_id);
  const set = plan(item, f);
  if (!Object.keys(set).length) return { status: 409, error: "The item already has those filled in." };
  db.transaction(() => {
    db.prepare(`UPDATE items SET ${Object.keys(set).map((k) => `${k} = ?`).join(", ")} WHERE id = ?`).run(...Object.values(set), item.id);
    db.prepare("UPDATE paperwork_finds SET state = 'applied', resolved_at = datetime('now'), resolved_by = ?, prev_manual_url = ?, prev_warranty_until = ? WHERE id = ?")
      .run(by || null, set.manual_url ? item.manual_url : null, set.warranty_until ? item.warranty_until : null, f.id);
  })();
  return { ok: true, set };
}

function undo(db, id) {
  const f = db.prepare("SELECT * FROM paperwork_finds WHERE id = ?").get(id);
  if (!f) return { status: 404, error: "No such find." };
  if (f.state !== "applied") return { status: 409, error: "That one was not added." };
  const item = db.prepare("SELECT * FROM items WHERE id = ?").get(f.item_id);
  db.transaction(() => {
    // Put back only what Add changed, and only if nobody has edited it since.
    if (f.manual_url && item.manual_url === f.manual_url) db.prepare("UPDATE items SET manual_url = ? WHERE id = ?").run(f.prev_manual_url, item.id);
    if (f.warranty_months && item.purchased_on && item.warranty_until === sched.addMonths(item.purchased_on, f.warranty_months)) db.prepare("UPDATE items SET warranty_until = ? WHERE id = ?").run(f.prev_warranty_until, item.id);
    db.prepare("UPDATE paperwork_finds SET state = 'pending', resolved_at = NULL, resolved_by = NULL WHERE id = ?").run(f.id);
  })();
  return { ok: true };
}

function dismiss(db, id, by) {
  const n = db.prepare("UPDATE paperwork_finds SET state = 'dismissed', resolved_at = datetime('now'), resolved_by = ? WHERE id = ? AND state = 'pending'").run(by || null, id).changes;
  return n ? { ok: true } : { status: 409, error: "Nothing to dismiss." };
}
const restore = (db, id) => (db.prepare("UPDATE paperwork_finds SET state = 'pending', resolved_at = NULL, resolved_by = NULL WHERE id = ? AND state = 'dismissed'").run(id).changes ? { ok: true } : { status: 409, error: "Nothing to restore." });

// Someone pressed "Look for paperwork". At most one waiting request at a time.
function request(db) {
  if (db.prepare("SELECT 1 FROM paperwork_runs WHERE status IN ('requested','running') AND COALESCE(started_at, created_at) > datetime('now', ?)").get(`-${BUSY_MIN} minutes`)) return { ok: true, already: true };
  db.prepare("INSERT INTO paperwork_runs (status) VALUES ('requested')").run();
  return { ok: true };
}

function status(db) {
  const last = db.prepare("SELECT status, finished_at, found, error FROM paperwork_runs WHERE status IN ('done','failed') ORDER BY id DESC LIMIT 1").get() || null;
  const waiting = !!db.prepare("SELECT 1 FROM paperwork_runs WHERE status IN ('requested','running') AND COALESCE(started_at, created_at) > datetime('now', ?)").get(`-${BUSY_MIN} minutes`);
  return { last, waiting, to_look_up: eligible(db, 100).length };
}

module.exports = { clean, plan, eligible, checklistEligible, CHECKLIST_DAYS, claim, finish, pending, apply, undo, dismiss, restore, request, status, describe, MAX_PER_RUN };
