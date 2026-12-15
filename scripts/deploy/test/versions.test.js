// CR-17 (2026-12-08): every app is on the same major of express and better-sqlite3 as the new-app scaffold, so one security
// fix or Node upgrade moves them all (Turf sat on better-sqlite3 11 while the rest were on 13).
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..", "..", "..");
const PKGS = ["express", "better-sqlite3"];
const WAITING = {};   // named exceptions while an upgrade waits for Alex: "<app>:<package>": "<why>"
const major = (range) => { const m = /(\d+)\./.exec(String(range || "")); return m ? Number(m[1]) : null; };

function appPackages(root = ROOT) {
  const out = [];
  for (const d of fs.readdirSync(root, { withFileTypes: true })) {
    if (!d.isDirectory() || d.name.startsWith(".") || d.name.startsWith("_")) continue;
    if (d.name === "Dashboard") continue;   // its own repo (Family-dashboard), not in the monorepo
    const f = path.join(root, d.name, "package.json");
    if (!fs.existsSync(f)) continue;
    let j; try { j = JSON.parse(fs.readFileSync(f, "utf8")); } catch { continue; }
    out.push({ app: d.name, deps: { ...(j.dependencies || {}) } });
  }
  return out;
}

test("every app uses the scaffold's major of express and better-sqlite3", { skip: "checks the full family monorepo, not this kit" }, () => {
  const tpl = JSON.parse(fs.readFileSync(path.join(ROOT, "scripts", "new-app", "templates", "package.json"), "utf8")).dependencies;
  const want = Object.fromEntries(PKGS.map((p) => [p, major(tpl[p])]));
  for (const p of PKGS) assert.ok(want[p], `the scaffold lists ${p}`);
  const apps = appPackages();
  assert.ok(apps.length >= 20, `found ${apps.length} app package.json files`);
  const off = [];
  for (const a of apps) for (const p of PKGS) if (a.deps[p] && major(a.deps[p]) !== want[p] && !WAITING[`${a.app}:${p}`]) off.push(`${a.app}: ${p} ${a.deps[p]} (scaffold ^${want[p]})`);
  assert.deepStrictEqual(off, []);
});

test("major() reads caret, tilde and plain ranges", () => {
  assert.strictEqual(major("^13.0.3"), 13);
  assert.strictEqual(major("~4.22.3"), 4);
  assert.strictEqual(major("11.3.0"), 11);
  assert.strictEqual(major(undefined), null);
});
