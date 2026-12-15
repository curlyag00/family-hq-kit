// CR-11 (2026-12-07): the registries that must agree, checked against the real tree.
//  (a) family-core\adopted.txt names exactly the folders whose code loads family-core (a change there tests and restarts them all);
//  (b) the $Apps table in scripts\app-audit.ps1 covers exactly the hub's apps (Hub\src\apps.js);
//  (c) every app service in that table has its folder grant in scripts\nightly-fix\grants.json (what the 05:50 fixer puts back).
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..", "..", "..");
const SKIP_DIRS = new Set(["node_modules", ".git", "test", "tests", "data", "logs", ".venv", "venv", "family-core"]);
// Folders that load family-core but are not apps: the scripts (fresh collector, the new-app templates).
const NOT_APPS = new Set(["scripts"]);
// require("../family-core/x"), require("../../family-core/x") or createRequire(import.meta.url)('../family-core/x') (Turf is an ES module)
const LOADS_FAMILY_CORE = /\(\s*["'](?:\.\.\/)+family-core\//;

function jsFiles(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(e.name) || e.name.startsWith(".")) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) jsFiles(p, out);
    else if (/\.(c|m)?js$/.test(e.name)) out.push(p);
  }
  return out;
}

function familyCoreUsers() {
  const users = [];
  for (const top of fs.readdirSync(ROOT, { withFileTypes: true })) {
    if (!top.isDirectory() || SKIP_DIRS.has(top.name) || NOT_APPS.has(top.name) || /^[._]/.test(top.name)) continue;
    if (!fs.existsSync(path.join(ROOT, top.name, "package.json"))) continue;   // not a Node app (Python apps, data folders)
    if (jsFiles(path.join(ROOT, top.name)).some((f) => LOADS_FAMILY_CORE.test(fs.readFileSync(f, "utf8")))) users.push(top.name);
  }
  return users.sort();
}

const adopted = () => fs.readFileSync(path.join(ROOT, "family-core", "adopted.txt"), "utf8").split(/\r?\n/)
  .map((l) => l.trim().split(/\s+/)[0]).filter((w) => w && !w.startsWith("#")).sort();

test("(a) adopted.txt lists exactly the folders whose code loads family-core", () => {
  const users = familyCoreUsers(), listed = adopted();
  assert.deepStrictEqual(users.filter((u) => !listed.includes(u)), [], "these load family-core but are missing from family-core\\adopted.txt");
  assert.deepStrictEqual(listed.filter((u) => !users.includes(u)), [], "these are in adopted.txt but no longer load family-core");
});

test("(a) the pattern sees require, deeper require and Turf's createRequire", () => {
  assert.ok(LOADS_FAMILY_CORE.test(`require("../../family-core/db")`));
  assert.ok(LOADS_FAMILY_CORE.test(`createRequire(import.meta.url)('../family-core/fresh')`));
  assert.ok(!LOADS_FAMILY_CORE.test(`// family-core/uploads keys files by an integer parent`));
});

