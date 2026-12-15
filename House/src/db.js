/*
 * db.js - SQLite connection + migration runner. Since 2026-11-05 (INT-1 phase 2) a thin wrapper over family-core/db.js: the same WAL /
 * foreign keys / busy timeout / migrations/NNN_name.sql each in its own transaction with schema_migrations as before, plus PRAGMA
 * user_version kept equal to the number of migrations applied. Migrations run at startup; never run them by hand against the live database.
 * House also keeps its uploaded files in data/files (FILES_DIR).
 */
const fs = require("fs");
const path = require("path");
const Database = require("better-sqlite3");
const { open } = require("../../family-core/db");

const { db, migrate, DATA_DIR } = open({ Database, root: path.join(__dirname, ".."), file: "house.db", env: "HOUSE_DATA_DIR" });
const FILES_DIR = path.join(DATA_DIR, "files");
fs.mkdirSync(FILES_DIR, { recursive: true });

module.exports = { db, migrate, DATA_DIR, FILES_DIR };
