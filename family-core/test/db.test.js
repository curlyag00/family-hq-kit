const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { Database } = require("./deps");
const { open, userVersion } = require("../db");

function appFolder(migrations) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fc-db-"));
  fs.mkdirSync(path.join(root, "migrations"));
  for (const [n, sql] of Object.entries(migrations)) fs.writeFileSync(path.join(root, "migrations", n), sql);
  return root;
}

test("opens in WAL with foreign keys, applies migrations in name order, records them and user_version", () => {
  const root = appFolder({ "002_b.sql": "ALTER TABLE t ADD COLUMN y TEXT;", "001_a.sql": "CREATE TABLE t (x INTEGER);", "readme.txt": "ignored" });
  const { db, migrate, DATA_DIR } = open({ Database, root, file: "x.db" });
  assert.strictEqual(DATA_DIR, path.join(root, "data"));
  assert.strictEqual(db.pragma("journal_mode", { simple: true }), "wal");
  assert.strictEqual(db.pragma("foreign_keys", { simple: true }), 1);
  assert.deepStrictEqual(migrate(), ["001_a.sql", "002_b.sql"]);
  assert.deepStrictEqual(db.prepare("SELECT name FROM schema_migrations ORDER BY name").pluck().all(), ["001_a.sql", "002_b.sql"]);
  assert.strictEqual(userVersion(db), 2);
  assert.deepStrictEqual(migrate(), [], "second run does nothing");
  db.close();
});

test("a database made by the OLD per-app runner (schema_migrations, user_version 0) keeps working and just gains user_version", () => {
  const root = appFolder({ "001_a.sql": "CREATE TABLE t (x INTEGER);", "002_b.sql": "ALTER TABLE t ADD COLUMN y TEXT;" });
  const old = new Database(path.join(root, "old.db"));
  old.exec("CREATE TABLE schema_migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (datetime('now'))); CREATE TABLE t (x INTEGER);");
  old.prepare("INSERT INTO schema_migrations (name) VALUES (?)").run("001_a.sql");
  old.close();
  const { db, migrate } = open({ Database, root, file: "old.db", dataDir: root });
  assert.deepStrictEqual(migrate(), ["002_b.sql"], "only the missing migration runs");
  assert.strictEqual(userVersion(db), 2);
  db.close();
});

test("a failing migration rolls back and is not recorded", () => {
  const root = appFolder({ "001_a.sql": "CREATE TABLE t (x INTEGER);", "002_bad.sql": "INSERT INTO t VALUES (1); THIS IS NOT SQL;" });
  const { db, migrate } = open({ Database, root, file: "x.db" });
  assert.throws(() => migrate());
  assert.deepStrictEqual(db.prepare("SELECT name FROM schema_migrations").pluck().all(), ["001_a.sql"]);
  assert.strictEqual(db.prepare("SELECT COUNT(*) FROM t").pluck().get(), 0);
  db.close();
});

test("the data folder comes from the named environment variable; Database is required", () => {
  const root = appFolder({ "001_a.sql": "CREATE TABLE t (x INTEGER);" });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fc-env-"));
  process.env.FC_TEST_DATA_DIR = dir;
  const { db, DATA_DIR } = open({ Database, root, file: "x.db", env: "FC_TEST_DATA_DIR" });
  assert.strictEqual(DATA_DIR, dir);
  assert.ok(fs.existsSync(path.join(dir, "x.db")));
  db.close();
  delete process.env.FC_TEST_DATA_DIR;
  assert.throws(() => open({ root, file: "x.db" }), /better-sqlite3/);
});