// The audit's table, read from the script itself (one @{ n = ...; s = ...; f = ...; p = ...; k = ... } per line).
function auditRows() {
  const text = fs.readFileSync(path.join(ROOT, "scripts", "app-audit.ps1"), "utf8");
  return [...text.matchAll(/@\{\s*n = '([^']+)';\s*s = '([^']*)';\s*f = '([^']*)';\s*p = (\d+);\s*k = '([^']*)'[^\n]*/g)]
    .map((m) => ({ n: m[1], s: m[2], f: m[3], k: m[5], sport: /sport = \$true/.test(m[0]) }));
}

test("(b) app-audit.ps1 checks every hub app, and only hub apps carry a hub key", { skip: "checks the full family monorepo, not this kit" }, () => {
  const rows = auditRows();
  assert.ok(rows.length >= 30, `rows read: ${rows.length}`);
  // Sub-entries that live under another app's process (basePath): Disk health under Scrutiny, Message Grammy under Grammy.
  const hub = require(path.join(ROOT, "Hub", "src", "apps.js")).filter((a) => !a.basePath).map((a) => a.key).sort();
  const audited = rows.map((r) => r.k).filter(Boolean).sort();
  assert.deepStrictEqual(hub.filter((k) => !audited.includes(k)), [], "hub apps missing from the $Apps table in scripts\\app-audit.ps1");
  assert.deepStrictEqual(audited.filter((k) => !hub.includes(k)), [], "$Apps hub keys that are not in Hub\\src\\apps.js");
});

test("(c) every service in the audit table has its folder grant in grants.json", { skip: "checks the full family monorepo, not this kit" }, () => {
  const grants = JSON.parse(fs.readFileSync(path.join(ROOT, "scripts", "nightly-fix", "grants.json"), "utf8")).grants;
  const missing = [];
  for (const r of auditRows()) {
    // The Picks sports run in ONE process since 2026-10-30 (the audit maps them the same way): the grant is PicksSports' on each sport folder.
    const svc = r.sport ? "PicksSports" : r.s;
    const rel = r.f.replace(/^C:\\Apps\\?/i, "");
    const ok = grants.some((g) => g.who.toLowerCase() === `nt service\\${svc}`.toLowerCase() && g.path.toLowerCase() === rel.toLowerCase());
    if (!ok) missing.push(`${r.n}: NT SERVICE\\${svc} on ${rel}`);
  }
  assert.deepStrictEqual(missing, []);
});

// (d) CR2-1 (2026-12-14): a service that reads ANOTHER folder's file (a require("../../Trips/src/ski") or a
// path.join(__dirname, "..", "..", "Hub", "src", "apps.js")) needs that grant in grants.json, or the read fails with EPERM on the HQ PC
// while every test here (run as one user) passes. Seen twice in the 2026-12-14 review: Quiz's Sunday quiz reads Hub\src\apps.js and
// Recomp's mountain card reads Trips\src; both swallow the error, so nothing showed. Scans each audited Node service's own code
// (not its tests, tools, deploy scripts, runners or browser files). access\, shared\, family-core\ and Picks-Core\ are open to every service.
const OPEN_TO_ALL = new Set(["access", "shared", "family-core", "picks-core"]);
const NOT_SERVICE_CODE = new Set([...SKIP_DIRS, "tools", "deploy", "runner", "public", "migrations", "scripts", "docs"]);
// Reads that pre-date 2026-12-07 and have no grants.json line: kept visible here instead of silently passing (CODE-REVIEW-2026-12-14, CR2-Q4).
const KNOWN_UNLISTED = new Set([
  "FamilyHub scripts/keys/fcm-service-account.json",
  "FamilyHub Dashboard/service-account.json",
  "Energy scripts/keys",
  "Games scripts/keys/bgg_token.txt",
  "Recipes scripts/keys/usda-fdc-key.txt",
]);
function serviceFiles(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (NOT_SERVICE_CODE.has(e.name) || e.name.startsWith(".")) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) serviceFiles(p, out);
    else if (/\.(c|m)?js$/.test(e.name)) out.push(p);
  }
  return out;
}
// Every other-folder path one file names: require / createRequire with a relative path, and path.join(__dirname, "..", ...) with literal parts.
function crossReads(file, text = fs.readFileSync(file, "utf8")) {
  const dir = path.dirname(file), out = [];
  for (const m of text.matchAll(/require\(\s*["'](\.\.?\/[^"']+)["']\s*\)/g)) out.push(path.resolve(dir, m[1]));
  for (const m of text.matchAll(/path\.join\(\s*__dirname\s*((?:,\s*["'][^"'\\]+["']\s*)+)\)/g)) {
    const parts = [...m[1].matchAll(/["']([^"']+)["']/g)].map((x) => x[1]);
    out.push(path.resolve(dir, ...parts));
  }
  return out.map((p) => path.relative(ROOT, p).split(path.sep).join("/")).filter((r) => r && !r.startsWith(".."));
}
function ungrantedReads() {
  const grants = JSON.parse(fs.readFileSync(path.join(ROOT, "scripts", "nightly-fix", "grants.json"), "utf8")).grants;
  const problems = new Set();
  for (const r of auditRows()) {
    if (r.sport || !r.s) continue;
    const own = r.f.replace(/^C:\\Apps\\?/i, "");
    const appDir = path.join(ROOT, own);
    if (!own || !fs.existsSync(path.join(appDir, "package.json"))) continue;   // Node services only (the Python apps read through their own venvs)
    const mine = grants.filter((g) => g.who.toLowerCase() === `nt service\\${r.s}`.toLowerCase()).map((g) => g.path.toLowerCase().replace(/\\/g, "/"));
    for (const f of serviceFiles(appDir)) for (const rel of crossReads(f)) {
      const top = rel.split("/")[0];
      if (top.toLowerCase() === own.toLowerCase() || OPEN_TO_ALL.has(top.toLowerCase()) || top === "node_modules") continue;
      const lc = rel.toLowerCase();
      if (mine.some((g) => lc === g || lc.startsWith(g + "/"))) continue;
      // a require names a module without its extension: a grant on the .js file counts too
      if (mine.some((g) => g === lc + ".js")) continue;
      problems.add(`${r.s} ${rel}`);
    }
  }
  return [...problems].sort();
}

test("(d) every other folder a service's code reads has a grant for that service in grants.json", { skip: "checks the full family monorepo, not this kit" }, () => {
  const missing = ungrantedReads().filter((p) => !KNOWN_UNLISTED.has(p));
  assert.deepStrictEqual(missing, [], "add a grant to scripts\\nightly-fix\\grants.json (the 05:50 fixer applies it) or read it over HTTP instead");
});

test("(d) the scan sees require and path.join reads of another folder", () => {
  const f = path.join(ROOT, "Quiz", "src", "x.js");   // never written: the text is passed in
  const text = `const s = require("../../Trips/src/ski");\nconst F = path.join(__dirname, "..", "..", "Hub", "src", "apps.js");\nconst ok = require("./own");`;
  assert.deepStrictEqual(crossReads(f, text), ["Trips/src/ski", "Quiz/src/own", "Hub/src/apps.js"]);
});
