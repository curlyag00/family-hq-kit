/*
 * backup.js - nightly consistent snapshot of chores.db (data/backups/chores-YYYY-MM-DD.db, 14 kept, after 02:00 Chicago).
 * Thin wrapper over family-core/backup.js since 2026-11-05 (INT-1 phase 2); scripts\app-audit.ps1 still reads the same files.
 */
const { db, DATA_DIR } = require("./db");

module.exports = require("../../family-core/backup").make({ db, dataDir: DATA_DIR, name: "chores" });   // { snapshot, schedule, tick, ... }
