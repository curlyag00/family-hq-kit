const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { Database } = require("./deps");
const trash = require("../trash").make({ tables: { parents: { owner: "parent", label: "name" }, kids: { label: "name" } } });

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fc-trash-"));
  const filesDir = path.join(dir, "files"), trashDir = path.join(dir, "trash");
  fs.mkdirSync(filesDir);
  const db = new Database(":memory:");
  db.pragma("foreign_keys = ON");
  db.exec(`CREATE TABLE parents (id INTEGER PRIMARY KEY, name TEXT);
    CREATE TABLE kids (id INTEGER PRIMARY KEY, name TEXT, parent_id INTEGER NOT NULL REFERENCES parents(id) ON DELETE CASCADE);
    CREATE TABLE files (id INTEGER PRIMARY KEY, owner_type TEXT, owner_id INTEGER, stored_name TEXT);
    CREATE TABLE row_trash (id INTEGER PRIMARY KEY AUTOINCREMENT, table_name TEXT NOT NULL, row_id INTEGER NOT NULL, label TEXT, snapshot TEXT NOT NULL, deleted_by TEXT, deleted_at TEXT NOT NULL);
    INSERT INTO parents VALUES (1,'P1'); INSERT INTO kids VALUES (5,'K5',1); INSERT INTO files VALUES (1,'parent',1,'a.bin');`);
  fs.writeFileSync(path.join(filesDir, "a.bin"), "x");
  return { db, filesDir, trashDir };
}

test("delete hides, restore brings back (children and files), purge after 30 days", () => {
  const { db, filesDir, trashDir } = setup();
  const id = trash.snapshot(db, "parents", 1, { filesDir, trashDir, who: "Alex" });
  db.prepare("DELETE FROM files WHERE owner_id=1").run();
  db.prepare("DELETE FROM parents WHERE id=1").run();
  assert.strictEqual(db.prepare("SELECT COUNT(*) n FROM kids").get().n, 0);
  assert.strictEqual(trash.list(db).length, 1);
  assert.ok(trash.restore(db, id, { filesDir, trashDir }));
  assert.strictEqual(db.prepare("SELECT COUNT(*) n FROM kids").get().n, 1);
  assert.ok(fs.existsSync(path.join(filesDir, "a.bin")));
  assert.strictEqual(trash.list(db).length, 0);
  const id2 = trash.snapshot(db, "parents", 1, { filesDir, trashDir });
  db.prepare("DELETE FROM parents WHERE id=1").run();
  assert.strictEqual(trash.purge(db, { trashDir, now: Date.now() + 29 * 864e5 }), 0);
  assert.strictEqual(trash.purge(db, { trashDir, now: Date.now() + 31 * 864e5 }), 1);
  assert.ok(!fs.existsSync(path.join(trashDir, String(id2))), "files purged too");
  assert.strictEqual(trash.restore(db, id2, { filesDir, trashDir }), null);
});

test("a child whose parent is still gone refuses; unknown table / row is null", () => {
  const { db, filesDir, trashDir } = setup();
  const k = trash.snapshot(db, "kids", 5, { filesDir, trashDir });
  db.prepare("DELETE FROM kids WHERE id=5").run();
  db.prepare("DELETE FROM files").run();
  db.prepare("DELETE FROM parents WHERE id=1").run();
  assert.strictEqual(trash.restore(db, k, { filesDir, trashDir }), null);
  assert.strictEqual(trash.list(db).length, 1, "still in the bin");
  assert.strictEqual(trash.snapshot(db, "files", 1, { filesDir, trashDir }), null);
  assert.strictEqual(trash.snapshot(db, "parents", 99, { filesDir, trashDir }), null);
});

