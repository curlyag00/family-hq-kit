/*
 * db.js - SQLite connection + migration runner: a thin wrapper over family-core/db.js (INT-1). WAL, foreign keys, busy timeout,
 * migrations/NNN_name.sql each in its own transaction recorded in schema_migrations, PRAGMA user_version kept equal to the
 * number applied. Migrations run at startup, so code and schema always land together. Never run them by hand against the live database.
 */
const path = require("path");
const Database = require("better-sqlite3");
const { open } = require("../../family-core/db");

module.exports = open({ Database, root: path.join(__dirname, ".."), file: "{{KEY}}.db", env: "{{ENVPREFIX}}_DATA_DIR" });   // { db, migrate, DATA_DIR }
