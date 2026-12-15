/*
 * db.js - SQLite connection + migration runner. Since 2026-11-05 (INT-1 phase 2) this is a thin wrapper over family-core/db.js: the same
 * WAL / foreign keys / busy timeout / migrations/NNN_name.sql each in its own transaction with schema_migrations as before, plus PRAGMA
 * user_version kept equal to the number of migrations applied. Migrations run at startup; never run them by hand against the live database.
 */
const path = require("path");
const Database = require("better-sqlite3");
const { open } = require("../../family-core/db");

module.exports = open({ Database, root: path.join(__dirname, ".."), file: "chores.db", env: "CHORES_DATA_DIR" });   // { db, migrate, DATA_DIR }