// ---- 2026-12-11 (I2-3 step 2): options for apps that keep their own trash table, and the soft (deleted_at column) flavour.
test("make: own trash table and columns, extra columns, a new id when the old one is taken, a legacy snapshot", () => {
  const db = new Database(":memory:");
  db.pragma("foreign_keys = ON");
  db.exec(`CREATE TABLE boxes (id INTEGER PRIMARY KEY, title TEXT, shelf INTEGER);
    CREATE TABLE marks (box_id INTEGER NOT NULL REFERENCES boxes(id) ON DELETE CASCADE, person TEXT, PRIMARY KEY (box_id, person));
    CREATE TABLE box_bin (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, box_id INTEGER NOT NULL, shelf INTEGER, snapshot TEXT NOT NULL, who TEXT, at TEXT NOT NULL);
    INSERT INTO boxes VALUES (1, 'Old', 7); INSERT INTO marks VALUES (1, 'alex'), (1, 'kid');`);
  const t = require("../trash").make({ tables: { box: { table: "boxes", label: "title" } }, store: { table: "box_bin", key: "kind", row: "box_id", label: null, by: "who", at: "at" },
    extra: (key, row) => ({ shelf: row.shelf }), onClash: "newId",
    legacy: (old) => ({ tree: { row: old.box, cascade: [{ table: "marks", col: "box_id", rows: old.marks.map((m) => ({ row: m, cascade: [], nulled: [] })) }], nulled: [] }, files: [] }) });
  const id = t.snapshot(db, "box", 1, { who: "alex" });
  assert.deepStrictEqual(db.prepare("SELECT kind, box_id, shelf, who FROM box_bin").get(), { kind: "box", box_id: 1, shelf: 7, who: "alex" });
  db.prepare("DELETE FROM boxes WHERE id = 1").run();
  db.prepare("INSERT INTO boxes VALUES (1, 'Took the id', 1)").run();
  const r = t.restore(db, id);
  assert.notStrictEqual(r.id, 1, "a new id, since 1 is taken");
  assert.strictEqual(db.prepare("SELECT title FROM boxes WHERE id = ?").pluck().get(r.id), "Old");
  assert.deepStrictEqual(db.prepare("SELECT person FROM marks WHERE box_id = ? ORDER BY person").pluck().all(r.id), ["alex", "kid"], "children follow the new id");
  assert.deepStrictEqual(t.list(db), []);
  // A snapshot written before the app moved onto family-core.
  const legacyId = Number(db.prepare("INSERT INTO box_bin (kind, box_id, snapshot, at) VALUES ('box', 9, ?, ?)").run(JSON.stringify({ box: { id: 9, title: "Legacy", shelf: 2 }, marks: [{ box_id: 9, person: "alex" }] }), new Date().toISOString()).lastInsertRowid);
  assert.strictEqual(t.restore(db, legacyId).id, 9);
  assert.strictEqual(db.prepare("SELECT COUNT(*) FROM marks WHERE box_id = 9").pluck().get(), 1);
});

test("make: a cascaded child whose other parent is gone is left out; the rest comes back", () => {
  const db = new Database(":memory:");
  db.pragma("foreign_keys = ON");
  db.exec(`CREATE TABLE reminders (id INTEGER PRIMARY KEY, name TEXT);
    CREATE TABLE services (id INTEGER PRIMARY KEY, name TEXT);
    CREATE TABLE ticks (service_id INTEGER NOT NULL REFERENCES services(id) ON DELETE CASCADE, reminder_id INTEGER NOT NULL REFERENCES reminders(id) ON DELETE CASCADE, PRIMARY KEY (service_id, reminder_id));
    CREATE TABLE row_trash (id INTEGER PRIMARY KEY AUTOINCREMENT, table_name TEXT NOT NULL, row_id INTEGER NOT NULL, label TEXT, snapshot TEXT NOT NULL, deleted_by TEXT, deleted_at TEXT NOT NULL);
    INSERT INTO reminders VALUES (1, 'Oil'), (2, 'Tires'); INSERT INTO services VALUES (10, 'Oil change'), (11, 'Rotate'); INSERT INTO ticks VALUES (10, 1), (11, 1), (11, 2);`);
  const t = require("../trash").make({ tables: { reminders: { label: "name" } } });
  const id = t.snapshot(db, "reminders", 1);
  db.prepare("DELETE FROM reminders WHERE id = 1").run();
  db.prepare("DELETE FROM services WHERE id = 10").run();            // a service it was ticked on is deleted since
  assert.ok(t.restore(db, id));
  assert.deepStrictEqual(db.prepare("SELECT service_id FROM ticks WHERE reminder_id = 1").pluck().all(), [11]);
});

