const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { suites, counts } = require("../units");

test("counts reads the last pass / fail totals of node --test", () => {
  assert.deepStrictEqual(counts("# pass 3\n# fail 1\n...\n# pass 12\n# fail 0\n"), { pass: 12, fail: 0 });
  assert.deepStrictEqual(counts("no tap output"), { pass: null, fail: null });
});

test("suites: apps with a test script; dependencies without node_modules are skipped; no-dependency apps run", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "units-"));
  const mk = (name, pj, nm) => { fs.mkdirSync(path.join(root, name)); fs.writeFileSync(path.join(root, name, "package.json"), JSON.stringify(pj)); if (nm) fs.mkdirSync(path.join(root, name, "node_modules")); };
  mk("Ready", { scripts: { test: "x" }, dependencies: { express: "4" } }, true);
  mk("NoModules", { scripts: { test: "x" }, dependencies: { express: "4" } }, false);
  mk("NoDeps", { scripts: { test: "x" } }, false);
  mk("NoTest", { scripts: {} }, true);
  mk("_backup", { scripts: { test: "x" } }, true);
  const s = suites(root);
  assert.deepStrictEqual(s.map((x) => [x.app, x.skip]).sort(), [["NoDeps", ""], ["NoModules", "no node_modules"], ["Ready", ""]]);
});

test("the real tree has the shared suites and at least 24 apps", { skip: "checks the full family monorepo, not this kit" }, () => {
  const s = suites();
  for (const e of ["access", "scripts\\deploy", "scripts\\new-app", "scripts\\smoke", "Hub", "family-core"]) assert.ok(s.some((x) => x.app === e), e);
  assert.ok(s.length >= 24, `${s.length} suites`);
});

// CR-13 (2026-12-07): the Python suites run at night too.
test("counts reads pytest's summary line (errors count as failures)", () => {
  assert.deepStrictEqual(counts("....\n224 passed, 3 skipped in 4.12s\n"), { pass: 224, fail: 0, skipped: 3 });
  assert.deepStrictEqual(counts("FAILED tests/test_x.py::test_y - assert 1\n1 failed, 223 passed, 2 errors in 5.01s\n"), { pass: 223, fail: 3, skipped: 0 });
  assert.deepStrictEqual(counts("========= 12 passed, 1 warning in 0.50s =========\n"), { pass: 12, fail: 0, skipped: 0 });
});

test("the Python apps are discovered with the deploy plan's command; Ledger gets a throwaway database", { skip: "checks the full family monorepo, not this kit" }, () => {
  const s = suites();
  const py = s.filter((x) => x.python).map((x) => x.app).sort();
  for (const a of ["Ledger", "Picks", "Picks-Core", "Picks-Sports", "NFL-Picks", "CFB-Picks", "Hoops-Picks", "MLB-Picks", "NHL-Picks", "Soccer-Picks"]) assert.ok(py.includes(a), a);
  const ledger = s.find((x) => x.app === "Ledger");
  assert.match(ledger.cmd, /pytest backend\/tests -q -p no:cacheprovider$/);
  assert.strictEqual(ledger.env.LEDGER_DB, "@tmp/ledger.db");
  assert.strictEqual(ledger.env.LEDGER_PASSWORD, "");
  assert.match(s.find((x) => x.app === "NFL-Picks").cmd, /Picks-Sports\\\.venv\\Scripts\\python\.exe -m pytest tests/);
});

test("a Python app without its venv is skipped, never run with the system Python", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "units-pyskip-"));
  fs.mkdirSync(path.join(root, "Snake", "tests"), { recursive: true });
  const s = suites(root);
  fs.rmSync(root, { recursive: true, force: true });
  assert.deepStrictEqual(s.map((x) => [x.app, x.skip, !!x.python]), [["Snake", "no venv", true]]);
});
