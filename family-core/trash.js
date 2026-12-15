/*
 * trash.js - "Recently deleted" for any app, written once. Two flavours, pick by how the app reads its table:
 *
 * 1. make({ tables }): SNAPSHOT (I2-3, 2026-12-02; extracted from House's HS2-8). The app's own delete stays exactly as it was, so no list query,
 *    search, Today or agent.json query changes: a deleted row is really gone until it is restored. Best for an app with many queries on the table.
 *
 *   const trash = require("../../family-core/trash").make({
 *     tables: { items: { owner: "item", label: "name" }, tasks: { label: "title" } },   // key -> { label column, owner type in `files` (optional), table (default: the key) }
 *   });
 *   const id = trash.snapshot(db, "items", 7, { filesDir, trashDir, who });   // BEFORE the app's normal delete; null = nothing kept (unknown key / row)
 *   trash.restore(db, id, { filesDir, trashDir });   // { table, id, label } or null (gone, old id taken unless newId, or its parent is gone)
 *   trash.list(db);  trash.purge(db, { trashDir });   // keepDays (30)
 *
 *    snapshot() keeps a JSON copy of the row, of every row that would be removed with it by a foreign key (ON DELETE CASCADE, followed down
 *    the tree), the ids of rows that would only lose their link (ON DELETE SET NULL), and MOVES the row's uploaded files into `<trashDir>/<trash id>/`.
 *    restore() reinserts it all with the old ids and moves the files back. Table (the app's own migration):
 *      CREATE TABLE row_trash (id INTEGER PRIMARY KEY AUTOINCREMENT, table_name TEXT NOT NULL, row_id INTEGER NOT NULL, label TEXT,
 *        snapshot TEXT NOT NULL, deleted_by TEXT, deleted_at TEXT NOT NULL);
 *    Files rows live in a table `files(owner_type, owner_id, stored_name, ...)`; a table with no `owner` has no files. Rollback: ignore the table.
 *    Options added 2026-12-11 (I2-3 step 2, so Recipes, Vehicles and Turf could move on without changing what they do):
 *      store: { table, key, row, label, by, at }   the trash table's own name and column names (defaults above; label: null = no label column,
 *                                                  key: null = a one-table trash with no key column, e.g. Recipes' recipe_trash)
 *      extra(key, row, db) -> { col: value }       more columns to fill in the trash table (Vehicles: vehicle_id)
 *      onClash: "refuse" | "newId"                 the row's old id is taken at restore: refuse (default) or put it back under a new id
 *      legacy(parsed, trashRow) -> { tree, files } read a snapshot written by the app's own code before it moved here
 *    A cascaded child whose OTHER parent is gone by restore time is skipped (e.g. a reminder tick on a service deleted since); the row itself
 *    still refuses when its own parent is gone.
 *
 * 2. soft({ tables }): COLUMN (2026-12-11; Binder BN-2, Family Tree FT2-5). A delete stamps `deleted_at` / `deleted_by` on the row and EVERY
 *    query that reads the table must add live() to its WHERE (one test per query path). Best for a small app, or rows whose files must stay put.
 *
 *   const T = require("../../family-core/trash").soft({ tables: { entries: { label: "title" } }, keepDays: 30, time: "sql" });
 *   db.prepare(`SELECT * FROM entries WHERE ${T.live()} ...`)   // or T.live("e") -> "e.deleted_at IS NULL"
 *   T.hide(db, "entries", id, { who });   // true when a live row was hidden
 *   T.restore(db, "entries", id);         // the row as it was in the bin, or null (not in the bin)
 *   T.deleted(db, "entries");             // deleted rows, newest first, each with gone_after
 *   T.purge(db);  T.schedule(db);         // removes for good after keepDays; onPurge(table, row) runs first (files)
 *
 *    Migration: ALTER TABLE x ADD COLUMN deleted_at TEXT; ALTER TABLE x ADD COLUMN deleted_by TEXT; CREATE INDEX x_deleted ON x (deleted_at);
 *    time: "iso" (2026-12-11T15:04:05.000Z, default) or "sql" (2026-12-11 15:04:05, SQLite's datetime('now'), UTC). Tests: test\trash.test.js.
 */
const fs = require("fs");
const path = require("path");

const KEEP_DAYS = 30;
const DAY = 864e5;
const iso = (ms) => new Date(ms).toISOString();
const sqlTime = (ms) => iso(ms).slice(0, 19).replace("T", " ");
const q = (n) => `"${String(n).replace(/"/g, '""')}"`;
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

function childLinks(db, table) {
  const out = [];
  for (const t of db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").pluck().all()) {
    for (const fk of db.prepare(`PRAGMA foreign_key_list(${q(t)})`).all()) {
      if (fk.table === table) out.push({ child: t, col: fk.from, parentCol: fk.to || "id", action: String(fk.on_delete).toUpperCase() });
    }
  }
  return out;
}