test("soft: hide / live filter / restore / list / purge with onPurge, both time formats", () => {
  for (const time of ["iso", "sql"]) {
    const db = new Database(":memory:");
    db.exec(`CREATE TABLE notes (id INTEGER PRIMARY KEY, title TEXT, deleted_at TEXT, deleted_by TEXT);
      CREATE TABLE pics (id INTEGER PRIMARY KEY, file TEXT, deleted_at TEXT, deleted_by TEXT);
      INSERT INTO notes (id, title) VALUES (1, 'A'), (2, 'B'); INSERT INTO pics (id, file) VALUES (5, 'x.jpg');`);
    const purged = [];
    const T = require("../trash").soft({ tables: { notes: { label: "title" }, pics: { label: "file", keepDays: 14 } }, time, onPurge: (table, row) => purged.push(`${table}:${row.id}`) });
    assert.strictEqual(T.live(), "deleted_at IS NULL");
    assert.strictEqual(T.live("n"), "n.deleted_at IS NULL");
    const t0 = Date.parse("2026-12-01T12:00:00Z");
    assert.strictEqual(T.hide(db, "notes", 1, { who: "alex", now: t0 }), true);
    assert.strictEqual(T.hide(db, "notes", 1, { who: "alex", now: t0 }), false, "twice is a no");
    assert.strictEqual(T.hide(db, "pics", 5, { now: t0 + 1000 }), true);
    assert.deepStrictEqual(db.prepare(`SELECT title FROM notes WHERE ${T.live()}`).pluck().all(), ["B"]);
    const at = db.prepare("SELECT deleted_at FROM notes WHERE id = 1").pluck().get();
    assert.strictEqual(at, time === "sql" ? "2026-12-01 12:00:00" : "2026-12-01T12:00:00.000Z");
    const l = T.list(db);
    assert.deepStrictEqual(l.map((x) => [x.table, x.id, x.label]), [["pics", 5, "x.jpg"], ["notes", 1, "A"]]);
    assert.strictEqual(l[1].gone_after, "2026-12-31T12:00:00.000Z");
    assert.strictEqual(l[0].gone_after.slice(0, 10), "2026-12-15", "per-table keepDays");
    assert.deepStrictEqual(T.purge(db, { now: t0 + 15 * 864e5 }), { notes: 0, pics: 1 });
    assert.deepStrictEqual(purged, ["pics:5"]);
    assert.strictEqual(T.restore(db, "notes", 1).title, "A");
    assert.strictEqual(T.restore(db, "notes", 1), null, "not in the bin any more");
    assert.strictEqual(T.restore(db, "notes", 2), null, "never deleted");
    assert.deepStrictEqual(T.deleted(db, "notes"), []);
    assert.throws(() => T.hide(db, "other", 1), /unknown table/);
  }
});

test("make: a one-table trash with no key column (store.key: null)", () => {
  const db = new Database(":memory:");
  db.pragma("foreign_keys = ON");
  db.exec(`CREATE TABLE recipes (id INTEGER PRIMARY KEY, title TEXT);
    CREATE TABLE ratings (recipe_id INTEGER NOT NULL REFERENCES recipes(id) ON DELETE CASCADE, person TEXT, PRIMARY KEY (recipe_id, person));
    CREATE TABLE recipe_trash (id INTEGER PRIMARY KEY AUTOINCREMENT, recipe_id INTEGER NOT NULL, title TEXT, snapshot TEXT NOT NULL, deleted_by TEXT, deleted_at TEXT NOT NULL);
    INSERT INTO recipes VALUES (3, 'Chili'); INSERT INTO ratings VALUES (3, 'alex');`);
  const t = require("../trash").make({ tables: { recipes: { label: "title" } }, store: { table: "recipe_trash", key: null, row: "recipe_id", label: "title" } });
  const id = t.snapshot(db, "recipes", 3, { who: "alex" });
  db.prepare("DELETE FROM recipes WHERE id = 3").run();
  assert.deepStrictEqual(t.list(db).map((x) => [x.table_name, x.row_id, x.label]), [["recipes", 3, "Chili"]]);
  assert.strictEqual(t.restore(db, id).id, 3);
  assert.strictEqual(db.prepare("SELECT COUNT(*) FROM ratings WHERE recipe_id = 3").pluck().get(), 1);
});
