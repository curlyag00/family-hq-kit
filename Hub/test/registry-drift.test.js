/* The two hand-edited app lists must agree: Hub/src/apps.js (what the hub serves) and shared/nav.js (the top bar). ENHANCEMENTS Q7. */
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");

const apps = require("../src/apps");
const nav = fs.readFileSync(path.join(__dirname, "..", "..", "shared", "nav.js"), "utf8");

// Active rows only: a row inside a // comment is skipped. [path, label, icon, accent, hex, private, key]
const rows = [...nav.matchAll(/^\s*\["\/([a-z0-9]*)\/?",\s*"[^"]*",\s*"[^"]*",\s*"[^"]*",\s*"[^"]*",\s*(true|false|"adults"),\s*"([a-z0-9]+)"\]/gm)]
  .map((m) => ({ path: m[1] || "", private: m[2].replace(/"/g, ""), key: m[3] }));
// Entries that are hub pages, not apps.js entries.
const NAV_ONLY = new Set(["hub", "media", "tech"]);
// Paused on purpose (commented out in nav.js, still registered in apps.js).
const PAUSED = new Set(["ride"]);
const NAV_ONLY_IN_HUB = new Set(["tech"]);   // never in apps.js

test("nav.js rows parse", { skip: "the kit carries only the sample apps" }, () => assert.ok(rows.length >= 20, `parsed ${rows.length} rows`));

test("every nav.js app is registered in apps.js with the same path key", () => {
  const keys = new Set(apps.map((a) => a.key));
  for (const r of rows) {
    if (r.key === "hub" || NAV_ONLY_IN_HUB.has(r.key)) continue;
    if (NAV_ONLY.has(r.key) && !keys.has(r.key)) continue;
    assert.ok(keys.has(r.key), `nav.js has "${r.key}" but apps.js does not`);
    assert.equal(r.path, r.key, `nav.js path for ${r.key} is /${r.path}/`);
  }
});

test("every apps.js app is in nav.js (unless paused on purpose)", () => {
  const navKeys = new Set(rows.map((r) => r.key));
  for (const a of apps) {
    if (PAUSED.has(a.key)) continue;
    assert.ok(navKeys.has(a.key), `apps.js has "${a.key}" but nav.js does not`);
  }
});

test("who may see an app agrees in both lists", () => {
  const byKey = new Map(apps.map((a) => [a.key, a]));
  for (const r of rows) {
    const a = byKey.get(r.key);
    if (!a) continue;
    const want = a.private ? "true" : a.adults ? '"adults"' : "false";
    assert.equal(r.private, want.replace(/"/g, ""), `${r.key}: nav.js says ${r.private}, apps.js says ${want}`);
  }
});
