/*
 * backup.js - nightly consistent snapshot of {{KEY}}.db (data/backups/{{KEY}}-YYYY-MM-DD.db, 14 kept, after 02:00 Chicago).
 * A thin wrapper over family-core/backup.js (INT-1): restic copies C:\Apps as plain files, which can catch a live WAL database
 * mid-write, so the app snapshots itself with SQLite's online backup API and restic picks up a file that is guaranteed restorable.
 * (scripts\app-audit.ps1 warns when an app with a database has no fresh snapshot.)
 */
const { db, DATA_DIR } = require("./db");

module.exports = require("../../family-core/backup").make({ db, dataDir: DATA_DIR, name: "{{KEY}}" });   // { snapshot, schedule, tick }