// { row, cascade: [{table, col, rows: [subtree]}], nulled: [{table, col, ids}] }
function collect(db, table, row, depth = 0) {
  const node = { row, cascade: [], nulled: [] };
  if (depth > 4) return node;
  for (const l of childLinks(db, table)) {
    const rows = db.prepare(`SELECT * FROM ${q(l.child)} WHERE ${q(l.col)} = ?`).all(row[l.parentCol]);
    if (!rows.length) continue;
    if (l.action === "CASCADE") node.cascade.push({ table: l.child, col: l.col, rows: rows.map((r) => collect(db, l.child, r, depth + 1)) });
    else if (l.action === "SET NULL") node.nulled.push({ table: l.child, col: l.col, ids: rows.map((r) => r.id) });
  }
  return node;
}

function insertRow(db, table, row, { orIgnore = true } = {}) {
  const cols = Object.keys(row);
  const info = db.prepare(`INSERT ${orIgnore ? "OR IGNORE " : ""}INTO ${q(table)} (${cols.map(q).join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`).run(...cols.map((c) => row[c]));
  return info.changes ? Number(info.lastInsertRowid) : null;
}
// Does every parent this row points at (other than `except`, the one it is being put back under) still exist?
function parentsThere(db, table, row, except) {
  for (const fk of db.prepare(`PRAGMA foreign_key_list(${q(table)})`).all()) {
    if (fk.from === except || row[fk.from] == null) continue;
    if (!db.prepare(`SELECT 1 FROM ${q(fk.table)} WHERE ${q(fk.to || "id")} = ?`).get(row[fk.from])) return false;
  }
  return true;
}
const idTaken = (db, table, id) => id != null && !!db.prepare(`SELECT 1 FROM ${q(table)} WHERE id = ?`).get(id);

// Put a subtree back. -> the id the row now has (its old one unless newId moved it); a skipped child returns null.
function putBack(db, table, node, { newId = false, parentCol = null, parentId, top = true } = {}) {
  const row = { ...node.row };
  if (parentCol) row[parentCol] = parentId;
  if (!top && !parentsThere(db, table, row, parentCol)) return null;                   // its other parent is gone: leave this child out
  if (newId && has(row, "id") && idTaken(db, table, row.id)) delete row.id;
  const got = insertRow(db, table, row, { orIgnore: !top });
  const id = has(row, "id") ? row.id : got;
  for (const c of node.cascade) for (const r of c.rows) putBack(db, c.table, r, { newId, parentCol: c.col, parentId: id, top: false });
  for (const n of node.nulled) {
    for (const rid of n.ids) db.prepare(`UPDATE ${q(n.table)} SET ${q(n.col)} = ? WHERE id = ? AND ${q(n.col)} IS NULL`).run(id, rid);
  }
  return id;
}

function make({ tables, keepDays = KEEP_DAYS, store = {}, extra = null, onClash = "refuse", legacy = null } = {}) {
  const cfg = tables || {};
  const S = { table: "row_trash", key: "table_name", row: "row_id", label: "label", by: "deleted_by", at: "deleted_at", ...store };
  const tableOf = (key) => (cfg[key] && cfg[key].table) || key;
  const only = Object.keys(cfg)[0];

  // -> trash id, or null when there is no such row or the key is not covered (nothing was changed; the caller deletes as before)
  function snapshot(db, key, id, { filesDir, trashDir, who = null, now = Date.now() } = {}) {
    const t = has(cfg, key) ? cfg[key] : null;
    if (!t) return null;
    const table = tableOf(key);
    const row = db.prepare(`SELECT * FROM ${q(table)} WHERE id = ?`).get(id);
    if (!row) return null;
    const tree = collect(db, table, row);
    const files = t.owner ? db.prepare("SELECT * FROM files WHERE owner_type = ? AND owner_id = ?").all(t.owner, id) : [];
    const vals = { [S.row]: id, snapshot: JSON.stringify({ tree, files }), [S.by]: who, [S.at]: iso(now) };
    if (S.key) vals[S.key] = key;
    if (S.label) vals[S.label] = String(row[t.label] || `#${id}`).slice(0, 120);
    Object.assign(vals, extra ? extra(key, row, db) || {} : {});
    const trashId = insertRow(db, S.table, vals, { orIgnore: false });
    if (files.length) {
      const dir = path.join(trashDir, String(trashId));
      fs.mkdirSync(dir, { recursive: true });
      for (const f of files) { try { fs.renameSync(path.join(filesDir, f.stored_name), path.join(dir, f.stored_name)); } catch { /* a file already missing stays missing */ } }
    }
    return trashId;
  }

  function restore(db, trashId, { filesDir, trashDir } = {}) {
    try {
      return db.transaction(() => {
        const t = db.prepare(`SELECT * FROM ${q(S.table)} WHERE id = ?`).get(trashId);
        if (!t) return null;
        const key = S.key ? t[S.key] : only, table = tableOf(key);
        const parsed = JSON.parse(t.snapshot);
        const { tree, files } = parsed.tree ? parsed : legacy ? legacy(parsed, t) || {} : {};
        if (!tree) return null;
        if (onClash !== "newId" && idTaken(db, table, tree.row.id)) return null;          // the old id is taken: refuse rather than guess
        const id = putBack(db, table, tree, { newId: onClash === "newId" });
        if (trashDir) {
          const dir = path.join(trashDir, String(trashId));
          for (const f of files || []) {
            insertRow(db, "files", f);
            try { fs.renameSync(path.join(dir, f.stored_name), path.join(filesDir, f.stored_name)); } catch { /* missing stays missing */ }
          }
          fs.rmSync(dir, { recursive: true, force: true });
        }
        db.prepare(`DELETE FROM ${q(S.table)} WHERE id = ?`).run(trashId);
        return { table: key, id, label: S.label ? t[S.label] : null };
      })();
    } catch (e) {
      if (/FOREIGN KEY|constraint/i.test(String(e && e.message))) return null;                              // its parent is gone too: rolled back, nothing changed
      throw e;
    }
  }

  const list = (db) => db.prepare(`SELECT id, ${S.key ? q(S.key) : `'${only}'`} AS table_name, ${q(S.row)} AS row_id, ${S.label ? q(S.label) : "NULL"} AS label,
    ${q(S.by)} AS deleted_by, ${q(S.at)} AS deleted_at FROM ${q(S.table)} ORDER BY id DESC LIMIT 100`).all();

  function purge(db, { trashDir, now = Date.now() } = {}) {
    const old = db.prepare(`SELECT id FROM ${q(S.table)} WHERE ${q(S.at)} < ?`).pluck().all(iso(now - keepDays * DAY));
    for (const id of old) {
      if (trashDir) fs.rmSync(path.join(trashDir, String(id)), { recursive: true, force: true });
      db.prepare(`DELETE FROM ${q(S.table)} WHERE id = ?`).run(id);
    }
    return old.length;
  }

  return { snapshot, restore, list, purge, KEEP_DAYS: keepDays, tables: cfg };
}

