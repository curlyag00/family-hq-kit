/*
 * backup.js - nightly consistent snapshot of house.db (data/backups/house-YYYY-MM-DD.db, 14 kept, after 02:00 Chicago).
 * Thin wrapper over family-core/backup.js since 2026-11-05 (INT-1 phase 2); scripts\app-audit.ps1 still reads the same files.
 * Uploaded files (data/files) are plain, immutable files, so restic's own copy of them is already fine.
 */
const { db, DATA_DIR } = require("./db");
const { snapshot, schedule } = require("../../family-core/backup").make({ db, dataDir: DATA_DIR, name: "house" });

module.exports = { snapshot, schedule };
