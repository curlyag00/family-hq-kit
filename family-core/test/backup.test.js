const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { Database } = require("./deps");
const { make } = require("../backup");

function fixture() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "fc-bk-"));
  const db = new Database(path.join(dataDir, "x.db"));
  db.pragma("journal_mode = WAL");
  db.exec("CREATE TABLE t (x INTEGER); INSERT INTO t VALUES (42);");
  return { dataDir, db };
}
const quiet = { log() {}, error() {} };

test("snapshot writes <name>-YYYY-MM-DD.db into data/backups, a consistent restorable copy", async () => {
  const { dataDir, db } = fixture();
  const b = make({ db, dataDir, name: "x", now: () => new Date("2026-11-04T15:00:00Z"), log: quiet });
  const dest = await b.snapshot();
  assert.strictEqual(path.basename(dest), "x-2026-11-04.db");
  assert.strictEqual(path.dirname(dest), path.join(dataDir, "backups"));
  const copy = new Database(dest, { readonly: true });
  assert.strictEqual(copy.prepare("SELECT x FROM t").pluck().get(), 42);
  assert.strictEqual(copy.pragma("integrity_check", { simple: true }), "ok");
  copy.close();
});

test("keeps only the newest N and never touches other files", async () => {
  const { dataDir, db } = fixture();
  const dir = path.join(dataDir, "backups");
  fs.mkdirSync(dir);
  for (let d = 1; d <= 20; d++) fs.writeFileSync(path.join(dir, `x-2026-10-${String(d).padStart(2, "0")}.db`), "old");
  fs.writeFileSync(path.join(dir, "other-2026-10-01.db"), "keep me");
  fs.writeFileSync(path.join(dir, "x-latest.zip"), "keep me too");
  const b = make({ db, dataDir, name: "x", keep: 14, now: () => new Date("2026-11-04T15:00:00Z"), log: quiet });
  await b.snapshot();
  const mine = fs.readdirSync(dir).filter((f) => /^x-\d{4}/.test(f)).sort();
  assert.strictEqual(mine.length, 14);
  assert.strictEqual(mine[mine.length - 1], "x-2026-11-04.db");
  assert.ok(fs.existsSync(path.join(dir, "other-2026-10-01.db")) && fs.existsSync(path.join(dir, "x-latest.zip")));
});

test("tick writes once a day, only from 02:00 Chicago time", async () => {
  const { dataDir, db } = fixture();
  let now = new Date("2026-11-04T06:30:00Z");   // 00:30 Chicago: too early
  const b = make({ db, dataDir, name: "x", now: () => now, log: quiet });
  assert.strictEqual(await b.tick(), null);
  assert.ok(!fs.existsSync(b.dir) || fs.readdirSync(b.dir).length === 0);
  now = new Date("2026-11-04T08:10:00Z");       // 02:10 Chicago
  assert.ok(await b.tick());
  assert.strictEqual(await b.tick(), null, "already written today");
  assert.strictEqual(fs.readdirSync(b.dir).length, 1);
});
