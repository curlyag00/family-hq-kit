// Phase-2 safety net: the shared runner must build exactly the database an app's own src/db.js builds, from that app's real migrations.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { createRequire } = require("module");
const { Database } = require("./deps");
const { open } = require("../db");

const APPS = ["Vehicles", "Chores", "Todo", "Binder", "Trips", "Aquarium", "House"];
const schemaOf = (db) => db.prepare("SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name").all();

for (const app of APPS) {
  const root = path.join(__dirname, "..", "..", app);
  if (!fs.existsSync(path.join(root, "src", "db.js"))) continue;
  test(`${app}: family-core/db builds the same schema as the app's own src/db.js`, () => {
    // the app's own runner, pointed at a temp folder through its data env var (found in its db.js)
    const src = fs.readFileSync(path.join(root, "src", "db.js"), "utf8");
    const env = /process\.env\.([A-Z_]+_DATA_DIR)/.exec(src);
    const file = /path\.join\(DATA_DIR, "([^"]+\.db)"\)/.exec(src);
    if (!env || !file) return;   // an app whose db.js is not the standard shape is adopted by hand
    const ownDir = fs.mkdtempSync(path.join(os.tmpdir(), "fc-par-"));
    const code = `process.env.${env[1]} = ${JSON.stringify(ownDir)}; const m = require(${JSON.stringify(path.join(root, "src", "db.js"))}); m.migrate(); m.db.close();`;
    require("child_process").execFileSync(process.execPath, ["-e", code], { cwd: root });
    const own = new Database(path.join(ownDir, file[1]), { readonly: true });
    const mine = open({ Database, root, file: file[1], dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "fc-par2-")) });
    mine.migrate();
    assert.deepStrictEqual(schemaOf(mine.db), schemaOf(own));
    assert.deepStrictEqual(mine.db.prepare("SELECT name FROM schema_migrations ORDER BY name").pluck().all(), own.prepare("SELECT name FROM schema_migrations ORDER BY name").pluck().all());
    own.close(); mine.db.close();
  });
}
