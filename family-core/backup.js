/*
 * backup.js - the nightly consistent snapshot every app with a database takes of itself (restic copies C:\Apps as plain files and can
 * catch a live WAL database mid-write, so the app writes a guaranteed-restorable copy into data/backups/ shortly after 02:00).
 *
 *   const { make } = require("../family-core/backup");
 *   const { snapshot, schedule } = make({ db, dataDir: DATA_DIR, name: "vehicles" });      // files: data/backups/vehicles-YYYY-MM-DD.db
 *   schedule();                                                                              // in the `require.main === module` block
 *
 * Same as the per-app backup.js: SQLite online backup API, 14 kept, written once a day when the Chicago hour is >= 2, checked every 10 min.
 * scripts\app-audit.ps1 warns when an app with a database has no fresh snapshot, so keep the folder and the naming.
 */
const fs = require("fs");
const path = require("path");
const time = require("./time");

function make({ db, dataDir, name, keep = 14, hour = 2, now = () => new Date(), log = console }) {
  const dir = path.join(dataDir, "backups");
  const pattern = new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}-\\d{4}-\\d{2}-\\d{2}\\.db$`);
  const fileFor = (d = now()) => path.join(dir, `${name}-${time.today(d)}.db`);

  async function snapshot() {
    fs.mkdirSync(dir, { recursive: true });
    const dest = fileFor();
    await db.backup(dest);
    const files = fs.readdirSync(dir).filter((f) => pattern.test(f)).sort();
    for (const f of files.slice(0, Math.max(0, files.length - keep))) fs.rmSync(path.join(dir, f));
    return dest;
  }

  // One check of the schedule (exported for tests): writes today's snapshot if it is past `hour` and there is none yet.
  async function tick() {
    if (time.localHour(now()) >= hour && !fs.existsSync(fileFor())) {
      try { const d = await snapshot(); log.log("backup written:", d); return d; } catch (e) { log.error("backup failed:", e); }
    }
    return null;
  }

  function schedule() {
    setInterval(tick, 10 * 60 * 1000).unref();
    tick();
  }

  return { snapshot, tick, schedule, dir, fileFor };
}

module.exports = { make };
