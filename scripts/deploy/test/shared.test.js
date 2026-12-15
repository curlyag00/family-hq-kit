// AUD-9: a change to the shared server package (family-core) or to access\ must reach every app that loads it.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const lib = require("../lib");
const { summary } = require("../plan");

const REAL = path.join(__dirname, "..", "..", "..");
const ROW = (n, s, f, p, k) => `    @{ n = '${n}'; s = '${s}'; f = 'C:\\Apps\\${f}'; p = ${p}; k = '${k}'; t = '/api/today' },`;
const ADOPTERS = ["Chores", "Binder", "Todo", "Vehicles", "Trips", "House", "Aquarium", "Recipes", "Grades", "Remodel", "Deals", "HotTub", "FamilyTree", "SmartHome", "AroundTown", "Games"];
const TABLE = ["$Apps = @(", ROW("Hub", "FamilyHub", "Hub", 7800, ""), ...ADOPTERS.map((a, i) => ROW(a, a, a, 8900 + i, a.toLowerCase())), ROW("Ledger", "Ledger", "Ledger", 8792, "ledger"), ")"].join("\n");
const NODE = JSON.stringify({ scripts: { test: "node --test" } });

function tree(extra = {}) {
  const files = { "scripts/app-audit.ps1": TABLE, "family-core/package.json": JSON.stringify({ scripts: { test: "node --test test/*.test.js" } }),
    "family-core/adopted.txt": ADOPTERS.map((a) => `${a} 2026-11-05`).join("\r\n") + "\r\n", "Hub/package.json": NODE, "Hub/deploy/deploy.ps1": "x", ...extra };
  for (const a of ADOPTERS) { files[`${a}/package.json`] = NODE; files[`${a}/deploy/deploy.ps1`] = "x"; }
  return { exists: (p) => p in files, read: (p) => (p in files ? files[p] : null) };
}

test("a family-core change: its own tests first, then all 16 adopters tested and restarted, the hub last", () => {
  const p = lib.buildPlan({ ...tree(), changes: [{ status: "M", file: "family-core/db.js" }, { status: "M", file: "Hub/src/server.js" }] });
  assert.strictEqual(p.apps[0].folder, "family-core");
  assert.deepStrictEqual(p.apps[0].steps.map((s) => [s.kind, s.cmd]), [["test", "npm test"]]);
  assert.strictEqual(p.apps[p.apps.length - 1].folder, "Hub", "the hub deploys last");
  const adopters = p.apps.filter((a) => a.because);
  assert.strictEqual(adopters.length, 16);
  assert.deepStrictEqual(adopters.map((a) => a.folder).sort(), [...ADOPTERS].sort());
  for (const a of adopters) assert.deepStrictEqual(a.steps.map((s) => [s.kind, s.elevated]), [["test", undefined], ["deploy", false]], a.folder);
  assert.deepStrictEqual(p.adopters, ADOPTERS);
  assert.ok(p.notes.some((n) => /family-core is loaded at start/.test(n) && /16:/.test(n)));
  assert.strictEqual(p.nothingToDeploy, false);
  const md = lib.checklist(p);
  assert.match(md, /\*\*family-core\*\* tests: `cd family-core; npm test`/);
  assert.match(md, /## Apps that load family-core/);
  for (const a of ADOPTERS) assert.match(md, new RegExp(`C:\\\\Apps\\\\${a}\\\\deploy\\\\deploy\\.ps1`), a);
  assert.match(summary({ ...p, base: "main" }), /- Chores: loads family-core at start: test \(npm test\) -> deploy/);
});

test("an adopter that also changed keeps its own files and is listed once; one whose own change was notes only is still restarted", () => {
  const p = lib.buildPlan({ ...tree(), changes: [{ status: "M", file: "family-core/time.js" }, { status: "M", file: "Chores/src/server.js" }, { status: "M", file: "Binder/CLAUDE.md" }] });
  assert.strictEqual(p.apps.filter((a) => a.folder === "Chores").length, 1);
  assert.deepStrictEqual(p.apps.find((a) => a.folder === "Chores").files, ["Chores/src/server.js"]);
  const binder = p.apps.find((a) => a.folder === "Binder");
  assert.deepStrictEqual(binder.steps.map((s) => s.kind), ["test", "deploy"], "notes only, but family-core moved under it");
  assert.strictEqual(p.apps.filter((a) => a.steps.some((s) => s.kind === "deploy")).length, 16);
});

test("family-core tests, notes and the adopters list alone restart nothing", () => {
  for (const file of ["family-core/test/db.test.js", "family-core/README.md", "family-core/CLAUDE.md", "family-core/adopted.txt"]) {
    const p = lib.buildPlan({ ...tree(), changes: [{ status: "M", file }] });
    assert.deepStrictEqual(p.adopters, [], file);
    assert.ok(!p.apps.some((a) => a.because), file);
  }
});

test("access: people.json alone needs no restart; people.js adds the access tests and the restart warning; the Python twins name Ledger and Picks", () => {
  let p = lib.buildPlan({ ...tree(), changes: [{ status: "M", file: "access/people.json" }] });
  assert.deepStrictEqual(p.apps, []);
  assert.deepStrictEqual(p.extraSteps, []);
  assert.ok(p.notes.some((n) => /no restart needed/.test(n)));
  assert.ok(!p.notes.some((n) => /needs a restart/.test(n)));

  p = lib.buildPlan({ ...tree(), changes: [{ status: "M", file: "access/people.js" }, { status: "M", file: "access/people.json" }] });
  assert.deepStrictEqual(p.extraSteps.map((s) => [s.kind, s.cwd, s.cmd]), [["test", ".", "node --test access/test/*.test.js"]]);
  assert.ok(p.notes.some((n) => /people\.js/.test(n) && /every Node service that loads access\\ needs a restart/.test(n) && /people\.json alone needs none/.test(n)));
  assert.strictEqual(p.nothingToDeploy, false);
  assert.match(lib.checklist(p), /Tests: `node --test access\/test\/\*\.test\.js`/);

  p = lib.buildPlan({ ...tree(), changes: [{ status: "M", file: "access/hubpush.py" }] });
  assert.ok(p.notes.some((n) => /Ledger, Picks and the Picks sports need a restart/.test(n)));
  assert.ok(!p.notes.some((n) => /every Node service/.test(n)));
});

test("the real tree: adopted.txt names 15 or more folders that exist, and every one has a test and a deploy script", { skip: "checks the full family monorepo, not this kit" }, () => {
  const exists = (p) => fs.existsSync(path.join(REAL, p));
  const read = (p) => { try { return fs.readFileSync(path.join(REAL, p), "utf8"); } catch { return null; } };
  const names = lib.familyCoreAdopters(read);
  assert.ok(names.length >= 15, `adopters: ${names.length}`);
  const p = lib.buildPlan({ exists, read, changes: [{ status: "M", file: "family-core/time.js" }] });
  for (const n of names) {
    const a = p.apps.find((x) => x.folder === n);
    assert.ok(a, `${n} is in adopted.txt but is not a deployable app folder`);
    assert.deepStrictEqual(a.steps.map((s) => s.kind), ["test", "deploy"], n);
  }
});