function soft({ tables, keepDays = KEEP_DAYS, column = "deleted_at", by = "deleted_by", time = "iso", onPurge = null } = {}) {
  const cfg = tables || {};
  const stamp = time === "sql" ? sqlTime : iso;
  const parse = (at) => Date.parse(time === "sql" ? String(at).replace(" ", "T") + "Z" : at);
  const known = (table) => { if (!has(cfg, table)) throw new Error(`trash.soft: unknown table ${table}`); return table; };
  const daysOf = (table) => (cfg[table] && cfg[table].keepDays) || keepDays;

  const live = (alias) => `${alias ? alias + "." : ""}${column} IS NULL`;
  const goneAfter = (table, at) => iso(parse(at) + daysOf(table) * DAY);

  function hide(db, table, id, { who = null, now = Date.now() } = {}) {
    return db.prepare(`UPDATE ${q(known(table))} SET ${q(column)} = ?, ${q(by)} = ? WHERE id = ? AND ${live()}`).run(stamp(now), who, id).changes > 0;
  }
  function restore(db, table, id) {
    const row = db.prepare(`SELECT * FROM ${q(known(table))} WHERE id = ? AND ${column} IS NOT NULL`).get(id);
    if (!row) return null;
    db.prepare(`UPDATE ${q(table)} SET ${q(column)} = NULL, ${q(by)} = NULL WHERE id = ?`).run(id);
    return row;
  }
  function deleted(db, table) {
    return db.prepare(`SELECT * FROM ${q(known(table))} WHERE ${column} IS NOT NULL ORDER BY ${q(column)} DESC, id DESC`).all()
      .map((r) => ({ ...r, gone_after: goneAfter(table, r[column]) }));
  }
  function list(db) {
    return Object.keys(cfg).flatMap((table) => deleted(db, table).map((r) => ({ table, id: r.id, label: cfg[table].label ? r[cfg[table].label] : null,
      deleted_by: r[by], deleted_at: r[column], gone_after: r.gone_after }))).sort((a, b) => parse(b.deleted_at) - parse(a.deleted_at));
  }
  // -> { table: rows removed }. onPurge(table, row) runs first for each row (remove its files); a throw there keeps the row for next time.
  function purge(db, { now = Date.now() } = {}) {
    const out = {};
    for (const table of Object.keys(cfg)) {
      const rows = db.prepare(`SELECT * FROM ${q(table)} WHERE ${column} IS NOT NULL AND ${q(column)} < ?`).all(stamp(now - daysOf(table) * DAY));
      out[table] = 0;
      for (const r of rows) {
        try { if (onPurge) onPurge(table, r); } catch (e) { console.error(`trash purge ${table} ${r.id}:`, e.message); continue; }
        out[table] += db.prepare(`DELETE FROM ${q(table)} WHERE id = ?`).run(r.id).changes;
      }
    }
    return out;
  }
  function schedule(db, { first = 60e3, every = 6 * 3600e3, log = null } = {}) {
    const run = () => { try { const r = purge(db); if (log) log(r); } catch (e) { console.error("trash purge:", e.message); } };
    setTimeout(run, first).unref();
    setInterval(run, every).unref();
  }
  return { live, hide, restore, deleted, list, purge, schedule, goneAfter, stamp, KEEP_DAYS: keepDays, tables: cfg };
}

module.exports = { make, soft, KEEP_DAYS };
