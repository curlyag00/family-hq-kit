/* lib.js - the pure parts of the smoke test (table of apps, checks that need no servers), so they can be unit-tested. */
const path = require("path");

const ROOT = path.join(__dirname, "..", "..");

// Hub registry key -> how to start that app on temp data. `data` = the env var that moves its database folder.
// Left out on purpose (SKIP): Python or heavy apps the hub still gates (403 for the wrong viewer) but whose own service is not started here.
const APPS = {
  house:      { dir: "House",      entry: "src/server.js", data: "HOUSE_DATA_DIR", env: { FEED_PORT: "0" } },
  chores:     { dir: "Chores",     entry: "src/server.js", data: "CHORES_DATA_DIR" },
  todo:       { dir: "Todo",       entry: "src/server.js", data: "TODO_DATA_DIR", env: { HUB_PUSH: "off" } },
  // OPS2-11: the two Python apps, run from their own .venv on temp data (no venv = skipped with a note, so a cloud session still passes).
  // Picks: no poller, no season control, sharp-price folder and every sport pointed at a dead port (it must not read or write the live ones).
};
// The Picks sports (Picks-Sports\.venv, one process, scripts/smoke/sports.py): not hub entries, reached only through Picks. The smoke test starts ONE sport on a shifted
// port, scheduler off, and points Picks at it. A sport's data folder is fixed inside its own folder (no env override), so it is READ live, read-only.
const SPORTS_SMOKE = { sport: "nfl", env: { NFL_NO_SCHEDULER: "1", CFB_NO_SCHEDULER: "1", NHL_NO_SCHEDULER: "1", HOOPS_NO_SCHEDULER: "1", SOCCER_NO_SCHEDULER: "1" }, folder: "NFL-Picks", health: "api/health" };
const SKIP = {
};

const VIEWERS = {
  alex: "alex@example.com",
  sam: "sam@example.com",
  kid: "kid@example.com",
};

// A request with NO sign-in (the house-network path strips the Access header; audit M12, 2026-11-12). These apps are
// allowed to answer such a visitor with their data, on purpose. Adding an app here is a conscious decision: every other
// app must refuse (401 / 403) every parameterless read tool in its agent.json.
const VISITOR_OPEN = {
  house:      "household upkeep, open to the house network by design (audit question 1)",
};

// Single read tools of otherwise-closed apps that a visitor may get (also a conscious edit). countsOnly: the answer must
// hold numbers, booleans, null and short plain strings only (no names, no addresses, no lists).
const VISITOR_TOOLS = {
  "todo /api/summary":   { why: "the hub tile: open / overdue counts only", countsOnly: true },
  "chores /api/summary": { why: "the hub tile: open / waiting counts only", countsOnly: true },
};
// A 200 that refuses in its body ({allowed: false}, Grades) counts as a refusal.
const refusedBody = (status, json) => [401, 403].includes(status) || (status === 200 && !!json && json.allowed === false && !(json.students || json.items || []).length);
const countsOnly = (json) => !!json && typeof json === "object" && !Array.isArray(json)
  && Object.values(json).every((x) => x === null || typeof x === "number" || typeof x === "boolean" || (typeof x === "string" && x.length <= 40 && !/@/.test(x)));
// Every item a visitor's /_hub/today carries must come from an app in VISITOR_OPEN, or a source listed here. -> the other app keys found.
const VISITOR_TODAY = {
  calendar: "family-access Google calendars (Family2 by default; adults / private ones are filtered by canSee). Since audit M1 the no-sign-in path only answers during an internet outage, when this family view is the point",
};
function todayForeignApps(json) {
  const bad = new Set();
  const walk = (x) => { if (Array.isArray(x)) x.forEach(walk); else if (x && typeof x === "object") { if (typeof x.app === "string" && !VISITOR_OPEN[x.app] && !VISITOR_TODAY[x.app]) bad.add(x.app); Object.values(x).forEach(walk); } };
  walk(json && { ...json, errors: [] });
  return [...bad];
}

// What a viewer should get from /<key>/ for an app with these access flags: "ok" or 403.
function expectedAccess(app, who) {
  if (app.paused) return 403;   // switched off for everyone in apps.js (Ride, 2026-11-02)
  if (app.private && who !== "alex") return 403;
  if (app.adults && who === "kid") return 403;
  return 200;
}

// Every registry entry must be started here or listed in SKIP with a reason (a new app cannot be forgotten). -> list of problems.
function coverageProblems(registry) {
  const problems = [];
  const seenDirs = new Set();
  for (const a of registry) {
    const cfg = APPS[a.key];
    if (a.basePath && SKIP[a.key]) continue;   // a basePath entry with no twin app (scrutiny: the whole program lives under /scrutiny/)
    if (a.basePath) { if (!APPS[baseKey(registry, a)]) problems.push(`${a.key}: basePath entry points at a target no app here starts`); continue; }
    if (!cfg && !SKIP[a.key]) problems.push(`${a.key}: not in the smoke test's APPS or SKIP (add it)`);
    if (cfg) { if (seenDirs.has(cfg.dir)) problems.push(`${a.key}: duplicate dir ${cfg.dir}`); seenDirs.add(cfg.dir); }
  }
  for (const k of Object.keys(APPS)) if (!registry.some((a) => a.key === k)) problems.push(`${k}: in the smoke test but not in the hub registry`);
  return problems;
}
// A basePath entry (grammymsg) shares its target with another entry (grammy): the one whose key is that app.
function baseKey(registry, a) {
  const twin = registry.find((o) => o !== a && !o.basePath && o.target === a.target);
  return twin ? twin.key : null;
}

// Port map for the hub preload: registry port -> the port the copy listens on.
function portMap(registry, actual) {
  const out = {};
  for (const a of registry) {
    const key = a.basePath ? baseKey(registry, a) : a.key;
    if (key && actual[key]) out[new URL(a.target).port] = actual[key];
  }
  // An app not started in this run (skipped, or left out by --only) goes to a dead port, never the live service: a smoke hub signing
  // with throwaway keys used to reach the live Tracks and show up there as "bad signature" (CR-9, 2026-12-14).
  for (const a of registry) {
    const u = new URL(a.target);
    if (["127.0.0.1", "localhost"].includes(u.hostname) && !(u.port in out)) out[u.port] = 9;
  }
  return out;
}

// A leaked file's body: source code, an env file or a package manifest (an SPA fallback page does not look like these).
const LEAK = /require\(|"dependencies"|^[A-Z_]{3,}=\S|BEGIN [A-Z ]*PRIVATE KEY|CREATE TABLE/m;
const looksLeaked = (status, body) => status === 200 && LEAK.test(String(body || ""));

// The health path of an app (its own; Node apps all answer /healthz).
const healthPath = (key) => (APPS[key] && APPS[key].health) || "healthz";

module.exports = { SPORTS_SMOKE, healthPath, ROOT, APPS, SKIP, VIEWERS, VISITOR_OPEN, VISITOR_TOOLS, refusedBody, countsOnly, todayForeignApps, expectedAccess, coverageProblems, baseKey, portMap, looksLeaked };
