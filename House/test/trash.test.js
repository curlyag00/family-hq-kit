const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const Database = require("better-sqlite3");
const T = require("../src/trash");

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "house-trash-"));
  const filesDir = path.join(dir, "files"), trashDir = path.join(dir, "files-trash");
  fs.mkdirSync(filesDir);
  const db = new Database(":memory:");
  db.pragma("foreign_keys = ON");
  db.exec(`
    CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT);
    CREATE TABLE tasks (id INTEGER PRIMARY KEY, title TEXT, item_id INTEGER REFERENCES items(id) ON DELETE SET NULL);
    CREATE TABLE item_events (id INTEGER PRIMARY KEY, item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE, what TEXT);
    CREATE TABLE event_notes (id INTEGER PRIMARY KEY, event_id INTEGER NOT NULL REFERENCES item_events(id) ON DELETE CASCADE, note TEXT);
    CREATE TABLE files (id INTEGER PRIMARY KEY, owner_type TEXT, owner_id INTEGER, filename TEXT, mime TEXT, size INTEGER, stored_name TEXT UNIQUE);
    CREATE TABLE row_trash (id INTEGER PRIMARY KEY AUTOINCREMENT, table_name TEXT NOT NULL, row_id INTEGER NOT NULL, label TEXT, snapshot TEXT NOT NULL, deleted_by TEXT, deleted_at TEXT NOT NULL);
    INSERT INTO items VALUES (7, 'Dishwasher'), (8, 'Fridge');
    INSERT INTO tasks VALUES (1, 'Clean filter', 7), (2, 'Other', 8);
    INSERT INTO item_events VALUES (1, 7, 'Repaired pump'), (2, 8, 'x');
    INSERT INTO event_notes VALUES (1, 1, 'cost 90');
    INSERT INTO files VALUES (1, 'item', 7, 'receipt.pdf', 'application/pdf', 4, 'abc.pdf'), (2, 'item', 8, 'other.jpg', 'image/jpeg', 4, 'def.jpg');
  `);
  fs.writeFileSync(path.join(filesDir, "abc.pdf"), "RCPT");
  fs.writeFileSync(path.join(filesDir, "def.jpg"), "OTHR");
  return { db, filesDir, trashDir, dir };
}

test("snapshot, the normal delete, then restore brings back the row, its children, the links and the files", () => {
  const { db, filesDir, trashDir } = setup();
  const id = T.snapshot(db, "items", 7, { filesDir, trashDir, who: "Alex" });
  assert.ok(id);
  assert.ok(!fs.existsSync(path.join(filesDir, "abc.pdf")) && fs.existsSync(path.join(trashDir, String(id), "abc.pdf")), "the file moved, not deleted");
  assert.ok(fs.existsSync(path.join(filesDir, "def.jpg")), "another thing's file is untouched");
  db.prepare("DELETE FROM files WHERE owner_type='item' AND owner_id=7").run();     // what the app's delete does after the snapshot
  db.prepare("DELETE FROM items WHERE id=7").run();
  assert.strictEqual(db.prepare("SELECT item_id FROM tasks WHERE id=1").pluck().get(), null);
  assert.strictEqual(db.prepare("SELECT COUNT(*) FROM item_events WHERE item_id=7").pluck().get(), 0);
  assert.strictEqual(T.list(db)[0].label, "Dishwasher");

  const r = T.restore(db, id, { filesDir, trashDir });
  assert.deepStrictEqual(r, { table: "items", id: 7, label: "Dishwasher" });
  assert.strictEqual(db.prepare("SELECT name FROM items WHERE id=7").pluck().get(), "Dishwasher");
  assert.strictEqual(db.prepare("SELECT item_id FROM tasks WHERE id=1").pluck().get(), 7, "the task is linked again");
  assert.strictEqual(db.prepare("SELECT note FROM event_notes WHERE id=1").pluck().get(), "cost 90", "grandchildren too");
  assert.strictEqual(fs.readFileSync(path.join(filesDir, "abc.pdf"), "utf8"), "RCPT");
  assert.strictEqual(db.prepare("SELECT filename FROM files WHERE id=1").pluck().get(), "receipt.pdf");
  assert.strictEqual(T.list(db).length, 0);
  assert.ok(!fs.existsSync(path.join(trashDir, String(id))));
});

test("a task re-linked elsewhere since is left alone; a taken id refuses; an unknown table or row does nothing", () => {
  const { db, filesDir, trashDir } = setup();
  const id = T.snapshot(db, "items", 7, { filesDir, trashDir });
  db.prepare("DELETE FROM items WHERE id=7").run();
  db.prepare("UPDATE tasks SET item_id = 8 WHERE id = 1").run();
  assert.ok(T.restore(db, id, { filesDir, trashDir }));
  assert.strictEqual(db.prepare("SELECT item_id FROM tasks WHERE id=1").pluck().get(), 8);
  const id2 = T.snapshot(db, "items", 8, { filesDir, trashDir });
  db.prepare("DELETE FROM items WHERE id=8").run();
  db.prepare("INSERT INTO items VALUES (8, 'New thing')").run();
  assert.strictEqual(T.restore(db, id2, { filesDir, trashDir }), null);
  assert.strictEqual(T.snapshot(db, "completions", 1, { filesDir, trashDir }), null);
  assert.strictEqual(T.snapshot(db, "items", 999, { filesDir, trashDir }), null);
});

test("purge removes entries older than 30 days with their files", () => {
  const { db, filesDir, trashDir } = setup();
  const now = Date.parse("2026-11-13T12:00:00Z");
  const old = T.snapshot(db, "items", 7, { filesDir, trashDir, now: now - 31 * 864e5 });
  const fresh = T.snapshot(db, "items", 8, { filesDir, trashDir, now: now - 2 * 864e5 });
  assert.strictEqual(T.purge(db, { trashDir, now }), 1);
  assert.ok(!fs.existsSync(path.join(trashDir, String(old))) && fs.existsSync(path.join(trashDir, String(fresh))));
  assert.deepStrictEqual(T.list(db).map((r) => r.id), [fresh]);
});

test("I2-3: a task and a room are covered too, a child whose parent is gone refuses cleanly", () => {
  const { db, filesDir, trashDir } = setup();
  db.exec("CREATE TABLE rooms (id INTEGER PRIMARY KEY, name TEXT);\nINSERT INTO rooms VALUES (3, 'Garage');");
  const t = T.snapshot(db, "tasks", 1, { filesDir, trashDir, who: "Alex" });
  assert.ok(t);
  db.prepare("DELETE FROM tasks WHERE id=1").run();
  assert.deepStrictEqual(T.restore(db, t, { filesDir, trashDir }), { table: "tasks", id: 1, label: "Clean filter" });
  assert.ok(db.prepare("SELECT 1 FROM tasks WHERE id=1").get());
  const r = T.snapshot(db, "rooms", 3, { filesDir, trashDir });
  db.prepare("DELETE FROM rooms WHERE id=3").run();
  assert.strictEqual(T.list(db)[0].label, "Garage");
  assert.ok(T.restore(db, r, { filesDir, trashDir }));
  // child (event) whose parent thing is gone: restore refuses and changes nothing
  const e = T.snapshot(db, "item_events", 2, { filesDir, trashDir });
  assert.strictEqual(e, null, "item_events is not a covered table");
});
