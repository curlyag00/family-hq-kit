/*
 * db.js - SQLite connection + migration runner, the one copy of what ~20 apps each carry as src/db.js.
 *
 *   const Database = require("better-sqlite3");                       // the APP's copy: family-core bundles no dependency
 *   const { open } = require("../family-core/db");
 *   const { db, migrate, DATA_DIR } = open({ Database, root: path.join(__dirname, ".."), file: "vehicles.db", env: "VEHICLES_DATA_DIR" });
 *   module.exports = { db, migrate, DATA_DIR };                        // exactly the old src/db.js exports
 *
 * Same behaviour as the copies: WAL, foreign keys on, busy timeout 5 s, migrations/NNN_name.sql applied in name order each in its own
 * transaction and recorded in schema_migrations (so every live database keeps working untouched). New: PRAGMA user_version is kept equal
 * to the number of migrations applied, so a database can be identified without reading schema_migrations. Migrations run at startup,
 * never by hand against the live database.
 */
const fs = require("fs");
const path = require("path");

function open({ Database, root, file, env, dataDir, migrationsDir }) {
  if (!Database) throw new Error("family-core/db: pass the app's better-sqlite3 as { Database }");
  const DATA_DIR = dataDir || (env && process.env[env]) || path.join(root, "data");
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const db = new Database(path.join(DATA_DIR, file));
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  db.pragma("busy_timeout = 5000");
  const dir = migrationsDir || path.join(root, "migrations");

  function migrate() {
    db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    name TEXT PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (datetime('now')))`);
    const applied = new Set(db.prepare("SELECT name FROM schema_migrations").pluck().all());
    const done = [];
    for (const f of fs.readdirSync(dir).filter((x) => /^\d+_.+\.sql$/.test(x)).sort()) {
      if (applied.has(f)) continue;
      const sql = fs.readFileSync(path.join(dir, f), "utf8");
      db.transaction(() => {
        db.exec(sql);
        db.prepare("INSERT INTO schema_migrations (name) VALUES (?)").run(f);
      })();
      done.push(f);
      applied.add(f);
    }
    const n = applied.size;
    if (db.pragma("user_version", { simple: true }) !== n) db.pragma(`user_version = ${n}`);
    return done;
  }

  return { db, migrate, DATA_DIR };
}

const userVersion = (db) => db.pragma("user_version", { simple: true });

module.exports = { open, userVersion };
